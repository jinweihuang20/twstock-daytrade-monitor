import { ChartPane } from './chart';
import {
  dirOf,
  formatAge,
  formatInt,
  formatLots,
  formatPct,
  formatPrice,
  formatSigned,
  isStale,
} from './format';
import { formatTaipeiClock, getSession, taipeiYmd, type SessionInfo } from './market';
import {
  actionOf,
  alertBody,
  alertChip,
  alertId,
  buildCards,
  buildMacro,
  buildPositions,
  buildTrades,
  levelLines,
  positionFor,
  rangePct,
  sortAlerts,
  statusEpoch,
  type CardModel,
  type PositionView,
} from './model';
import { roundToTick, tickSize } from './ticks';
import { closableLots, deriveDay, overlayTradeStatus, validateTradeInput, type CodeBook, type DayBook } from './trades';
import { buildSeries, type TrailPoint } from './series';
import type { Dir, Quote, StatusPayload, TradeFill } from './types';

export interface ViewState {
  now: number;
  mock: boolean;
  frozenDemo: boolean;
  booting: boolean;
  apiBase: string;
  viewKey: string;
  hasKey: boolean;
  showPrivate: boolean;
  quotes: Map<string, Quote>;
  quoteAt: number | null;
  quoteError: string | null;
  status: StatusPayload | null;
  statusAt: number | null;
  statusError: 'auth' | 'empty' | 'network' | null;
  offline: boolean;
  notifyOn: boolean;
  notifyPerm: NotificationPermission | 'unsupported';
  freshAlertIds: string[];
  trail: Map<string, TrailPoint[]>;
  watchlist: string[];
  names: Record<string, string>;
  watchError: string | null;
  watchBusy: boolean;
  sync: 'off' | 'pending' | 'ok' | 'error';
  trades: TradeFill[];
  tradesLive: boolean;
  showTrades: boolean;
  tradeError: string | null;
}

export interface ViewHandlers {
  onToggleNotify: () => void;
  onSave: (apiBase: string, viewKey: string) => void;
  onClearKey: () => void;
  onAdd: (code: string) => void;
  onRemove: (code: string) => void;
  onMove: (code: string, dir: -1 | 1) => void;
  onSaveTrade: (fill: TradeFill) => void;
  onDeleteTrade: (id: string) => void;
}

interface CardRefs {
  root: HTMLElement;
  name: HTMLElement;
  code: HTMLElement;
  badge: HTMLElement;
  price: HTMLElement;
  change: HTMLElement;
  time: HTMLElement;
  book: HTMLElement;
  pressureBid: HTMLElement;
  pressureAsk: HTMLElement;
  force: HTMLElement;
  depth: HTMLElement;
  open: HTMLElement;
  high: HTMLElement;
  low: HTMLElement;
  vwap: HTMLElement;
  vol: HTMLElement;
  range: HTMLElement;
  rangeLow: HTMLElement;
  rangeHigh: HTMLElement;
  mkOpen: HTMLElement;
  mkVwap: HTMLElement;
  mkLast: HTMLElement;
  rangeCap: HTMLElement;
  chartHost: HTMLElement;
  legend: HTMLElement;
  advice: HTMLElement;
  adviceText: HTMLElement;
  tag: HTMLElement;
  alertPill: HTMLElement;
  tools: HTMLElement;
  up: HTMLButtonElement;
  down: HTMLButtonElement;
  remove: HTMLButtonElement;
  chart: ChartPane;
  lastPrice: number | null;
  trade: HTMLElement;
  tradePos: HTMLElement;
  tradeClosed: HTMLElement;
  tradeActions: HTMLElement;
  tradeForm: HTMLFormElement;
  tradeTitle: HTMLElement;
  tradePrice: HTMLInputElement;
  tradeTime: HTMLInputElement;
  tradeLots: HTMLInputElement;
  tradeMsg: HTMLElement;
  tradeFills: HTMLElement;
  tradeSig: string;
  formKey: string;
}

interface PosRefs {
  root: HTMLElement;
  side: HTMLElement;
  title: HTMLElement;
  qty: HTMLElement;
  entry: HTMLElement;
  live: HTMLElement;
  share: HTMLElement;
  lot: HTMLElement;
  total: HTMLElement;
  stop: HTMLElement;
  target: HTMLElement;
  warn: HTMLElement;
  chips: HTMLElement;
  note: HTMLElement;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setDir(node: HTMLElement, dir: Dir): void {
  if (node.dataset.dir !== dir) node.dataset.dir = dir;
}

function flash(node: HTMLElement, dir: 'up' | 'down'): void {
  node.classList.remove('flash-up', 'flash-down');
  void node.offsetWidth;
  node.classList.add(dir === 'up' ? 'flash-up' : 'flash-down');
}

const MACRO_IDS = [
  ['taiex', '加權', 'TAIEX'],
  ['otc', '櫃買', 'OTC'],
  ['nq', '那斯達克', 'NQ'],
  ['twd', '美元', 'TWD'],
  ['sox', '費半', 'SOX'],
  ['adr', '台積 ADR', 'TSM'],
] as const;

export class View {
  private state!: ViewState;
  private cards = new Map<string, CardRefs>();
  private positions = new Map<string, PosRefs>();
  private posEmpty: HTMLElement | null = null;
  private alertSig = '';
  private tradeSig = '';
  private readonly topbar: HTMLElement;
  private readonly sessionEl: HTMLElement;
  private readonly sessionLabel: HTMLElement;
  private readonly sessionTime: HTMLElement;
  private readonly sessionHint: HTMLElement;
  private readonly dot: HTMLElement;
  private readonly quoteAge: HTMLElement;
  private readonly statusAge: HTMLElement;
  private readonly stale: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly notifyBtn: HTMLButtonElement;
  private readonly mockPill: HTMLElement;
  private readonly banners: HTMLElement;
  private readonly macro: HTMLElement;
  private readonly macroTiles = new Map<string, { root: HTMLElement; value: HTMLElement; change: HTMLElement }>();
  private readonly cardGrid: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly positionHost: HTMLElement;
  private readonly alertHost: HTMLElement;
  private readonly tradeHost: HTMLElement;
  private readonly alertBar: HTMLButtonElement;
  private readonly alertBarMain: HTMLElement;
  private readonly unreadEl: HTMLElement;
  private readonly syncEl: HTMLElement;
  private readonly alertClose: HTMLButtonElement;
  private readonly backdrop: HTMLElement;
  private sheetOpen = false;
  private unread = 0;
  private countedFresh = new Set<string>();
  private book: DayBook | null = null;
  private tradeForm: {
    code: string;
    side: 'long' | 'short';
    action: 'open' | 'close';
    editId?: string;
    src: 'web' | 'bot';
    key: string;
  } | null = null;
  private readonly dialog: HTMLDialogElement;
  private readonly apiInput: HTMLInputElement;
  private readonly keyInput: HTMLInputElement;
  private readonly modeLine: HTMLElement;
  private readonly brandSub: HTMLElement;
  private readonly codeInput: HTMLInputElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly watchMsg: HTMLElement;
  private readonly cardsEmpty: HTMLElement;

