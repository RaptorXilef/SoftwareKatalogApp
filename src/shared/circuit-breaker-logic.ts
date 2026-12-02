/**
 * Provider-Isolation (Circuit Breaker):
 * Verhindert, dass ein wiederholt haengender oder fehlerhafter Paketmanager
 * (z. B. Chocolatey oder Scoop mit Timeouts/defekter CLI-Ausgabe) Scans,
 * Auto-Resolver oder Update-Queues dauerhaft ausbremst.
 */

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

type CircuitState = 'closed' | 'open' | 'half-open';

interface ProviderCircuitEntry {
  state: CircuitState;
  failures: number;
  openedAt: number | null;
  lastError: string | null;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
  totalTrips: number;
}

interface ProviderCircuitStateSnapshot extends ProviderCircuitEntry {
  providerId: string;
  retryAfterMs: number;
}

interface CircuitExecuteDecision {
  allowed: boolean;
  state: CircuitState;
  retryAfterMs: number;
  reason: string | null;
}

interface CircuitFailureOutcome {
  tripped: boolean;
  state: CircuitState;
  failures: number;
}

export interface ProviderCircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  nowFn?: () => number;
}

export interface ProviderCircuitBreaker {
  canExecute: (providerId: string) => CircuitExecuteDecision;
  recordSuccess: (providerId: string) => void;
  recordFailure: (providerId: string, errorMessage?: string) => CircuitFailureOutcome;
  getState: (providerId: string) => ProviderCircuitStateSnapshot;
  getAllStates: () => Record<string, ProviderCircuitStateSnapshot>;
  reset: (providerId?: string) => void;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

/**
 * Entscheidet, ob ein Provider-Fehler/Resultat den Circuit Breaker belasten soll.
 * Benutzerabbrueche (`canceled`/`aborted`) loesen niemals den Circuit Breaker aus.
 */
export function shouldTripProviderCircuit(resultOrError: unknown): boolean {
  if (!resultOrError) return false;
  if (resultOrError instanceof Error) {
    const msg = String(resultOrError.message || '');
    if (/aborted|canceled|cancelled/i.test(msg)) return false;
    return true;
  }
  if (isObjectRecord(resultOrError)) {
    if (resultOrError.canceled || resultOrError.aborted) return false;
    if (resultOrError.timedOut) return true;
    if (resultOrError.success === false) {
      const errText = typeof resultOrError.error === 'string' ? resultOrError.error : '';
      if (!errText) return true;
      if (/nicht gefunden|not found|no package|kein paket/i.test(errText)) {
        return false;
      }
      return true;
    }
  }
  return false;
}

/**
 * Erstellt eine zustandslose/testbare Circuit-Breaker-Instanz pro Provider-ID.
 * Zustaende:
 * - `closed`: normaler Betrieb
 * - `open`: voruebergehend isoliert bis `cooldownMs` abgelaufen sind
 * - `half-open`: nach Ablauf der Cooldown-Zeit darf genau ein Probe-Aufruf laufen
 */
export function createProviderCircuitBreaker({
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  nowFn = () => Date.now(),
}: ProviderCircuitBreakerOptions = {}): ProviderCircuitBreaker {
  const threshold = Math.max(1, Math.trunc(Number(failureThreshold) || DEFAULT_FAILURE_THRESHOLD));
  const cooldown = Math.max(1000, Math.trunc(Number(cooldownMs) || DEFAULT_COOLDOWN_MS));

  const states = new Map<string, ProviderCircuitEntry>();

  const normalizeKey = (providerId: string): string =>
    String(providerId || '')
      .trim()
      .toLowerCase();

  const getOrInit = (providerId: string): ProviderCircuitEntry => {
    const key = normalizeKey(providerId);
    const existing = states.get(key);
    if (existing) return existing;
    const created: ProviderCircuitEntry = {
      state: 'closed',
      failures: 0,
      openedAt: null,
      lastError: null,
      lastFailureAt: null,
      lastSuccessAt: null,
      totalTrips: 0,
    };
    states.set(key, created);
    return created;
  };

  function canExecute(providerId: string): CircuitExecuteDecision {
    const key = normalizeKey(providerId);
    if (!key) return { allowed: true, state: 'closed', retryAfterMs: 0, reason: null };

    const entry = getOrInit(key);
    if (entry.state === 'closed' || entry.state === 'half-open') {
      return { allowed: true, state: entry.state, retryAfterMs: 0, reason: null };
    }

    const now = nowFn();
    const elapsed = entry.openedAt !== null ? now - entry.openedAt : cooldown;
    if (elapsed >= cooldown) {
      entry.state = 'half-open';
      return { allowed: true, state: 'half-open', retryAfterMs: 0, reason: null };
    }

    const retryAfterMs = Math.max(0, cooldown - elapsed);
    const retrySec = Math.ceil(retryAfterMs / 1000);
    return {
      allowed: false,
      state: 'open',
      retryAfterMs,
      reason: `Provider "${key}" ist voruebergehend isoliert (${entry.failures} Fehler, erneuter Versuch in ${retrySec}s).`,
    };
  }

  function recordSuccess(providerId: string): void {
    const key = normalizeKey(providerId);
    if (!key) return;
    const entry = getOrInit(key);
    entry.state = 'closed';
    entry.failures = 0;
    entry.openedAt = null;
    entry.lastError = null;
    entry.lastSuccessAt = nowFn();
  }

  function recordFailure(providerId: string, errorMessage = 'Provider error'): CircuitFailureOutcome {
    const key = normalizeKey(providerId);
    if (!key) return { tripped: false, state: 'closed', failures: 0 };
    const entry = getOrInit(key);
    const now = nowFn();
    entry.failures += 1;
    entry.lastFailureAt = now;
    entry.lastError = String(errorMessage || 'Provider error').slice(0, 300);

    const wasOpen = entry.state === 'open';
    const shouldOpen = entry.state === 'half-open' || entry.failures >= threshold;
    if (shouldOpen) {
      entry.state = 'open';
      entry.openedAt = now;
      if (!wasOpen) {
        entry.totalTrips += 1;
      }
      return { tripped: true, state: entry.state, failures: entry.failures };
    }

    return { tripped: false, state: entry.state, failures: entry.failures };
  }

  function getState(providerId: string): ProviderCircuitStateSnapshot {
    const key = normalizeKey(providerId);
    const entry = getOrInit(key);
    const check = canExecute(key);
    return {
      providerId: key,
      state: entry.state,
      failures: entry.failures,
      openedAt: entry.openedAt,
      retryAfterMs: check.retryAfterMs,
      lastError: entry.lastError,
      lastFailureAt: entry.lastFailureAt,
      lastSuccessAt: entry.lastSuccessAt,
      totalTrips: entry.totalTrips,
    };
  }

  function getAllStates(): Record<string, ProviderCircuitStateSnapshot> {
    const out: Record<string, ProviderCircuitStateSnapshot> = {};
    for (const key of states.keys()) {
      out[key] = getState(key);
    }
    return out;
  }

  function reset(providerId?: string): void {
    if (!providerId) {
      states.clear();
      return;
    }
    states.delete(normalizeKey(providerId));
  }

  return {
    canExecute,
    recordSuccess,
    recordFailure,
    getState,
    getAllStates,
    reset,
  };
}
