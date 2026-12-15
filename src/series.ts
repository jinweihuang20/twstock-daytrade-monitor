import { taipeiClockToUnix } from './market';
import type { Tick } from './types';

export interface Point {
  time: number;
  value: number;
}

export interface TrailPoint {
  time: string;
  price: number;
}

export function buildSeries(
  ticks: readonly Tick[] | undefined,
  trail: readonly TrailPoint[],
  live: TrailPoint | null,
  ymd: { y: number; m: number; d: number },
): Point[] {
  const map = new Map<number, number>();
  const add = (hms: string, price: number) => {
    if (!Number.isFinite(price) || price <= 0) return;
    const ts = taipeiClockToUnix(ymd.y, ymd.m, ymd.d, hms);
    if (ts == null) return;
    map.set(ts, price);
  };
  for (const tick of ticks ?? []) add(String(tick[0]), Number(tick[1]));
  for (const point of trail) add(point.time, point.price);
  if (live) add(live.time, live.price);
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, value]) => ({ time, value }));
}