  constructor(
    root: HTMLElement,
    private handlers: ViewHandlers,
  ) {
    root.innerHTML = `
      <div class="app">
        <button type="button" class="alert-bar" id="alert-bar" aria-expanded="false" aria-controls="alert-rail">
          <span class="alert-bar-kicker">最新警示</span>
          <span class="alert-bar-main" id="alert-bar-main">目前沒有警示</span>
          <span class="unread" id="unread" hidden>0</span>
        </button>
        <header class="topbar" id="topbar">
          <div class="brand">
            <span class="logo" aria-hidden="true"></span>
            <div>
              <h1>台股當沖監控</h1>
              <p class="sub" id="brand-sub">觀察清單</p>
            </div>
            <span class="pill" id="mock-pill" hidden>模擬</span>
          </div>
          <section class="session" id="session" aria-live="polite">
            <div class="session-label" id="session-label">—</div>
            <div class="session-time" id="session-time">--:--:--</div>
            <div class="session-hint" id="session-hint"></div>
          </section>
          <div class="meta">
            <div class="ages">
              <span class="dot wait" id="dot" title="報價延遲"></span>
              <span id="quote-age">報價 —</span>
              <span class="sep" aria-hidden="true">·</span>
              <span id="status-age">狀態 —</span>
              <span class="badge-stale" id="stale" hidden>狀態過期</span>
            </div>
            <div class="clock" id="clock">台北 —</div>
            <div class="meta-actions">
              <button type="button" id="notify-btn" aria-pressed="false">通知關</button>
              <button type="button" id="settings-btn">設定</button>
            </div>
          </div>
        </header>
        <div id="banners"></div>
        <section class="macro" id="macro" aria-label="大盤與外盤"></section>
        <section class="strip panel" id="pos-strip" aria-label="部位">
          <h2>未平倉</h2>
          <div id="positions"></div>
          <h3 class="strip-sub">今日已平倉</h3>
          <div id="trades"></div>
        </section>
        <div class="main-col">
          <form class="watch" id="watch-form">
            <label class="sr" for="code-input">股票代號</label>
            <input id="code-input" name="code" type="text" inputmode="text" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="輸入代號，如 2330、6488、00878" />
            <button type="submit" id="add-btn" class="primary">加入</button>
          </form>
          <p class="sync" id="sync" hidden></p>
          <p class="watch-msg" id="watch-msg" hidden></p>
          <p class="empty cards-empty" id="cards-empty" hidden>觀察清單是空的。輸入代號後按加入。</p>
          <section class="cards" id="cards" aria-label="個股"></section>
        </div>
        <aside class="alert-rail panel" id="alert-rail" aria-label="警示">
          <div class="rail-head">
            <h2>警示</h2>
            <button type="button" id="alert-close" class="tool">關閉</button>
          </div>
          <div id="alerts" aria-live="polite"></div>
        </aside>
        <footer class="foot">
          <p>僅供參考，非投資建議。</p>
          <p class="foot-sub">資料來自證交所公開報價與自建監控，可能延遲或中斷。本頁不下單。</p>
        </footer>
      </div>
      <dialog id="settings" aria-labelledby="settings-title">
        <form id="settings-form">
          <h2 id="settings-title">設定</h2>
          <p class="help" id="mode-line"></p>
          <label>API 位址
            <input id="api-input" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://xxxx.workers.dev" />
          </label>
          <p class="help">也可在網址加上 ?api=。會存在這台裝置，並蓋過建置時的預設值。</p>
          <label>檢視金鑰
            <input id="key-input" type="password" autocomplete="off" spellcheck="false" placeholder="VIEW_KEY" />
          </label>
          <p class="help">用網址 #k= 開啟會自動帶入。這是讀取金鑰，不能寫入、也不能下單。</p>
          <div class="dialog-actions">
            <button type="button" id="clear-key" class="ghost">清除金鑰</button>
            <button type="submit" class="primary">儲存</button>
          </div>
          <button type="button" id="close-settings" class="ghost full">關閉</button>
        </form>
      </dialog>
      <div class="backdrop" id="alert-backdrop" hidden></div>`;

    this.topbar = root.querySelector('#topbar')!;
    this.sessionEl = root.querySelector('#session')!;
    this.sessionLabel = root.querySelector('#session-label')!;
    this.sessionTime = root.querySelector('#session-time')!;
    this.sessionHint = root.querySelector('#session-hint')!;
    this.dot = root.querySelector('#dot')!;
    this.quoteAge = root.querySelector('#quote-age')!;
    this.statusAge = root.querySelector('#status-age')!;
    this.stale = root.querySelector('#stale')!;
    this.clock = root.querySelector('#clock')!;
    this.notifyBtn = root.querySelector('#notify-btn')!;
    this.mockPill = root.querySelector('#mock-pill')!;
    this.banners = root.querySelector('#banners')!;
    this.macro = root.querySelector('#macro')!;
    this.cardGrid = root.querySelector('#cards')!;
    this.strip = root.querySelector('#pos-strip')!;
    this.positionHost = root.querySelector('#positions')!;
    this.alertHost = root.querySelector('#alerts')!;
    this.tradeHost = root.querySelector('#trades')!;
    this.alertBar = root.querySelector('#alert-bar')!;
    this.alertBarMain = root.querySelector('#alert-bar-main')!;
    this.unreadEl = root.querySelector('#unread')!;
    this.syncEl = root.querySelector('#sync')!;
    this.alertClose = root.querySelector('#alert-close')!;
    this.backdrop = root.querySelector('#alert-backdrop')!;
    this.dialog = root.querySelector('#settings')!;
    this.apiInput = root.querySelector('#api-input')!;
    this.keyInput = root.querySelector('#key-input')!;
    this.modeLine = root.querySelector('#mode-line')!;
    this.brandSub = root.querySelector('#brand-sub')!;
    this.codeInput = root.querySelector('#code-input')!;
    this.addBtn = root.querySelector('#add-btn')!;
    this.watchMsg = root.querySelector('#watch-msg')!;
    this.cardsEmpty = root.querySelector('#cards-empty')!;

    for (const [id, label, sub] of MACRO_IDS) {
      const tile = h('article', 'tile');
      tile.dataset.id = id;
      const head = h('header');
      head.append(h('b', 'tile-label', label), h('span', 'tile-sub', sub));
      const value = h('div', 'tile-value', '—');
      const change = h('div', 'tile-change');
      tile.append(head, value, change);
      this.macro.append(tile);
      this.macroTiles.set(id, { root: tile, value, change });
    }

    root.querySelector('#settings-btn')!.addEventListener('click', () => this.openSettings());
    root.querySelector('#notify-btn')!.addEventListener('click', () => this.handlers.onToggleNotify());
    root.querySelector('#close-settings')!.addEventListener('click', () => this.dialog.close());
    root.querySelector('#clear-key')!.addEventListener('click', () => {
      this.keyInput.value = '';
      this.handlers.onClearKey();
    });
    root.querySelector('#settings-form')!.addEventListener('submit', (event) => {
      event.preventDefault();
      this.handlers.onSave(this.apiInput.value, this.keyInput.value);
      this.dialog.close();
    });
    root.querySelector('#watch-form')!.addEventListener('submit', (event) => {
      event.preventDefault();
      this.handlers.onAdd(this.codeInput.value);
    });
    this.alertBar.addEventListener('click', () => this.openSheet());
    this.alertClose.addEventListener('click', () => this.closeSheet());
    this.backdrop.addEventListener('click', () => this.closeSheet());
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.sheetOpen) this.closeSheet();
    });
  }

  setSync(state: ViewState): void {
    this.state = state;
    this.paintSync(state);
  }

  clearCode(): void {
    this.codeInput.value = '';
  }

  openSettings(): void {
    if (!this.state) return;
    this.apiInput.value = this.state.apiBase;
    this.keyInput.value = this.state.viewKey;
    if (!this.dialog.open) this.dialog.showModal();
  }

  render(state: ViewState): void {
    this.state = state;
    this.book = state.tradesLive ? deriveDay(state.trades) : null;
    this.renderClock(state);
    this.paintBanners(state);
    this.mockPill.hidden = !state.mock;
    this.paintWatch(state);
    this.paintSync(state);
    this.paintMacro(state);
    this.paintCards(state);
    const showBook = state.showPrivate || state.tradesLive;
    this.strip.hidden = !showBook;
    if (showBook) {
      this.paintPositions(state);
      this.paintTrades(state);
    }
    if (state.showPrivate) this.paintAlerts(state);
    else {
      if (this.alertSig !== 'locked') {
        this.alertSig = 'locked';
        this.alertHost.replaceChildren(h('p', 'empty', '未提供檢視金鑰，沒有警示'));
      }
      this.paintAlertBar(state);
    }
    this.notifyBtn.setAttribute('aria-pressed', state.notifyOn ? 'true' : 'false');
    setText(this.notifyBtn, state.notifyOn ? '通知開' : '通知關');
    this.notifyBtn.title =
      state.notifyOn && state.notifyPerm === 'denied' ? '系統通知未允許，仍會播放聲音' : '新警示的通知與聲音';
    setText(
      this.modeLine,
      state.mock ? '目前是模擬資料。' : state.apiBase ? `目前 API：${state.apiBase}` : '尚未設定 API。',
    );
  }

  renderClock(state: ViewState): void {
    this.state = state;
    const session = getSession(new Date(state.now));
    setText(this.sessionLabel, session.label);
    setText(this.sessionTime, session.countdown || '—');
    setText(this.sessionHint, session.hint);
    setText(this.clock, `台北 ${session.clock}`);
    this.sessionEl.classList.toggle('is-urgent', session.urgent);
    this.sessionEl.classList.toggle('is-cover', session.phase === 'cover');
    this.topbar.classList.toggle('is-urgent', session.urgent);
    this.paintAges(state, session);
    document.title = titleFor(state, session);
  }

  private paintAges(state: ViewState, session: SessionInfo): void {
    const quoteAge = state.quoteAt == null ? null : state.now - state.quoteAt;
    setText(this.quoteAge, `報價 ${formatAge(quoteAge)}`);
    const epoch = statusEpoch(state.status) ?? state.statusAt;
    if (!state.showPrivate && !state.mock) {
      setText(this.statusAge, '狀態 僅公開報價');
      this.stale.hidden = true;
    } else if (state.status && epoch != null) {
      setText(this.statusAge, `狀態 ${formatAge(state.now - epoch)}`);
      this.stale.hidden = !isStale(epoch, state.now);
    } else {
      setText(this.statusAge, '狀態 —');
      this.stale.hidden = true;
    }
    let feed: 'ok' | 'wait' | 'bad' = 'wait';
    if (state.quoteError) feed = 'bad';
    else if (quoteAge != null) feed = quoteAge <= (session.marketOpen ? 20_000 : 90_000) ? 'ok' : 'wait';
    this.dot.className = `dot ${feed}`;
    this.dot.title = feed === 'ok' ? '報價更新中' : feed === 'wait' ? '報價延遲' : '報價中斷';
  }

  private paintBanners(state: ViewState): void {
    const items: { tone: string; text: string }[] = [];
    if (state.mock && state.frozenDemo) {
      items.push({ tone: 'info', text: '目前非交易時段，模擬盤面固定在 12:30 範例。' });
    }
    if (!state.mock && state.booting && !state.quoteAt) items.push({ tone: 'info', text: '讀取報價…' });
    if (!state.mock && !state.apiBase && !state.booting) {
      items.push({ tone: 'warn', text: '尚未設定 API。請在設定貼上 Worker 網址，或先用 ?mock=1 看介面。' });
    }
    if (state.offline) items.push({ tone: 'bad', text: '網路離線，畫面可能停在最後一次資料。' });
    if (state.quoteError) items.push({ tone: 'bad', text: state.quoteError });
    if (!state.mock && !state.hasKey) {
      items.push({ tone: 'info', text: '未提供檢視金鑰，只顯示公開報價。部位與操作建議已隱藏。' });
    }
    if (state.statusError === 'auth') items.push({ tone: 'warn', text: '檢視金鑰不正確，部位與操作建議已隱藏。' });
    if (state.statusError === 'empty') items.push({ tone: 'info', text: '金鑰有效，但監控程式還沒寫入狀態。' });
    if (state.statusError === 'network') items.push({ tone: 'bad', text: '狀態暫時讀不到。' });
    if (state.tradeError) items.push({ tone: 'bad', text: state.tradeError });
    this.banners.replaceChildren(
      ...items.map((item) => h('p', `banner ${item.tone}`, item.text)),
    );
  }

  private paintWatch(state: ViewState): void {
    const count = state.watchlist.length;
    setText(this.brandSub, count ? `觀察 ${count} 檔` : '觀察清單是空的');
    this.addBtn.disabled = state.watchBusy;
    setText(this.addBtn, state.watchBusy ? '查詢中' : '加入');
    const msg = state.watchBusy ? '正在確認上市或上櫃…' : state.watchError;
    this.watchMsg.hidden = !msg;
    this.watchMsg.className = state.watchBusy ? 'watch-msg busy' : 'watch-msg';
    setText(this.watchMsg, msg || '');
  }

  private cardsOf(state: ViewState): CardModel[] {
    return buildCards(
      state.quotes,
      state.showPrivate ? state.status : null,
      state.showPrivate,
      state.watchlist,
      state.names,
    );
  }

  private paintMacro(state: ViewState): void {
    const tiles = buildMacro(state.quotes, state.showPrivate ? state.status : null, state.showPrivate);
    const visible = new Set(tiles.map((tile) => tile.id));
    for (const [id, refs] of this.macroTiles) {
      refs.root.hidden = !visible.has(id);
      const tile = tiles.find((item) => item.id === id);
      if (!tile) continue;
      setText(refs.value, tile.value);
      setDir(refs.value, tile.dir);
      refs.change.hidden = !tile.change;
      setText(refs.change, tile.change || '');
      setDir(refs.change, tile.dir);
    }
  }

  private paintSync(state: ViewState): void {
    if (state.sync === 'off') {
      this.syncEl.hidden = true;
      return;
    }
    this.syncEl.hidden = false;
    this.syncEl.dataset.state = state.sync;
    const text = state.sync === 'ok' ? '已同步警示' : state.sync === 'error' ? '同步失敗' : '同步中';
    setText(this.syncEl, text);
  }

  private shownStatus(state: ViewState): StatusPayload | null {
    if (state.tradesLive) return overlayTradeStatus(state.showPrivate ? state.status : null, state.trades);
    return state.showPrivate ? state.status : null;
  }

  private fallbackName(code?: string): string {
    if (!code) return '';
    return this.state.quotes.get(code)?.name || this.state.names[code] || this.state.status?.stocks?.[code]?.name || '';
  }

  private paintCards(state: ViewState): void {
    const models = this.cardsOf(state);
    const ymd = taipeiYmd(new Date(state.now));
    const keep = new Set(models.map((card) => card.code));
    for (const code of [...this.cards.keys()]) {
      if (keep.has(code)) continue;
      this.cards.get(code)?.chart.destroy();
      this.cards.get(code)?.root.remove();
      this.cards.delete(code);
    }
    for (const model of models) {
      let refs = this.cards.get(model.code);
      if (!refs) {
        refs = mountCard(model.code, this.handlers, {
          onOpen: (code, side, action) => this.openTrade(code, side, action),
          onSubmit: (code, event) => this.submitTrade(event, code),
          onCancel: () => {
            this.tradeForm = null;
            this.render(this.state);
          },
        });
        this.cards.set(model.code, refs);
      }
      this.cardGrid.append(refs.root);
      paintCard(refs, model, state, ymd, this.shownStatus(state));
      this.paintTrade(refs, model, state);
    }
    this.cardsEmpty.hidden = models.length > 0;
  }

  private paintPositions(state: ViewState): void {
    const cards = this.cardsOf({ ...state, showPrivate: true });
    const views = buildPositions(this.shownStatus(state), cards);
    const keep = new Set(views.map((view) => view.id));
    for (const [id, refs] of this.positions) {
      if (keep.has(id)) continue;
      refs.root.remove();
      this.positions.delete(id);
    }
    if (!views.length) {
      if (!this.posEmpty) {
        this.posEmpty = h('p', 'empty', '今日沒有未平倉');
        this.positionHost.append(this.posEmpty);
      }
      return;
    }
    this.posEmpty?.remove();
    this.posEmpty = null;
    for (const view of views) {
      let refs = this.positions.get(view.id);
      if (!refs) {
        refs = mountPosition();
        this.positions.set(view.id, refs);
      }
      this.positionHost.append(refs.root);
      paintPosition(refs, view);
    }
  }

  private paintAlerts(state: ViewState): void {
    const alerts = sortAlerts(state.showPrivate ? state.status?.alerts : undefined, taipeiYmd(new Date(state.now)));
    this.noteFresh(state.freshAlertIds);
    this.paintAlertBar(state, alerts);
    const sig = JSON.stringify(alerts);
    const fresh = new Set(state.freshAlertIds);
    if (sig !== this.alertSig) {
      this.alertSig = sig;
      this.alertHost.replaceChildren();
      if (!alerts.length) {
        this.alertHost.append(h('p', 'empty', '目前沒有警示'));
        return;
      }
      for (const alert of alerts) {
        const id = alertId(alert);
        const chip = alertChip(alert, this.fallbackName(alert.code));
        const body = alertBody(alert.text, alert.code);
        const row = h('button', fresh.has(id) ? 'alert is-new' : 'alert') as HTMLButtonElement;
        row.type = 'button';
        const head = h('div', 'alert-head');
        head.append(h('time', '', alert.ts));
        if (chip) head.append(h('span', 'chip', chip));
        row.append(head, h('p', '', body));
        if (alert.code) {
          const code = alert.code;
          row.addEventListener('click', () => this.focusCode(code));
        }
        this.alertHost.append(row);
      }
      return;
    }
    if (!alerts.length) return;
    for (const alert of alerts) {
      if (!fresh.has(alertId(alert))) continue;
      const body = alertBody(alert.text, alert.code);
      const nodes = this.alertHost.querySelectorAll('.alert');
      nodes.forEach((node) => {
        const time = node.querySelector('time')?.textContent;
        const text = node.querySelector('p')?.textContent;
        if (time === alert.ts && text === body) node.classList.add('is-new');
      });
    }
  }

  private paintAlertBar(state: ViewState, alerts = sortAlerts(state.showPrivate ? state.status?.alerts : undefined, taipeiYmd(new Date(state.now)))): void {
    const latest = alerts[0];
    if (!latest) setText(this.alertBarMain, state.showPrivate ? '目前沒有警示' : '未提供金鑰，沒有警示');
    else {
      const chip = alertChip(latest, this.fallbackName(latest.code));
      const body = alertBody(latest.text, latest.code);
      setText(this.alertBarMain, `${chip} ${body}`.trim());
      this.alertBar.title = `${latest.ts} ${chip} ${body}`.trim();
    }
    this.paintUnread();
  }

  private noteFresh(ids: string[]): void {
    const mobile = window.matchMedia('(max-width: 1023px)').matches;
    for (const id of ids) {
      if (!id || this.countedFresh.has(id)) continue;
      this.countedFresh.add(id);
      if (mobile && !this.sheetOpen) this.unread += 1;
    }
  }

  private paintUnread(): void {
    this.unreadEl.hidden = this.unread <= 0;
    setText(this.unreadEl, this.unread > 99 ? '99+' : String(this.unread));
  }

  private openSheet(): void {
    this.sheetOpen = true;
    this.unread = 0;
    this.backdrop.hidden = false;
    document.body.classList.add('sheet-open');
    this.alertBar.setAttribute('aria-expanded', 'true');
    this.paintUnread();
  }

  private closeSheet(): void {
    if (!this.sheetOpen) return;
    this.sheetOpen = false;
    this.backdrop.hidden = true;
    document.body.classList.remove('sheet-open');
    this.alertBar.setAttribute('aria-expanded', 'false');
  }

  private focusCode(code: string): void {
    const card = this.cards.get(code)?.root;
    if (!card) return;
    this.closeSheet();
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('is-focus');
    void card.offsetWidth;
    card.classList.add('is-focus');
    window.setTimeout(() => card.classList.remove('is-focus'), 1800);
  }

  private paintTrades(state: ViewState): void {
    const summary = buildTrades(this.shownStatus(state)?.closed_trades);
    const sig = JSON.stringify(summary);
    if (sig === this.tradeSig) return;
    this.tradeSig = sig;
    this.tradeHost.replaceChildren();
    if (!summary.rows.length) {
      this.tradeHost.append(h('p', 'empty', '今日尚未平倉'));
      return;
    }
    const head = h('div', 'trade-total');
    const nt = h('strong', '', formatSigned(summary.totalNT));
    setDir(nt, dirOf(summary.totalNT));
    const share = h('span', '', `每股 ${formatSigned(summary.totalShare)}`);
    setDir(share, dirOf(summary.totalShare));
    head.append(h('span', 'k', '合計'), nt, h('span', 'unit', '元'), share);
    if (summary.assumedLots) head.append(h('p', 'assume', '未標張數者以 1 張計算'));
    this.tradeHost.append(head);
    for (const row of summary.rows) {
      const line = h('article', 'trade');
      const pnl = h('b', '', `${formatSigned(row.pnlShare)} · ${formatSigned(row.pnlNT)} 元`);
      setDir(pnl, dirOf(row.pnlShare));
      line.append(
        h('span', 'trade-code', row.code),
        h('span', `pos-side ${row.tone}`, row.sideLabel),
        h('span', 'trade-px', `${formatPrice(row.entry)} → ${formatPrice(row.exit)}`),
        pnl,
      );
      this.tradeHost.append(line);
    }
  }

  private paintTrade(refs: CardRefs, card: CardModel, state: ViewState): void {
    if (!state.showTrades) {
      refs.trade.hidden = true;
      return;
    }
    refs.trade.hidden = false;
    const codeBook = this.book?.byCode.get(card.code) ?? null;
    const sig = JSON.stringify({
      live: state.tradesLive,
      price: card.price,
      pos: codeBook?.positions ?? null,
      closed: codeBook?.closed ?? null,
      fills: codeBook?.fills ?? null,
      unmatched: codeBook?.unmatchedLots ?? 0,
      status: state.tradesLive ? null : state.status?.positions?.filter((row) => row.code === card.code) ?? null,
    });
    if (sig !== refs.tradeSig) {
      refs.tradeSig = sig;
      paintTradeSummary(refs, card, state, codeBook, (id) => this.confirmDelete(id), (fill) => this.beginEdit(fill));
    }
    const form = this.tradeForm?.code === card.code ? this.tradeForm : null;
    refs.tradeForm.hidden = !form;
    refs.tradeActions.hidden = Boolean(form);
    if (!form) {
      refs.formKey = '';
      return;
    }
    if (refs.formKey !== form.key) {
      refs.formKey = form.key;
      refs.tradeTitle.textContent = form.editId ? `修改${actionWord(form.side, form.action)}` : actionWord(form.side, form.action);
      const editing = form.editId ? state.trades.find((row) => row.id === form.editId) : undefined;
      refs.tradePrice.value = String(editing ? editing.price : card.price != null ? roundToTick(card.price) : '');
      refs.tradePrice.step = String(tickSize(Number(refs.tradePrice.value) || card.price || 1));
      refs.tradeTime.value = editing?.time || formatTaipeiClock(new Date(state.now));
      refs.tradeLots.value = String(editing?.lots ?? 1);
      refs.tradeMsg.hidden = true;
      window.setTimeout(() => refs.tradePrice.focus(), 0);
    }
  }

  private openTrade(code: string, side: 'long' | 'short', action: 'open' | 'close'): void {
    this.tradeForm = { code, side, action, src: 'web', key: `${code}|${side}|${action}|${Date.now()}` };
    this.render(this.state);
  }

  private beginEdit(fill: TradeFill): void {
    this.tradeForm = {
      code: fill.code,
      side: fill.side,
      action: fill.action,
      editId: fill.id,
      src: fill.src,
      key: `edit|${fill.id}|${Date.now()}`,
    };
    this.render(this.state);
  }

  private confirmDelete(id: string): void {
    const fill = this.state.trades.find((row) => row.id === id);
    const label = fill ? `${fill.code} ${actionWord(fill.side, fill.action)} ${fill.price}` : '這筆成交';
    if (!window.confirm(`確定刪除${label}？`)) return;
    if (this.tradeForm?.editId === id) this.tradeForm = null;
    this.handlers.onDeleteTrade(id);
  }

  private submitTrade(event: Event, code: string): void {
    event.preventDefault();
    const form = this.tradeForm;
    const refs = this.cards.get(code);
    if (!form || form.code !== code || !refs) return;
    const typed = Number(refs.tradePrice.value);
    const lots = Number(refs.tradeLots.value);
    const checked = validateTradeInput({
      code,
      side: form.side,
      action: form.action,
      price: typed,
      lots,
      time: refs.tradeTime.value,
    });
    if (!checked.ok) {
      showTradeMsg(refs, checked.message);
      return;
    }
    if (checked.price !== typed) refs.tradePrice.value = String(checked.price);
    if (checked.action === 'close') {
      const cap = closableLots(this.state.trades, code, checked.side, form.editId);
      if (checked.lots > cap) {
        showTradeMsg(refs, '平倉張數超過未平倉');
        return;
      }
    }
    if (form.editId && !window.confirm('確定修改這筆成交？')) return;
    const fill: TradeFill = {
      id: form.editId || crypto.randomUUID(),
      code,
      side: checked.side,
      action: checked.action,
      price: checked.price,
      lots: checked.lots,
      time: checked.time,
      src: form.src,
    };
    this.tradeForm = null;
    this.handlers.onSaveTrade(fill);
  }
}

