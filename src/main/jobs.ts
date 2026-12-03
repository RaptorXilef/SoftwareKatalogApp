import crypto from 'node:crypto';
import { BrowserWindow } from 'electron';
import type { JobSnapshot } from '../shared/ipc-contract.ts';
import { broadcastIpcEvent } from './ipc-typed.ts';
import { appLog } from './logger.ts';

type JobStatus = JobSnapshot['status'];
type JobAction = NonNullable<JobSnapshot['action']>;

export interface CreateJobOptions {
  type: string;
  title: string;
  dedupeKey?: string | null;
  cancelable?: boolean;
  onCancel?: (() => void | Promise<void>) | null;
}

interface FinishJobOptions {
  autoRemoveMs?: number;
  action?: JobAction | null;
}

export interface JobHandle {
  id: string;
  signal: AbortSignal;
  update: (progress?: number | null, detail?: string) => void;
  finish: (status?: JobStatus, detail?: string, options?: FinishJobOptions) => void;
}

interface InternalJob extends JobSnapshot {
  dedupeKey: string | null;
  controller: AbortController;
  onCancel: (() => void | Promise<void>) | null;
}

const activeJobs = new Map<string, InternalJob>();
const BROADCAST_THROTTLE_MS = 60;
let lastBroadcastAt = 0;
let pendingBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
const jobsIdleListeners = new Set<() => void>();

export function onJobsIdle(listener: () => void): () => void {
  jobsIdleListeners.add(listener);
  return () => {
    jobsIdleListeners.delete(listener);
  };
}

function notifyJobsIdleIfNoneRunning(): void {
  for (const job of activeJobs.values()) {
    if (job.status === 'running') return;
  }
  for (const listener of jobsIdleListeners) {
    try {
      listener();
    } catch {
      // Listener-Fehler isolieren
    }
  }
}

function broadcastJobsNow(): void {
  if (pendingBroadcastTimer) {
    clearTimeout(pendingBroadcastTimer);
    pendingBroadcastTimer = null;
  }
  lastBroadcastAt = Date.now();
  const snapshot: JobSnapshot[] = Array.from(activeJobs.values()).map((j) => ({
    id: j.id,
    type: j.type,
    title: j.title,
    detail: j.detail,
    progress: j.progress, // 0..100 oder null (indeterminate)
    status: j.status, // 'running' | 'done' | 'error' | 'canceled'
    cancelable: j.cancelable,
    action: j.action || null, // z. B. { label: 'Status erneut pruefen', itemId }
  }));

  broadcastIpcEvent(BrowserWindow.getAllWindows(), 'jobs-updated', snapshot);
}

function broadcastJobs(immediate = true): void {
  if (immediate) {
    broadcastJobsNow();
    return;
  }
  const elapsed = Date.now() - lastBroadcastAt;
  if (elapsed >= BROADCAST_THROTTLE_MS) {
    broadcastJobsNow();
    return;
  }
  if (!pendingBroadcastTimer) {
    pendingBroadcastTimer = setTimeout(() => {
      pendingBroadcastTimer = null;
      broadcastJobsNow();
    }, BROADCAST_THROTTLE_MS - elapsed);
  }
}

/**
 * Startet einen neuen sichtbaren Hintergrund-Job.
 * Mehrere Jobs laufen parallel und erscheinen im UI sauber untereinander.
 */
export function createJob({
  type,
  title,
  dedupeKey = null,
  cancelable = true,
  onCancel = null,
}: CreateJobOptions): JobHandle | null {
  // Verhindert doppelte identische Scans (z. B. zweimal gleichzeitig Archiv scannen)
  if (dedupeKey) {
    for (const existing of activeJobs.values()) {
      if (existing.dedupeKey === dedupeKey && existing.status === 'running') {
        return null;
      }
    }
  }

  const id = crypto.randomUUID();
  const controller = new AbortController();

  const job: InternalJob = {
    id,
    type,
    title,
    dedupeKey,
    detail: 'Wird gestartet...',
    progress: 0,
    status: 'running',
    cancelable,
    controller,
    onCancel,
    action: null,
  };

  activeJobs.set(id, job);
  appLog.info('jobs', `Job gestartet: ${title}`, { jobId: id, meta: { type, dedupeKey } });
  broadcastJobs();

  return {
    id,
    signal: controller.signal,
    update(progress?: number | null, detail?: string): void {
      if (job.status !== 'running') return;
      if (progress !== undefined) {
        job.progress = progress === null ? null : Math.min(100, Math.max(0, Math.round(progress)));
      }
      if (detail !== undefined) job.detail = detail;
      broadcastJobs(false);
    },
    finish(
      status: JobStatus = 'done',
      detail = 'Abgeschlossen',
      { autoRemoveMs = 2500, action = null }: FinishJobOptions = {}
    ): void {
      if (job.status === 'canceled') return;
      job.status = status;
      job.progress = status === 'done' ? 100 : job.progress;
      job.detail = detail;
      job.cancelable = false;
      job.action = action;
      const logLevel = status === 'error' ? 'error' : status === 'canceled' ? 'warn' : 'info';
      appLog[logLevel]('jobs', `Job beendet (${status}): ${title} - ${detail}`, { jobId: id, meta: { type, status } });
      broadcastJobs();
      notifyJobsIdleIfNoneRunning();

      if (autoRemoveMs > 0 && !action) {
        setTimeout(() => {
          activeJobs.delete(id);
          broadcastJobs();
        }, autoRemoveMs);
      }
    },
  };
}

export async function cancelJob(id: string): Promise<boolean> {
  const job = activeJobs.get(id);
  if (job?.status !== 'running' || !job.cancelable) return false;

  job.status = 'canceled';
  job.detail = 'Wird abgebrochen...';
  job.cancelable = false;
  broadcastJobs();

  job.controller.abort();
  if (typeof job.onCancel === 'function') {
    try {
      await job.onCancel();
    } catch (e: unknown) {
      console.warn(`Cleanup nach Abbruch fuer Job ${id} fehlgeschlagen:`, e);
    }
  }

  job.detail = 'Abgebrochen';
  appLog.warn('jobs', `Job abgebrochen: ${job.title}`, { jobId: id, meta: { type: job.type } });
  broadcastJobs();
  notifyJobsIdleIfNoneRunning();

  setTimeout(() => {
    activeJobs.delete(id);
    broadcastJobs();
  }, 1500);

  return true;
}

export function dismissJob(id: string): void {
  if (activeJobs.delete(id)) {
    broadcastJobs();
    notifyJobsIdleIfNoneRunning();
  }
}

export function getJobsSnapshot(): JobSnapshot[] {
  return Array.from(activeJobs.values()).map(({ controller: _c, onCancel: _o, dedupeKey: _d, ...rest }) => rest);
}
