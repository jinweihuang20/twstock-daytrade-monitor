export interface Env {
  STATUS_DB: D1Database;
  WRITE_KEY?: string;
  VIEW_KEY?: string;
}

const MAX_BODY = 64 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_SYMBOLS = 20;
const MAX_EX_CH = 800;
/** Listed/OTC codes are 4–6 alphanumeric. t00 and o00 are the index channels. */
const SYMBOL = /^(tse|otc)_([a-z0-9]{4,6}|t00|o00)\.tw$/;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function parseExCh(
  raw: string | null,
): { ok: true; exCh: string; symbols: string[] } | { ok: false; message: string } {
  if (!raw || !raw.trim()) return { ok: false, message: '缺少 ex_ch' };
  if (raw.length > MAX_EX_CH) return { ok: false, message: 'ex_ch 過長' };
  const parts = raw
    .split('|')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) return { ok: false, message: '缺少 ex_ch' };
  if (parts.length > MAX_SYMBOLS) return { ok: false, message: '一次最多 20 個代號' };
  for (const part of parts) {
    if (!SYMBOL.test(part)) return { ok: false, message: '僅接受 tse_ 或 otc_ 的 4 到 6 碼代號' };
  }
  const symbols = [...new Set(parts)];
  return { ok: true, symbols, exCh: symbols.join('|') };
}

function cors(headers: Headers, request: Request): void {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  headers.set(
    'Access-Control-Allow-Headers',
    request.headers.get('Access-Control-Request-Headers') || 'Authorization, Content-Type',
  );
  headers.set('Access-Control-Max-Age', '86400');
}

function json(request: Request, data: unknown, status = 200, extra?: Record<string, string>): Response {
  const headers = new Headers(extra);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', extra?.['Cache-Control'] || 'no-store');
  cors(headers, request);
  return new Response(JSON.stringify(data), { status, headers });
}

async function tokenMatches(provided: string, secret: string): Promise<boolean> {
  if (!secret || !provided) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(secret)),
  ]);
  const av = new Uint8Array(a);
  const bv = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < av.length; i++) diff |= av[i] ^ bv[i];
  return diff === 0;
}

function bearer(request: Request): string {
  const auth = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match?.[1]?.trim() ?? '';
}

const WATCH_CODE = /^[0-9A-Z]{4,6}$/;
const TRADE_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const TRADE_ID = /^[0-9a-zA-Z_-]{8,64}$/;
const MAX_WATCH = 30;
const MAX_TRADES = 200;
const NAME_MAX = 20;

export interface WatchCode {
  code: string;
  ex: 'tse' | 'otc';
  name?: string;
}

export interface StoredTrade {
  id: string;
  code: string;
  side: 'long' | 'short';
  action: 'open' | 'close';
  price: number;
  lots: number;
  time: string;
  src: 'web' | 'bot';
}

export function parseWatchlistBody(
  data: unknown,
): { ok: true; codes: WatchCode[] } | { ok: false; message: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, message: '需要 JSON 物件' };
  const raw = (data as { codes?: unknown }).codes;
  if (!Array.isArray(raw)) return { ok: false, message: '需要 codes 陣列' };
  if (raw.length > MAX_WATCH) return { ok: false, message: '最多 30 檔' };
  const codes: WatchCode[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, message: '代號格式不正確' };
    const row = item as { code?: unknown; ex?: unknown; name?: unknown };
    if (typeof row.code !== 'string' || !WATCH_CODE.test(row.code)) {
      return { ok: false, message: '代號需為 4 到 6 碼大寫英數' };
    }
    if (row.ex !== 'tse' && row.ex !== 'otc') return { ok: false, message: '市場須為 tse 或 otc' };
    let name: string | undefined;
    if (row.name != null && row.name !== '') {
      if (typeof row.name !== 'string') return { ok: false, message: '名稱須為文字' };
      const trimmed = row.name.trim();
      if ([...trimmed].length > NAME_MAX) return { ok: false, message: '名稱最多 20 個字' };
      if (trimmed) name = trimmed;
    }
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    const entry: WatchCode = { code: row.code, ex: row.ex };
    if (name) entry.name = name;
    codes.push(entry);
  }
  return { ok: true, codes };
}

