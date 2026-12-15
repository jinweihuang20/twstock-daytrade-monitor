import type { Dir } from './types';

export const LOT_SHARES = 1000;
export const STALE_MS = 2 * 60 * 1000;

export function dirOf(n: number | null | undefined): Dir {
  if (n == null || !Number.isFinite(n)) return 'none';
  if (n > 0) return 'up';
  if (n < 0) return 'down';
  return 'flat';
}

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fractionDigits(n: number): number {
  const x = Math.round(Math.abs(n) * 100);
  if (x % 100 === 0) return 0;
  if (x % 10 === 0) return 1;
  return 2;
}

export function formatPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const neg = n < 0;
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : fractionDigits(abs);
  const [i, f] = abs.toFixed(digits).split('.');
  const body = group(i) + (f ? `.${f}` : '');
  return neg ? `-${body}` : body;
}

export function formatSigned(n: number | null | undefined, maxDigits = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const neg = n < 0;
  const abs = Math.abs(n);
  const fixed = abs.toFixed(maxDigits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  const [i, f] = fixed.split('.');
  const body = group(i) + (f ? `.${f}` : '');
  if (neg) return `-${body}`;
  if (n > 0) return `+${body}`;
  return '0';
}

export function formatPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const body = Math.abs(n).toFixed(2);
  if (n > 0) return `+${body}%`;
  if (n < 0) return `-${body}%`;
  return '0.00%';
}

export function formatLots(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${group(String(Math.round(n)))} 張`;
}

export function formatInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return group(String(Math.round(Math.abs(n))));
}

export function formatAge(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} 秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分前`;
  const h = Math.floor(m / 60);
  return `${h} 小時前`;
}

export function formatDur(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h >= 48) {
    const days = Math.floor(h / 24);
    return `${days} 天 ${pad(h % 24)}:${pad(m)}:${pad(sec)}`;
  }
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

export function isStale(epochMs: number | null, now: number): boolean {
  if (epochMs == null) return false;
  return now - epochMs > STALE_MS;
}

export interface ActionMeta {
  label: string;
  tone: 'long' | 'short' | 'hold-long' | 'hold-short' | 'flat' | 'warn';
}

const ACTIONS: Record<string, ActionMeta> = {
  long: { label: '做多', tone: 'long' },
  open_long: { label: '做多', tone: 'long' },
  buy: { label: '做多', tone: 'long' },
  short: { label: '做空', tone: 'short' },
  open_short: { label: '做空', tone: 'short' },
  sell: { label: '做空', tone: 'short' },
  hold_long: { label: '續抱多單', tone: 'hold-long' },
  hold_short: { label: '續抱空單', tone: 'hold-short' },
  no_entry: { label: '不進場', tone: 'flat' },
  wait: { label: '不進場', tone: 'flat' },
  cover: { label: '回補', tone: 'warn' },
};

export function actionMeta(action: string | undefined | null): ActionMeta | null {
  if (!action) return null;
  return ACTIONS[action.trim().toLowerCase()] ?? null;
}

export function normalizeSide(side: string | undefined | null): 'long' | 'short' | null {
  const s = (side || '').trim().toLowerCase();
  if (['short', 's', 'sell', '空', '空單'].includes(s)) return 'short';
  if (['long', 'b', 'buy', '多', '多單'].includes(s)) return 'long';
  return null;
}

export function sideLabel(side: 'long' | 'short'): string {
  return side === 'short' ? '空單' : '多單';
}

/** True when the live price is within 1.5 points of the stop. */
export function isNearStop(price: number | null, stop: number | null | undefined): boolean {
  if (price == null || stop == null || !Number.isFinite(price) || !Number.isFinite(stop)) return false;
  return Math.abs(price - stop) <= 1.5;
}

export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/,/g, '');
  if (!s || s === '-' || s === '—') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function posNum(v: unknown): number | null {
  const n = num(v);
  if (n == null || n <= 0) return null;
  return n;
}
