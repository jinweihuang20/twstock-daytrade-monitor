import assert from 'node:assert/strict';
import { readConfig, sanitizeApiBase } from '../src/config.ts';
import { formatPct, formatPrice, formatSigned, isNearStop, isStale } from '../src/format.ts';
import { getSession, quotePollMs, taipeiAt } from '../src/market.ts';
import { alertBody, alertChip, buildCards, buildPositions, buildTrades, listCards } from '../src/model.ts';
import { roundToTick, tickSize } from '../src/ticks.ts';
import { closableLots, deriveDay, mergeTrades, overlayTradeStatus, validateTradeInput } from '../src/trades.ts';
import type { TradeFill } from '../src/types.ts';
import { shouldAdoptWatchlist, watchPayload } from '../src/watchlist.ts';
import {
  chunkSymbols,
  parseLevels,
  parseMisItem,
  rememberMarkets,
  resolveLast,
  selectQuotes,
  symbolsFor,
} from '../src/quote.ts';
import { buildSeries } from '../src/series.ts';
import { loadTrail, saveTrail } from '../src/trail.ts';
import { moveCode, saveWatchlist, watchError } from '../src/watchlist.ts';
import worker, { parseExCh, parseTradesBody, parseWatchlistBody } from '../worker/src/index.ts';
import type { Quote, StatusPayload } from '../src/types.ts';

function mem() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

check('價格格式', () => {
  assert.equal(formatPrice(555.5), '555.5');
  assert.equal(formatPrice(572.8), '572.8');
  assert.equal(formatPrice(36001.04), '36,001.04');
  assert.equal(formatPrice(323.5), '323.5');
  assert.equal(formatPct(-8.181818), '-8.18%');
  assert.equal(formatPct(0.4), '+0.40%');
  assert.equal(formatSigned(15.5), '+15.5');
  assert.equal(formatSigned(-49.5), '-49.5');
  assert.equal(formatSigned(15500, 0), '+15,500');
  assert.equal(formatSigned(1000, 0), '+1,000');
});

check('沒有成交價時用買賣中價', () => {
  const mid = resolveLast({ z: '-', b: '100_99_', g: '1_1_', a: '102_103_', f: '1_1_' });
  assert.equal(mid.price, 101);
  assert.equal(mid.synthetic, true);
  const last = resolveLast({ z: '555.50' });
  assert.equal(last.price, 555.5);
  assert.equal(last.synthetic, false);
  const bidOnly = resolveLast({ z: '-', b: '10_', g: '3_' });
  assert.equal(bidOnly.price, 10);
  assert.deepEqual(parseLevels('556_557_558_559_560_', '20_30_40_10_5_').map((l) => l.price), [556, 557, 558, 559, 560]);
  const quote = parseMisItem({ c: '3037', n: '欣興', z: '-', y: '605', b: '555_', g: '8_', a: '556_', f: '9_', t: '12:30:00' });
  assert.equal(quote?.price, 555.5);
  assert.equal(quote?.synthetic, true);
  assert.equal(quote?.key, '3037');
  const taiex = parseMisItem({ c: '0000', ch: 't00.tw', n: '加權指數', z: '36001.04', y: '37030.49' });
  assert.equal(taiex?.key, 'TAIEX');
});