export function parseTradeDate(raw: string | null): string | null {
  if (!raw || !/^\d{8}$/.test(raw)) return null;
  const y = Number(raw.slice(0, 4));
  const m = Number(raw.slice(4, 6));
  const d = Number(raw.slice(6, 8));
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return raw;
}

function normalizeTradeTime(raw: string): string {
  const [hh, mm, ss] = raw.split(':');
  return `${hh}:${mm}:${ss ?? '00'}`;
}

function parseOneTrade(item: unknown): { ok: true; trade: StoredTrade } | { ok: false; message: string } {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, message: '成交格式不正確' };
  const row = item as Record<string, unknown>;
  if (typeof row.id !== 'string' || !TRADE_ID.test(row.id)) return { ok: false, message: '成交編號不正確' };
  if (typeof row.code !== 'string' || !WATCH_CODE.test(row.code)) {
    return { ok: false, message: '代號需為 4 到 6 碼大寫英數' };
  }
  if (row.side !== 'long' && row.side !== 'short') return { ok: false, message: '方向須為 long 或 short' };
  if (row.action !== 'open' && row.action !== 'close') return { ok: false, message: '動作須為 open 或 close' };
  if (typeof row.price !== 'number' || !Number.isFinite(row.price) || row.price <= 0) {
    return { ok: false, message: '價格須為大於 0 的數字' };
  }
  if (typeof row.lots !== 'number' || !Number.isInteger(row.lots) || row.lots < 1 || row.lots > 99) {
    return { ok: false, message: '張數須為 1 到 99 的整數' };
  }
  if (typeof row.time !== 'string' || !TRADE_TIME.test(row.time)) return { ok: false, message: '時間須為 HH:MM 或 HH:MM:SS' };
  if (row.src !== 'web' && row.src !== 'bot') return { ok: false, message: '來源須為 web 或 bot' };
  return {
    ok: true,
    trade: {
      id: row.id,
      code: row.code,
      side: row.side,
      action: row.action,
      price: row.price,
      lots: row.lots,
      time: normalizeTradeTime(row.time),
      src: row.src,
    },
  };
}

export function parseTradesBody(data: unknown): { ok: true; trades: StoredTrade[] } | { ok: false; message: string } {
  const raw = Array.isArray(data) ? data : data && typeof data === 'object' ? (data as { trades?: unknown }).trades : undefined;
  if (!Array.isArray(raw)) return { ok: false, message: '需要 trades 陣列' };
  if (raw.length > MAX_TRADES) return { ok: false, message: '最多 200 筆成交' };
  const byId = new Map<string, StoredTrade>();
  const order: string[] = [];
  for (const item of raw) {
    const parsed = parseOneTrade(item);
    if (!parsed.ok) return parsed;
    if (!byId.has(parsed.trade.id)) order.push(parsed.trade.id);
    byId.set(parsed.trade.id, parsed.trade);
  }
  return { ok: true, trades: order.map((id) => byId.get(id) as StoredTrade) };
}

async function allowView(request: Request, env: Env): Promise<boolean> {
  const key = new URL(request.url).searchParams.get('k') || '';
  return tokenMatches(key, env.VIEW_KEY || '');
}

async function allowWrite(request: Request, env: Env): Promise<boolean> {
  return tokenMatches(bearer(request), env.WRITE_KEY || '');
}

async function allowEither(request: Request, env: Env): Promise<boolean> {
  if (await allowView(request, env)) return true;
  return allowWrite(request, env);
}

async function kvGet(env: Env, key: string): Promise<string | null> {
  return env.STATUS_DB.prepare('SELECT value FROM kv WHERE key = ?1').bind(key).first<string>('value');
}

async function kvPut(env: Env, key: string, value: string, updatedAt: string): Promise<void> {
  await env.STATUS_DB.prepare(
    'INSERT INTO kv (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3',
  )
    .bind(key, value, updatedAt)
    .run();
}

