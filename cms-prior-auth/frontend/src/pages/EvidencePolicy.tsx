import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api/endpoints';
import { useAsync, useDebounced } from '../hooks/useAsync';
import { useData } from '../context/DataContext';
import type { Json, PolicyRow } from '../api/types';
import { Alert, Badge, Card, CardHead, Drawer, EmptyState, ErrorState, Modal, PageHead, SkeletonBlock, StatusBadge } from '../components/ui/primitives';
import { Gauge } from '../components/ui/Charts';
import { EvidencePanel, evidenceStats } from '../components/domain/case';
import { fmtDate } from '../lib/format';
import { DocumentIntake } from './DocumentIntake';
import { useSession } from '../context/SessionContext';
import { rec, text } from '../lib/guards';

/* ───────────────── Clinical Evidence workspace ───────────────── */

export function EvidenceWorkspace() {
  const { cases } = useData();
  const { can } = useSession();
  const [attachOpen, setAttachOpen] = useState(false);
  const [sp, setSp] = useSearchParams();
  const id = sp.get('case') ?? '';
  const { data: c, error, loading, reload } = useAsync(() => (id ? api.getCase(id) : Promise.resolve(null)), [id]);
  const st = useMemo(() => (c ? evidenceStats(c.evaluation_bundle, rec(c.clinical_evidence_packet)) : null), [c]);
  const required = (c?.evaluation_bundle?.requirement_evaluations ?? []).filter((r) => r.policy_requirement.mandatory);
  return (
    <>
      <PageHead title="Clinical evidence" desc="Required versus available documentation, requirement-to-evidence mapping and source references for a case." />
      <Card>
        <label className="label" htmlFor="ec">Authorization request</label>
        <select id="ec" className="select" style={{ maxWidth: 420, marginTop: 6 }} value={id} onChange={(e) => setSp(e.target.value ? { case: e.target.value } : {})}>
          <option value="">Select a case…</option>
          {(cases ?? []).map((x) => <option key={x.authorization_id} value={x.authorization_id}>{x.authorization_id} — {x.patient_name} ({x.requested_service})</option>)}
        </select>
      </Card>
      <div style={{ height: 16 }} />
      {!id ? <Card><EmptyState icon="evidence" title="Choose a case" text="Evidence is evaluated per authorization request." /></Card>
        : loading && !c ? <Card><SkeletonBlock rows={6} /></Card>
        : error || !c ? <Card><ErrorState error={error ?? new Error('Case not found')} onRetry={reload} /></Card>
        : (<div className="stack">
          <div className="grid c3">
            <Card><CardHead title="Evidence completeness" /><Gauge value={st?.completeness ?? null} label="Evidence completeness" /><p className="muted small">{st?.total ? `${st.met} of ${st.total} extracted requirements met` : 'No requirements evaluated yet.'}</p></Card>
            <Card className="" ><CardHead title="Required vs available" />
              {required.length === 0 ? <p className="muted">No mandatory requirements recorded for this case.</p> : (
                <ul className="list-plain">{required.map((r) => <li key={r.requirement_id} className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><StatusBadge status={r.status} /><span className="small">{r.policy_requirement.requirement_text}</span></li>)}</ul>)}
            </Card>
            <Card><CardHead title="Actions" />
              <div className="stack"><Link className="btn" to={`/cases/${encodeURIComponent(id)}`}>Open case workspace</Link><Link className="btn" to={`/analysis?case=${encodeURIComponent(id)}`}>Re-run analysis</Link>{can('intake') && <button className="btn" onClick={() => setAttachOpen((o) => !o)}>{attachOpen ? 'Hide document upload' : 'Attach a clinical document'}</button>}</div>
              <p className="muted small" style={{ marginTop: 10 }}>Uploaded documents are extracted and must be confirmed by a reviewer before they count as evidence.</p>
            </Card>
          </div>
          {attachOpen && can('intake') && <DocumentIntake attachTo={id} />}
          <EvidencePanel c={c} />
        </div>)}
    </>
  );
}

/* ───────────────── Policy Intelligence ───────────────── */

