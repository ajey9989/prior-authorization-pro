/** Centralized HTTP client: base URL, timeouts, safe error normalisation. */

export const API_BASE: string = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? (import.meta.env.PROD ? '' : 'http://localhost:8000'); // prod: same-origin, proxied to the backend by vercel.json

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
/** Set by the session layer. The token lives in memory + sessionStorage, never in URLs or logs. */
export const setAuthToken = (t: string | null): void => { authToken = t; };
export const setUnauthorizedHandler = (fn: (() => void) | null): void => { onUnauthorized = fn; };

export type ApiErrorKind = 'network' | 'timeout' | 'http' | 'invalid';

export class ApiError extends Error {
  kind: ApiErrorKind;
  status: number | null;
  constructor(kind: ApiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
  /** True when the backend (or its database) could not be reached / is failing. */
  get isUnavailable(): boolean {
    return this.kind === 'network' || this.kind === 'timeout' || (this.status !== null && this.status >= 500);
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  form?: FormData;
  /** ms. Pipeline stages that call an LLM need a long ceiling. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = new URL(path, API_BASE || window.location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/** Backend `detail` can be a string or a validation array; never leak raw stack traces to the UI. */
function extractDetail(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object' && 'detail' in payload) {
    const d = (payload as { detail: unknown }).detail;
    if (typeof d === 'string') return status >= 500 ? 'The service reported an internal error. Please retry or contact an administrator.' : d;
    if (Array.isArray(d)) {
      return d
        .map((x) => (x && typeof x === 'object' && 'msg' in x ? `${(x as { loc?: unknown[] }).loc?.slice(-1)[0] ?? 'field'}: ${(x as { msg: string }).msg}` : String(x)))
        .join('; ');
    }
  }
  return status >= 500 ? 'The service is currently unavailable.' : `Request failed (HTTP ${status}).`;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 20000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  if (opts.signal) opts.signal.addEventListener('abort', () => controller.abort(), { once: true });

  try {
    const res = await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: controller.signal,
    });
    let payload: unknown = null;
    const text = await res.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (res.ok) throw new ApiError('invalid', 'The service returned a response that could not be read.', res.status);
      }
    }
    if (res.status === 401 && authToken) { onUnauthorized?.(); throw new ApiError('http', 'Your session has expired. Please sign in again.', 401); }
    if (!res.ok) throw new ApiError('http', extractDetail(payload, res.status), res.status);
    return payload as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof DOMException && e.name === 'AbortError') {
      if (timedOut) throw new ApiError('timeout', `The request timed out after ${Math.round(timeoutMs / 1000)}s.`);
      throw e; // caller-initiated cancel
    }
    throw new ApiError('network', 'Cannot reach the backend service. Check that the API is running.');
  } finally {
    clearTimeout(timer);
  }
}

export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : 'Unexpected error.');

/** Lightweight response guards (we do not trust shape blindly). */
export const asArray = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
