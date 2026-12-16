import { formatTaipeiClock, formatTaipeiIso, getSession, sessionDay, taipeiAt, taipeiParts } from './market';
import type { TrailPoint } from './series';
import type { BookLevel, Quote, StatusPayload, Tick, TradeFill } from './types';

export const MOCK_UNIVERSE = ['3037', '2327', '2330', '00878', '6488'] as const;

export interface MockBundle {
  quotes: Map<string, Quote>;
  status: StatusPayload;
  frozen: boolean;
  trail: Map<string, TrailPoint[]>;
  trades: TradeFill[];
}

type Frame = [number, number];

const STEP = 0.5;

function secOf(hms: string): number {
  const [h, m, s] = hms.split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

function hmsOf(sec: number): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

function roundStep(n: number, step = STEP): number {
  const rounded = Math.round(n / step) * step;
  const digits = step >= 0.1 ? 2 : 4;
  return Number(rounded.toFixed(digits));
}

function valueAt(frames: Frame[], sec: number): number {
  if (sec <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [bSec, bPrice] = frames[i];
    const [aSec, aPrice] = frames[i - 1];
    if (sec <= bSec) {
      const t = (sec - aSec) / (bSec - aSec || 1);
      return aPrice + (bPrice - aPrice) * t;
    }
  }
  return frames[frames.length - 1][1];
}

function samplePath(
  frames: Frame[],
  endSec: number,
  volumeEnd: number,
  amp: number,
  clamp: [number, number],
  step = STEP,
): Tick[] {
  const start = frames[0][0];
  const end = Math.max(start, endSec);
  const out = new Map<number, { price: number; vol: number }>();
  const span = Math.max(60, end - start);
    const fit = (price: number) => Math.min(clamp[1], Math.max(clamp[0], roundStep(price, step)));
  for (let sec = start; sec <= end; sec += 60) {
    const onFrame = frames.some((f) => Math.abs(f[0] - sec) < 2);
    const wobble = onFrame ? 0 : Math.sin(sec / 140) * amp;
    const price = fit(valueAt(frames, sec) + wobble);
    const progress = (sec - start) / span;
    const vol = Math.round(volumeEnd * Math.pow(Math.min(1, progress), 0.9));
    out.set(sec, { price, vol });
  }
  for (const [frameSec, framePrice] of frames) {
    if (frameSec > end) continue;
    const progress = (frameSec - start) / span;
    const vol = Math.round(volumeEnd * Math.pow(Math.min(1, Math.max(0, progress)), 0.9));
    out.set(frameSec, { price: framePrice, vol });
  }
  out.set(end, { price: fit(valueAt(frames, end)), vol: volumeEnd });
  return [...out.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([sec, row]): Tick => [hmsOf(sec), row.price, row.vol]);
}

function book(
  price: number,
  bidShape: number[],
  askShape: number[],
  step = STEP,
): { bids: BookLevel[]; asks: BookLevel[] } {
  const bestBid = roundStep(price - step, step);
  const bestAsk = roundStep(price + step, step);
  const bids = bidShape.map((vol, i) => ({ price: roundStep(bestBid - i * step, step), vol }));
  const asks = askShape.map((vol, i) => ({ price: roundStep(bestAsk + i * step, step), vol }));
  return { bids, asks };
}

function ticksToTrail(ticks: Tick[]): TrailPoint[] {
  return ticks.map((tick) => ({ time: String(tick[0]), price: Number(tick[1]) }));
}

function asOf(now: Date): { date: Date; frozen: boolean } {
  if (getSession(now).marketOpen) return { date: now, frozen: false };
  const day = sessionDay(now);
  return { date: taipeiAt(day.y, day.m, day.d, 12, 30, 0), frozen: true };
}

const FRAMES_3037: Frame[] = [
  [secOf('09:00:00'), 599],
  [secOf('09:06:00'), 603],
  [secOf('09:12:00'), 605],
  [secOf('09:28:00'), 588],
  [secOf('09:46:00'), 574],
  [secOf('09:58:01'), 561.5],
  [secOf('10:01:56'), 554.5],
  [secOf('10:24:00'), 548],
  [secOf('10:47:00'), 545],
  [secOf('11:16:00'), 558],
  [secOf('11:42:00'), 564],
  [secOf('12:08:00'), 558],
  [secOf('12:22:00'), 555.5],
  [secOf('13:30:00'), 555.5],
];

const FRAMES_2327: Frame[] = [
  [secOf('09:00:00'), 330],
  [secOf('09:18:00'), 336],
  [secOf('09:44:00'), 328],
  [secOf('10:12:00'), 322],
  [secOf('10:48:00'), 320],
  [secOf('11:20:00'), 327],
  [secOf('12:05:00'), 324],
  [secOf('12:22:00'), 323.5],
  [secOf('13:30:00'), 323.5],
];

const FRAMES_2330: Frame[] = [
  [secOf('09:00:00'), 1072],
  [secOf('09:22:00'), 1088],
  [secOf('10:05:00'), 1060],
  [secOf('11:10:00'), 1074],
  [secOf('12:22:00'), 1064],
  [secOf('13:30:00'), 1064],
];

const FRAMES_6488: Frame[] = [
  [secOf('09:00:00'), 498],
  [secOf('09:40:00'), 502],
  [secOf('10:30:00'), 488],
  [secOf('11:40:00'), 480],
  [secOf('12:22:00'), 486],
  [secOf('13:30:00'), 486],
];

const FRAMES_00878: Frame[] = [
  [secOf('09:00:00'), 22.02],
  [secOf('09:30:00'), 22.1],
  [secOf('10:40:00'), 21.9],
  [secOf('12:00:00'), 21.78],
  [secOf('12:22:00'), 21.86],
  [secOf('13:30:00'), 21.86],
];

export function buildMock(now = new Date(), opts?: { nearStop?: boolean }): MockBundle {
  const anchor = asOf(now);
  const parts = taipeiParts(anchor.date);
  const endSec = parts.hour * 3600 + parts.minute * 60 + parts.second;
  let price3037 = 555.5;
  if (opts?.nearStop) price3037 = 560;
  const cap = Math.min(endSec, secOf('13:30:00'));
  const ticks3037 = samplePath(FRAMES_3037, cap, 22653, 0.8, [545, 605]);
  const ticks2327 = samplePath(FRAMES_2327, cap, 18420, 0.4, [320, 336]);
  const ticks2330 = samplePath(FRAMES_2330, cap, 28450, 1.2, [1055, 1088]);
  const ticks6488 = samplePath(FRAMES_6488, cap, 9320, 0.6, [478, 502]);
  const ticks878 = samplePath(FRAMES_00878, cap, 45210, 0.02, [21.74, 22.1], 0.01);
  const last3037 = ticks3037[ticks3037.length - 1];
  const last2327 = ticks2327[ticks2327.length - 1];
  const last2330 = ticks2330[ticks2330.length - 1];
  const last6488 = ticks6488[ticks6488.length - 1];
  const last878 = ticks878[ticks878.length - 1];
  if (opts?.nearStop && last3037) last3037[1] = price3037;
  else if (endSec >= secOf('12:22:00') && last3037) last3037[1] = 555.5;
  if (endSec >= secOf('12:22:00') && last2327) last2327[1] = 323.5;
  if (endSec >= secOf('12:22:00') && last2330) last2330[1] = 1064;
  if (endSec >= secOf('12:22:00') && last6488) last6488[1] = 486;
  if (endSec >= secOf('12:22:00') && last878) last878[1] = 21.86;

  const px3037 = last3037 ? last3037[1] : price3037;
  const px2327 = last2327 ? last2327[1] : 323.5;
  const px2330 = last2330 ? last2330[1] : 1064;
  const px6488 = last6488 ? last6488[1] : 486;
  const px878 = last878 ? last878[1] : 21.86;
  const time = formatTaipeiClock(anchor.date);
  const book3037 = book(px3037, [78, 62, 48, 40, 30], [88, 64, 50, 42, 33]);
  const book2327 = book(px2327, [40, 32, 24, 18, 12], [52, 36, 28, 20, 14]);
  const book2330 = book(px2330, [90, 70, 54, 40, 28], [110, 80, 60, 44, 30]);
  const book6488 = book(px6488, [36, 28, 22, 16, 12], [48, 34, 24, 18, 11]);
  const book878 = book(px878, [420, 310, 240, 180, 120], [510, 360, 250, 190, 140], 0.01);

  const q3037: Quote = {
    key: '3037',
    code: '3037',
    name: '欣興',
    market: 'tse',
    price: px3037,
    synthetic: false,
    prev: 605,
    open: 599,
    high: 605,
    low: 545,
    volume: 22653,
    time,
    ...book3037,
  };
  const q2327: Quote = {
    key: '2327',
    code: '2327',
    name: '國巨',
    market: 'tse',
    price: px2327,
    synthetic: false,
    prev: 338,
    open: 330,
    high: 336,
    low: 320,
    volume: 18420,
    time,
    ...book2327,
  };
  const q2330: Quote = {
    key: '2330',
    code: '2330',
    name: '台積電',
    market: 'tse',
    price: px2330,
    synthetic: false,
    prev: 1080,
    open: 1072,
    high: 1088,
    low: 1055,
    volume: 28450,
    time,
    ...book2330,
  };
  const q6488: Quote = {
    key: '6488',
    code: '6488',
    name: '環球晶',
    market: 'tse',
    price: px6488,
    synthetic: false,
    prev: 505,
    open: 498,
    high: 502,
    low: 478,
    volume: 9320,
    time,
    ...book6488,
  };
  const q878: Quote = {
    key: '00878',
    code: '00878',
    name: '國泰永續高股息',
    market: 'tse',
    price: px878,
    synthetic: false,
    prev: 22.08,
    open: 22.02,
    high: 22.1,
    low: 21.74,
    volume: 45210,
    time,
    ...book878,
  };
  const taiex: Quote = {
    key: 'TAIEX',
    code: 't00',
    name: '加權指數',
    market: 'tse',
    price: 36001.04,
    synthetic: false,
    prev: 37030.49,
    open: 36880,
    high: 36940,
    low: 35880,
    volume: null,
    time,
    bids: [],
    asks: [],
  };
  const otc: Quote = {
    key: 'OTC',
    code: 'o00',
    name: '櫃買指數',
    market: 'otc',
    price: 279.16,
    synthetic: false,
    prev: 283,
    open: 282.4,
    high: 283.2,
    low: 277.8,
    volume: null,
    time,
    bids: [],
    asks: [],
  };

  const statusTime = new Date(anchor.date.getTime() - 12_000);
  const status: StatusPayload = {
    ts: formatTaipeiIso(statusTime),
    server_ts: new Date(now.getTime() - 12_000).toISOString(),
    macro: {
      SOX: -3.07,
      TSM_ADR: -2.35,
      NQ: 26367.25,
      NQ_chg_pct: 0.4,
      TWD: 33.11,
      TAIEX: 36001.04,
      TAIEX_chg_pct: -2.78,
      OTC: 279.16,
    },
    stocks: {
      '3037': {
        name: '欣興',
        price: px3037,
        vwap: 572.8,
        open: 599,
        high: 605,
        low: 545,
        prev_close: 605,
        volume: 22653,
        bid5_total: 258,
        ask5_total: 277,
        advice: '空單@571續抱，停損561，破555移558看550',
        action: 'hold_short',
      },
      '2327': {
        name: '國巨',
        price: px2327,
        vwap: 326.7,
        advice: '不進場',
        action: 'no_entry',
      },
      '2330': {
        name: '台積電',
        price: px2330,
        vwap: 1070,
        advice: '開高走低，未站回 1070 不追多。',
        action: 'long',
      },
      '6488': {
        name: '環球晶',
        price: px6488,
        vwap: 491,
        advice: '弱勢續空，反彈不過 495 續抱。',
        action: 'short',
      },
    },
    positions: [
      {
        code: '3037',
        side: 'short',
        entry: 571,
        qty_lots: 1,
        stop: 561,
        target: 550,
        levels: [550, 555, 561],
        note: '跌破 555 後續抱，反彈站上 561 就停損。',
      },
    ],
    closed_trades: [{ code: '3037', side: 'short', entry: 595, exit: 582, pnl_per_share: 13 }],
    alerts: [
      {
        ts: '12:28',
        code: '2330',
        name: '台積電',
        text: '2330 台積電｜跌破 1065，觀察清單標的轉弱，不追多。',
      },
      {
        ts: '12:22',
        code: '3037',
        name: '欣興',
        text: '3037 欣興｜跌破 555，空單續抱，停損 561，破 555 移 558 看 550',
      },
      {
        ts: '11:41',
        code: '00878',
        name: '國泰永續高股息',
        text: '00878 國泰永續高股息｜跌破 21.90，觀察清單 ETF 偏弱。',
      },
      {
        ts: '10:48',
        code: '6488',
        name: '環球晶',
        text: '6488 環球晶｜反彈不過 495，空單續抱。',
      },
      {
        ts: '10:02',
        code: '3037',
        name: '欣興',
        text: '3037 欣興｜跌破 561.5 後續弱，不摸多。',
      },
      {
        ts: '09:22',
        code: '2327',
        name: '國巨',
        text: '2327 國巨｜衝高 336 後回落，不進場。',
      },
    ],
    ticks: { '3037': ticks3037, '2327': ticks2327, '2330': ticks2330, '6488': ticks6488 },
  };

  const quotes = new Map<string, Quote>([
    ['3037', q3037],
    ['2327', q2327],
    ['2330', q2330],
    ['6488', q6488],
    ['00878', q878],
    ['TAIEX', taiex],
    ['OTC', otc],
  ]);
  const trail = new Map<string, TrailPoint[]>([['00878', ticksToTrail(ticks878)]]);
  const trades: TradeFill[] = [
    {
      id: 'mock-3037-open-a',
      code: '3037',
      side: 'short',
      action: 'open',
      price: 595,
      lots: 1,
      time: '09:12:08',
      src: 'web',
    },
    {
      id: 'mock-3037-open-b',
      code: '3037',
      side: 'short',
      action: 'open',
      price: 571,
      lots: 1,
      time: '09:46:20',
      src: 'web',
    },
    {
      id: 'mock-3037-close-a',
      code: '3037',
      side: 'short',
      action: 'close',
      price: 582,
      lots: 1,
      time: '10:01:33',
      src: 'web',
    },
    {
      id: 'mock-2330-open',
      code: '2330',
      side: 'long',
      action: 'open',
      price: 1088,
      lots: 1,
      time: '09:22:10',
      src: 'web',
    },
    {
      id: 'mock-2330-close',
      code: '2330',
      side: 'long',
      action: 'close',
      price: 1064,
      lots: 1,
      time: '11:10:05',
      src: 'bot',
    },
  ];
  return { quotes, status, frozen: anchor.frozen, trail, trades };
}