check('空單損益與停損距離', () => {
  assert.equal(isNearStop(559.5, 561), true);
  assert.equal(isNearStop(555.5, 561), false);
  assert.equal(isNearStop(562.6, 561), false);
  const quote = {
    key: '3037',
    code: '3037',
    name: '欣興',
    market: 'tse' as const,
    price: 555.5,
    synthetic: false,
    prev: 605,
    open: 599,
    high: 605,
    low: 545,
    volume: 22653,
    time: '12:30:00',
    bids: [],
    asks: [],
  } satisfies Quote;
  const status: StatusPayload = {
    positions: [{ code: '3037', side: 'short', entry: 571, qty_lots: 1, stop: 561, target: 550, levels: [550, 555, 561] }],
    closed_trades: [{ code: '3037', side: 'short', entry: 595, exit: 582, pnl_per_share: 13 }],
  };
  const [pos] = buildPositions(status, [{ ...quote, change: null, changePct: null, dir: 'down', vwap: null, bidTotal: null, askTotal: null, advice: null, action: null }]);
  assert.equal(pos.pnlShare, 15.5);
  assert.equal(pos.pnlLot, 15500);
  assert.equal(pos.stopDist, 5.5);
  assert.equal(pos.targetDist, 5.5);
  assert.equal(pos.near, false);
  const near = buildPositions(
    { positions: [{ code: '3037', side: 'short', entry: 571, stop: 561, target: 550 }] },
    [{ ...quote, price: 560, change: null, changePct: null, dir: 'down', vwap: null, bidTotal: null, askTotal: null, advice: null, action: null }],
  )[0];
  assert.equal(near.near, true);
  assert.equal(near.stopDist, 1);
  const summary = buildTrades(status.closed_trades);
  assert.equal(summary.totalShare, 13);
  assert.equal(summary.totalNT, 13000);
  assert.equal(summary.assumedLots, true);
});

check('交易時段與回補', () => {
  const noon = taipeiAt(2026, 12, 15, 12, 42, 0);
  const regular = getSession(noon);
  assert.equal(regular.phase, 'regular');
  assert.equal(regular.marketOpen, true);
  assert.equal(regular.label, '距強制回補');
  assert.equal(regular.countdown, '00:43:00');
  assert.equal(regular.urgent, false);
  assert.equal(quotePollMs(noon), 5000);
  const soon = getSession(taipeiAt(2026, 12, 15, 13, 20, 0));
  assert.equal(soon.urgent, true);
  assert.equal(soon.phase, 'regular');
  const cover = getSession(taipeiAt(2026, 12, 15, 13, 25, 0));
  assert.equal(cover.phase, 'cover');
  assert.equal(cover.marketOpen, true);
  assert.equal(cover.label, '強制回補');
  const closed = getSession(taipeiAt(2026, 12, 15, 13, 30, 0));
  assert.equal(closed.marketOpen, false);
  assert.equal(closed.phase, 'closed');
  assert.equal(quotePollMs(closed ? taipeiAt(2026, 12, 15, 13, 30, 0) : noon), 60000);
  assert.equal(getSession(taipeiAt(2026, 12, 15, 8, 59, 0)).phase, 'preopen');
  assert.equal(getSession(taipeiAt(2026, 12, 15, 9, 0, 0)).phase, 'regular');
  assert.equal(getSession(taipeiAt(2026, 12, 19, 12, 0, 0)).phase, 'weekend');
  assert.equal(isStale(Date.now() - 121_000, Date.now()), true);
  assert.equal(isStale(Date.now() - 10_000, Date.now()), false);
});

check('走勢合併', () => {
  const points = buildSeries(
    [['10:01:56', 554.5, 100], ['09:58:01', 561.5, 90]],
    [{ time: '12:30:00', price: 555.5 }],
    { time: '12:30:00', price: 555 },
    { y: 2026, m: 12, d: 15 },
  );
  assert.deepEqual(points.map((p) => p.value), [561.5, 554.5, 555]);
  assert.ok(points[0].time < points[1].time && points[1].time < points[2].time);
});