function actionWord(side: 'long' | 'short', action: 'open' | 'close'): string {
  if (action === 'open') return side === 'long' ? '買進' : '沖賣（先賣）';
  return side === 'long' ? '賣出' : '回補';
}

function showTradeMsg(refs: CardRefs, text: string): void {
  refs.tradeMsg.hidden = !text;
  setText(refs.tradeMsg, text);
}

function paintTradeSummary(
  refs: CardRefs,
  card: CardModel,
  state: ViewState,
  codeBook: CodeBook | null,
  onDelete: (id: string) => void,
  onEdit: (fill: TradeFill) => void,
): void {
  const coverLong = refs.tradeActions.querySelector<HTMLButtonElement>('.trade-close-long');
  const coverShort = refs.tradeActions.querySelector<HTMLButtonElement>('.trade-close-short');
  const longLots = codeBook?.positions.find((row) => row.side === 'long')?.lots ?? 0;
  const shortLots = codeBook?.positions.find((row) => row.side === 'short')?.lots ?? 0;
  if (coverLong) coverLong.hidden = longLots <= 0;
  if (coverShort) coverShort.hidden = shortLots <= 0;
  const feeNote = refs.trade.querySelector<HTMLElement>('.fee-always');
  if (feeNote) feeNote.hidden = !(codeBook?.positions.length || codeBook?.closed.length);

  refs.tradePos.replaceChildren();
  if (codeBook?.positions.length) {
    for (const pos of codeBook.positions) {
      const block = h('div', 'trade-open');
      const head = h('p', 'trade-open-head', `${pos.side === 'short' ? '空單' : '多單'} · 進場 ${formatPrice(pos.entry)} × ${formatInt(pos.lots)} 張`);
      block.append(head);
      if (card.price == null) block.append(h('p', 'trade-pnl', '未實現 —'));
      else {
        const share = pos.side === 'short' ? pos.entry - card.price : card.price - pos.entry;
        const line = h('p', 'trade-pnl');
        const shareEl = h('b', '', `${formatSigned(share)}／股`);
        const lotEl = h('b', '', `${formatSigned(share * 1000, 0)}／張`);
        setDir(shareEl, dirOf(share));
        setDir(lotEl, dirOf(share));
        line.append('未實現 ', shareEl, ' · ', lotEl);
        block.append(line);
        if (pos.lots !== 1) {
          const total = h('p', 'trade-pnl');
          const all = h('b', '', formatSigned(share * pos.lots * 1000, 0));
          setDir(all, dirOf(share));
          total.append('部位 ', all);
          block.append(total);
        }
      }
      refs.tradePos.append(block);
    }
  } else if (!state.tradesLive && state.showPrivate) {
    const fallback = state.status?.positions?.find((row) => row.code === card.code);
    if (fallback) {
      refs.tradePos.append(h('p', 'trade-fallback', `監控狀態：進場 ${formatPrice(fallback.entry)}`));
    }
  }

  refs.tradeClosed.replaceChildren();
  if (codeBook?.closed.length) {
    for (const row of codeBook.closed) {
      const line = h('p', 'trade-close');
      const pnl = h('b', '', `${formatSigned(row.pnlShare)}／股 · ${formatSigned(row.pnlNT, 0)}`);
      setDir(pnl, dirOf(row.pnlShare));
      line.append(
        `${row.time.slice(0, 5)} ${row.side === 'short' ? '空' : '多'} ${formatPrice(row.entry)} → ${formatPrice(row.exit)} × ${formatInt(row.lots)} 張 `,
      );
      line.append(pnl);
      refs.tradeClosed.append(line);
    }
    const total = h('p', 'trade-realized');
    const nt = h('b', '', formatSigned(codeBook.realizedNT, 0));
    setDir(nt, dirOf(codeBook.realizedNT));
    total.append('本日已實現 ', nt);
    refs.tradeClosed.append(total);
  }
  if (codeBook && codeBook.unmatchedLots > 0) {
    refs.tradeClosed.append(h('p', 'trade-warn', `有 ${formatInt(codeBook.unmatchedLots)} 張平倉沒有對應進場，未計入損益`));
  }

  refs.tradeFills.replaceChildren();
  for (const fill of codeBook?.fills ?? []) {
    const row = h('div', 'fill');
    const src = fill.src === 'bot' ? ' · 監控' : '';
    row.append(h('span', 'fill-text', `${fill.time} ${actionWord(fill.side, fill.action)} ${formatPrice(fill.price)} × ${formatInt(fill.lots)} 張${src}`));
    const edit = h('button', 'mini', '修改') as HTMLButtonElement;
    const del = h('button', 'mini mini-danger', '刪除') as HTMLButtonElement;
    edit.type = 'button';
    del.type = 'button';
    edit.addEventListener('click', () => onEdit(fill));
    del.addEventListener('click', () => onDelete(fill.id));
    row.append(edit, del);
    refs.tradeFills.append(row);
  }
}

