import {
  actionMeta,
  dirOf,
  formatPct,
  formatPrice,
  isNearStop,
  LOT_SHARES,
  normalizeSide,
  sideLabel,
} from './format';
import { taipeiClockToUnix } from './market';
import { normalizeCode } from './quote';
import type {
  AlertItem,
  ClosedTrade,
  Dir,
  LevelSpec,
  Position,
  Quote,
  StatusPayload,
  StockStatus,
} from './types';

const NAMES: Record<string, string> = { '3037': '欣興', '2327': '國巨' };
const SKIP = new Set(['TAIEX', 'OTC', 'T00', 'O00']);

export interface CardModel {
  code: string;
  name: string;
  price: number | null;
  synthetic: boolean;
  prev: number | null;
  change: number | null;
  changePct: number | null;
  dir: Dir;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  vwap: number | null;
  time: string;
  bids: Quote['bids'];
  asks: Quote['asks'];
  bidTotal: number | null;
  askTotal: number | null;
  advice: string | null;
  action: string | null;
  tracked: boolean;
  inWatch: boolean;
  canUp: boolean;
  canDown: boolean;
}

export interface CardSlot {
  code: string;
  tracked: boolean;
  inWatch: boolean;
  canUp: boolean;
  canDown: boolean;
}

export interface PositionView {
  id: string;
  code: string;
  name: string;
  side: 'long' | 'short';
  sideLabel: string;
  entry: number;
  qty: number | null;
  price: number | null;
  stop: number | null;
  target: number | null;
  pnlShare: number | null;
  pnlLot: number | null;
  pnlPos: number | null;
  stopDist: number | null;
  targetDist: number | null;
  near: boolean;
  past: boolean;
  warn: string | null;
  levels: number[];
  nearest: number | null;
  note: string;
}

export interface TradeView {
  code: string;
  sideLabel: string;
  tone: 'long' | 'short';
  entry: number;
  exit: number;
  pnlShare: number;
  pnlNT: number;
}

export interface TradeSummary {
  rows: TradeView[];
  totalShare: number;
  totalNT: number;
  assumedLots: boolean;
}

export interface MacroTile {
  id: string;
  label: string;
  sub: string;
  value: string;
  change: string | null;
  dir: Dir;
}

function sumVol(levels: Quote['bids']): number {
  return levels.reduce((s, lv) => s + (Number.isFinite(lv.vol) ? lv.vol : 0), 0);
}

function firstNum(...vals: Array<number | null | undefined>): number | null {
  for (const v of vals) {
    if (v != null && Number.isFinite(v)) return v;
  }
  return null;
}

function cleanCode(raw: string): string | null {
  const code = normalizeCode(raw) ?? raw.trim().toUpperCase();
  if (!code || SKIP.has(code)) return null;
  return code;
}

/** Watchlist order first. Status stocks and positions missing from the list stay visible. */
export function listCards(watchlist: readonly string[], status: StatusPayload | null): CardSlot[] {
  const out: CardSlot[] = [];
  const seen = new Set<string>();
  const watched: string[] = [];
  for (const raw of watchlist) {
    const code = cleanCode(raw);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    watched.push(code);
  }
  watched.forEach((code, index) => {
    out.push({
      code,
      tracked: false,
      inWatch: true,
      canUp: index > 0,
      canDown: index < watched.length - 1,
    });
  });
  if (!status) return out;
  const extras: string[] = [];
  const addExtra = (raw: string) => {
    const code = cleanCode(raw);
    if (!code || seen.has(code)) return;
    seen.add(code);
    extras.push(code);
  };
  for (const raw of Object.keys(status.stocks ?? {})) addExtra(raw);
  for (const pos of status.positions ?? []) addExtra(String(pos.code || ''));
  for (const code of extras) {
    out.push({ code, tracked: true, inWatch: false, canUp: false, canDown: false });
  }
  return out;
}

export function codesForQuotes(watchlist: readonly string[], status: StatusPayload | null): string[] {
  return listCards(watchlist, status).map((slot) => slot.code);
}

export function buildCard(
  code: string,
  quote: Quote | undefined,
  stock: StockStatus | undefined,
  showPrivate: boolean,
  slot: Pick<CardSlot, 'tracked' | 'inWatch' | 'canUp' | 'canDown'>,
  names: Record<string, string> = {},
): CardModel {
  const usedQuote = quote?.price != null;
  const price = firstNum(quote?.price, stock?.price);
  const prev = firstNum(quote?.prev, stock?.prev_close);
  const change = price != null && prev != null ? price - prev : null;
  const changePct = change != null && prev ? (change / prev) * 100 : null;
  const bidVol = quote ? sumVol(quote.bids) : 0;
  const askVol = quote ? sumVol(quote.asks) : 0;
  return {
    code,
    name: quote?.name || stock?.name || names[code] || NAMES[code] || code,
    price,
    synthetic: usedQuote ? Boolean(quote?.synthetic) : false,
    prev,
    change,
    changePct,
    dir: dirOf(change),
    open: firstNum(quote?.open, stock?.open),
    high: firstNum(quote?.high, stock?.high),
    low: firstNum(quote?.low, stock?.low),
    volume: firstNum(quote?.volume, stock?.volume),
    vwap: stock?.vwap ?? null,
    time: quote?.time || '',
    bids: quote?.bids ?? [],
    asks: quote?.asks ?? [],
    bidTotal: bidVol > 0 ? bidVol : (stock?.bid5_total ?? null),
    askTotal: askVol > 0 ? askVol : (stock?.ask5_total ?? null),
    advice: showPrivate ? stock?.advice?.trim() || null : null,
    action: showPrivate ? stock?.action || null : null,
    tracked: slot.tracked,
    inWatch: slot.inWatch,
    canUp: slot.canUp,
    canDown: slot.canDown,
  };
}