check('設定與代碼', () => {
  const storage = mem();
  const first = readConfig({ search: '?mock=1&api=https://demo.workers.dev/', hash: '#k=view-key' }, storage, '');
  assert.equal(first.mock, true);
  assert.equal(first.apiBase, 'https://demo.workers.dev');
  assert.equal(first.viewKey, 'view-key');
  const second = readConfig({ search: '', hash: '' }, storage, 'https://fallback.workers.dev');
  assert.equal(second.viewKey, 'view-key');
  assert.equal(second.apiBase, 'https://demo.workers.dev');
  assert.equal(second.mock, false);
  assert.equal(sanitizeApiBase('javascript:alert(1)'), '');
  const near = readConfig({ search: '?mock=1&near=1', hash: '' }, mem(), '');
  assert.equal(near.nearStop, true);
  assert.equal(readConfig({ search: '?near=1', hash: '' }, mem(), '').nearStop, false);
  const symbols = parseExCh('tse_3037.tw|tse_2327.tw|tse_t00.tw|otc_o00.tw|TSE_2330.TW|otc_00878.tw');
  assert.equal(symbols.ok, true);
  if (symbols.ok) {
    assert.deepEqual(symbols.symbols, [
      'tse_3037.tw',
      'tse_2327.tw',
      'tse_t00.tw',
      'otc_o00.tw',
      'tse_2330.tw',
      'otc_00878.tw',
    ]);
  }
  assert.equal(parseExCh('2330').ok, false);
  assert.equal(parseExCh('us_aapl.us').ok, false);
  assert.equal(parseExCh('tse_3037.tw|bad').ok, false);
  assert.equal(parseExCh('tse_233.tw').ok, false);
  assert.equal(parseExCh('tse_1234567.tw').ok, false);
  assert.equal(parseExCh('otc_ab12.tw').ok, true);
  const twenty = Array.from({ length: 20 }, (_, i) => `tse_${String(1000 + i)}.tw`).join('|');
  const twentyOne = `${twenty}|tse_2000.tw`;
  assert.equal(parseExCh(twenty).ok, true);
  assert.equal(parseExCh(twentyOne).ok, false);
});

check('觀察清單與市場', () => {
  const storage = mem();
  assert.equal(watchError('', ['3037']), '請輸入股票代號。');
  assert.equal(watchError('12', []), '請輸入 4 到 6 碼英數代號，例如 2330、6488 或 00878。');
  assert.equal(watchError('2330', ['2330']), '2330 已在觀察清單。');
  assert.equal(watchError('00878', ['3037']), null);
  const saved = saveWatchlist(storage, ['3037', '3037', '2330', 'bad']);
  assert.deepEqual(saved, ['3037', '2330']);
  assert.deepEqual(moveCode(saved, '2330', -1), ['2330', '3037']);
  assert.deepEqual(moveCode(['3037'], '3037', -1), ['3037']);
  const slots = listCards(['3037', '2327'], {
    stocks: { '6488': { name: '環球晶', action: 'short', advice: '做空' }, '00878': { name: '國泰永續高股息' } },
    positions: [{ code: '2317', side: 'long', entry: 180 }],
  });
  assert.deepEqual(slots.map((slot) => slot.code), ['3037', '2327', '6488', '00878', '2317']);
  assert.equal(slots[0].inWatch, true);
  assert.equal(slots[0].canUp, false);
  assert.equal(slots[2].tracked, true);
  assert.equal(slots[2].inWatch, false);
  const listed = {
    key: '2330',
    code: '2330',
    name: '台積電',
    market: 'tse' as const,
    price: 1064,
    synthetic: false,
    prev: 1080,
    open: null,
    high: null,
    low: null,
    volume: 10,
    time: '12:30:00',
    bids: [],
    asks: [],
  } satisfies Quote;
  const emptyOtc = { ...listed, market: 'otc' as const, name: '', price: null, synthetic: false, volume: null };
  const picked = selectQuotes([emptyOtc, listed]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].market, 'tse');
  assert.equal(picked[0].name, '台積電');
  const cached = rememberMarkets(['2330', '6488'], [listed], {});
  assert.equal(cached['2330'].market, 'tse');
  assert.equal(cached['6488'], undefined);
  const symbols = symbolsFor(['2330', '6488'], { '2330': { market: 'tse', name: '台積電' } });
  assert.deepEqual(symbols, ['tse_t00.tw', 'otc_o00.tw', 'tse_2330.tw', 'tse_6488.tw', 'otc_6488.tw']);
  assert.deepEqual(chunkSymbols(symbols, 20).length, 1);
  assert.equal(chunkSymbols(Array.from({ length: 21 }, (_, i) => `tse_${1000 + i}.tw`)).length, 2);
  const cards = buildCards(new Map([['3037', listed]]), { stocks: { '6488': { action: 'short', advice: '續空' } } }, true, ['3037']);
  const own = cards.find((card) => card.code === '3037');
  const tracked = cards.find((card) => card.code === '6488');
  assert.equal(own?.advice, null);
  assert.equal(own?.action, null);
  assert.equal(tracked?.tracked, true);
  assert.equal(tracked?.action, 'short');
  assert.equal(tracked?.advice, '續空');
  const trailStore = mem();
  saveTrail(trailStore, '2026-12-15', new Map([['00878', [{ time: '10:01:00', price: 21.86 }]]]));
  const loaded = loadTrail(trailStore, '2026-12-15');
  assert.equal(loaded.get('00878')?.[0].price, 21.86);
  assert.equal(loadTrail(trailStore, '2026-12-16').size, 0);
});

