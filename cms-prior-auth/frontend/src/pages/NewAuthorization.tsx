import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { api } from '../api/endpoints';
import { ApiError, errorMessage } from '../api/client';
import type { HcpcsHit, NewAuthPayload, PatientRow } from '../api/types';
import { useDebounced } from '../hooks/useAsync';
import { useSession } from '../context/SessionContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Alert, Badge, Card, CardHead, Combobox, Field, PageHead, Tabs, type ComboOption } from '../components/ui/primitives';
import { Icon } from '../components/ui/Icon';
import { DocumentIntake } from './DocumentIntake';
import { HCPCS_CPT, ICD10, newAuthId, STATES, today } from '../lib/validation';
import { text } from '../lib/guards';
import { codeText } from '../lib/format';

interface Draft {
  authorization_id: string; patient_id: string; provider_id: string; state_code: string; diagnosis_codes: string[]; diag_input: string;
  service_code: string; quantity: string; duration: string; request_date: string; clinical_indication: string; provider_justification: string;
}
const DRAFT_KEY = 'pa.draft.new-auth.v1';
const blank = (): Draft => ({ authorization_id: newAuthId(), patient_id: '', provider_id: '', state_code: '', diagnosis_codes: [], diag_input: '', service_code: '', quantity: '', duration: '', request_date: today(), clinical_indication: '', provider_justification: '' });
const loadDraft = (): Draft | null => { try { const r = localStorage.getItem(DRAFT_KEY); return r ? { ...blank(), ...(JSON.parse(r) as Partial<Draft>) } : null; } catch { return null; } };

const STEPS = ['Patient', 'Provider', 'Insurance & Medicare', 'Diagnosis', 'Requested service', 'Coding check', 'Clinical documentation', 'Review & submit'];

function validateStep(i: number, d: Draft): Record<string, string> {
  const e: Record<string, string> = {};
  if (i === 0 && !d.patient_id.trim()) e.patient_id = 'Select an existing patient.';
  if (i === 1 && !d.provider_id.trim()) e.provider_id = 'Select or enter a provider ID.';
  if (i === 2 && d.state_code && !STATES.includes(d.state_code)) e.state_code = 'Choose a valid state.';
  if (i === 3) {
    if (d.diagnosis_codes.length === 0) e.diagnosis_codes = 'Add at least one ICD-10-CM code.';
    if (d.diag_input.trim() && !ICD10.test(d.diag_input.trim())) e.diag_input = 'Not a valid ICD-10-CM format (e.g. M17.11).';
  }
  if (i === 4) {
    if (!HCPCS_CPT.test(d.service_code.trim())) e.service_code = 'Enter a valid HCPCS (e.g. E0601) or 5-character CPT code.';
    if (!d.request_date) e.request_date = 'Request date is required.';
    if (d.quantity && !(Number(d.quantity) > 0)) e.quantity = 'Quantity must be a positive number.';
    if (d.duration && !(Number.isInteger(Number(d.duration)) && Number(d.duration) > 0)) e.duration = 'Duration must be a whole number of days.';
  }
  if (i === 6 && d.clinical_indication.trim().length < 10) e.clinical_indication = 'Describe the clinical indication (at least 10 characters).';
  if (i === 7 && !d.authorization_id.trim()) e.authorization_id = 'Authorization ID is required.';
  return e;
}