function titleFor(state: ViewState, session: SessionInfo): string {
  if (session.urgent) return `${session.label} ${session.countdown}`;
  const cards = buildCards(
    state.quotes,
    state.showPrivate ? state.status : null,
    state.showPrivate,
    state.watchlist,
    state.names,
  );
  const bits = cards
    .filter((card) => card.price != null)
    .slice(0, 2)
    .map((card) => `${card.name} ${formatPrice(card.price)} ${formatPct(card.changePct)}`);
  return bits.length ? `${bits.join(' · ')} · 當沖` : '台股當沖監控';
}

interface TradeHooks {
  onOpen: (code: string, side: 'long' | 'short', action: 'open' | 'close') => void;
  onSubmit: (code: string, event: Event) => void;
  onCancel: () => void;
}

function mountCard(code: string, handlers: ViewHandlers, tradeHooks: TradeHooks): CardRefs {
  const root = h('article', 'card');
  root.dataset.code = code;
  const head = h('header', 'card-head');
  const id = h('div', 'card-id');
  const name = h('h2', 'card-name', code);
  const codeEl = h('span', 'card-code', code);
  id.append(name, codeEl);
  const badge = h('span', 'badge');
  badge.hidden = true;
  const alertPill = h('span', 'alert-pill');
  alertPill.hidden = true;
  const tag = h('span', 'tag-ai', 'AI追蹤中');
  tag.hidden = true;
  const up = h('button', 'tool', '上') as HTMLButtonElement;
  const down = h('button', 'tool', '下') as HTMLButtonElement;
  const remove = h('button', 'tool tool-remove', '移除') as HTMLButtonElement;
  up.type = 'button';
  down.type = 'button';
  remove.type = 'button';
  up.setAttribute('aria-label', `上移 ${code}`);
  down.setAttribute('aria-label', `下移 ${code}`);
  remove.setAttribute('aria-label', `移除 ${code}`);
  up.addEventListener('click', () => handlers.onMove(code, -1));
  down.addEventListener('click', () => handlers.onMove(code, 1));
  remove.addEventListener('click', () => handlers.onRemove(code));
  const tools = h('div', 'card-tools');
  tools.append(up, down, remove);
  const actions = h('div', 'card-actions');
  actions.append(tag, alertPill, badge, tools);
  head.append(id, actions);

  const price = h('div', 'card-price', '—');
  const change = h('div', 'card-change', '—');
  const time = h('div', 'card-time', '—');
  const priceBlock = h('div', 'price-block');
  priceBlock.append(price, change, time);

  const book = h('div', 'book');
  const pressureBid = h('span', 'pressure-bid');
  const pressureAsk = h('span', 'pressure-ask');
  const bar = h('div', 'pressure-bar');
  bar.append(pressureBid, pressureAsk);
  const force = h('div', 'pressure-force', '五檔力道 —');
  const depth = h('div', 'pressure-depth');
  const pressure = h('div', 'pressure');
  pressure.append(bar, force, depth);
  const bookWrap = h('div', 'book-wrap');
  bookWrap.append(book, pressure);

  const top = h('div', 'card-top');
  top.append(priceBlock, bookWrap);

  const open = h('b', '', '—');
  const high = h('b', '', '—');
  const low = h('b', '', '—');
  const vwap = h('b', '', '—');
  const vol = h('b', '', '—');
  const stats = h('div', 'stats');
  for (const [label, node] of [
    ['開', open],
    ['高', high],
    ['低', low],
    ['VWAP', vwap],
    ['量', vol],
  ] as const) {
    const cell = h('div', 'stat');
    cell.append(h('span', '', label), node);
    stats.append(cell);
  }

  const rangeLow = h('b', '', '—');
  const rangeHigh = h('b', '', '—');
  const rangeTop = h('div', 'range-top');
  const lowLabel = h('span');
  lowLabel.append('低 ', rangeLow);
  const highLabel = h('span');
  highLabel.append('高 ', rangeHigh);
  rangeTop.append(lowLabel, highLabel);
  const mkOpen = h('i', 'mk mk-open');
  const mkVwap = h('i', 'mk mk-vwap');
  const mkLast = h('i', 'mk mk-last');
  mkOpen.title = '開盤';
  mkVwap.title = 'VWAP';
  mkLast.title = '現價';
  const track = h('div', 'range-track');
  track.append(mkOpen, mkVwap, mkLast);
  const rangeCap = h('div', 'range-cap');
  const range = h('div', 'range');
  range.append(rangeTop, track, rangeCap);

  const chartHost = h('div', 'chart-box');
  chartHost.append(h('div', 'chart-empty', '尚無走勢'));
  const legend = h('div', 'legend');
  const adviceText = h('p');
  const advice = h('section', 'advice');
  advice.append(h('h3', '', '操作建議'), adviceText);
  advice.hidden = true;

  const trade = h('section', 'trade-panel');
  const tradePos = h('div', 'trade-pos');
  const tradeClosed = h('div', 'trade-closed');
  const tradeActions = h('div', 'trade-actions');
  const buy = h('button', 'trade-btn', '買進') as HTMLButtonElement;
  const sellShort = h('button', 'trade-btn', '沖賣（先賣）') as HTMLButtonElement;
  const coverLong = h('button', 'trade-btn trade-close-long', '賣出') as HTMLButtonElement;
  const coverShort = h('button', 'trade-btn trade-close-short', '回補') as HTMLButtonElement;
  buy.type = 'button';
  sellShort.type = 'button';
  coverLong.type = 'button';
  coverShort.type = 'button';
  coverLong.hidden = true;
  coverShort.hidden = true;
  buy.addEventListener('click', () => tradeHooks.onOpen(code, 'long', 'open'));
  sellShort.addEventListener('click', () => tradeHooks.onOpen(code, 'short', 'open'));
  coverLong.addEventListener('click', () => tradeHooks.onOpen(code, 'long', 'close'));
  coverShort.addEventListener('click', () => tradeHooks.onOpen(code, 'short', 'close'));
  tradeActions.append(buy, sellShort, coverLong, coverShort);
  const tradeForm = h('form', 'trade-form') as HTMLFormElement;
  tradeForm.hidden = true;
  const tradeTitle = h('p', 'trade-form-title', '買進');
  const tradePrice = h('input') as HTMLInputElement;
  const tradeTime = h('input') as HTMLInputElement;
  const tradeLots = h('input') as HTMLInputElement;
  tradePrice.type = 'number';
  tradePrice.inputMode = 'decimal';
  tradePrice.required = true;
  tradePrice.step = '0.01';
  tradePrice.min = '0';
  tradeTime.type = 'text';
  tradeTime.inputMode = 'numeric';
  tradeTime.maxLength = 8;
  tradeTime.required = true;
  tradeTime.spellcheck = false;
  tradeLots.type = 'number';
  tradeLots.inputMode = 'numeric';
  tradeLots.min = '1';
  tradeLots.max = '99';
  tradeLots.step = '1';
  tradeLots.value = '1';
  tradeLots.required = true;
  const priceLabel = h('label', 'trade-field');
  priceLabel.append(h('span', '', '價格'), tradePrice);
  const timeLabel = h('label', 'trade-field');
  timeLabel.append(h('span', '', '時間'), tradeTime);
  const lotsLabel = h('label', 'trade-field');
  lotsLabel.append(h('span', '', '張數'), tradeLots);
  const fields = h('div', 'trade-fields');
  fields.append(priceLabel, timeLabel, lotsLabel);
  const fee = h('p', 'fee', '價格依升降單位取整。');
  const formActions = h('div', 'trade-form-actions');
  const saveBtn = h('button', 'primary', '確定') as HTMLButtonElement;
  const cancelBtn = h('button', 'ghost', '取消') as HTMLButtonElement;
  saveBtn.type = 'submit';
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => tradeHooks.onCancel());
  formActions.append(saveBtn, cancelBtn);
  tradeForm.append(tradeTitle, fields, fee, formActions);
  tradeForm.addEventListener('submit', (event) => tradeHooks.onSubmit(code, event));
  const tradeMsg = h('p', 'trade-msg');
  tradeMsg.hidden = true;
  const tradeFills = h('div', 'trade-fills');
  const feeNote = h('p', 'fee fee-always', '未扣手續費與交易稅');
  trade.append(h('h3', '', '當沖紀錄'), tradePos, tradeClosed, feeNote, tradeActions, tradeForm, tradeMsg, tradeFills);
  priceBlock.append(trade);
  root.append(head, top, stats, range, chartHost, legend, advice);
  const chart = new ChartPane(chartHost);
  return {
    root,
    name,
    code: codeEl,
    badge,
    price,
    change,
    time,
    book,
    pressureBid,
    pressureAsk,
    force,
    depth,
    open,
    high,
    low,
    vwap,
    vol,
    range,
    rangeLow,
    rangeHigh,
    mkOpen,
    mkVwap,
    mkLast,
    rangeCap,
    chartHost,
    legend,
    advice,
    adviceText,
    tag,
    alertPill,
    tools,
    up,
    down,
    remove,
    chart,
    lastPrice: null,
    trade,
    tradePos,
    tradeClosed,
    tradeActions,
    tradeForm,
    tradeTitle,
    tradePrice,
    tradeTime,
    tradeLots,
    tradeMsg,
    tradeFills,
    tradeSig: '',
    formKey: '',
  };
}

