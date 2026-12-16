import { chunkSymbols, parseMis, stampMarket } from './quote';
import type { RemoteCode, WatchlistDoc } from './watchlist';
import type { Market, Quote, StatusPayload, TradeFill } from './types';

export interface TradesDoc {
  date: string;
  trades: TradeFill[];
  updated: number;
}

export class StatusHttpError extends Error {
  constructor(
    public kind: 'auth' | 'empty' | 'network',
    message: string,
  ) {
    super(message);
  }
}

function withTimeout(ms: number): AbortSignal {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  ctrl.signal.addEventListener('abort', () => clearTimeout(timer));
  return ctrl.signal;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchQuotes(apiBase: string, exCh: string): Promise<Quote[]> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/quote?ex_ch=${encodeURIComponent(exCh)}`, {
      signal: withTimeout(8000),
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new Error('報價連線失敗');
  }
  const data = await readJson(res);
  const fail = data && typeof data === 'object' && (data as { ok?: boolean }).ok === false;
  if (!res.ok || fail) {
    const message = data && typeof data === 'object' ? (data as { message?: string }).message : undefined;
    throw new Error(message || `報價失敗（${res.status}）`);
  }
  return parseMis(data);
}

export interface QuoteBoard {
  quotes: Quote[];
  partial: boolean;
}

function marketOfSymbol(symbol: string): Market | null {
  if (symbol.startsWith('tse_')) return 'tse';
  if (symbol.startsWith('otc_')) return 'otc';
  return null;
}

/**
 * Fetch quotes in batches of about 20 symbols.
 * Listed and OTC probes go out separately so a missing `ex` can still be labeled.
 */
export async function fetchQuoteBoard(apiBase: string, symbols: string[]): Promise<QuoteBoard> {
  const unique = [...new Set(symbols.map((symbol) => symbol.trim().toLowerCase()).filter(Boolean))];
  const sides: Market[] = ['tse', 'otc'];
  const jobs = sides
    .map((market) => ({ market, symbols: unique.filter((symbol) => marketOfSymbol(symbol) === market) }))
    .filter((job) => job.symbols.length > 0);
  if (!jobs.length) return { quotes: [], partial: false };

  const settled = await Promise.allSettled(
    jobs.map(async (job) => {
      const chunks = chunkSymbols(job.symbols);
      const groups = await Promise.all(chunks.map((chunk) => fetchQuotes(apiBase, chunk.join('|'))));
      return stampMarket(groups.flat(), job.market);
    }),
  );
  const quotes: Quote[] = [];
  let partial = false;
  let firstError: unknown;
  for (const result of settled) {
    if (result.status === 'fulfilled') quotes.push(...result.value);
    else {
      partial = true;
      firstError ??= result.reason;
    }
  }
  if (!quotes.length && partial) {
    const err = firstError instanceof Error ? firstError : new Error('報價連線失敗');
    throw err;
  }
  return { quotes, partial };
}

export async function fetchStatus(apiBase: string, viewKey: string): Promise<StatusPayload> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/status?k=${encodeURIComponent(viewKey)}`, {
      signal: withTimeout(8000),
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new StatusHttpError('network', '狀態連線失敗');
  }
  if (res.status === 401) throw new StatusHttpError('auth', '檢視金鑰不正確');
  const data = await readJson(res);
  if (res.status === 404 && data && typeof data === 'object' && (data as { error?: string }).error === 'not_found') {
    throw new StatusHttpError('empty', '尚無狀態');
  }
  if (!res.ok || !data || typeof data !== 'object') {
    throw new StatusHttpError('network', `狀態失敗（${res.status}）`);
  }
  return data as StatusPayload;
}

async function fetchJson(url: string, init: RequestInit, fallback: string): Promise<{ res: Response; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: withTimeout(8000), cache: 'no-store' });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new Error(fallback);
  }
  const data = await readJson(res);
  return { res, data };
}

