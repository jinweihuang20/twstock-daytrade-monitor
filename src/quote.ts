import { num, posNum } from './format';
import type { BookLevel, Market, MisItem, Quote } from './types';

export const DEFAULT_CODES = ['3037', '2327'] as const;
export const QUOTE_CHUNK = 20;
export const INDEX_SYMBOLS = ['tse_t00.tw', 'otc_o00.tw'] as const;

const CODE_RE = /^[A-Z0-9]{4,6}$/;

export function normalizeCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (!CODE_RE.test(code)) return null;
  return code;
}

export function symbolOf(code: string, market: Market): string {
  return `${market}_${code.toLowerCase()}.tw`;
}

export function chunkSymbols(symbols: string[], size = QUOTE_CHUNK): string[][] {
  const unique: string[] = [];
  for (const raw of symbols) {
    const symbol = raw.trim().toLowerCase();
    if (symbol && !unique.includes(symbol)) unique.push(symbol);
  }
  const out: string[][] = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}

export interface MarketEntry {
  market: Market;
  name: string;
}

/** Symbols to request: known market once, unknown codes on both boards, plus the two indices. */
export function symbolsFor(codes: string[], markets: Record<string, MarketEntry | undefined>): string[] {
  const symbols: string[] = [...INDEX_SYMBOLS];
  for (const raw of codes) {
    const code = normalizeCode(raw);
    if (!code) continue;
    const known = markets[code]?.market;
    if (known === 'tse' || known === 'otc') symbols.push(symbolOf(code, known));
    else symbols.push(symbolOf(code, 'tse'), symbolOf(code, 'otc'));
  }
  return symbols;
}

export function probeSymbols(code: string): string[] {
  return [symbolOf(code, 'tse'), symbolOf(code, 'otc')];
}

export function parseLevels(prices: string | undefined, vols: string | undefined): BookLevel[] {
  const ps = (prices || '').split('_');
  const vs = (vols || '').split('_');
  const out: BookLevel[] = [];
  for (let i = 0; i < ps.length && out.length < 5; i++) {
    const price = posNum(ps[i]);
    if (price == null) continue;
    const volRaw = num(vs[i]);
    const vol = volRaw == null || volRaw < 0 ? 0 : volRaw;
    out.push({ price, vol });
  }
  return out;
}

/** Last trade, or the mid of the best bid and ask when TWSE sends "-". */
export function resolveLast(item: MisItem): { price: number | null; synthetic: boolean } {
  const z = posNum(item.z);
  if (z != null) return { price: z, synthetic: false };
  const bids = parseLevels(item.b, item.g);
  const asks = parseLevels(item.a, item.f);
  const bid = bids[0]?.price;
  const ask = asks[0]?.price;
  if (bid != null && ask != null) return { price: (bid + ask) / 2, synthetic: true };
  if (bid != null) return { price: bid, synthetic: true };
  if (ask != null) return { price: ask, synthetic: true };
  return { price: null, synthetic: false };
}

export function quoteKey(item: MisItem): string {
  const ch = String(item.ch || '').toLowerCase();
  const code = String(item.c || '').trim();
  if (ch === 't00.tw' || code.toLowerCase() === 't00') return 'TAIEX';
  if (ch === 'o00.tw' || code.toLowerCase() === 'o00') return 'OTC';
  return code.toUpperCase();
}

function readMarket(item: MisItem): Market | null {
  const ex = String(item.ex || '').toLowerCase();
  if (ex === 'tse' || ex === 'otc') return ex;
  const ch = String(item.ch || '').toLowerCase();
  if (ch.startsWith('tse_')) return 'tse';
  if (ch.startsWith('otc_')) return 'otc';
  return null;
}

export function parseMisItem(item: MisItem): Quote | null {
  const key = quoteKey(item);
  if (!key) return null;
  const last = resolveLast(item);
  const code = key === 'TAIEX' || key === 'OTC' ? String(item.c || key).trim() : key;
  return {
    key,
    code,
    name: String(item.n || '').trim(),
    market: readMarket(item),
    price: last.price,
    synthetic: last.synthetic,
    prev: posNum(item.y),
    open: posNum(item.o),
    high: posNum(item.h),
    low: posNum(item.l),
    volume: num(item.v),
    time: String(item.t || '').trim(),
    bids: parseLevels(item.b, item.g),
    asks: parseLevels(item.a, item.f),
  };
}

export function parseMis(data: unknown): Quote[] {
  if (!data || typeof data !== 'object') return [];
  const arr = (data as { msgArray?: unknown }).msgArray;
  if (!Array.isArray(arr)) return [];
  const out: Quote[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const q = parseMisItem(raw as MisItem);
    if (q) out.push(q);
  }
  return out;
}

export function quoteUsable(quote: Quote): boolean {
  if (quote.key === 'TAIEX' || quote.key === 'OTC') return quote.price != null;
  if (quote.name.trim()) return true;
  if (quote.price != null) return true;
  if ((quote.volume ?? 0) > 0) return true;
  if (quote.bids.length > 0 || quote.asks.length > 0) return true;
  return false;
}

export function quoteScore(quote: Quote): number {
  if (!quoteUsable(quote)) return 0;
  let score = 1;
  if (quote.name.trim()) score += 4;
  if (quote.price != null && !quote.synthetic) score += 8;
  else if (quote.price != null) score += 3;
  if ((quote.volume ?? 0) > 0) score += 1;
  if (quote.bids.length > 0 || quote.asks.length > 0) score += 1;
  return score;
}

/** Keep one quote per key. A real print beats an empty stub from the other board. */
export function selectQuotes(quotes: readonly Quote[]): Quote[] {
  const best = new Map<string, Quote>();
  for (const quote of quotes) {
    const prev = best.get(quote.key);
    if (!prev || quoteScore(quote) > quoteScore(prev)) best.set(quote.key, quote);
  }
  return [...best.values()];
}

export function stampMarket(quotes: readonly Quote[], market: Market): Quote[] {
  return quotes.map((quote) => {
    if (quote.market || quote.key === 'TAIEX' || quote.key === 'OTC') return quote;
    return { ...quote, market };
  });
}

export function rememberMarkets(
  codes: readonly string[],
  quotes: readonly Quote[],
  prev: Record<string, MarketEntry>,
): Record<string, MarketEntry> {
  const grouped = new Map<string, Quote[]>();
  for (const quote of quotes) {
    if (quote.key === 'TAIEX' || quote.key === 'OTC') continue;
    const code = quote.code.toUpperCase();
    const list = grouped.get(code) ?? [];
    list.push(quote);
    grouped.set(code, list);
  }
  const next = { ...prev };
  for (const raw of codes) {
    const code = normalizeCode(raw);
    if (!code) continue;
    const usable = (grouped.get(code) ?? []).filter(quoteUsable);
    if (!usable.length) continue;
    usable.sort((a, b) => quoteScore(b) - quoteScore(a));
    const best = usable[0];
    if (!best.market) continue;
    next[code] = { market: best.market, name: best.name || next[code]?.name || '' };
  }
  return next;
}