function paintCard(
  refs: CardRefs,
  card: CardModel,
  state: ViewState,
  ymd: { y: number; m: number; d: number },
  bookStatus: StatusPayload | null,
): void {
  setText(refs.name, card.name);
  setText(refs.code, card.code);
  refs.root.classList.toggle('is-tracked', card.tracked);
  refs.tag.hidden = !card.tracked;
  refs.tools.hidden = !card.inWatch;
  refs.up.disabled = !card.canUp;
  refs.down.disabled = !card.canDown;
  const related = sortAlerts(
    state.showPrivate ? state.status?.alerts?.filter((alert) => (alert.code || '').toUpperCase() === card.code) : undefined,
    ymd,
  );
  refs.alertPill.hidden = related.length === 0;
  if (related.length) {
    const latest = related[0];
    const count = related.length > 1 ? `${related.length} 則 · ` : '';
    setText(refs.alertPill, `${count}${latest.ts}`);
    refs.alertPill.title = alertBody(latest.text, latest.code);
  }
  const action = actionOf(card);
  refs.badge.hidden = !action;
  if (action) {
    refs.badge.className = `badge ${action.tone}`;
    setText(refs.badge, action.label);
  }
  if (refs.lastPrice != null && card.price != null && card.price !== refs.lastPrice) {
    flash(refs.price, card.price > refs.lastPrice ? 'up' : 'down');
  }
  refs.lastPrice = card.price;
  setText(refs.price, formatPrice(card.price));
  setDir(refs.price, card.dir);
  setText(refs.change, card.change == null ? '—' : `${formatSigned(card.change)}  ${formatPct(card.changePct)}`);
  setDir(refs.change, card.dir);
  setText(refs.time, card.synthetic ? `${card.time || '—'} · 買賣中價` : card.time || '—');
  paintBook(refs, card);
  setText(refs.open, formatPrice(card.open));
  setText(refs.high, formatPrice(card.high));
  setText(refs.low, formatPrice(card.low));
  setText(refs.vwap, formatPrice(card.vwap));
  setText(refs.vol, formatLots(card.volume));
  paintRange(refs, card);

  const live = card.price != null && card.time ? { time: card.time, price: card.price } : null;
  const ticks = state.showPrivate ? state.status?.ticks?.[card.code] : undefined;
  const series = buildSeries(ticks, state.trail.get(card.code) ?? [], live, ymd);
  refs.chartHost.classList.toggle('has-data', series.length > 0);
  const showLevels = state.showPrivate || state.tradesLive;
  const lines = levelLines(card.vwap, showLevels ? positionFor(bookStatus, card.code) : undefined, showLevels);
  refs.chart.update(series, lines, card.dir);
  refs.legend.replaceChildren(
    ...lines.map((line) => {
      const item = h('span', 'legend-item');
      const sw = h('i', 'swatch');
      sw.style.background = line.color;
      item.append(sw, document.createTextNode(`${line.title} ${formatPrice(line.price)}`));
      return item;
    }),
  );
  refs.legend.hidden = lines.length === 0;
  refs.advice.hidden = !card.advice;
  setText(refs.adviceText, card.advice || '');
}