function fill(partial: Partial<TradeFill> & Pick<TradeFill, 'id' | 'time'>): TradeFill {
  return {
    code: '3037',
    side: 'short',
    action: 'open',
    price: 571,
    lots: 1,
    src: 'web',
    ...partial,
  };
}

check('警示名稱與升降單位', () => {
  const alert = { ts: '12:22', code: '3037', name: '欣興', text: '3037 欣興｜跌破 555，空單續抱' };
  assert.equal(alertChip(alert), '3037 欣興');
  assert.equal(alertChip({ ts: '12:22', code: '2330', text: '2330 台積電｜不追' }, '台積電'), '2330 台積電');
  assert.equal(alertChip({ ts: '12:22', code: '6488', text: '反彈不過' }), '6488');
  assert.equal(alertBody(alert.text, '3037'), '跌破 555，空單續抱');
  assert.equal(alertBody('跌破 555', '3037'), '跌破 555');
  assert.equal(alertBody('3037 欣興｜', '3037'), '3037 欣興｜');
  assert.equal(roundToTick(555.5), 556);
  assert.equal(roundToTick(323.5), 323.5);
  assert.equal(roundToTick(1064), 1065);
  assert.equal(roundToTick(21.86), 21.85);
  assert.equal(roundToTick(10.03), 10.05);
  assert.equal(tickSize(9.5), 0.01);
  assert.equal(tickSize(5000), 10);
  const checked = validateTradeInput({ code: '3037', side: 'short', action: 'open', price: 555.5, lots: 1, time: '09:46' });
  assert.equal(checked.ok, true);
  if (checked.ok) {
    assert.equal(checked.price, 556);
    assert.equal(checked.time, '09:46:00');
  }
  assert.equal(validateTradeInput({ code: '3037', side: 'long', action: 'open', price: 10, lots: 0, time: '09:00:00' }).ok, false);
});

