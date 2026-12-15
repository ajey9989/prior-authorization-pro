import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/endpoints';
import { errorMessage } from '../api/client';
import type { DocumentMeta, ExtractedDocument } from '../api/types';
import { useSession } from '../context/SessionContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Alert, Badge, Card, CardHead, Field } from '../components/ui/primitives';
import { Icon } from '../components/ui/Icon';
import { STATES } from '../lib/validation';
import { rec, text } from '../lib/guards';

/** Port of the original document-based intake: upload → extract → reviewer corrections → confirm → evaluate. */
export function DocumentIntake({ attachTo }: { attachTo?: string } = {}) {
  const { session } = useSession();
  const { refresh } = useData();
  const { toast } = useToast();
  const nav = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [meta, setMeta] = useState<DocumentMeta | null>(null);
  const [facts, setFacts] = useState<ExtractedDocument | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hcpcs, setHcpcs] = useState('');
  const [state, setState] = useState('');
  const [dos, setDos] = useState('');
  const busyRef = useRef(false);
  const reviewer = session?.reviewerId ?? 'unknown';

  const run = async (label: string, fn: () => Promise<void>) => {
    if (busyRef.current) return; // block duplicate submissions
    busyRef.current = true;
    setBusy(label); setErr(null);
    try { await fn(); } catch (e) { setErr(errorMessage(e)); } finally { busyRef.current = false; setBusy(null); }
  };

  const upload = () => run('Uploading and extracting…', async () => {
    if (!file) return;
    const m = await api.uploadDocument(file);
    setMeta(m);
    const f = await api.extractDocument(m.document_id);
    setFacts(f);
    setHcpcs(f.requested_service?.code ?? '');
    setState(f.geography?.state ?? '');
    setDos(f.requested_service?.date_of_service ?? '');
  });
  const patch = (fn: (f: ExtractedDocument) => void) => setFacts((f) => { if (!f) return f; const c = structuredClone(f); fn(c); return c; });
  const save = () => run('Saving corrections…', async () => {
    if (!meta || !facts) return;
    setFacts(await api.saveExtraction(meta.document_id, facts, reviewer));
    toast('Corrections saved.', 'success');
  });
  const confirmFacts = () => run('Confirming…', async () => {
    if (!meta || !facts) return;
    setFacts(await api.saveExtraction(meta.document_id, facts, reviewer));
    await api.confirmExtraction(meta.document_id, reviewer);
    setFacts((f) => (f ? { ...f, status: 'CONFIRMED' } : f));
    toast('Extracted facts confirmed and locked.', 'success');
  });
  const generate = () => run('Running CMS evaluation (this can take a minute)…', async () => {
    if (!meta || !facts) return;
    if (facts.status !== 'CONFIRMED') {
      setFacts(await api.saveExtraction(meta.document_id, facts, reviewer));
      await api.confirmExtraction(meta.document_id, reviewer);
      setFacts((f) => (f ? { ...f, status: 'CONFIRMED' } : f));
    }
    const res = await api.evaluateDocument(meta.document_id, { reviewer_id: reviewer, hcpcs_override: hcpcs || undefined, state_override: state || undefined, dos_override: dos || undefined });
    await refresh();
    const id = text(rec(res.authorization_request).request_id, '');
    toast(`Evaluation completed${id ? ` for ${id}` : ''}.`, 'success');
    if (id) nav(`/cases/${encodeURIComponent(id)}`);
  });

  const attach = () => run('Confirming and attaching…', async () => {
    if (!meta || !facts || !attachTo) return;
    if (facts.status !== 'CONFIRMED') {
      setFacts(await api.saveExtraction(meta.document_id, facts, reviewer));
      await api.confirmExtraction(meta.document_id, reviewer);
      setFacts((f) => (f ? { ...f, status: 'CONFIRMED' } : f));
    }
    await api.attachDocument(attachTo, meta.document_id, reviewer);
    await refresh();
    toast(`Document attached to ${attachTo}. Re-run analysis to include it.`, 'success');
    nav(`/analysis?case=${encodeURIComponent(attachTo)}`);
  });

  const confirmed = facts?.status === 'CONFIRMED';
  return (
    <div className="stack">
      <Card>
        <CardHead title="1. Upload clinical document" sub="PDF, DOCX or TXT. Every extracted fact keeps its source quote." />
        <div className="row">
          <input type="file" accept=".pdf,.docx,.txt" className="input" style={{ maxWidth: 360 }} aria-label="Clinical document" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setMeta(null); setFacts(null); setErr(null); }} />
          <button className="btn primary" disabled={!file || !!busy} onClick={upload}><Icon name="upload" size={16} />Upload & extract</button>
        </div>
        {busy && <p className="muted" role="status" style={{ marginTop: 10 }}>{busy}</p>}
        {err && <div style={{ marginTop: 10 }}><Alert tone="danger" title="Action failed">{err}</Alert></div>}
        {meta && <p className="small muted" style={{ marginTop: 10 }}>Document <code>{meta.document_id}</code> · {meta.page_count} page(s) · <Badge>{confirmed ? 'CONFIRMED' : meta.upload_status}</Badge></p>}
      </Card>

      {facts && (<>
        <Card>
          <CardHead title="2. Review & correct extracted facts" sub="Edits are recorded in the correction history with your reviewer ID." actions={<Badge tone={confirmed ? 'success' : 'warning'}>{confirmed ? 'Confirmed' : 'Draft extraction'}</Badge>} />
          {facts.missing_fields.length > 0 && <Alert tone="warning" title="Missing fields">{facts.missing_fields.join(', ')}</Alert>}
          <fieldset disabled={confirmed || !!busy} style={{ border: 0, padding: 0, margin: '12px 0 0' }}>
            <div className="form-grid">
              <Field label="Patient name">{(p) => <input {...p} className="input" value={facts.patient.name ?? ''} onChange={(e) => patch((f) => { f.patient.name = e.target.value; })} />}</Field>
              <Field label="Date of birth">{(p) => <input {...p} className="input" value={facts.patient.dob ?? ''} onChange={(e) => patch((f) => { f.patient.dob = e.target.value; })} />}</Field>
              <Field label="Requested service code (HCPCS/CPT)">{(p) => <input {...p} className="input" value={facts.requested_service.code ?? ''} onChange={(e) => { patch((f) => { f.requested_service.code = e.target.value; }); setHcpcs(e.target.value); }} />}</Field>
              <Field label="Provider NPI">{(p) => <input {...p} className="input" value={facts.provider.npi ?? ''} onChange={(e) => patch((f) => { f.provider.npi = e.target.value; })} />}</Field>
              <Field label="Clinical indication" className="full">{(p) => <textarea {...p} className="textarea" value={facts.clinical_indication ?? ''} onChange={(e) => patch((f) => { f.clinical_indication = e.target.value; })} />}</Field>
              <Field label="Provider justification" className="full">{(p) => <textarea {...p} className="textarea" value={facts.provider_justification ?? ''} onChange={(e) => patch((f) => { f.provider_justification = e.target.value; })} />}</Field>
            </div>
            <h4 style={{ margin: '16px 0 8px' }}>Diagnoses</h4>
            {facts.diagnoses.length === 0 ? <p className="muted small">None extracted.</p> : facts.diagnoses.map((dx, i) => (
              <div key={i} className="row" style={{ marginBottom: 6 }}>
                <input aria-label={`Diagnosis code ${i + 1}`} className="input" style={{ maxWidth: 140 }} value={dx.code ?? ''} onChange={(e) => patch((f) => { f.diagnoses[i].code = e.target.value; })} />
                <span className="small muted">{dx.description}</span>{dx.code_status && <Badge>{dx.code_status}</Badge>}
              </div>))}
          </fieldset>
          <h4 style={{ margin: '16px 0 8px' }}>Prior treatments & results (read-only)</h4>
          <ul className="small">
            {facts.prior_treatments.map((t, i) => <li key={`t${i}`}>{t.treatment_type}: {t.name}{t.duration ? ` (${t.duration})` : ''}{t.failed ? ' — failed' : ''}</li>)}
            {facts.diagnostic_results.map((r, i) => <li key={`r${i}`}>{r.test_name}: {r.result}{r.date ? ` (${r.date})` : ''}</li>)}
            {facts.prior_treatments.length + facts.diagnostic_results.length === 0 && <li className="muted">None extracted.</li>}
          </ul>
          <details style={{ marginTop: 12 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Source provenance ({facts.provenance_records.length})</summary>
            <ul className="list-plain" style={{ marginTop: 8 }}>{facts.provenance_records.map((p) => (
              <li key={p.fact_id} className="small"><strong>{p.fact_type}</strong>: {p.value} <span className="muted">· p.{p.page_number}{p.confidence != null ? ` · ${Math.round(p.confidence * 100)}%` : ''}</span>
                <blockquote style={{ margin: '2px 0 0', paddingLeft: 10, borderLeft: '3px solid var(--border)' }} className="muted">{p.source_text}</blockquote></li>))}</ul>
          </details>
          {!confirmed && <div className="row" style={{ marginTop: 14 }}><button className="btn" onClick={save} disabled={!!busy}>Save corrections</button><button className="btn" onClick={confirmFacts} disabled={!!busy}><Icon name="check" size={16} />Confirm facts</button></div>}
        </Card>

 {attachTo ? (
        <Card>
          <CardHead title={`3. Attach to ${attachTo}`} sub="Only reviewer-confirmed documents contribute to the evidence packet. Confirming locks the facts shown above." />
          <button className="btn primary" onClick={attach} disabled={!!busy}><Icon name="link" size={16} />Confirm facts & attach to case</button>
        </Card>) : (
        <Card>
          <CardHead title="3. Evaluate" sub="Runs routing, retrieval, evaluation and decision support on the confirmed facts. Facts are confirmed first if needed." />
          <div className="form-grid">
            <Field label="HCPCS override" hint="Optional. Overrides the extracted code.">{(p) => <input {...p} className="input" value={hcpcs} onChange={(e) => setHcpcs(e.target.value.toUpperCase())} />}</Field>
            <Field label="State override" hint="Required for LCD routing.">{(p) => <select {...p} className="select" value={state} onChange={(e) => setState(e.target.value)}><option value="">Not specified</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select>}</Field>
            <Field label="Date of service override">{(p) => <input {...p} type="date" className="input" value={dos} onChange={(e) => setDos(e.target.value)} />}</Field>
          </div>
          <div style={{ marginTop: 16 }}><button className="btn primary" onClick={generate} disabled={!!busy}><Icon name="ai" size={16} />Confirm & run evaluation</button></div>
        </Card>)}
      </>)}
    </div>
  );
}
