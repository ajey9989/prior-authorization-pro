import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ApiError } from '../../api/client';
import type { CaseState } from '../../api/types';
import { DISP_META } from '../../lib/format';
import { useCountUp } from '../../hooks/useCountUp';
import { Icon } from './Icon';

export function Card({ children, className = '', glass = false, hover = false }: { children: ReactNode; className?: string; glass?: boolean; hover?: boolean }) {
  return <section className={`card ${glass ? 'glass' : ''} ${hover ? 'hover' : ''} ${className}`}>{children}</section>;
}

export function CardHead({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card-head">
      <div><h3>{title}</h3>{sub && <div className="sub">{sub}</div>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export function PageHead({ title, desc, actions }: { title: string; desc?: string; actions?: ReactNode }) {
  useEffect(() => { document.title = `${title} · CMS Prior Auth`; }, [title]);
  return (
    <div className="page-head">
      <div><h1>{title}</h1>{desc && <p>{desc}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function DispositionBadge({ value }: { value: CaseState | string }) {
  const m = DISP_META[value as CaseState] ?? { label: value, tone: 'neutral', glyph: '?' };
  return <span className={`badge ${m.tone}`}><span aria-hidden="true">{m.glyph}</span>{m.label}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const tone = status === 'MET' || status === 'PASS' ? 'success' : status === 'NOT_MET' || status === 'FAIL' ? 'danger' : status === 'UNCLEAR' || status === 'WARNING' || status === 'MANUAL_REVIEW_REQUIRED' ? 'warning' : 'neutral';
  const glyph = tone === 'success' ? '✓' : tone === 'danger' ? '✕' : tone === 'warning' ? '!' : '–';
  return <span className={`badge ${tone}`}><span aria-hidden="true">{glyph}</span>{status.replace(/_/g, ' ')}</span>;
}

export function Skeleton({ h = 16, w = '100%', r }: { h?: number; w?: number | string; r?: number }) {
  return <div className="skel" style={{ height: h, width: w, borderRadius: r }} aria-hidden="true" />;
}

export function SkeletonBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="stack" role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} h={i === 0 ? 22 : 14} w={i === 0 ? '40%' : `${90 - i * 8}%`} />)}
    </div>
  );
}

export function EmptyState({ title, text, action, icon = 'file' }: { title: string; text?: string; action?: ReactNode; icon?: string }) {
  return (
    <div className="state"><div className="ico"><Icon name={icon} size={22} /></div><h3>{title}</h3>{text && <p className="muted" style={{ maxWidth: 420 }}>{text}</p>}{action}</div>
  );
}

export function ErrorState({ error, onRetry, title }: { error: Error; onRetry?: () => void; title?: string }) {
  const unavailable = error instanceof ApiError && error.isUnavailable;
  return (
    <div className="state error" role="alert">
      <div className="ico"><Icon name="alert" size={22} /></div>
      <h3>{title ?? (unavailable ? 'Service unavailable' : 'Something went wrong')}</h3>
      <p className="muted" style={{ maxWidth: 460 }}>{error.message}</p>
      {onRetry && <button className="btn" onClick={onRetry}><Icon name="refresh" size={16} />Retry</button>}
    </div>
  );
}

export function Alert({ tone = 'info', children, title }: { tone?: 'info' | 'warning' | 'danger' | 'success'; children: ReactNode; title?: string }) {
  return (
    <div className={`alert ${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
      <Icon name={tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'alert'} size={18} style={{ flex: 'none', marginTop: 2 }} />
      <div>{title && <strong style={{ display: 'block' }}>{title}</strong>}{children}</div>
    </div>
  );
}

export function Stat({ label, value, note, icon, format, tone }: { label: string; value: number | null; note?: string; icon: string; format?: (n: number) => string; tone?: string }) {
  const n = useCountUp(value);
  const reduce = useReducedMotion();
  return (
    <motion.div className="card stat hover" initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
      <div className="stat-label"><span className="stat-icon" style={tone ? { color: tone, background: 'transparent', border: `1px solid ${tone}` } : undefined}><Icon name={icon} size={16} /></span>{label}</div>
      <div className="stat-value">{value == null ? 'n/a' : format ? format(n) : Math.round(n).toLocaleString()}</div>
      {note && <div className="stat-note">{note}</div>}
    </motion.div>
  );
}

export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="tip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} aria-describedby={open ? id : undefined}>
      {children}
      {open && <span role="tooltip" id={id} className="tip-bubble">{text}</span>}
    </span>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string; count?: number }[]; value: string; onChange: (id: string) => void }) {
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === value);
    if (e.key === 'ArrowRight') onChange(tabs[(i + 1) % tabs.length].id);
    if (e.key === 'ArrowLeft') onChange(tabs[(i - 1 + tabs.length) % tabs.length].id);
  };
  return (
    <div className="tabs" role="tablist" onKeyDown={onKey}>
      {tabs.map((t) => (
        <button key={t.id} role="tab" className="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)}>
          {t.label}{t.count != null && <span className="muted"> ({t.count})</span>}
        </button>
      ))}
    </div>
  );
}

function useFocusTrap(active: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const focusables = () => Array.from(el?.querySelectorAll<HTMLElement>('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])') ?? []).filter((x) => !x.hasAttribute('disabled'));
    (focusables()[0] ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const f = focusables();
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus(); };
  }, [active, onClose]);
  return ref;
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useFocusTrap(open, onClose);
  const id = useId();
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          <motion.div ref={ref} className="modal" style={wide ? { width: 'min(1040px, 100%)' } : undefined} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12 }}>
            <div className="row between" style={{ marginBottom: 14 }}><h2 id={id}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close dialog"><Icon name="x" /></button></div>
            {children}
            {footer && <div className="row" style={{ justifyContent: 'flex-end', marginTop: 20 }}>{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useFocusTrap(open, onClose);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="drawer-wrap" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
          <motion.aside ref={ref} className="drawer" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} initial={{ x: 60 }} animate={{ x: 0 }} exit={{ x: 60 }} transition={{ type: 'spring', damping: 30, stiffness: 320 }}>
            <div className="row between" style={{ marginBottom: 14 }}><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close panel"><Icon name="x" /></button></div>
            {children}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Field({ label, error, hint, required, children, className = '' }: { label: string; error?: string; hint?: string; required?: boolean; children: (p: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode; className?: string }) {
  const id = useId();
  const dId = `${id}-d`;
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>{label}{required && <span aria-hidden="true" style={{ color: 'var(--danger)' }}> *</span>}</label>
      {children({ id, 'aria-invalid': !!error, 'aria-describedby': error || hint ? dId : undefined })}
      {error ? <span id={dId} className="err" role="alert">{error}</span> : hint ? <span id={dId} className="hint">{hint}</span> : null}
    </div>
  );
}

/** Searchable dropdown (ARIA combobox) whose options are loaded asynchronously by the caller. */
export interface ComboOption { value: string; label: string; sub?: string }
export function Combobox({ id, value, onChange, options, loading, onQuery, placeholder, invalid, describedBy }: {
  id?: string; value: string; onChange: (v: string) => void; options: ComboOption[]; loading?: boolean; onQuery: (q: string) => void; placeholder?: string; invalid?: boolean; describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const pick = (o: ComboOption) => { onChange(o.value); setOpen(false); };
  return (
    <div className="combo">
      <input id={id} className="input" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid} aria-describedby={describedBy}
        autoComplete="off" value={value} placeholder={placeholder}
        onChange={(e) => { onChange(e.target.value); onQuery(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => { onQuery(value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, options.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && options[active]) { e.preventDefault(); pick(options[active]); }
          else if (e.key === 'Escape') setOpen(false);
        }} />
      {open && (
        <div className="combo-list" role="listbox" id={listId}>
          {loading && <div className="combo-empty">Searching…</div>}
          {!loading && options.length === 0 && <div className="combo-empty">No matches. You can still type a value.</div>}
          {options.map((o, i) => (
            <div key={o.value} role="option" aria-selected={i === active} className="combo-opt" onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
              <span>{o.label}</span>{o.sub && <span className="muted small">{o.sub}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Pager({ skip, limit, total, onChange }: { skip: number; limit: number; total: number; onChange: (skip: number) => void }) {
  if (total <= limit) return null;
  return (
    <div className="row between" style={{ marginTop: 12 }}>
      <span className="muted small">{skip + 1}–{Math.min(skip + limit, total)} of {total}</span>
      <div className="row">
        <button className="btn sm" disabled={skip === 0} onClick={() => onChange(Math.max(0, skip - limit))}>Previous</button>
        <button className="btn sm" disabled={skip + limit >= total} onClick={() => onChange(skip + limit)}>Next</button>
      </div>
    </div>
  );
}
