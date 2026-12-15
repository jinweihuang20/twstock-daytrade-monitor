import './style.css';
import { fetchQuoteBoard, fetchStatus, StatusHttpError } from './api';
import { readConfig, saveApiBase, saveNotify, saveViewKey, type AppConfig } from './config';
import { quotePollMs, taipeiYmd } from './market';
import { buildMock, MOCK_UNIVERSE } from './mock';
import { alertId, codesForQuotes } from './model';
import {
  notifyPermission,
  playAlertSound,
  pushNotification,
  requestNotifyPermission,
  takeNewAlerts,
  unlockAudio,
} from './notify';
import { normalizeCode, probeSymbols, rememberMarkets, selectQuotes, symbolsFor, type MarketEntry } from './quote';
import { View, type ViewState } from './render';
import { loadTrail, saveTrail, ymdKey } from './trail';
import type { Quote, StatusPayload } from './types';
import type { TrailPoint } from './series';
import {
  initialWatchlist,
  loadMarkets,
  lookupFailedMessage,
  moveCode,
  notFoundMessage,
  removeCode,
  saveMarkets,
  saveWatchlist,
  watchError,
} from './watchlist';

let config: AppConfig = readConfig(location, localStorage, import.meta.env.VITE_API_BASE);
let watchlist = initialWatchlist(localStorage, config.mock);
let markets: Record<string, MarketEntry> = loadMarkets(localStorage);
let trailDay = ymdKey(taipeiYmd());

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
  trail: loadTrail(sessionStorage, trailDay),
  watchlist,
  names: namesFrom(markets),
  watchError: null,
  watchBusy: false,
};

let generation = 0;
let addToken = 0;
let quoteTimer = 0;
let statusTimer = 0;

function namesFrom(source: Record<string, MarketEntry>): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [code, entry] of Object.entries(source)) {
    if (entry.name) names[code] = entry.name;
  }
  return names;
}

function syncConfig(): void {
  state.mock = config.mock;
  state.apiBase = config.apiBase;
  state.viewKey = config.viewKey;
  state.hasKey = Boolean(config.viewKey);
  state.notifyOn = config.notify;
  state.watchlist = watchlist;
  state.names = namesFrom(markets);
  state.showPrivate = computeShowPrivate();
}

function computeShowPrivate(): boolean {
  if (config.mock) return true;
  if (!config.viewKey || state.statusError === 'auth') return false;
  return state.status != null || state.statusError === 'empty';
}

function noteTrailDay(): void {
  const day = ymdKey(taipeiYmd());
  if (day === trailDay) return;
  trailDay = day;
  state.trail = new Map();
}

function persistTrail(): void {
  noteTrailDay();
  saveTrail(sessionStorage, trailDay, state.trail);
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

function seedTrail(extra: Map<string, TrailPoint[]>): void {
  for (const [code, points] of extra) {
    if (!state.trail.has(code) && points.length) {
      state.trail.set(code, points.map((point) => ({ ...point })));
    }
  }
}

function applyMarkets(codes: string[], quotes: Quote[]): void {
  const next = rememberMarkets(codes, quotes, markets);
  markets = next;
  saveMarkets(localStorage, markets);
  state.names = namesFrom(markets);
}

function announce(ids: string[]): void {
  if (!ids.length || !state.notifyOn || !state.status?.alerts) return;
  playAlertSound();
  const fresh = state.status.alerts.filter((alert) => ids.includes(alertId(alert))).slice(0, 3);
  for (const alert of fresh) pushNotification(alert);
}

function quoteCodes(status: StatusPayload | null): string[] {
  return codesForQuotes(watchlist, config.mock || state.showPrivate ? status : null);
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
      seedTrail(bundle.trail);
      absorbTrail(state.quotes, state.trail);
      persistTrail();
      state.freshAlertIds = takeNewAlerts(bundle.status.alerts ?? []).map(alertId);
    } else if (!config.apiBase) {
      state.quotes = new Map();
      state.quoteAt = null;
      state.quoteError = null;
    } else {
      const codes = quoteCodes(state.status);
      const board = await fetchQuoteBoard(config.apiBase, symbolsFor(codes, markets));
      if (gen !== generation) return;
      applyMarkets(codes, board.quotes);
      const picked = selectQuotes(board.quotes);
      state.quotes = new Map(picked.map((quote) => [quote.key, quote]));
      state.quoteAt = Date.now();
      state.quoteError = null;
      absorbTrail(state.quotes, state.trail);
      persistTrail();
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

function commitWatch(next: string[], clearInput = false): void {
  watchlist = saveWatchlist(localStorage, next);
  state.watchlist = watchlist;
  state.watchError = null;
  state.watchBusy = false;
  if (clearInput) view.clearCode();
  view.render(state);
}

async function addCode(raw: string): Promise<void> {
  const message = watchError(raw, watchlist);
  if (message) {
    state.watchError = message;
    state.watchBusy = false;
    view.render(state);
    return;
  }
  const code = normalizeCode(raw);
  if (!code) return;
  if (config.mock) {
    const known =
      state.quotes.has(code) ||
      Boolean(state.status?.stocks?.[code]) ||
      MOCK_UNIVERSE.includes(code as (typeof MOCK_UNIVERSE)[number]);
    if (!known) {
      state.watchError = notFoundMessage(code);
      state.watchBusy = false;
      view.render(state);
      return;
    }
    commitWatch([...watchlist, code], true);
    return;
  }
  if (markets[code]) {
    commitWatch([...watchlist, code], true);
    restart();
    return;
  }
  if (!config.apiBase) {
    state.watchError = '尚未設定 API，無法確認這檔股票。';
    view.render(state);
    return;
  }
  const token = ++addToken;
  state.watchBusy = true;
  state.watchError = null;
  view.render(state);
  try {
    const board = await fetchQuoteBoard(config.apiBase, probeSymbols(code));
    if (token !== addToken) return;
    const next = rememberMarkets([code], board.quotes, markets);
    if (!next[code]) {
      state.watchBusy = false;
      state.watchError = board.partial ? lookupFailedMessage(code) : notFoundMessage(code);
      view.render(state);
      return;
    }
    markets = next;
    saveMarkets(localStorage, markets);
    state.names = namesFrom(markets);
    const picked = selectQuotes(board.quotes);
    for (const quote of picked) {
      if (quote.key === code) state.quotes.set(quote.key, quote);
    }
  } catch {
    if (token !== addToken) return;
    state.watchBusy = false;
    state.watchError = lookupFailedMessage(code);
    view.render(state);
    return;
  }
  commitWatch([...watchlist, code], true);
  restart();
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
  onAdd: (code) => void addCode(code),
  onRemove: (code) => {
    addToken += 1;
    commitWatch(removeCode(watchlist, code));
  },
  onMove: (code, dir) => {
    const next = moveCode(watchlist, code, dir);
    if (next.join() === watchlist.join()) return;
    commitWatch(next);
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
