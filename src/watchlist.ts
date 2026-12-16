import type { StorageLike } from './config';
import { DEFAULT_CODES, normalizeCode, type MarketEntry } from './quote';

const LS_LIST = 'twdt.watchlist';
const LS_MARKETS = 'twdt.markets';

/** Shown in mock mode until the user saves their own list. Five cards with the AI row. */
export const MOCK_WATCH = ['3037', '2327', '2330', '00878'] as const;

export function loadWatchlist(storage: StorageLike): { codes: string[]; explicit: boolean } {
  const raw = storage.getItem(LS_LIST);
  if (raw == null) return { codes: [...DEFAULT_CODES], explicit: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return { codes: [...DEFAULT_CODES], explicit: true };
    const codes: string[] = [];
    for (const item of parsed) {
      const code = normalizeCode(String(item));
      if (code && !codes.includes(code)) codes.push(code);
    }
    return { codes, explicit: true };
  } catch {
    return { codes: [...DEFAULT_CODES], explicit: true };
  }
}

export function initialWatchlist(storage: StorageLike, mock: boolean): string[] {
  const loaded = loadWatchlist(storage);
  if (mock && !loaded.explicit) return [...MOCK_WATCH];
  return loaded.codes;
}

export function saveWatchlist(storage: StorageLike, codes: readonly string[]): string[] {
  const clean: string[] = [];
  for (const item of codes) {
    const code = normalizeCode(item);
    if (code && !clean.includes(code)) clean.push(code);
  }
  storage.setItem(LS_LIST, JSON.stringify(clean));
  return clean;
}

export function moveCode(codes: readonly string[], code: string, dir: -1 | 1): string[] {
  const index = codes.indexOf(code);
  const next = index + dir;
  if (index < 0 || next < 0 || next >= codes.length) return [...codes];
  const copy = [...codes];
  const [item] = copy.splice(index, 1);
  copy.splice(next, 0, item);
  return copy;
}

export function removeCode(codes: readonly string[], code: string): string[] {
  return codes.filter((item) => item !== code);
}

export function loadMarkets(storage: StorageLike): Record<string, MarketEntry> {
  const raw = storage.getItem(LS_MARKETS);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, MarketEntry> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const code = normalizeCode(key);
      if (!code || !value || typeof value !== 'object') continue;
      const row = value as { market?: unknown; name?: unknown };
      if (row.market !== 'tse' && row.market !== 'otc') continue;
      out[code] = { market: row.market, name: typeof row.name === 'string' ? row.name : '' };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveMarkets(storage: StorageLike, markets: Record<string, MarketEntry>): void {
  storage.setItem(LS_MARKETS, JSON.stringify(markets));
}

export function watchError(raw: string, existing: readonly string[]): string | null {
  if (!raw.trim()) return '請輸入股票代號。';
  const code = normalizeCode(raw);
  if (!code) return '請輸入 4 到 6 碼英數代號，例如 2330、6488 或 00878。';
  if (existing.includes(code)) return `${code} 已在觀察清單。`;
  return null;
}

export function notFoundMessage(code: string): string {
  return `找不到「${code}」。請確認是上市或上櫃代號。`;
}

export function lookupFailedMessage(code: string): string {
  return `查詢「${code}」失敗，請稍後再試。`;
}

export interface RemoteCode {
  code: string;
  ex: 'tse' | 'otc';
  name?: string;
}

export interface WatchlistDoc {
  codes: RemoteCode[];
  updated: number;
}

/** A device that never saved a list should pick up a watchlist another device already pushed. */
export function shouldAdoptWatchlist(explicit: boolean, remoteUpdated: number): boolean {
  return !explicit && Number.isFinite(remoteUpdated) && remoteUpdated > 0;
}

export function clipName(name: string, max = 20): string {
  return [...name.trim()].slice(0, max).join('');
}

export function marketsFromRemote(
  codes: readonly RemoteCode[],
  prev: Record<string, MarketEntry>,
): Record<string, MarketEntry> {
  const next = { ...prev };
  for (const row of codes) {
    const code = normalizeCode(row.code);
    if (!code) continue;
    if (row.ex !== 'tse' && row.ex !== 'otc') continue;
    const name = clipName(row.name || next[code]?.name || '');
    next[code] = { market: row.ex, name };
  }
  return next;
}

/** Full watchlist body. Codes without a known board stay pending so a partial PUT cannot drop them. */
export function watchPayload(
  codes: readonly string[],
  markets: Record<string, MarketEntry | undefined>,
): { codes: RemoteCode[]; pending: string[] } {
  const out: RemoteCode[] = [];
  const pending: string[] = [];
  const seen = new Set<string>();
  for (const raw of codes) {
    const code = normalizeCode(raw);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const market = markets[code];
    if (!market || (market.market !== 'tse' && market.market !== 'otc')) {
      pending.push(code);
      continue;
    }
    const name = clipName(market.name || '');
    const row: RemoteCode = { code, ex: market.market };
    if (name) row.name = name;
    out.push(row);
  }
  return { codes: out, pending };
}
