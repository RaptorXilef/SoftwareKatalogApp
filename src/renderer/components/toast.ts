import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

type ToastType = 'info' | 'success' | 'warn' | 'error';

interface ToastAction {
  label: string;
  onClick?: () => void;
}

export interface ToastOptions {
  type?: ToastType;
  duration?: number;
  action?: ToastAction | null;
}

const TOAST_ICONS: Readonly<Record<ToastType, string>> = Object.freeze({
  info: 'ℹ️',
  success: '✅',
  warn: '⚠️',
  error: '❌',
});

const container = (): HTMLElement | null => document.getElementById('toastContainer');

/**
 * Zeigt eine nicht-blockierende Toast-Meldung unten rechts an.
 */
export function showToast(message: string, { type = 'info', duration = 4000, action = null }: ToastOptions = {}): void {
  const root = container();
  if (!root) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  toast.innerHTML = `
    <span class="toast-icon">${TOAST_ICONS[type] || TOAST_ICONS.info}</span>
    <span class="toast-msg">${escapeHTML(message)}</span>
    ${action ? `<button type="button" class="toast-action">${escapeHTML(action.label)}</button>` : ''}
    <button type="button" class="toast-close" aria-label="${escapeHTML(t('common.close'))}">✕</button>
  `;

  const remove = (): void => {
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 220);
  };

  toast.querySelector('.toast-close')?.addEventListener('click', remove);
  if (action) {
    toast.querySelector('.toast-action')?.addEventListener('click', () => {
      action.onClick?.();
      remove();
    });
  }

  root.appendChild(toast);

  if (duration > 0) {
    setTimeout(remove, duration);
  }
}