function paintBook(refs: CardRefs, card: CardModel): void {
  const asks = card.asks.slice(0, 5);
  const bids = card.bids.slice(0, 5);
  refs.book.replaceChildren();
  if (!asks.length && !bids.length) {
    refs.book.append(h('p', 'book-empty', '五檔暫無'));
  } else {
    const max = Math.max(1, ...asks.map((level) => level.vol), ...bids.map((level) => level.vol));
    const frag = document.createDocumentFragment();
    [...asks].reverse().forEach((level, index) => {
      frag.append(bookRow('ask', `賣${asks.length - index}`, level.price, level.vol, max));
    });
    bids.forEach((level, index) => frag.append(bookRow('bid', `買${index + 1}`, level.price, level.vol, max)));
    refs.book.append(frag);
  }
  const bid = card.bidTotal ?? 0;
  const ask = card.askTotal ?? 0;
  const total = bid + ask;
  const bidPct = total > 0 ? (bid / total) * 100 : 50;
  refs.pressureBid.style.width = `${bidPct}%`;
  refs.pressureAsk.style.width = `${100 - bidPct}%`;
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;
  setText(refs.force, total > 0 ? `五檔力道 買 ${Math.round(bidPct)}% · 賣 ${Math.round(100 - bidPct)}%` : '五檔力道 —');
  const depth = `委買 ${formatInt(card.bidTotal)} · 委賣 ${formatInt(card.askTotal)}`;
  setText(refs.depth, spread == null ? depth : `${depth} · 價差 ${formatPrice(spread)}`);
}