function useSearch<T>(fetcher: (q: string) => Promise<T[]>, map: (x: T) => ComboOption) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [opts, setOpts] = useState<ComboOption[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true; setLoading(true);
    fetcher(dq).then((r) => { if (live) setOpts(r.map(map)); }).catch(() => { if (live) setOpts([]); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);
  return { opts, loading, setQ };
}

function Wizard() {
  const nav = useNavigate();
  const reduce = useReducedMotion();
  const { session } = useSession();
  const { refresh, cases } = useData();
  const { toast } = useToast();
  const [d, setD] = useState<Draft>(() => loadDraft() ?? blank());
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [patient, setPatient] = useState<PatientRow | null>(null);
  const [covered, setCovered] = useState<{ n: number | null; err?: string }>({ n: null });
  const [dupes, setDupes] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));

  // Draft auto-save (per-browser convenience only)
  useEffect(() => {
    const t = setTimeout(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); setSavedAt(new Date().toLocaleTimeString()); } catch { /* storage unavailable */ } }, 600);
    return () => clearTimeout(t);
  }, [d]);

  const pat = useSearch<PatientRow>((q) => api.listPatients({ q, limit: 10 }).then((r) => r.items), (p) => ({ value: p.patient_id, label: `${text(p.first_name, '')} ${text(p.last_name, '')} — ${p.patient_id}`.trim(), sub: `${text(p.insurance_plan)} · ${text(p.gender)}` }));
  const prov = useSearch<Record<string, unknown>>((q) => api.listProviders(q), (p) => ({ value: text(p.provider_id, ''), label: `${text(p.first_name, '')} ${text(p.last_name, '')} — ${text(p.provider_id)}`.trim(), sub: `${text(p.specialty, '')} ${text(p.facility_name, '')}`.trim() }));

  const hc = useSearch<HcpcsHit>((q) => api.hcpcs(q), (h) => ({ value: h.code, label: h.code, sub: `${h.policy_references} CMS policy reference(s)` }));

  useEffect(() => {
    if (!d.patient_id) { setPatient(null); return; }
    let live = true;
    api.listPatients({ q: d.patient_id, limit: 5 }).then((r) => { if (live) setPatient(r.items.find((x) => x.patient_id === d.patient_id) ?? null); }).catch(() => { if (live) setPatient(null); });
    return () => { live = false; };
  }, [d.patient_id]);

  // Step 6: real catalog lookup for the HCPCS code
  useEffect(() => {
    if (step !== 5 || !HCPCS_CPT.test(d.service_code)) return;
    let live = true; setCovered({ n: null });
    api.searchPolicies({ hcpcs: d.service_code.toUpperCase(), limit: 50 }).then((r) => { if (live) setCovered({ n: r.total }); }).catch((e) => { if (live) setCovered({ n: null, err: errorMessage(e) }); });
    return () => { live = false; };
  }, [step, d.service_code]);

  // Step 8: duplicate check against existing requests
  useEffect(() => {
    if (step !== 7) return;
    api.listRequests().then((rs) => setDupes(rs.filter((r) => r.patient_id === d.patient_id && codeText(r.requested_procedure_code) === d.service_code.toUpperCase() && r.request_date === d.request_date).map((r) => r.request_id))).catch(() => setDupes([]));
  }, [step, d.patient_id, d.service_code, d.request_date]);

  const next = () => {
    const e = validateStep(step, d);
    setErrors(e);
    if (Object.keys(e).length === 0) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };
  const addDiag = () => {
    const v = d.diag_input.trim().toUpperCase();
    if (!v) return;
    if (!ICD10.test(v)) { setErrors({ diag_input: 'Not a valid ICD-10-CM format (e.g. M17.11).' }); return; }
    if (d.diagnosis_codes.includes(v)) { setErrors({ diag_input: 'Code already added.' }); return; }
    setD((p) => ({ ...p, diagnosis_codes: [...p.diagnosis_codes, v], diag_input: '' }));
    setErrors({});
  };

  const submit = async () => {
    if (submitting) return; // prevent duplicate submission
    for (let i = 0; i < STEPS.length; i++) {
      const e = validateStep(i, d);
      if (Object.keys(e).length) { setErrors(e); setStep(i); return; }
    }
    setSubmitting(true); setSubmitErr(null);
    try {
      const exists = await api.getRequest(d.authorization_id.trim()).then(() => true).catch((e) => { if (e instanceof ApiError && e.status === 404) return false; throw e; });
      if (exists) { setErrors({ authorization_id: 'This authorization ID already exists.' }); setSubmitErr('A request with this ID already exists.'); return; }
      const payload: NewAuthPayload = {
        authorization_id: d.authorization_id.trim(), patient_id: d.patient_id.trim(), provider_id: d.provider_id.trim(),
        requested_service: { code: d.service_code.trim().toUpperCase() }, diagnosis_codes: d.diagnosis_codes, request_date: d.request_date,
        quantity: d.quantity ? Number(d.quantity) : null, duration: d.duration ? Number(d.duration) : null,
        clinical_indication: d.clinical_indication.trim(), provider_justification: d.provider_justification.trim(),
        state_code: d.state_code || null, source: `web_console:${session?.reviewerId ?? 'unknown'}`,
      };
      await api.createRequest(payload);
      try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      await refresh();
      setDone(payload.authorization_id);
      toast(`Authorization ${payload.authorization_id} submitted.`, 'success');
    } catch (e) { setSubmitErr(errorMessage(e)); } finally { setSubmitting(false); }
  };

  const idInQueue = useMemo(() => (cases ?? []).some((c) => c.authorization_id === d.authorization_id), [cases, d.authorization_id]);

  if (done) return (
    <Card glass>
      <div className="state">
        <div className="ico" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}><Icon name="check" size={24} /></div>
        <h2>Request submitted</h2>
        <p className="muted">Authorization <strong>{done}</strong> was saved. Decision support has not been run yet — nothing is approved or denied.</p>
        <div className="row">
          <button className="btn primary" onClick={() => nav(`/analysis?case=${encodeURIComponent(done)}&auto=1`)}><Icon name="ai" size={16} />Run analysis now</button>
          <Link className="btn" to={`/cases/${encodeURIComponent(done)}`}>Open case</Link>
          <button className="btn" onClick={() => { setD(blank()); setStep(0); setDone(null); }}>New request</button>
        </div>
      </div>
    </Card>
  );

  return (
    <div className="stack">
      <Card>
        <ol className="row" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 6 }} aria-label="Progress">
          {STEPS.map((s, i) => (
            <li key={s} style={{ flex: '1 1 100px', minWidth: 84 }} aria-current={i === step ? 'step' : undefined}>
              <button type="button" onClick={() => { if (i <= step) setStep(i); }} className="btn ghost sm" style={{ width: '100%', flexDirection: 'column', height: 'auto', padding: 6, gap: 2, opacity: i > step ? 0.55 : 1 }} disabled={i > step}>
                <span style={{ width: 26, height: 26, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700, background: i < step ? 'var(--success)' : i === step ? 'var(--accent)' : 'var(--surface-2)', color: i <= step ? '#fff' : 'var(--text-3)' }}>{i < step ? '✓' : i + 1}</span>
                <span className="small" style={{ fontWeight: i === step ? 700 : 500, whiteSpace: 'normal', textAlign: 'center' }}>{s}</span>
              </button>
            </li>))}
        </ol>
        <div className="progress" style={{ marginTop: 10 }} role="progressbar" aria-label="Intake progress" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1}>
          <motion.div initial={false} animate={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
      </Card>

      <motion.div key={step} initial={reduce ? false : { opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}>
        <Card>
          <CardHead title={`${step + 1}. ${STEPS[step]}`} sub={savedAt ? `Draft auto-saved in this browser at ${savedAt}` : 'Drafts are saved in this browser only'} />
          <div className="form-grid">
            {step === 0 && (<>
              <Field label="Patient" required error={errors.patient_id} hint="Search by name, patient ID or member ID (existing records only)." className="full">
                {(p) => <Combobox id={p.id} describedBy={p['aria-describedby']} invalid={p['aria-invalid']} value={d.patient_id} onChange={(v) => set('patient_id', v)} options={pat.opts} loading={pat.loading} onQuery={pat.setQ} placeholder="e.g. PT_001" />}
              </Field>
              {patient && <div className="full"><Alert tone="info" title={`${text(patient.first_name, '')} ${text(patient.last_name, '')}`}>DOB {text(patient.dob)} · {text(patient.gender)} · {text(patient.insurance_plan)} · Member {text(patient.member_id)}</Alert></div>}
              {d.patient_id && !patient && <div className="full"><Alert tone="warning">No patient record matches “{d.patient_id}”. Evidence compilation will have no demographics for this ID.</Alert></div>}
            </>)}
            {step === 1 && (
              <Field label="Requesting provider" required error={errors.provider_id} className="full" hint="Search provider records or enter an ID.">
                {(p) => <Combobox id={p.id} describedBy={p['aria-describedby']} invalid={p['aria-invalid']} value={d.provider_id} onChange={(v) => set('provider_id', v)} options={prov.opts} loading={prov.loading} onQuery={prov.setQ} placeholder="Provider ID" />}
              </Field>
            )}
            {step === 2 && (<>
              <div className="full">
                <dl className="kv"><dt>Insurance plan</dt><dd>{patient ? text(patient.insurance_plan) : 'Select a patient first'}</dd><dt>Member ID</dt><dd>{patient ? text(patient.member_id) : '—'}</dd></dl>
                <p className="muted small">Plan and member details come from the patient record; the intake API does not accept edits to them.</p>
              </div>
              <Field label="Service state (MAC jurisdiction)" error={errors.state_code} hint="Used to route to Local Coverage Determinations.">
                {(p) => <select {...p} className="select" value={d.state_code} onChange={(e) => set('state_code', e.target.value)}><option value="">Not specified</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select>}
              </Field>
              {!d.state_code && <div className="full"><Alert tone="warning">Without a state, LCD routing may be uncertain and the case can resolve to PEND or NURSE_REVIEW.</Alert></div>}
            </>)}
            {step === 3 && (<>
              <Field label="ICD-10-CM diagnosis code" required error={errors.diag_input ?? errors.diagnosis_codes} className="full">
                {(p) => (<div className="row" style={{ flexWrap: 'nowrap' }}><input {...p} className="input" value={d.diag_input} placeholder="M17.11" onChange={(e) => set('diag_input', e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDiag(); } }} /><button type="button" className="btn" onClick={addDiag}>Add</button></div>)}
              </Field>
              <div className="full row">
                {d.diagnosis_codes.map((c) => <span key={c} className="badge info">{c}<button type="button" aria-label={`Remove ${c}`} className="icon-btn" style={{ width: 20, height: 20 }} onClick={() => set('diagnosis_codes', d.diagnosis_codes.filter((x) => x !== c))}><Icon name="x" size={12} /></button></span>)}
                {d.diagnosis_codes.length === 0 && <span className="muted small">No codes added.</span>}
              </div>
            </>)}
            {step === 4 && (<>
              <Field label="HCPCS / CPT code" required error={errors.service_code} hint="Suggestions come from codes in ingested CMS policies; any valid code may be entered.">
                {(p) => <Combobox id={p.id} describedBy={p['aria-describedby']} invalid={p['aria-invalid']} value={d.service_code} onChange={(v) => set('service_code', v.toUpperCase().slice(0, 5))} options={hc.opts} loading={hc.loading} onQuery={hc.setQ} placeholder="E0601" />}
              </Field>
              <Field label="Request / service date" required error={errors.request_date}>{(p) => <input {...p} type="date" className="input" value={d.request_date} onChange={(e) => set('request_date', e.target.value)} />}</Field>
              <Field label="Quantity" error={errors.quantity}>{(p) => <input {...p} inputMode="decimal" className="input" value={d.quantity} onChange={(e) => set('quantity', e.target.value)} />}</Field>
              <Field label="Duration (days)" error={errors.duration}>{(p) => <input {...p} inputMode="numeric" className="input" value={d.duration} onChange={(e) => set('duration', e.target.value)} />}</Field>
            </>)}
            {step === 5 && (
              <div className="full stack">
                <dl className="kv">
                  <dt>Service code</dt><dd><code>{d.service_code || '—'}</code> {HCPCS_CPT.test(d.service_code) ? <Badge tone="success">Format valid</Badge> : <Badge tone="danger">Invalid format</Badge>}</dd>
                  <dt>Diagnoses</dt><dd>{d.diagnosis_codes.map((c) => <code key={c} className="badge info" style={{ marginRight: 6 }}>{c}</code>)}</dd>
                </dl>
                {covered.err ? <Alert tone="warning" title="Catalog lookup unavailable">{covered.err}</Alert>
                  : covered.n == null ? <p className="muted">Checking CMS policy catalog…</p>
                  : covered.n > 0 ? <Alert tone="info" title={`${covered.n} CMS policy document(s) list this code`}><Link to={`/policies?hcpcs=${encodeURIComponent(d.service_code)}`}>Browse them in Policy Intelligence</Link>. This is a catalog lookup, not a coverage decision.</Alert>
                  : <Alert tone="warning" title="No CMS policy in the catalog lists this code">The case will likely resolve to “Decision support unavailable”. Double-check the code before submitting.</Alert>}
              </div>
            )}
            {step === 6 && (<>
              <Field label="Clinical indication" required error={errors.clinical_indication} className="full">{(p) => <textarea {...p} className="textarea" value={d.clinical_indication} onChange={(e) => set('clinical_indication', e.target.value)} />}</Field>
              <Field label="Provider justification" className="full">{(p) => <textarea {...p} className="textarea" value={d.provider_justification} onChange={(e) => set('provider_justification', e.target.value)} />}</Field>
              <p className="muted small full">To attach a clinical document (PDF, DOCX, TXT) use the “From clinical document” tab, which extracts facts for reviewer confirmation.</p>
            </>)}
            {step === 7 && (
              <div className="full stack">
                <Field label="Authorization ID" required error={errors.authorization_id}>{(p) => <input {...p} className="input" value={d.authorization_id} onChange={(e) => set('authorization_id', e.target.value)} />}</Field>
                <dl className="kv">
                  <dt>Patient</dt><dd>{d.patient_id}</dd><dt>Provider</dt><dd>{d.provider_id}</dd><dt>State</dt><dd>{d.state_code || 'Not specified'}</dd>
                  <dt>Diagnoses</dt><dd>{d.diagnosis_codes.join(', ')}</dd><dt>Service</dt><dd>{d.service_code}</dd><dt>Date</dt><dd>{d.request_date}</dd>
                  <dt>Quantity / days</dt><dd>{d.quantity || '—'} / {d.duration || '—'}</dd><dt>Indication</dt><dd>{d.clinical_indication}</dd><dt>Justification</dt><dd>{d.provider_justification || '—'}</dd>
                </dl>
                {(dupes.length > 0 || idInQueue) && <Alert tone="warning" title="Possible duplicate">{idInQueue ? 'This authorization ID is already in the queue. ' : ''}{dupes.length > 0 && `Existing request(s) for the same patient, code and date: ${dupes.join(', ')}.`}</Alert>}
                {submitErr && <Alert tone="danger" title="Submission failed">{submitErr}</Alert>}
              </div>
            )}
          </div>
          <div className="row between" style={{ marginTop: 24 }}>
            <button className="btn" onClick={() => { setErrors({}); setStep((s) => Math.max(0, s - 1)); }} disabled={step === 0 || submitting}><Icon name="chevL" size={16} />Previous</button>
            <div className="row">
              <button className="btn ghost" onClick={() => { try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ } setD(blank()); setStep(0); setErrors({}); }}>Discard draft</button>
              {step < STEPS.length - 1
                ? <button className="btn primary" onClick={next}>Next<Icon name="chevR" size={16} /></button>
                : <button className="btn primary" onClick={submit} disabled={submitting}>{submitting ? 'Submitting…' : 'Submit request'}</button>}
            </div>
          </div>
        </Card>
      </motion.div>
    </div>
  );
}

export default function NewAuthorization() {
  const [tab, setTab] = useState('form');
  return (
    <>
      <PageHead title="New authorization" desc="Create a prior authorization request through guided intake, or start from a clinical document." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'form', label: 'Guided intake' }, { id: 'doc', label: 'From clinical document' }]} />
      {tab === 'form' ? <Wizard /> : <DocumentIntake />}
    </>
  );
}