function status(p: PolicyRow): { label: string; tone: string } {
  const now = new Date().toISOString().slice(0, 10);
  const s = (p.effective_date ?? '').slice(0, 10), e = (p.end_date ?? '').slice(0, 10);
  if (!s) return { label: 'Effective date unknown', tone: 'neutral' };
  if (s > now) return { label: 'Future-effective', tone: 'info' };
  if (e && e < now && e !== '9999-12-31') return { label: 'Retired / ended', tone: 'danger' };
  return { label: 'In effect', tone: 'success' };
}

const FIELDS: [string, string][] = [
  ['indications_limitations', 'Indications & limitations'], ['indication', 'Indications'], ['item_service_description', 'Item / service'],
  ['diagnoses_support', 'Diagnoses that support medical necessity'], ['diagnoses_dont_support', 'Diagnoses that do not support'],
  ['coding_guidelines', 'Coding guidelines'], ['doc_reqs', 'Documentation requirements'], ['description', 'Description'], ['cms_cov_policy', 'Coverage policy text'],
];

function PolicyBody({ doc }: { doc: Json }) {
  const shown = FIELDS.filter(([k]) => doc[k] && String(doc[k]).trim());
  return (
    <div className="stack">
      <dl className="kv"><dt>Version</dt><dd>{text(doc.lcd_version ?? doc.article_version ?? doc.document_version)}</dd><dt>Effective</dt><dd>{fmtDate(String(doc.effective_date ?? doc.article_eff_date ?? ''))}</dd>
        {doc.contractor_name_type ? <><dt>Contractor</dt><dd>{text(doc.contractor_name_type)}</dd></> : null}{doc.url ? <><dt>Source URL</dt><dd><a href={String(doc.url)} target="_blank" rel="noreferrer noopener">{String(doc.url)}</a></dd></> : null}
        <dt>Ingested from</dt><dd className="mono">{text(doc.source_file ?? doc.source_files)}</dd></dl>
      {shown.length === 0 ? <p className="muted">No structured requirement text is stored for this document.</p> : shown.map(([k, label]) => (
        <section key={k}><h4>{label}</h4><div className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', marginTop: 4 }}>{String(doc[k])}</div></section>))}
    </div>
  );
}

const fetchDoc = (p: PolicyRow): Promise<Json> => {
  const id = p.canonical_id ?? p.id ?? '';
  return p.doc_type === 'NCD' ? api.getNcd(id) : p.doc_type === 'LCD' ? api.getLcd(id) : api.getArticle(id);
};

export function PolicyIntelligence() {
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '', type = sp.get('type') ?? '', hcpcs = sp.get('hcpcs') ?? '';
  const dq = useDebounced(q), dh = useDebounced(hcpcs);
  const { data, error, loading, reload } = useAsync(() => api.searchPolicies({ q: dq, doc_type: type, hcpcs: dh, limit: 40 }), [dq, type, dh]);
  const [open, setOpen] = useState<PolicyRow | null>(null);
  const [cmp, setCmp] = useState<PolicyRow[]>([]);
  const [showCmp, setShowCmp] = useState(false);
  const detail = useAsync(() => (open ? fetchDoc(open) : Promise.resolve(null)), [open?.doc_type, open?.canonical_id]);
  const cmpA = useAsync(() => (showCmp && cmp[0] ? fetchDoc(cmp[0]) : Promise.resolve(null)), [showCmp, cmp[0]?.canonical_id]);
  const cmpB = useAsync(() => (showCmp && cmp[1] ? fetchDoc(cmp[1]) : Promise.resolve(null)), [showCmp, cmp[1]?.canonical_id]);
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  const toggle = (p: PolicyRow) => setCmp((c) => (c.some((x) => x.canonical_id === p.canonical_id && x.doc_type === p.doc_type) ? c.filter((x) => !(x.canonical_id === p.canonical_id && x.doc_type === p.doc_type)) : [...c, p].slice(-2)));
  return (
    <>
      <PageHead title="Policy intelligence" desc="CMS NCDs, LCDs and billing & coding articles as ingested into the platform. Contents are shown exactly as stored; they are not independently re-verified against cms.gov."
        actions={<button className="btn" disabled={cmp.length !== 2} onClick={() => setShowCmp(true)}>Compare selected ({cmp.length}/2)</button>} />
      <Card>
        <div className="row" style={{ marginBottom: 14 }}>
          <label className="sr-only" htmlFor="pol-q">Search policies</label>
          <input id="pol-q" className="input" style={{ maxWidth: 320 }} placeholder="Search title, ID or keyword" value={q} onChange={(e) => set('q', e.target.value)} />
          <label className="sr-only" htmlFor="pol-h">HCPCS code</label>
          <input id="pol-h" className="input" style={{ width: 150 }} placeholder="HCPCS e.g. E0601" value={hcpcs} onChange={(e) => set('hcpcs', e.target.value.toUpperCase())} />
          <div className="seg" role="group" aria-label="Document type">{[['', 'All'], ['NCD', 'NCD'], ['LCD', 'LCD'], ['ARTICLE', 'Articles']].map(([v, l]) => <button key={v} aria-pressed={type === v} onClick={() => set('type', v)}>{l}</button>)}</div>
        </div>
        {hcpcs && type === 'NCD' && <Alert tone="info">NCD lookup by HCPCS code is not supported by the catalog; use the LCD / Article filters or search by title.</Alert>}
        {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <SkeletonBlock rows={6} /> : !data || data.items.length === 0 ? <EmptyState icon="policy" title="No policies match" text="Ensure CMS data has been ingested, or loosen the filters." /> : (
          <div className="table-wrap"><table className="data stack-sm">
            <thead><tr><th aria-label="Compare" /><th>Type</th><th>ID</th><th>Title</th><th>Jurisdiction</th><th>Effective</th><th>Status</th></tr></thead>
            <tbody>{data.items.map((p) => { const s = status(p); const sel = cmp.some((x) => x.canonical_id === p.canonical_id && x.doc_type === p.doc_type); return (
              <tr key={`${p.doc_type}-${p.canonical_id}-${p.version}`}>
                <td><input type="checkbox" aria-label={`Compare ${p.id}`} checked={sel} onChange={() => toggle(p)} /></td>
                <td data-label="Type"><Badge tone="info">{p.doc_type}</Badge></td><td data-label="ID" className="mono">{text(p.id)}{p.version ? ` v${p.version}` : ''}</td>
                <td data-label="Title"><button className="btn ghost sm" style={{ whiteSpace: 'normal', textAlign: 'left', height: 'auto', padding: '2px 4px' }} onClick={() => setOpen(p)}>{text(p.title)}</button></td>
                <td data-label="Jurisdiction">{text(p.jurisdiction)}</td><td data-label="Effective">{fmtDate(p.effective_date)}</td><td data-label="Status"><Badge tone={s.tone}>{s.label}</Badge></td>
              </tr>); })}</tbody></table></div>)}
      </Card>
      <Drawer open={!!open} onClose={() => setOpen(null)} title={open ? `${open.doc_type} ${text(open.id)}` : ''}>
        {open && (<><h3 style={{ marginBottom: 10 }}>{text(open.title)}</h3>
          {detail.loading ? <SkeletonBlock rows={6} /> : detail.error ? <ErrorState error={detail.error} onRetry={detail.reload} /> : detail.data ? <PolicyBody doc={detail.data} /> : null}</>)}
      </Drawer>
      <Modal wide open={showCmp} onClose={() => setShowCmp(false)} title="Policy comparison">
        <div className="grid c2">{[0, 1].map((i) => { const a = i === 0 ? cmpA : cmpB; return (
          <div key={i}><h4>{cmp[i]?.doc_type} {text(cmp[i]?.id)}</h4><p className="small muted" style={{ marginBottom: 8 }}>{text(cmp[i]?.title)}</p>
            {a.loading ? <SkeletonBlock /> : a.error ? <ErrorState error={a.error} onRetry={a.reload} /> : a.data ? <PolicyBody doc={a.data} /> : null}</div>); })}</div>
      </Modal>
    </>
  );
}