check('成交損益與合併', () => {
  const opens = [
    fill({ id: 'open-595', time: '09:12:00', price: 595 }),
    fill({ id: 'open-571', time: '09:46:00', price: 571 }),
    fill({ id: 'close-582', time: '10:01:00', action: 'close', price: 582 }),
  ];
  const book = deriveDay(opens);
  assert.equal(book.closed.length, 1);
  assert.equal(book.closed[0].entry, 595);
  assert.equal(book.closed[0].pnlShare, 13);
  assert.equal(book.closed[0].pnlNT, 13000);
  assert.equal(book.realizedNT, 13000);
  assert.equal(book.positions.length, 1);
  assert.equal(book.positions[0].entry, 571);
  assert.equal(book.positions[0].lots, 1);
  assert.equal(closableLots(opens, '3037', 'short'), 1);
  assert.equal(closableLots(opens, '3037', 'short', 'close-582'), 2);

  const fifo = deriveDay([
    fill({ id: 'a', code: '2330', side: 'long', time: '09:00:00', price: 100 }),
    fill({ id: 'b', code: '2330', side: 'long', time: '09:05:00', price: 120 }),
    fill({ id: 'c', code: '2330', side: 'long', action: 'close', time: '09:10:00', price: 110 }),
  ]);
  assert.equal(fifo.closed[0].entry, 100);
  assert.equal(fifo.closed[0].pnlShare, 10);
  assert.equal(fifo.closed[0].pnlNT, 10000);
  assert.equal(fifo.positions[0].entry, 120);

  const two = overlayTradeStatus(null, [fill({ id: 's', time: '09:01:00', price: 571, lots: 2 })]);
  const [pos] = buildPositions(two, [
    {
      code: '3037',
      name: '欣興',
      price: 555.5,
      synthetic: false,
      prev: null,
      change: null,
      changePct: null,
      dir: 'down',
      open: null,
      high: null,
      low: null,
      volume: null,
      vwap: null,
      time: '',
      bids: [],
      asks: [],
      bidTotal: null,
      askTotal: null,
      advice: null,
      action: null,
      tracked: false,
      inWatch: true,
      canUp: false,
      canDown: false,
    },
  ]);
  assert.equal(pos.side, 'short');
  assert.equal(pos.entry, 571);
  assert.equal(pos.qty, 2);
  assert.equal(pos.pnlShare, 15.5);
  assert.equal(pos.pnlLot, 15500);
  assert.equal(pos.pnlPos, 31000);
  const summary = buildTrades(overlayTradeStatus(null, opens).closed_trades);
  assert.equal(summary.totalNT, 13000);
  assert.equal(summary.assumedLots, false);

  const bot = fill({ id: 'bot-trade1', time: '10:00:00', price: 570, src: 'bot' });
  const web = fill({ id: 'web-trade1', time: '10:01:00', side: 'long', price: 100 });
  const added = fill({ id: 'web-trade2', code: '2327', time: '10:02:00', side: 'long', price: 50 });
  const merged = mergeTrades([bot, web], [{ ...web, price: 101 }, added], ['web-trade1', 'web-trade2'], []);
  assert.deepEqual(
    merged.map((row) => [row.id, row.price]),
    [
      ['bot-trade1', 570],
      ['web-trade1', 101],
      ['web-trade2', 50],
    ],
  );
  assert.equal(merged[0].src, 'bot');
  const kept = mergeTrades([bot, web], [{ ...web, price: 101 }], [], ['web-trade1']);
  assert.deepEqual(kept.map((row) => row.id), ['bot-trade1']);
});

check('觀察清單同步', () => {
  assert.equal(shouldAdoptWatchlist(false, 10), true);
  assert.equal(shouldAdoptWatchlist(true, 10), false);
  assert.equal(shouldAdoptWatchlist(false, 0), false);
  const pending = watchPayload(['3037', '6488'], { '3037': { market: 'tse', name: '欣興' } });
  assert.deepEqual(pending.codes, [{ code: '3037', ex: 'tse', name: '欣興' }]);
  assert.deepEqual(pending.pending, ['6488']);
  const longName = watchPayload(['2330'], {
    '2330': { market: 'tse', name: '一二三四五六七八九十一二三四五六七八九十一' },
  });
  assert.equal(longName.codes[0].name?.length, 20);
  const parsed = parseWatchlistBody({
    codes: [
      { code: '2330', ex: 'tse', name: '台積電' },
      { code: '2330', ex: 'otc', name: '重複' },
      { code: '6488', ex: 'otc' },
    ],
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.codes, [
      { code: '2330', ex: 'tse', name: '台積電' },
      { code: '6488', ex: 'otc' },
    ]);
  }
  assert.equal(parseWatchlistBody({ codes: [{ code: '2330', ex: 'us' }] }).ok, false);
  assert.equal(parseWatchlistBody({ codes: [{ code: '12', ex: 'tse' }] }).ok, false);
  assert.equal(parseWatchlistBody({ codes: [{ code: '2330', ex: 'tse', name: '一二三四五六七八九十一二三四五六七八九十一' }] }).ok, false);
  assert.equal(parseWatchlistBody({ codes: Array.from({ length: 31 }, (_, i) => ({ code: String(1000 + i), ex: 'tse' })) }).ok, false);
  const trades = parseTradesBody({
    trades: [
      { id: 'trade-0001', code: '3037', side: 'short', action: 'open', price: 571, lots: 1, time: '12:36', src: 'web' },
      { id: 'trade-0001', code: '3037', side: 'short', action: 'open', price: 572, lots: 1, time: '12:36:05', src: 'bot' },
    ],
  });
  assert.equal(trades.ok, true);
  if (trades.ok) {
    assert.equal(trades.trades.length, 1);
    assert.equal(trades.trades[0].price, 572);
    assert.equal(trades.trades[0].time, '12:36:05');
    assert.equal(trades.trades[0].src, 'bot');
  }
  assert.equal(parseTradesBody({ trades: [{ id: 'trade-0001', code: '3037', side: 'short', action: 'open', price: 1, lots: 0, time: '12:36:05', src: 'web' }] }).ok, false);
  assert.equal(parseTradesBody({ trades: [{ id: 'x', code: '3037', side: 'up', action: 'open', price: 1, lots: 1, time: '12:36:05', src: 'web' }] }).ok, false);
});

