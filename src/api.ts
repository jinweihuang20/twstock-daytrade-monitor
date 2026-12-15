import { parseMis } from './quote';
import type { Quote, StatusPayload } from './types';

export class StatusHttpError extends Error {
  constructor(
    public kind: 'auth' | 'empty' | 'network',
    message: string,
  ) {
    super(message);
  }
}

function withTimeout(ms: number): AbortSignal {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  ctrl.signal.addEventListener('abort', () => clearTimeout(timer));
  return ctrl.signal;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchQuotes(apiBase: string, exCh: string): Promise<Quote[]> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/quote?ex_ch=${encodeURIComponent(exCh)}`, {
      signal: withTimeout(8000),
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new Error('報價連線失敗');
  }
  const data = await readJson(res);
  const fail = data && typeof data === 'object' && (data as { ok?: boolean }).ok === false;
  if (!res.ok || fail) {
    const message = data && typeof data === 'object' ? (data as { message?: string }).message : undefined;
    throw new Error(message || `報價失敗（${res.status}）`);
  }
  return parseMis(data);
}

export async function fetchStatus(apiBase: string, viewKey: string): Promise<StatusPayload> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/status?k=${encodeURIComponent(viewKey)}`, {
      signal: withTimeout(8000),
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new StatusHttpError('network', '狀態連線失敗');
  }
  if (res.status === 401) throw new StatusHttpError('auth', '檢視金鑰不正確');
  const data = await readJson(res);
  if (res.status === 404 && data && typeof data === 'object' && (data as { error?: string }).error === 'not_found') {
    throw new StatusHttpError('empty', '尚無狀態');
  }
  if (!res.ok || !data || typeof data !== 'object') {
    throw new StatusHttpError('network', `狀態失敗（${res.status}）`);
  }
  return data as StatusPayload;
}