async function readJsonBody(
  request: Request,
  limit: number,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string; message: string; status: number }> {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(declared) && declared > limit) {
    return { ok: false, error: 'payload_too_large', message: '本文超過上限', status: 413 };
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > limit) return { ok: false, error: 'payload_too_large', message: '本文超過上限', status: 413 };
  try {
    return { ok: true, data: JSON.parse(new TextDecoder().decode(buf)) as unknown };
  } catch {
    return { ok: false, error: 'invalid_json', message: '需要 JSON', status: 400 };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTwse(exCh: string): Promise<unknown> {
  let last = 'empty body';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const upstream = new URL('https://mis.twse.com.tw/stock/api/getStockInfo.jsp');
      upstream.searchParams.set('ex_ch', exCh);
      upstream.searchParams.set('json', '1');
      upstream.searchParams.set('delay', '0');
      const resp = await fetch(upstream.toString(), {
        cf: { cacheTtl: 0 },
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'Accept-Language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
          Referer: 'https://mis.twse.com.tw/stock/index.jsp',
        },
      });
      const text = await resp.text();
      if (!resp.ok) last = `HTTP ${resp.status}`;
      else if (!text.trim()) last = 'empty body';
      else {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          last = 'non-json body';
        }
      }
    } catch (err) {
      last = err instanceof Error ? err.message : 'network error';
    }
    if (attempt < MAX_ATTEMPTS) await delay(200 * attempt);
  }
  throw new Error(last);
}

async function handleQuote(request: Request, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const parsed = parseExCh(url.searchParams.get('ex_ch'));
  if (!parsed.ok) {
    return json(request, { ok: false, error: 'invalid_symbol', message: parsed.message }, 400);
  }

  const cacheUrl = new URL(url.origin + url.pathname);
  cacheUrl.searchParams.set('ex_ch', parsed.exCh);
  const cacheReq = new Request(cacheUrl.toString(), { method: 'GET' });
  const hit = await caches.default.match(cacheReq);
  if (hit) {
    const at = Number(hit.headers.get('x-fetched-at') || 0);
    if (Date.now() - at < 3000) return hit;
  }

  let data: unknown;
  try {
    data = await fetchTwse(parsed.exCh);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'upstream failed';
    return json(
      request,
      {
        ok: false,
        error: 'upstream_unavailable',
        message: '證交所報價暫時無法解析',
        detail: message.slice(0, 120),
      },
      502,
    );
  }

  const headers = new Headers();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'public, max-age=3');
  headers.set('x-fetched-at', String(Date.now()));
  cors(headers, request);
  const response = new Response(JSON.stringify(data), { status: 200, headers });
  ctx.waitUntil(caches.default.put(cacheReq, response.clone()).catch(() => undefined));
  return response;
}

async function handlePostStatus(request: Request, env: Env): Promise<Response> {
  if (!(await tokenMatches(bearer(request), env.WRITE_KEY || ''))) {
    return json(request, { ok: false, error: 'unauthorized' }, 401);
  }
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    return json(request, { ok: false, error: 'payload_too_large', message: '本文超過 64KB' }, 413);
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY) {
    return json(request, { ok: false, error: 'payload_too_large', message: '本文超過 64KB' }, 413);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return json(request, { ok: false, error: 'invalid_json', message: '需要 JSON 物件' }, 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return json(request, { ok: false, error: 'invalid_json', message: '需要 JSON 物件' }, 400);
  }
  const server_ts = new Date().toISOString();
  const stored = { ...(parsed as Record<string, unknown>), server_ts };
  await env.STATUS_DB.prepare(
    "INSERT INTO kv (key, value, updated_at) VALUES ('status', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2",
  )
    .bind(JSON.stringify(stored), server_ts)
    .run();
  return json(request, { ok: true, server_ts });
}

async function handleGetStatus(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!(await tokenMatches(url.searchParams.get('k') || '', env.VIEW_KEY || ''))) {
    return json(request, { ok: false, error: 'unauthorized' }, 401);
  }
  const raw = await env.STATUS_DB.prepare("SELECT value FROM kv WHERE key = 'status'").first<string>('value');
  if (!raw) return json(request, { ok: false, error: 'not_found', message: '尚無狀態' }, 404);
  const headers = new Headers();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  cors(headers, request);
  return new Response(raw, { status: 200, headers });
}

function emptyWatch(): { codes: WatchCode[]; updated: number } {
  return { codes: [], updated: 0 };
}

function readWatch(raw: string | null): { codes: WatchCode[]; updated: number } {
  if (!raw) return emptyWatch();
  try {
    const parsed = JSON.parse(raw) as { codes?: WatchCode[]; updated?: number };
    if (!parsed || !Array.isArray(parsed.codes)) return emptyWatch();
    return { codes: parsed.codes, updated: Number(parsed.updated) || 0 };
  } catch {
    return emptyWatch();
  }
}

