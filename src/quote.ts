import { num, posNum } from './format';
import type { BookLevel, MisItem, Quote } from './types';

export const QUOTE_EX_CH = 'tse_3037.tw|tse_2327.tw|tse_t00.tw|otc_o00.tw';
export const DEFAULT_CODES = ['3037', '2327'] as const;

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
  return code;
}

export function parseMisItem(item: MisItem): Quote | null {
  const key = quoteKey(item);
  if (!key) return null;
  const last = resolveLast(item);
  const code = String(item.c || key).trim();
  return {
    key,
    code,
    name: String(item.n || '').trim(),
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