function asWatch(data: unknown): WatchlistDoc {
  if (!data || typeof data !== 'object') return { codes: [], updated: 0 };
  const row = data as { codes?: unknown; updated?: unknown };
  const codes: RemoteCode[] = [];
  if (Array.isArray(row.codes)) {
    for (const item of row.codes) {
      if (!item || typeof item !== 'object') continue;
      const code = item as { code?: unknown; ex?: unknown; name?: unknown };
      if (typeof code.code !== 'string') continue;
      if (code.ex !== 'tse' && code.ex !== 'otc') continue;
      const entry: RemoteCode = { code: code.code, ex: code.ex };
      if (typeof code.name === 'string' && code.name.trim()) entry.name = code.name.trim();
      codes.push(entry);
    }
  }
  return { codes, updated: typeof row.updated === 'number' ? row.updated : 0 };
}

function asTrades(data: unknown, date: string): TradesDoc {
  if (!data || typeof data !== 'object') return { date, trades: [], updated: 0 };
  const row = data as { date?: unknown; trades?: unknown; updated?: unknown };
  const trades: TradeFill[] = [];
  if (Array.isArray(row.trades)) {
    for (const item of row.trades) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Partial<TradeFill>;
      if (typeof t.id !== 'string' || typeof t.code !== 'string') continue;
      if (t.side !== 'long' && t.side !== 'short') continue;
      if (t.action !== 'open' && t.action !== 'close') continue;
      if (typeof t.price !== 'number' || typeof t.lots !== 'number' || typeof t.time !== 'string') continue;
      if (t.src !== 'web' && t.src !== 'bot') continue;
      trades.push({
        id: t.id,
        code: t.code,
        side: t.side,
        action: t.action,
        price: t.price,
        lots: t.lots,
        time: t.time,
        src: t.src,
      });
    }
  }
  return {
    date: typeof row.date === 'string' ? row.date : date,
    trades,
    updated: typeof row.updated === 'number' ? row.updated : 0,
  };
}

function failMessage(data: unknown, status: number, fallback: string): string {
  const message = data && typeof data === 'object' ? (data as { message?: string }).message : undefined;
  return message || `${fallback}（${status}）`;
}

export async function fetchWatchlist(apiBase: string, viewKey: string): Promise<WatchlistDoc> {
  const { res, data } = await fetchJson(
    `${apiBase}/watchlist?k=${encodeURIComponent(viewKey)}`,
    { method: 'GET' },
    '觀察清單連線失敗',
  );
  if (res.status === 401) throw new Error('檢視金鑰不正確');
  if (!res.ok) throw new Error(failMessage(data, res.status, '觀察清單失敗'));
  return asWatch(data);
}

export async function putWatchlist(apiBase: string, viewKey: string, codes: RemoteCode[]): Promise<WatchlistDoc> {
  const { res, data } = await fetchJson(
    `${apiBase}/watchlist?k=${encodeURIComponent(viewKey)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codes }) },
    '觀察清單連線失敗',
  );
  if (res.status === 401) throw new Error('檢視金鑰不正確');
  if (!res.ok) throw new Error(failMessage(data, res.status, '觀察清單失敗'));
  return asWatch(data);
}

export async function fetchTrades(apiBase: string, viewKey: string, date: string): Promise<TradesDoc> {
  const { res, data } = await fetchJson(
    `${apiBase}/trades?date=${encodeURIComponent(date)}&k=${encodeURIComponent(viewKey)}`,
    { method: 'GET' },
    '成交連線失敗',
  );
  if (res.status === 401) throw new Error('檢視金鑰不正確');
  if (!res.ok) throw new Error(failMessage(data, res.status, '成交失敗'));
  return asTrades(data, date);
}

export async function putTrades(
  apiBase: string,
  viewKey: string,
  date: string,
  trades: TradeFill[],
): Promise<TradesDoc> {
  const { res, data } = await fetchJson(
    `${apiBase}/trades?date=${encodeURIComponent(date)}&k=${encodeURIComponent(viewKey)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trades }),
    },
    '成交連線失敗',
  );
  if (res.status === 401) throw new Error('檢視金鑰不正確');
  if (!res.ok) throw new Error(failMessage(data, res.status, '成交失敗'));
  return asTrades(data, date);
}
