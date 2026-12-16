export interface BookLevel {
  price: number;
  vol: number;
}

export type Market = 'tse' | 'otc';

export interface Quote {
  key: string;
  code: string;
  name: string;
  market: Market | null;
  price: number | null;
  synthetic: boolean;
  prev: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  time: string;
  bids: BookLevel[];
  asks: BookLevel[];
}

export interface StockStatus {
  name?: string;
  price?: number;
  vwap?: number | null;
  open?: number;
  high?: number;
  low?: number;
  prev_close?: number;
  volume?: number;
  bid5_total?: number;
  ask5_total?: number;
  advice?: string;
  action?: string;
}

export interface Macro {
  SOX?: number;
  TSM_ADR?: number;
  NQ?: number;
  NQ_chg_pct?: number;
  TWD?: number;
  TAIEX?: number;
  TAIEX_chg_pct?: number;
  OTC?: number;
  OTC_chg_pct?: number;
}

export interface Position {
  code: string;
  side: string;
  entry: number;
  qty_lots?: number;
  stop?: number;
  target?: number;
  levels?: number[];
  note?: string;
}

export interface ClosedTrade {
  code: string;
  side: string;
  entry: number;
  exit: number;
  pnl_per_share: number;
  qty_lots?: number;
}

export interface AlertItem {
  ts: string;
  code?: string;
  name?: string;
  text: string;
}

export interface TradeFill {
  id: string;
  code: string;
  side: 'long' | 'short';
  action: 'open' | 'close';
  price: number;
  lots: number;
  time: string;
  src: 'web' | 'bot';
}

export type Tick = [string, number] | [string, number, number];

export interface StatusPayload {
  ts?: string;
  server_ts?: string;
  macro?: Macro;
  stocks?: Record<string, StockStatus>;
  positions?: Position[];
  closed_trades?: ClosedTrade[];
  alerts?: AlertItem[];
  ticks?: Record<string, Tick[]>;
}

export interface LevelSpec {
  price: number;
  title: string;
  color: string;
  style: 'solid' | 'dashed' | 'dotted';
}

export type Dir = 'up' | 'down' | 'flat' | 'none';

export interface MisItem {
  c?: string;
  n?: string;
  ex?: string;
  ch?: string;
  z?: string;
  y?: string;
  o?: string;
  h?: string;
  l?: string;
  v?: string;
  t?: string;
  a?: string;
  f?: string;
  b?: string;
  g?: string;
}
