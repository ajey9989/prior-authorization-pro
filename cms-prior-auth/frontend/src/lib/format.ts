import type { CaseState, NormalizedCode } from '../api/types';

export const fmtDate = (v?: string | null): string => {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
export const fmtDateTime = (v?: string | null): string => {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
export const fmtDuration = (s: number | null | undefined): string => {
  if (s == null) return 'n/a';
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${(s / 60).toFixed(1)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
};
export const pct = (v: number | null | undefined): string => (v == null ? 'n/a' : `${Math.round(v * 100)}%`);
export const codeText = (c?: NormalizedCode | NormalizedCode[] | string | null): string => {
  if (!c) return '—';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => x.display_value || x.canonical_value || x.source_value).filter(Boolean).join(', ') || '—';
  return c.display_value || c.canonical_value || c.source_value || '—';
};
export const humanize = (s: string): string => s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
export const str = (v: unknown): string => (v == null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Disposition presentation: label + glyph so colour is never the only signal. */
export const DISP_META: Record<CaseState, { label: string; tone: string; glyph: string; blurb: string }> = {
  APPROVE: { label: 'Approve', tone: 'success', glyph: '✓', blurb: 'Mandatory requirements satisfied (decision support only).' },
  DENY: { label: 'Deny', tone: 'danger', glyph: '✕', blurb: 'A failed requirement or contradiction was identified.' },
  PEND: { label: 'Pend', tone: 'warning', glyph: '…', blurb: 'Documentation is missing or unclear.' },
  NURSE_REVIEW: { label: 'Nurse review', tone: 'nurse', glyph: '⚕', blurb: 'Needs qualified clinical review.' },
  DECISION_SUPPORT_UNAVAILABLE: { label: 'Decision support unavailable', tone: 'neutral', glyph: '∅', blurb: 'No applicable guidance could be established.' },
  AWAITING_INTAKE: { label: 'Awaiting evaluation', tone: 'info', glyph: '◷', blurb: 'The pipeline has not been run for this request.' },
};
export const DISP_COLOR: Record<CaseState, string> = {
  APPROVE: '#20a779', DENY: '#dc5555', PEND: '#e9a23b', NURSE_REVIEW: '#7a5af0', DECISION_SUPPORT_UNAVAILABLE: '#8b98aa', AWAITING_INTAKE: '#35c6e8',
};

export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]): void {
  const esc = (v: unknown) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