export function buildCards(
  quotes: Map<string, Quote>,
  status: StatusPayload | null,
  showPrivate: boolean,
  watchlist: readonly string[],
  names: Record<string, string> = {},
): CardModel[] {
  const source = showPrivate ? status : null;
  return listCards(watchlist, source).map((slot) =>
    buildCard(slot.code, quotes.get(slot.code), source?.stocks?.[slot.code], showPrivate, slot, names),
  );
}

export function priceOf(cards: CardModel[], code: string): number | null {
  return cards.find((c) => c.code === code)?.price ?? null;
}

export function nameOf(cards: CardModel[], code: string, status: StatusPayload | null): string {
  return cards.find((c) => c.code === code)?.name || status?.stocks?.[code]?.name || NAMES[code] || code;
}

function nearestLevel(levels: number[], price: number | null): number | null {
  if (price == null || !levels.length) return null;
  return levels.reduce((best, level) => (Math.abs(level - price) < Math.abs(best - price) ? level : best));
}

export function buildPositions(
  status: StatusPayload | null,
  cards: CardModel[],
): PositionView[] {
  const out: PositionView[] = [];
  for (const pos of status?.positions ?? []) {
    const side = normalizeSide(pos.side);
    if (!side || !Number.isFinite(pos.entry)) continue;
    const price = priceOf(cards, pos.code);
    const pnlShare = price == null ? null : side === 'short' ? pos.entry - price : price - pos.entry;
    const qty = pos.qty_lots == null || !Number.isFinite(pos.qty_lots) ? null : pos.qty_lots;
    const stop = pos.stop == null || !Number.isFinite(pos.stop) ? null : pos.stop;
    const target = pos.target == null || !Number.isFinite(pos.target) ? null : pos.target;
    const stopDist = price == null || stop == null ? null : side === 'short' ? stop - price : price - stop;
    const targetDist =
      price == null || target == null ? null : side === 'short' ? price - target : target - price;
    const near = isNearStop(price, stop);
    const past = stopDist != null && stopDist < 0;
    const levels = (pos.levels ?? []).filter((n) => Number.isFinite(n));
    let warn: string | null = null;
    if (past) warn = side === 'short' ? '價格已升破停損' : '價格已跌破停損';
    else if (near) warn = '接近停損';
    out.push({
      id: `${pos.code}|${side}|${pos.entry}`,
      code: pos.code,
      name: nameOf(cards, pos.code, status),
      side,
      sideLabel: sideLabel(side),
      entry: pos.entry,
      qty,
      price,
      stop,
      target,
      pnlShare,
      pnlLot: pnlShare == null ? null : pnlShare * LOT_SHARES,
      pnlPos: pnlShare == null || qty == null ? null : pnlShare * qty * LOT_SHARES,
      stopDist,
      targetDist,
      near,
      past,
      warn,
      levels,
      nearest: nearestLevel(levels, price),
      note: pos.note?.trim() || '',
    });
  }
  return out;
}

export function buildTrades(trades: ClosedTrade[] | undefined): TradeSummary {
  const rows: TradeView[] = [];
  let assumedLots = false;
  let totalShare = 0;
  let totalNT = 0;
  for (const trade of trades ?? []) {
    const side = normalizeSide(trade.side);
    if (!side || !Number.isFinite(trade.pnl_per_share)) continue;
    const qty = trade.qty_lots == null || !Number.isFinite(trade.qty_lots) ? null : trade.qty_lots;
    if (qty == null) assumedLots = true;
    const lots = qty ?? 1;
    totalShare += trade.pnl_per_share;
    totalNT += trade.pnl_per_share * lots * LOT_SHARES;
    rows.push({
      code: trade.code,
      sideLabel: sideLabel(side),
      tone: side,
      entry: trade.entry,
      exit: trade.exit,
      pnlShare: trade.pnl_per_share,
      pnlNT: trade.pnl_per_share * lots * LOT_SHARES,
    });
  }
  return { rows, totalShare, totalNT, assumedLots };
}

