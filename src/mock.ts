import { formatTaipeiClock, formatTaipeiIso, getSession, sessionDay, taipeiAt, taipeiParts } from './market';
import type { BookLevel, Quote, StatusPayload, Tick } from './types';

export interface MockBundle {
  quotes: Map<string, Quote>;
  status: StatusPayload;
  frozen: boolean;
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
  return Math.round(n / step) * step;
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
): Tick[] {
  const start = frames[0][0];
  const end = Math.max(start, endSec);
  const out = new Map<number, { price: number; vol: number }>();
  const span = Math.max(60, end - start);
  const fit = (price: number) => Math.min(clamp[1], Math.max(clamp[0], roundStep(price)));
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

function book(price: number, bidShape: number[], askShape: number[]): { bids: BookLevel[]; asks: BookLevel[] } {
  const bestBid = roundStep(price - STEP);
  const bestAsk = roundStep(price + STEP);
  const bids = bidShape.map((vol, i) => ({ price: roundStep(bestBid - i * STEP), vol }));
  const asks = askShape.map((vol, i) => ({ price: roundStep(bestAsk + i * STEP), vol }));
  return { bids, asks };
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

export function buildMock(now = new Date(), opts?: { nearStop?: boolean }): MockBundle {
  const anchor = asOf(now);
  const parts = taipeiParts(anchor.date);
  const endSec = parts.hour * 3600 + parts.minute * 60 + parts.second;
  let price3037 = 555.5;
  if (opts?.nearStop) price3037 = 560;
  const ticks3037 = samplePath(FRAMES_3037, Math.min(endSec, secOf('13:30:00')), 22653, 0.8, [545, 605]);
  const ticks2327 = samplePath(FRAMES_2327, Math.min(endSec, secOf('13:30:00')), 18420, 0.4, [320, 336]);
  const last3037 = ticks3037[ticks3037.length - 1];
  const last2327 = ticks2327[ticks2327.length - 1];
  if (opts?.nearStop && last3037) last3037[1] = price3037;
  else if (endSec >= secOf('12:22:00') && last3037) last3037[1] = 555.5;
  if (endSec >= secOf('12:22:00') && last2327) last2327[1] = 323.5;

  const px3037 = last3037 ? last3037[1] : price3037;
  const px2327 = last2327 ? last2327[1] : 323.5;
  const time = formatTaipeiClock(anchor.date);
  const book3037 = book(px3037, [78, 62, 48, 40, 30], [88, 64, 50, 42, 33]);
  const book2327 = book(px2327, [40, 32, 24, 18, 12], [52, 36, 28, 20, 14]);

  const q3037: Quote = {
    key: '3037',
    code: '3037',
    name: '欣興',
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
  const taiex: Quote = {
    key: 'TAIEX',
    code: 't00',
    name: '加權指數',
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
      { ts: '12:22', code: '3037', text: '跌破 555，空單續抱，停損 561，破 555 移 558 看 550' },
      { ts: '10:02', code: '3037', text: '跌破 561.5 後續弱，不摸多。' },
    ],
    ticks: { '3037': ticks3037, '2327': ticks2327 },
  };

  const quotes = new Map<string, Quote>([
    ['3037', q3037],
    ['2327', q2327],
    ['TAIEX', taiex],
    ['OTC', otc],
  ]);
  return { quotes, status, frozen: anchor.frozen };
}