function memoryDb() {
  const rows = new Map<string, string>();
  return {
    prepare(sql: string) {
      const state = { args: [] as unknown[] };
      const api = {
        bind(...args: unknown[]) {
          state.args = args;
          return api;
        },
        async run() {
          if (sql.includes('INSERT')) rows.set(String(state.args[0]), String(state.args[1]));
          return { success: true };
        },
        async first(column?: string) {
          if (!sql.includes('SELECT')) return null;
          const value = rows.get(String(state.args[0]));
          if (value == null) return null;
          return column ? value : { value };
        },
      };
      return api;
    },
  };
}

async function checkAsync(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

const env = { STATUS_DB: memoryDb(), WRITE_KEY: 'write-secret', VIEW_KEY: 'view-secret' };

async function call(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`https://worker.test${path}`, init), env as never, {} as never);
}

await checkAsync('觀察清單與成交路由', async () => {
  const denied = await call('/watchlist');
  assert.equal(denied.status, 401);
  const missing = await call('/watchlist?k=view-secret');
  assert.equal(missing.status, 200);
  assert.deepEqual(await missing.json(), { codes: [], updated: 0 });
  const put = await call('/watchlist?k=view-secret', {
    method: 'PUT',
    body: JSON.stringify({
      codes: [
        { code: '2330', ex: 'tse', name: '台積電' },
        { code: '2330', ex: 'otc' },
      ],
    }),
  });
  assert.equal(put.status, 200);
  const stored = (await put.json()) as { codes: { code: string }[]; updated: number };
  assert.equal(stored.codes.length, 1);
  assert.equal(stored.codes[0].code, '2330');
  assert.ok(stored.updated > 0);
  const byWrite = await call('/watchlist', { headers: { Authorization: 'Bearer write-secret' } });
  assert.equal(byWrite.status, 200);
  const writePut = await call('/watchlist', {
    method: 'PUT',
    headers: { Authorization: 'Bearer write-secret' },
    body: JSON.stringify({ codes: [] }),
  });
  assert.equal(writePut.status, 401);
  const opt = await call('/watchlist', { method: 'OPTIONS' });
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get('access-control-allow-origin'), '*');
  assert.match(opt.headers.get('access-control-allow-methods') || '', /PUT/);

  const noDate = await call('/trades?k=view-secret');
  assert.equal(noDate.status, 400);
  const empty = await call('/trades?date=20261216', { headers: { Authorization: 'Bearer write-secret' } });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { date: '20261216', trades: [], updated: 0 });
  const save = await call('/trades?date=20261216&k=view-secret', {
    method: 'PUT',
    body: JSON.stringify({
      trades: [
        { id: 'trade-0001', code: '3037', side: 'short', action: 'open', price: 571, lots: 1, time: '09:46:20', src: 'web' },
        { id: 'bot-trade01', code: '2330', side: 'long', action: 'close', price: 1064, lots: 1, time: '11:10:05', src: 'bot' },
      ],
    }),
  });
  assert.equal(save.status, 200);
  const again = (await (await call('/trades?date=20261216&k=view-secret')).json()) as { trades: { src: string }[] };
  assert.equal(again.trades.length, 2);
  assert.equal(again.trades[1].src, 'bot');
  const bad = await call('/trades?date=20261216&k=view-secret', {
    method: 'PUT',
    body: JSON.stringify({ trades: [{ id: 'trade-0001', code: '3037', side: 'short', action: 'open', price: 0, lots: 1, time: '09:46:20', src: 'web' }] }),
  });
  assert.equal(bad.status, 400);
});

console.log('all passed');
