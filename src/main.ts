import './style.css';
import { fetchQuotes, fetchStatus, StatusHttpError } from './api';
import { readConfig, saveApiBase, saveNotify, saveViewKey, type AppConfig } from './config';
import { quotePollMs } from './market';
import { buildMock } from './mock';
import { alertId } from './model';
import {
  notifyPermission,
  playAlertSound,
  pushNotification,
  requestNotifyPermission,
  takeNewAlerts,
  unlockAudio,
} from './notify';
import { QUOTE_EX_CH } from './quote';
import { View, type ViewState } from './render';
import type { Quote } from './types';
import type { TrailPoint } from './series';

let config: AppConfig = readConfig(location, localStorage, import.meta.env.VITE_API_BASE);

const state: ViewState = {
  now: Date.now(),
  mock: config.mock,
  frozenDemo: false,
  booting: !config.mock,
  apiBase: config.apiBase,
  viewKey: config.viewKey,
  hasKey: Boolean(config.viewKey),
  showPrivate: config.mock,
  quotes: new Map(),
  quoteAt: null,
  quoteError: null,
  status: null,
  statusAt: null,
  statusError: null,
  offline: !navigator.onLine,
  notifyOn: config.notify,
  notifyPerm: notifyPermission(),
  freshAlertIds: [],
  trail: new Map(),
};

let generation = 0;
let quoteTimer = 0;
let statusTimer = 0;

function syncConfig(): void {
  state.mock = config.mock;
  state.apiBase = config.apiBase;
  state.viewKey = config.viewKey;
  state.hasKey = Boolean(config.viewKey);
  state.notifyOn = config.notify;
  state.showPrivate = computeShowPrivate();
}

function computeShowPrivate(): boolean {
  if (config.mock) return true;
  if (!config.viewKey || state.statusError === 'auth') return false;
  return state.status != null || state.statusError === 'empty';
}

function absorbTrail(quotes: Map<string, Quote>, trail: Map<string, TrailPoint[]>): void {
  for (const [key, quote] of quotes) {
    if (key === 'TAIEX' || key === 'OTC') continue;
    if (quote.price == null || !quote.time) continue;
    const points = trail.get(key) ?? [];
    const last = points[points.length - 1];
    if (last && last.time === quote.time) last.price = quote.price;
    else points.push({ time: quote.time, price: quote.price });
    if (points.length > 2000) points.splice(0, points.length - 2000);
    trail.set(key, points);
  }
}

function announce(ids: string[]): void {
  if (!ids.length || !state.notifyOn || !state.status?.alerts) return;
  playAlertSound();
  const fresh = state.status.alerts.filter((alert) => ids.includes(alertId(alert))).slice(0, 3);
  for (const alert of fresh) pushNotification(alert);
}

async function pollQuote(gen: number): Promise<void> {
  window.clearTimeout(quoteTimer);
  if (gen !== generation || document.hidden) return;
  try {
    if (config.mock) {
      const bundle = buildMock(new Date(), { nearStop: config.nearStop });
      if (gen !== generation) return;
      state.quotes = bundle.quotes;
      state.status = bundle.status;
      state.frozenDemo = bundle.frozen;
      state.quoteAt = Date.now();
      state.statusAt = Date.now();
      state.quoteError = null;
      state.statusError = null;
      state.freshAlertIds = takeNewAlerts(bundle.status.alerts ?? []).map(alertId);
    } else if (!config.apiBase) {
      state.quotes = new Map();
      state.quoteAt = null;
      state.quoteError = null;
    } else {
      const quotes = await fetchQuotes(config.apiBase, QUOTE_EX_CH);
      if (gen !== generation) return;
      state.quotes = new Map(quotes.map((quote) => [quote.key, quote]));
      state.quoteAt = Date.now();
      state.quoteError = null;
      absorbTrail(state.quotes, state.trail);
    }
  } catch (err) {
    if (gen !== generation) return;
    state.quoteError = (err as Error).name === 'AbortError' ? '報價逾時' : (err as Error).message || '報價失敗';
  }
  if (gen !== generation || document.hidden) return;
  state.booting = false;
  state.offline = !navigator.onLine;
  state.now = Date.now();
  state.showPrivate = computeShowPrivate();
  view.render(state);
  if (config.mock) announce(state.freshAlertIds);
  quoteTimer = window.setTimeout(() => void pollQuote(gen), quotePollMs());
}

async function pollStatus(gen: number): Promise<void> {
  window.clearTimeout(statusTimer);
  if (gen !== generation || document.hidden) return;
  if (config.mock || !config.viewKey || !config.apiBase) {
    if (!config.mock && !config.viewKey) {
      state.status = null;
      state.statusError = null;
      state.showPrivate = false;
      view.render(state);
    }
    return;
  }
  try {
    const status = await fetchStatus(config.apiBase, config.viewKey);
    if (gen !== generation) return;
    state.status = status;
    state.statusAt = Date.now();
    state.statusError = null;
    state.freshAlertIds = takeNewAlerts(status.alerts ?? []).map(alertId);
    announce(state.freshAlertIds);
  } catch (err) {
    if (gen !== generation) return;
    if (err instanceof StatusHttpError) state.statusError = err.kind;
    else state.statusError = 'network';
    if (state.statusError === 'auth') state.status = null;
  }
  if (gen !== generation || document.hidden) return;
  state.showPrivate = computeShowPrivate();
  state.now = Date.now();
  view.render(state);
  statusTimer = window.setTimeout(() => void pollStatus(gen), 10_000);
}

function restart(): void {
  generation += 1;
  const gen = generation;
  window.clearTimeout(quoteTimer);
  window.clearTimeout(statusTimer);
  void pollQuote(gen);
  void pollStatus(gen);
}

async function toggleNotify(): Promise<void> {
  if (state.notifyOn) {
    config.notify = false;
    saveNotify(localStorage, false);
    syncConfig();
    view.render(state);
    return;
  }
  unlockAudio();
  const pending = requestNotifyPermission();
  config.notify = true;
  saveNotify(localStorage, true);
  syncConfig();
  view.render(state);
  state.notifyPerm = await pending;
  view.render(state);
}

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('缺少 #app');

const view = new View(app, {
  onToggleNotify: () => void toggleNotify(),
  onSave: (apiBase, viewKey) => {
    config.apiBase = saveApiBase(localStorage, apiBase);
    config.viewKey = saveViewKey(localStorage, viewKey);
    if (!config.viewKey) {
      state.status = null;
      state.statusError = null;
    }
    syncConfig();
    restart();
  },
  onClearKey: () => {
    config.viewKey = saveViewKey(localStorage, '');
    state.status = null;
    state.statusError = null;
    state.freshAlertIds = [];
    syncConfig();
    restart();
  },
});

view.render(state);
window.setInterval(() => {
  if (document.hidden) return;
  state.now = Date.now();
  view.renderClock(state);
}, 1000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) restart();
});
window.addEventListener('online', () => {
  state.offline = false;
  restart();
});
window.addEventListener('offline', () => {
  state.offline = true;
  view.render(state);
});
window.addEventListener(
  'pointerdown',
  () => {
    if (state.notifyOn) unlockAudio();
  },
  { once: true },
);

restart();