function bookRow(side: 'ask' | 'bid', label: string, price: number, vol: number, max: number): HTMLElement {
  const row = h('div', `ob-row ${side}`);
  const track = h('span', 'ob-track');
  const fill = h('span', 'ob-fill');
  fill.style.width = `${max > 0 ? (vol / max) * 100 : 0}%`;
  track.append(fill);
  row.append(h('span', 'ob-lv', label), h('span', 'ob-px', formatPrice(price)), track, h('span', 'ob-vol', formatInt(vol)));
  return row;
}

function paintRange(refs: CardRefs, card: CardModel): void {
  const low = card.low;
  const high = card.high;
  refs.range.hidden = low == null || high == null;
  if (low == null || high == null) return;
  setText(refs.rangeLow, formatPrice(low));
  setText(refs.rangeHigh, formatPrice(high));
  placeMark(refs.mkOpen, card.open, low, high);
  placeMark(refs.mkVwap, card.vwap, low, high);
  placeMark(refs.mkLast, card.price, low, high);
  refs.mkLast.dataset.dir = card.dir;
  const bits: string[] = [];
  if (card.open != null) bits.push(`開 ${formatPrice(card.open)}`);
  if (card.price != null) bits.push(`現價 ${formatPrice(card.price)}`);
  if (card.vwap != null) bits.push(`VWAP ${formatPrice(card.vwap)}`);
  setText(refs.rangeCap, bits.join(' · '));
}