async function handlePutWatchlist(request: Request, env: Env): Promise<Response> {
  if (!(await allowView(request, env))) return json(request, { ok: false, error: 'unauthorized' }, 401);
  const body = await readJsonBody(request, 16 * 1024);
  if (!body.ok) return json(request, { ok: false, error: body.error, message: body.message }, body.status);
  const parsed = parseWatchlistBody(body.data);
  if (!parsed.ok) return json(request, { ok: false, error: 'invalid_watchlist', message: parsed.message }, 400);
  const stored = { codes: parsed.codes, updated: Date.now() };
  await kvPut(env, 'watchlist', JSON.stringify(stored), new Date(stored.updated).toISOString());
  return json(request, stored);
}

async function handleGetWatchlist(request: Request, env: Env): Promise<Response> {
  if (!(await allowEither(request, env))) return json(request, { ok: false, error: 'unauthorized' }, 401);
  return json(request, readWatch(await kvGet(env, 'watchlist')));
}

function emptyTrades(date: string): { date: string; trades: StoredTrade[]; updated: number } {
  return { date, trades: [], updated: 0 };
}

function readTrades(date: string, raw: string | null): { date: string; trades: StoredTrade[]; updated: number } {
  if (!raw) return emptyTrades(date);
  try {
    const parsed = JSON.parse(raw) as { date?: string; trades?: StoredTrade[]; updated?: number };
    if (!parsed || !Array.isArray(parsed.trades)) return emptyTrades(date);
    return { date: parsed.date || date, trades: parsed.trades, updated: Number(parsed.updated) || 0 };
  } catch {
    return emptyTrades(date);
  }
}

async function handleGetTrades(request: Request, env: Env): Promise<Response> {
  if (!(await allowEither(request, env))) return json(request, { ok: false, error: 'unauthorized' }, 401);
  const date = parseTradeDate(new URL(request.url).searchParams.get('date'));
  if (!date) return json(request, { ok: false, error: 'invalid_date', message: 'date 須為 YYYYMMDD' }, 400);
  return json(request, readTrades(date, await kvGet(env, `trades:${date}`)));
}

async function handlePutTrades(request: Request, env: Env): Promise<Response> {
  if (!(await allowEither(request, env))) return json(request, { ok: false, error: 'unauthorized' }, 401);
  const date = parseTradeDate(new URL(request.url).searchParams.get('date'));
  if (!date) return json(request, { ok: false, error: 'invalid_date', message: 'date 須為 YYYYMMDD' }, 400);
  const body = await readJsonBody(request, MAX_BODY);
  if (!body.ok) return json(request, { ok: false, error: body.error, message: body.message }, body.status);
  const parsed = parseTradesBody(body.data);
  if (!parsed.ok) return json(request, { ok: false, error: 'invalid_trades', message: parsed.message }, 400);
  const stored = { date, trades: parsed.trades, updated: Date.now() };
  await kvPut(env, `trades:${date}`, JSON.stringify(stored), new Date(stored.updated).toISOString());
  return json(request, stored);
}

function routePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname;
}

const ROUTES = new Set(['/quote', '/status', '/watchlist', '/trades']);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = routePath(new URL(request.url).pathname);
    if (request.method === 'OPTIONS' && ROUTES.has(path)) {
      const headers = new Headers();
      cors(headers, request);
      return new Response(null, { status: 204, headers });
    }
    if (path === '/quote' && request.method === 'GET') return handleQuote(request, ctx);
    if (path === '/status' && request.method === 'POST') return handlePostStatus(request, env);
    if (path === '/status' && request.method === 'GET') return handleGetStatus(request, env);
    if (path === '/watchlist' && request.method === 'PUT') return handlePutWatchlist(request, env);
    if (path === '/watchlist' && request.method === 'GET') return handleGetWatchlist(request, env);
    if (path === '/trades' && request.method === 'GET') return handleGetTrades(request, env);
    if (path === '/trades' && request.method === 'PUT') return handlePutTrades(request, env);
    if (ROUTES.has(path)) return json(request, { ok: false, error: 'method_not_allowed' }, 405);
    return json(request, { ok: false, error: 'not_found' }, 404);
  },
};
