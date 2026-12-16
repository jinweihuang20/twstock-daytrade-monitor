import { alertBody, alertChip, alertId } from './model';
import type { AlertItem } from './types';

let ctx: AudioContext | null = null;
let primed = false;
const seen = new Set<string>();

function audioCtor(): typeof AudioContext | null {
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext || w.webkitAudioContext || null;
}

export function unlockAudio(): void {
  const Ctor = audioCtor();
  if (!Ctor) return;
  if (!ctx) ctx = new Ctor();
  void ctx.resume();
}

export function playAlertSound(): void {
  const Ctor = audioCtor();
  if (!Ctor) return;
  if (!ctx) ctx = new Ctor();
  void ctx.resume();
  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
  const tone = (freq: number, at: number) => {
    const osc = ctx!.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, at);
    osc.connect(gain);
    osc.start(at);
    osc.stop(at + 0.12);
  };
  tone(880, now);
  tone(660, now + 0.14);
}

export function notifyPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export async function requestNotifyPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export function pushNotification(alert: AlertItem): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const chip = alertChip(alert);
  const title = chip ? `${chip} 警示` : '當沖警示';
  try {
    new Notification(title, { body: alertBody(alert.text, alert.code), lang: 'zh-TW', tag: alertId(alert) });
  } catch {
    // iOS only shows system notifications for an installed home-screen app.
  }
}

/** Returns alerts that arrived after the first payload. The first call only records history. */
export function takeNewAlerts(alerts: AlertItem[]): AlertItem[] {
  const fresh: AlertItem[] = [];
  for (const alert of alerts) {
    const id = alertId(alert);
    if (seen.has(id)) continue;
    seen.add(id);
    if (primed) fresh.push(alert);
  }
  primed = true;
  return fresh;
}
