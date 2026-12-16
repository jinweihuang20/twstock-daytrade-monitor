import { LOT_SHARES, normalizeSide } from './format';
import { roundToTick } from './ticks';
import type { Position, StatusPayload, TradeFill } from './types';

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

export interface OpenPosition {
  code: string;
  side: 'long' | 'short';
  entry: number;
  lots: number;
}

export interface ClosedMatch {
  code: string;
  side: 'long' | 'short';
  entry: number;
  exit: number;
  lots: number;
  pnlShare: number;
  pnlNT: number;
  time: string;
}

export interface CodeBook {
  code: string;
  positions: OpenPosition[];
  closed: ClosedMatch[];
  fills: TradeFill[];
  realizedNT: number;
  unmatchedLots: number;
}

export interface DayBook {
  positions: OpenPosition[];
  closed: ClosedMatch[];
  byCode: Map<string, CodeBook>;
  realizedNT: number;
}

export function tradeDateKey(ymd: { y: number; m: number; d: number }): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ymd.y}${pad(ymd.m)}${pad(ymd.d)}`;
}

export function timeSeconds(time: string): number {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
}

export function sortTrades(trades: readonly TradeFill[]): TradeFill[] {
  return [...trades].sort((a, b) => timeSeconds(a.time) - timeSeconds(b.time) || a.id.localeCompare(b.id));
}

export function normalizeTradeTime(raw: string): string | null {
  const text = raw.trim();
  if (!TIME_RE.test(text)) return null;
  const [hh, mm, ss] = text.split(':');
  return `${hh}:${mm}:${(ss ?? '00').padStart(2, '0')}`;
}

export interface TradeCheck {
  code: string;
  side: string;
  action: string;
  price: number;
  lots: number;
  time: string;
}

export function validateTradeInput(
  input: TradeCheck,
):
  | { ok: true; side: 'long' | 'short'; action: 'open' | 'close'; price: number; lots: number; time: string }
  | { ok: false; message: string } {
  if (input.side !== 'long' && input.side !== 'short') return { ok: false, message: '方向不正確' };
  if (input.action !== 'open' && input.action !== 'close') return { ok: false, message: '動作不正確' };
  if (!Number.isFinite(input.price) || input.price <= 0) return { ok: false, message: '請輸入大於 0 的價格' };
  if (!Number.isInteger(input.lots) || input.lots < 1 || input.lots > 99) {
    return { ok: false, message: '張數須為 1 到 99 的整數' };
  }
  const time = normalizeTradeTime(input.time);
  if (!time) return { ok: false, message: '時間請用 HH:MM:SS' };
  return { ok: true, side: input.side, action: input.action, price: roundToTick(input.price), lots: input.lots, time };
}

export function applyTradeEdit(trades: readonly TradeFill[], next: TradeFill): TradeFill[] {
  const idx = trades.findIndex((row) => row.id === next.id);
  if (idx < 0) return sortTrades([...trades, next]);
  const copy = trades.slice();
  copy[idx] = next;
  return sortTrades(copy);
}

export function removeTrade(trades: readonly TradeFill[], id: string): TradeFill[] {
  return trades.filter((row) => row.id !== id);
}

/**
 * Union by id. Remote rows stay unless deleted. Dirty local ids overwrite the same id
 * and are appended when the server has not seen them yet, so a bot fill is not dropped.
 */
export function mergeTrades(
  remote: readonly TradeFill[],
  local: readonly TradeFill[],
  dirtyIds: readonly string[],
  deletedIds: readonly string[],
): TradeFill[] {
  const deleted = new Set(deletedIds);
  const dirty = new Set(dirtyIds);
  const localById = new Map(local.map((row) => [row.id, row]));
  const map = new Map<string, TradeFill>();
  for (const row of remote) {
    if (!deleted.has(row.id)) map.set(row.id, row);
  }
  for (const id of dirty) {
    if (deleted.has(id)) continue;
    const row = localById.get(id);
    if (row) map.set(id, row);
  }
  return sortTrades([...map.values()]);
}

interface QueueItem {
  price: number;
  lots: number;
}

/** FIFO match of opens and closes, per stock and side. One lot is 1000 shares. Fees are not deducted. */
export function deriveDay(trades: readonly TradeFill[]): DayBook {
  const queues = new Map<string, { long: QueueItem[]; short: QueueItem[] }>();
  const closedMap = new Map<string, ClosedMatch[]>();
  const fillsMap = new Map<string, TradeFill[]>();
  const unmatched = new Map<string, number>();

  const bucket = (code: string) => {
    let found = queues.get(code);
    if (!found) {
      found = { long: [], short: [] };
      queues.set(code, found);
    }
    return found;
  };

  for (const trade of sortTrades(trades)) {
    const fills = fillsMap.get(trade.code) ?? [];
    fills.push(trade);
    fillsMap.set(trade.code, fills);
    const queue = bucket(trade.code)[trade.side];
    if (trade.action === 'open') {
      queue.push({ price: trade.price, lots: trade.lots });
      continue;
    }
    let left = trade.lots;
    while (left > 0 && queue.length) {
      const head = queue[0];
      const take = Math.min(left, head.lots);
      const pnlShare = trade.side === 'long' ? trade.price - head.price : head.price - trade.price;
      const rows = closedMap.get(trade.code) ?? [];
      rows.push({
        code: trade.code,
        side: trade.side,
        entry: head.price,
        exit: trade.price,
        lots: take,
        pnlShare,
        pnlNT: pnlShare * take * LOT_SHARES,
        time: trade.time,
      });
      closedMap.set(trade.code, rows);
      head.lots -= take;
      left -= take;
      if (head.lots <= 0) queue.shift();
    }
    if (left > 0) unmatched.set(trade.code, (unmatched.get(trade.code) ?? 0) + left);
  }

  const byCode = new Map<string, CodeBook>();
  const positions: OpenPosition[] = [];
  const closed: ClosedMatch[] = [];
  let realizedNT = 0;
  const codes = new Set<string>([...queues.keys(), ...closedMap.keys(), ...fillsMap.keys()]);
  for (const code of codes) {
    const queue = queues.get(code) ?? { long: [] as QueueItem[], short: [] as QueueItem[] };
    const codePositions: OpenPosition[] = [];
    for (const side of ['long', 'short'] as const) {
      const lots = queue[side].reduce((sum, item) => sum + item.lots, 0);
      if (lots <= 0) continue;
      const entry = queue[side].reduce((sum, item) => sum + item.price * item.lots, 0) / lots;
      const pos: OpenPosition = { code, side, entry, lots };
      codePositions.push(pos);
      positions.push(pos);
    }
    const codeClosed = closedMap.get(code) ?? [];
    const realized = codeClosed.reduce((sum, row) => sum + row.pnlNT, 0);
    realizedNT += realized;
    closed.push(...codeClosed);
    byCode.set(code, {
      code,
      positions: codePositions,
      closed: codeClosed,
      fills: fillsMap.get(code) ?? [],
      realizedNT: realized,
      unmatchedLots: unmatched.get(code) ?? 0,
    });
  }
  return { positions, closed, byCode, realizedNT };
}

export function closableLots(
  trades: readonly TradeFill[],
  code: string,
  side: 'long' | 'short',
  ignoreId?: string,
): number {
  const source = ignoreId ? trades.filter((row) => row.id !== ignoreId) : trades;
  const pos = deriveDay(source).byCode.get(code)?.positions.find((row) => row.side === side);
  return pos?.lots ?? 0;
}

/** Positions and closed trades from the trade log. Stops and notes stay from the status payload when the side matches. */
export function overlayTradeStatus(status: StatusPayload | null, trades: readonly TradeFill[]): StatusPayload {
  const book = deriveDay(trades);
  const positions: Position[] = book.positions.map((pos) => {
    const prev = status?.positions?.find((row) => row.code === pos.code && normalizeSide(row.side) === pos.side);
    return {
      code: pos.code,
      side: pos.side,
      entry: pos.entry,
      qty_lots: pos.lots,
      stop: prev?.stop,
      target: prev?.target,
      levels: prev?.levels,
      note: prev?.note,
    };
  });
  const closed_trades = book.closed.map((row) => ({
    code: row.code,
    side: row.side,
    entry: row.entry,
    exit: row.exit,
    pnl_per_share: row.pnlShare,
    qty_lots: row.lots,
  }));
  return { ...(status ?? {}), positions, closed_trades };
}
