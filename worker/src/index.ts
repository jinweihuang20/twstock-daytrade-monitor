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
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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

function routePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = routePath(new URL(request.url).pathname);
    if (request.method === 'OPTIONS' && (path === '/quote' || path === '/status')) {
      const headers = new Headers();
      cors(headers, request);
      return new Response(null, { status: 204, headers });
    }
    if (path === '/quote' && request.method === 'GET') return handleQuote(request, ctx);
    if (path === '/status' && request.method === 'POST') return handlePostStatus(request, env);
    if (path === '/status' && request.method === 'GET') return handleGetStatus(request, env);
    if (path === '/quote' || path === '/status') {
      return json(request, { ok: false, error: 'method_not_allowed' }, 405);
    }
    return json(request, { ok: false, error: 'not_found' }, 404);
  },
};
