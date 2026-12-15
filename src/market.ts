import { formatDur } from './format';

export interface TaipeiParts {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
}

export type SessionPhase = 'weekend' | 'preopen' | 'regular' | 'cover' | 'closed';

export interface SessionInfo {
  phase: SessionPhase;
  label: string;
  countdown: string;
  hint: string;
  urgent: boolean;
  marketOpen: boolean;
  clock: string;
}

const WEEKDAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
const OPEN_SEC = 9 * 3600;
const COVER_SEC = (13 * 60 + 25) * 60;
const CLOSE_SEC = (13 * 60 + 30) * 60;

export function taipeiParts(now = new Date()): TaipeiParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const bag: Record<string, string> = {};
  for (const p of fmt.formatToParts(now)) bag[p.type] = p.value;
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: bag.year,
    month: bag.month,
    day: bag.day,
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
    weekday: bag.weekday,
  };
}

export function taipeiYmd(now = new Date()): { y: number; m: number; d: number } {
  const p = taipeiParts(now);
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}

export function taipeiClockToUnix(y: number, m: number, d: number, hms: string): number | null {
  const match = hms.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3] ?? 0);
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return Math.floor(Date.UTC(y, m - 1, d, hh - 8, mm, ss) / 1000);
}

export function formatTaipeiIso(now: Date): string {
  const p = taipeiParts(now);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}+08:00`;
}

export function formatTaipeiClock(now: Date): string {
  const p = taipeiParts(now);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export function nextSessionOpen(now: Date): Date | null {
  const ymd = taipeiYmd(now);
  for (let i = 0; i <= 7; i++) {
    const day = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const open = new Date(Date.UTC(y, m - 1, d, 9 - 8, 0, 0));
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei',
      weekday: 'short',
    }).format(open);
    if (!WEEKDAYS.has(wd)) continue;
    if (open.getTime() > now.getTime()) return open;
  }
  return null;
}

export function taipeiAt(y: number, m: number, d: number, hh: number, mm: number, ss: number): Date {
  return new Date(Date.UTC(y, m - 1, d, hh - 8, mm, ss));
}

/** Most recent weekday session date (Taipei). Before 09:00, that is the previous weekday. */
export function sessionDay(now: Date): { y: number; m: number; d: number } {
  const p = taipeiParts(now);
  const secs = p.hour * 3600 + p.minute * 60 + p.second;
  const start = taipeiYmd(now);
  const todayOpen = WEEKDAYS.has(p.weekday) && secs >= OPEN_SEC;
  if (todayOpen) return start;
  for (let i = 1; i <= 7; i++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d - i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const probe = taipeiAt(y, m, d, 12, 0, 0);
    const wd = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei',
      weekday: 'short',
    }).format(probe);
    if (WEEKDAYS.has(wd)) return { y, m, d };
  }
  return start;
}

export function getSession(now = new Date()): SessionInfo {
  const p = taipeiParts(now);
  const secs = p.hour * 3600 + p.minute * 60 + p.second;
  const clock = formatTaipeiClock(now);
  const weekday = WEEKDAYS.has(p.weekday);

  if (!weekday) {
    const next = nextSessionOpen(now);
    return {
      phase: 'weekend',
      label: '休市',
      countdown: next ? formatDur((next.getTime() - now.getTime()) / 1000) : '',
      hint: '下次開盤 09:00',
      urgent: false,
      marketOpen: false,
      clock,
    };
  }

  if (secs < OPEN_SEC) {
    return {
      phase: 'preopen',
      label: '距開盤',
      countdown: formatDur(OPEN_SEC - secs),
      hint: '09:00 開盤 · 13:25 必須回補',
      urgent: false,
      marketOpen: false,
      clock,
    };
  }

  if (secs < COVER_SEC) {
    const remain = COVER_SEC - secs;
    return {
      phase: 'regular',
      label: '距強制回補',
      countdown: formatDur(remain),
      hint: '13:25 必須回補',
      urgent: remain <= 5 * 60,
      marketOpen: true,
      clock,
    };
  }

  if (secs < CLOSE_SEC) {
    return {
      phase: 'cover',
      label: '強制回補',
      countdown: formatDur(CLOSE_SEC - secs),
      hint: '13:30 收盤，現在回補',
      urgent: true,
      marketOpen: true,
      clock,
    };
  }

  const next = nextSessionOpen(now);
  return {
    phase: 'closed',
    label: '已收盤',
    countdown: next ? formatDur((next.getTime() - now.getTime()) / 1000) : '',
    hint: '距下次開盤',
    urgent: false,
    marketOpen: false,
    clock,
  };
}

export function quotePollMs(now = new Date()): number {
  return getSession(now).marketOpen ? 5000 : 60000;
}
