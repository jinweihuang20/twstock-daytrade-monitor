import assert from 'node:assert/strict';
import { readConfig, sanitizeApiBase } from '../src/config.ts';
import { formatPct, formatPrice, formatSigned, isNearStop, isStale } from '../src/format.ts';
import { getSession, quotePollMs, taipeiAt } from '../src/market.ts';
import { buildPositions, buildTrades } from '../src/model.ts';
import { parseLevels, parseMisItem, resolveLast } from '../src/quote.ts';
import { buildSeries } from '../src/series.ts';
import { parseExCh } from '../worker/src/index.ts';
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
  const symbols = parseExCh('tse_3037.tw|tse_2327.tw|tse_t00.tw|otc_o00.tw|TSE_2330.TW');
  assert.equal(symbols.ok, true);
  if (symbols.ok) assert.deepEqual(symbols.symbols, ['tse_3037.tw', 'tse_2327.tw', 'tse_t00.tw', 'otc_o00.tw', 'tse_2330.tw']);
  assert.equal(parseExCh('2330').ok, false);
  assert.equal(parseExCh('us_aapl.us').ok, false);
  assert.equal(parseExCh('tse_3037.tw|bad').ok, false);
});

console.log('all passed');