export function levelLines(vwap: number | null, pos: Position | undefined, showPrivate: boolean): LevelSpec[] {
  const lines: LevelSpec[] = [];
  if (showPrivate && pos && Number.isFinite(pos.entry)) {
    lines.push({ price: pos.entry, title: '進場', color: '#d2b4ff', style: 'solid' });
  }
  if (showPrivate && pos?.stop != null && Number.isFinite(pos.stop)) {
    lines.push({ price: pos.stop, title: '停損', color: '#ffb020', style: 'dashed' });
  }
  if (showPrivate && pos?.target != null && Number.isFinite(pos.target)) {
    lines.push({ price: pos.target, title: '目標', color: '#79b8ff', style: 'dashed' });
  }
  if (vwap != null && Number.isFinite(vwap)) {
    lines.push({ price: vwap, title: 'VWAP', color: '#d5deea', style: 'dotted' });
  }
  return lines;
}

export function positionFor(status: StatusPayload | null, code: string): Position | undefined {
  return status?.positions?.find((p) => p.code === code && normalizeSide(p.side));
}

function indexTile(
  id: string,
  label: string,
  sub: string,
  quote: Quote | undefined,
  fallbackPrice?: number,
  fallbackPct?: number,
): MacroTile {
  const price = quote?.price ?? (fallbackPrice != null && Number.isFinite(fallbackPrice) ? fallbackPrice : null);
  let pct: number | null = null;
  if (quote?.price != null && quote.prev) pct = ((quote.price - quote.prev) / quote.prev) * 100;
  else if (fallbackPct != null && Number.isFinite(fallbackPct)) pct = fallbackPct;
  return {
    id,
    label,
    sub,
    value: formatPrice(price),
    change: pct == null ? null : formatPct(pct),
    dir: dirOf(pct),
  };
}

function pctTile(id: string, label: string, sub: string, value: number | undefined): MacroTile {
  if (value == null || !Number.isFinite(value)) {
    return { id, label, sub, value: '—', change: null, dir: 'none' };
  }
  return { id, label, sub, value: formatPct(value), change: null, dir: dirOf(value) };
}

export function buildMacro(
  quotes: Map<string, Quote>,
  status: StatusPayload | null,
  showPrivate: boolean,
): MacroTile[] {
  const macro = showPrivate ? status?.macro : undefined;
  const tiles: MacroTile[] = [
    indexTile('taiex', '加權', 'TAIEX', quotes.get('TAIEX'), macro?.TAIEX, macro?.TAIEX_chg_pct),
    indexTile('otc', '櫃買', 'OTC', quotes.get('OTC'), macro?.OTC, macro?.OTC_chg_pct),
  ];
  if (!showPrivate) return tiles;
  const nqPct = macro?.NQ_chg_pct;
  tiles.push({
    id: 'nq',
    label: '那斯達克',
    sub: 'NQ',
    value: macro?.NQ == null ? '—' : formatPrice(macro.NQ),
    change: nqPct == null ? null : formatPct(nqPct),
    dir: dirOf(nqPct),
  });
  tiles.push({
    id: 'twd',
    label: '美元',
    sub: 'TWD',
    value: macro?.TWD == null ? '—' : formatPrice(macro.TWD),
    change: null,
    dir: 'none',
  });
  tiles.push(pctTile('sox', '費半', 'SOX', macro?.SOX));
  tiles.push(pctTile('adr', '台積 ADR', 'TSM', macro?.TSM_ADR));
  return tiles;
}

export function alertEpoch(alert: AlertItem, ymd: { y: number; m: number; d: number }): number {
  if (alert.ts.includes('T')) {
    const parsed = Date.parse(alert.ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  const unix = taipeiClockToUnix(ymd.y, ymd.m, ymd.d, alert.ts);
  return unix == null ? 0 : unix * 1000;
}

export function sortAlerts(alerts: AlertItem[] | undefined, ymd: { y: number; m: number; d: number }): AlertItem[] {
  return [...(alerts ?? [])].sort((a, b) => alertEpoch(b, ymd) - alertEpoch(a, ymd));
}

export function alertId(alert: AlertItem): string {
  return `${alert.ts}|${alert.code ?? ''}|${alert.text}`;
}

const ALERT_PREFIX = /^([0-9A-Z]{4,6})(?:\s+(\S+))?\s*[｜|]\s*/;

/** Chip label. Prefer the payload name, then a quote or watchlist name. */
export function alertChip(alert: AlertItem, fallbackName = ''): string {
  const code = (alert.code || '').trim();
  const name = (alert.name || fallbackName || '').trim();
  if (code && name) return `${code} ${name}`;
  return code || name;
}

/**
 * Body text for an alert. When the engine already prefixed "<code> <name>｜",
 * drop that prefix so the chip is the only place the code is printed.
 */
export function alertBody(text: string, code?: string): string {
  const raw = text ?? '';
  if (!code || !raw.startsWith(code)) return raw;
  const match = ALERT_PREFIX.exec(raw);
  if (match && match[1] === code) {
    const rest = raw.slice(match[0].length).trim();
    return rest || raw;
  }
  return raw;
}

export function statusEpoch(status: StatusPayload | null): number | null {
  if (!status) return null;
  for (const raw of [status.ts, status.server_ts]) {
    if (!raw) continue;
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

export function actionOf(card: CardModel) {
  return actionMeta(card.action);
}

export function rangePct(value: number, low: number, high: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(low) || !Number.isFinite(high) || high === low) return 50;
  return Math.min(100, Math.max(0, ((value - low) / (high - low)) * 100));
}
