import type { StorageLike } from './config';
import type { TrailPoint } from './series';

const KEY = 'twdt.sessionTrail';

interface TrailFile {
  ymd: string;
  points: Record<string, TrailPoint[]>;
}

export function ymdKey(ymd: { y: number; m: number; d: number }): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ymd.y}-${pad(ymd.m)}-${pad(ymd.d)}`;
}

function cleanPoints(points: unknown): TrailPoint[] {
  if (!Array.isArray(points)) return [];
  const out: TrailPoint[] = [];
  for (const point of points) {
    if (!point || typeof point !== 'object') continue;
    const row = point as { time?: unknown; price?: unknown };
    if (typeof row.time !== 'string' || typeof row.price !== 'number' || !(row.price > 0)) continue;
    out.push({ time: row.time, price: row.price });
  }
  return out.slice(-2000);
}

export function loadTrail(storage: StorageLike, ymd: string): Map<string, TrailPoint[]> {
  const map = new Map<string, TrailPoint[]>();
  const raw = storage.getItem(KEY);
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as TrailFile;
    if (!parsed || parsed.ymd !== ymd || !parsed.points) return map;
    for (const [code, points] of Object.entries(parsed.points)) {
      const clean = cleanPoints(points);
      if (clean.length) map.set(code, clean);
    }
  } catch {
    return new Map();
  }
  return map;
}

export function saveTrail(storage: StorageLike, ymd: string, trail: Map<string, TrailPoint[]>): void {
  const pack = (limit: number): string => {
    const points: Record<string, TrailPoint[]> = {};
    for (const [code, list] of trail) {
      const slice = list.slice(-limit);
      if (slice.length) points[code] = slice;
    }
    return JSON.stringify({ ymd, points } satisfies TrailFile);
  };
  try {
    storage.setItem(KEY, pack(2000));
  } catch {
    try {
      storage.setItem(KEY, pack(200));
    } catch {
      /* sessionStorage may be full or blocked */
    }
  }
}
