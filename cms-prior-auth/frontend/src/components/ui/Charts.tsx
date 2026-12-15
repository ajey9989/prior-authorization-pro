import { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { DISP_COLOR, DISP_META } from '../../lib/format';
import type { CaseState } from '../../api/types';

export interface Slice { key: string; label: string; value: number; color: string }

export function Donut({ slices, size = 200, centerLabel }: { slices: Slice[]; size?: number; centerLabel?: string }) {
  const [hover, setHover] = useState<Slice | null>(null);
  const reduce = useReducedMotion();
  const total = slices.reduce((s, x) => s + x.value, 0);
  const r = size / 2 - 14, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="row" style={{ gap: 20, alignItems: 'center' }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Distribution: ${slices.map((s) => `${s.label} ${s.value}`).join(', ')}`} style={{ maxWidth: '100%' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={22} />
        {total > 0 && slices.filter((s) => s.value > 0).map((s) => {
          const len = (s.value / total) * c;
          const el = (
            <motion.circle key={s.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={hover?.key === s.key ? 26 : 22}
              strokeDasharray={`${Math.max(len - 2, 0)} ${c}`} strokeDashoffset={-offset} transform={`rotate(-90 ${size / 2} ${size / 2})`}
              initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6 }}
              onMouseEnter={() => setHover(s)} onMouseLeave={() => setHover(null)} style={{ cursor: 'pointer', transition: 'stroke-width .15s' }} />
          );
          offset += len;
          return el;
        })}
        <text x="50%" y="47%" textAnchor="middle" style={{ font: '800 26px var(--font-head)', fill: 'var(--text)' }}>{hover ? hover.value : total}</text>
        <text x="50%" y="60%" textAnchor="middle" style={{ font: '500 11px var(--font-ui)', fill: 'var(--text-3)' }}>{hover ? hover.label : centerLabel ?? 'Total'}</text>
      </svg>
      <ul className="list-plain" style={{ flex: 1, minWidth: 150 }}>
        {slices.map((s) => (
          <li key={s.key} className="row between" style={{ gap: 8 }}>
            <span className="row" style={{ gap: 8 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} aria-hidden="true" />{s.label}</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{s.value}{total ? <span className="muted small"> · {Math.round((s.value / total) * 100)}%</span> : null}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const dispositionSlices = (dist: Record<string, number>, extra?: { awaiting?: number }): Slice[] => {
  const out: Slice[] = (Object.keys(dist) as CaseState[]).map((k) => ({ key: k, label: DISP_META[k].label, value: dist[k], color: DISP_COLOR[k] }));
  if (extra?.awaiting) out.push({ key: 'AWAITING_INTAKE', label: DISP_META.AWAITING_INTAKE.label, value: extra.awaiting, color: DISP_COLOR.AWAITING_INTAKE });
  return out;
};

/** Stacked vertical bars over a period axis. */
export function StackedBars({ data, keys, height = 220 }: { data: { period: string; [k: string]: number | string }[]; keys: { key: string; label: string; color: string }[]; height?: number }) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const reduce = useReducedMotion();
  const W = Math.max(320, data.length * 56), H = height, pad = { l: 34, r: 8, t: 10, b: 28 };
  const max = Math.max(1, ...data.map((d) => keys.reduce((s, k) => s + (Number(d[k.key]) || 0), 0)));
  const bw = Math.min(40, (W - pad.l - pad.r) / data.length - 12);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, 0.5, 1].map((t) => Math.round(max * t));
  return (
    <div style={{ position: 'relative', overflowX: 'auto' }}>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ minWidth: Math.min(W, 320) }} role="img" aria-label="Authorization volume by period">
        {ticks.map((t) => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--border)" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize="10" fill="var(--text-3)">{t}</text></g>)}
        {data.map((d, i) => {
          const x = pad.l + ((W - pad.l - pad.r) / data.length) * (i + 0.5) - bw / 2;
          let acc = 0;
          return (
            <g key={d.period}>
              {keys.map((k) => {
                const v = Number(d[k.key]) || 0;
                if (!v) return null;
                const h = (H - pad.t - pad.b) * (v / max);
                const top = y(acc + v);
                acc += v;
                return (
                  <motion.rect key={k.key} x={x} width={bw} rx={3} fill={k.color} initial={reduce ? false : { height: 0, y: top + h }} animate={{ height: h, y: top }} transition={{ duration: 0.5, delay: i * 0.03 }}
                    onMouseMove={(e) => { const b = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect(); setTip({ x: e.clientX - b.left, y: e.clientY - b.top, text: `${d.period} · ${k.label}: ${v}` }); }} onMouseLeave={() => setTip(null)} />
                );
              })}
              <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--text-3)">{String(d.period).slice(2)}</text>
            </g>
          );
        })}
      </svg>
      {tip && <div className="chart-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>}
    </div>
  );
}

export function HBars({ rows, color = 'var(--blue-600)' }: { rows: { label: string; value: number; sub?: string }[]; color?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const reduce = useReducedMotion();
  return (
    <ul className="list-plain">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="row between small"><span style={{ fontWeight: 600 }}>{r.label}</span><span className="muted">{r.sub ?? r.value}</span></div>
          <div className="progress" role="img" aria-label={`${r.label}: ${r.value}`}>
            <motion.div style={{ background: color }} initial={reduce ? false : { width: 0 }} animate={{ width: `${(r.value / max) * 100}%` }} transition={{ duration: 0.6 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Gauge({ value, label }: { value: number | null; label: string }) {
  const v = value == null ? 0 : Math.max(0, Math.min(1, value));
  const r = 54, c = Math.PI * r;
  return (
    <svg width="100%" viewBox="0 0 140 90" role="img" aria-label={`${label}: ${value == null ? 'not available' : Math.round(v * 100) + '%'}`} style={{ maxWidth: 220 }}>
      <path d="M16 76 A54 54 0 0 1 124 76" fill="none" stroke="var(--surface-2)" strokeWidth="12" strokeLinecap="round" />
      <motion.path d="M16 76 A54 54 0 0 1 124 76" fill="none" stroke="url(#g)" strokeWidth="12" strokeLinecap="round" strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - v) }} transition={{ duration: 0.9 }} />
      <defs><linearGradient id="g"><stop offset="0%" stopColor="#2864f0" /><stop offset="100%" stopColor="#35c6e8" /></linearGradient></defs>
      <text x="70" y="68" textAnchor="middle" style={{ font: '800 22px var(--font-head)', fill: 'var(--text)' }}>{value == null ? 'n/a' : `${Math.round(v * 100)}%`}</text>
    </svg>
  );
}