function placeMark(node: HTMLElement, value: number | null, low: number, high: number): void {
  if (value == null) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  node.style.left = `${rangePct(value, low, high)}%`;
}

function mountPosition(): PosRefs {
  const root = h('article', 'position');
  const head = h('div', 'pos-head');
  const side = h('span', 'pos-side');
  const title = h('strong', 'pos-title');
  const qty = h('span', 'pos-qty');
  head.append(side, title, qty);
  const grid = h('div', 'pos-metrics');
  const entry = metric('進場');
  const live = metric('現價');
  const share = metric('每股');
  const lot = metric('每張');
  const total = metric('部位');
  const stop = metric('停損');
  const target = metric('目標');
  grid.append(entry.cell, live.cell, share.cell, lot.cell, total.cell, stop.cell, target.cell);
  const warn = h('p', 'warn-line');
  warn.hidden = true;
  const chips = h('div', 'chips');
  const note = h('p', 'note');
  root.append(head, grid, warn, chips, note);
  return {
    root,
    side,
    title,
    qty,
    entry: entry.value,
    live: live.value,
    share: share.value,
    lot: lot.value,
    total: total.value,
    stop: stop.value,
    target: target.value,
    warn,
    chips,
    note,
  };
}

function metric(label: string): { cell: HTMLElement; value: HTMLElement } {
  const cell = h('div', 'metric');
  const value = h('b', '');
  cell.append(h('span', '', label), value);
  return { cell, value };
}

function paintPosition(refs: PosRefs, view: PositionView): void {
  refs.side.className = `pos-side ${view.side}`;
  setText(refs.side, view.sideLabel);
  setText(refs.title, `${view.name} ${view.code}`);
  setText(refs.qty, view.qty == null ? '張數 —' : `${formatInt(view.qty)} 張`);
  setText(refs.entry, formatPrice(view.entry));
  setText(refs.live, formatPrice(view.price));
  setText(refs.share, formatSigned(view.pnlShare));
  setDir(refs.share, dirOf(view.pnlShare));
  setText(refs.lot, formatSigned(view.pnlLot, 0));
  setDir(refs.lot, dirOf(view.pnlLot));
  setText(refs.total, view.pnlPos == null ? '—' : formatSigned(view.pnlPos, 0));
  setDir(refs.total, dirOf(view.pnlPos));
  setText(refs.stop, distText('停損', view.stopDist, view.stop));
  setText(refs.target, distText('目標', view.targetDist, view.target));
  refs.warn.hidden = !view.warn;
  setText(refs.warn, view.warn || '');
  refs.root.classList.toggle('is-near', view.near || view.past);
  refs.root.classList.toggle('is-past', view.past);
  refs.chips.replaceChildren(
    ...view.levels.map((level) => h('span', level === view.nearest ? 'chip on' : 'chip', formatPrice(level))),
  );
  refs.chips.hidden = view.levels.length === 0;
  refs.note.hidden = !view.note;
  setText(refs.note, view.note);
}

function distText(label: string, dist: number | null, level: number | null): string {
  if (dist == null || level == null) return '—';
  const at = formatPrice(level);
  if (dist < 0) return `已過 ${formatPrice(Math.abs(dist))}（${at}）`;
  return `距${label} ${formatPrice(dist)}（${at}）`;
}
