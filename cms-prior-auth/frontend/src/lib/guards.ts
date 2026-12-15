import type { Json } from '../api/types';

export const rec = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
export const arr = <T = Json>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export const text = (v: unknown, fallback = '—'): string => (v == null || v === '' ? fallback : typeof v === 'object' ? JSON.stringify(v) : String(v));
export const num = (v: unknown): number | null => (typeof v === 'number' && isFinite(v) ? v : null);
