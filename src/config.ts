export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocLike {
  search: string;
  hash: string;
}

export interface AppConfig {
  apiBase: string;
  viewKey: string;
  mock: boolean;
  nearStop: boolean;
  notify: boolean;
}

const LS_API = 'twdt.apiBase';
const LS_KEY = 'twdt.viewKey';
const LS_NOTIFY = 'twdt.notify';

export function sanitizeApiBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const path = url.pathname.replace(/\/$/, '');
    return url.origin + path;
  } catch {
    return '';
  }
}

export function readConfig(loc: LocLike, storage: StorageLike, envBase: string | undefined): AppConfig {
  const params = new URLSearchParams(loc.search);
  const mock = params.get('mock') === '1';
  const nearStop = mock && params.get('near') === '1';
  const apiParam = params.get('api');
  if (apiParam != null && sanitizeApiBase(apiParam)) {
    storage.setItem(LS_API, sanitizeApiBase(apiParam));
  }
  const hash = new URLSearchParams(loc.hash.replace(/^#/, ''));
  const hashKey = hash.get('k');
  if (hashKey && hashKey.trim()) storage.setItem(LS_KEY, hashKey.trim());

  const storedApi = storage.getItem(LS_API) || '';
  const apiBase = sanitizeApiBase(apiParam || storedApi || envBase || '');
  const viewKey = (hashKey && hashKey.trim()) || storage.getItem(LS_KEY) || '';
  return {
    apiBase,
    viewKey: viewKey.trim(),
    mock,
    nearStop,
    notify: storage.getItem(LS_NOTIFY) === '1',
  };
}

export function saveApiBase(storage: StorageLike, raw: string): string {
  const clean = sanitizeApiBase(raw);
  if (clean) storage.setItem(LS_API, clean);
  else storage.removeItem(LS_API);
  return clean;
}

export function saveViewKey(storage: StorageLike, raw: string): string {
  const key = raw.trim();
  if (key) storage.setItem(LS_KEY, key);
  else storage.removeItem(LS_KEY);
  return key;
}

export function saveNotify(storage: StorageLike, on: boolean): void {
  storage.setItem(LS_NOTIFY, on ? '1' : '0');
}
