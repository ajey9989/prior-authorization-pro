import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/endpoints';
import { useAsync, useDebounced } from '../hooks/useAsync';
import type { Json } from '../api/types';
import { Badge, Card, CardHead, DispositionBadge, EmptyState, ErrorState, PageHead, Pager, SkeletonBlock, Tabs } from '../components/ui/primitives';
import { codeText, fmtDate, humanize } from '../lib/format';
import { text } from '../lib/guards';

const LIMIT = 15;

export function Patients() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '', gender = sp.get('gender') ?? '', plan = sp.get('plan') ?? '';
  const [skip, setSkip] = useState(0);
  const dq = useDebounced(q, 300);
  const filters = useAsync(() => api.patientFilters(), []);
  const { data, error, loading, reload } = useAsync(() => api.listPatients({ q: dq, gender, insurance_plan: plan, limit: LIMIT, skip }), [dq, gender, plan, skip]);
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); setSkip(0); };
  return (
    <>
      <PageHead title="Patient records" desc="Synthetic demonstration patients. Search by name, patient ID or member ID." />
      <Card>
        <div className="row" style={{ marginBottom: 14 }}>
          <label className="sr-only" htmlFor="pq">Search patients</label>
          <input id="pq" className="input" style={{ maxWidth: 320 }} placeholder="Search name, patient ID or member ID" value={q} onChange={(e) => set('q', e.target.value)} />
          <label className="sr-only" htmlFor="pg">Gender</label>
          <select id="pg" className="select" style={{ width: 150 }} value={gender} onChange={(e) => set('gender', e.target.value)}><option value="">Any gender</option>{(filters.data?.genders ?? []).map((g) => <option key={g}>{g}</option>)}</select>
          <label className="sr-only" htmlFor="pp">Insurance plan</label>
          <select id="pp" className="select" style={{ width: 200 }} value={plan} onChange={(e) => set('plan', e.target.value)}><option value="">Any plan</option>{(filters.data?.insurance_plans ?? []).map((g) => <option key={g}>{g}</option>)}</select>
        </div>
        {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <SkeletonBlock rows={6} /> : !data || data.items.length === 0 ? <EmptyState icon="patients" title="No patients found" text="Try a different search or clear the filters." /> : (<>
          <div className="table-wrap"><table className="data stack-sm">
            <thead><tr><th>Patient</th><th>ID</th><th>DOB / Age</th><th>Gender</th><th>Plan</th><th>Requests</th></tr></thead>
            <tbody>{data.items.map((p) => (
              <tr key={p.patient_id} className="clickable" onClick={() => nav(`/patients/${encodeURIComponent(p.patient_id)}`)}>
                <td data-label="Patient"><Link to={`/patients/${encodeURIComponent(p.patient_id)}`} onClick={(e) => e.stopPropagation()}>{text(p.first_name, '')} {text(p.last_name, '')}</Link></td>
                <td data-label="ID" className="mono">{p.patient_id}</td><td data-label="DOB / Age">{text(p.dob)}{p.age != null ? ` · ${p.age}` : ''}</td>
                <td data-label="Gender">{text(p.gender)}</td><td data-label="Plan">{text(p.insurance_plan)}</td><td data-label="Requests"><Badge tone={p.authorization_count ? 'info' : 'neutral'}>{p.authorization_count}</Badge></td>
              </tr>))}</tbody></table></div>
          <Pager skip={data.skip} limit={data.limit} total={data.total} onChange={setSkip} />
        </>)}
      </Card>
    </>
  );
}

function RecordTable({ rows, cols, empty }: { rows: Json[]; cols: { key: string; label: string }[]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  const val = (r: Json, k: string) => { const v = r[k]; return v && typeof v === 'object' && 'display_value' in (v as Json) ? text((v as Json).display_value) : text(v); };
  return (
    <div className="table-wrap"><table className="data stack-sm"><thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.slice(0, 100).map((r, i) => <tr key={i}>{cols.map((c) => <td key={c.key} data-label={c.label}>{val(r, c.key)}</td>)}</tr>)}</tbody></table></div>
  );
}

export function PatientProfile() {
  const { id = '' } = useParams();
  const [tab, setTab] = useState('overview');
  const { data, error, loading, reload } = useAsync(() => api.getPatient(id), [id]);
  if (loading && !data) return <><PageHead title="Patient" /><Card><SkeletonBlock rows={6} /></Card></>;
  if (error || !data) return <><PageHead title="Patient" /><Card><ErrorState error={error ?? new Error('Not found')} onRetry={reload} /></Card></>;
  const p = data.patient;
  const timeline = [
    ...data.authorization_requests.map((r) => ({ at: r.request_date ?? '', kind: 'Authorization', label: `${r.request_id} · ${codeText(r.requested_procedure_code)}`, to: `/cases/${encodeURIComponent(r.request_id)}`, disp: r.current_recommendation })),
    ...data.documents.map((d) => ({ at: text(d.created_at, ''), kind: 'Document', label: text(d.filename), to: '', disp: '' })),
    ...data.encounters.map((e) => ({ at: text(e.encounter_date ?? e.date, ''), kind: 'Encounter', label: text(e.encounter_type), to: '', disp: '' })),
  ].filter((t) => t.at).sort((a, b) => b.at.localeCompare(a.at));
  return (
    <>
      <PageHead title={`${text(p.first_name, '')} ${text(p.last_name, '')}`.trim() || p.patient_id} desc={`Synthetic patient ${p.patient_id}`} actions={<Link className="btn" to="/patients">Back to directory</Link>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'clinical', label: 'Clinical history' }, { id: 'auths', label: 'Authorizations', count: data.authorization_requests.length }, { id: 'docs', label: 'Evidence documents', count: data.documents.length }, { id: 'timeline', label: 'Timeline' }]} />
      {tab === 'overview' && (
        <div className="grid c2">
          <Card><CardHead title="Demographics" /><dl className="kv"><dt>Patient ID</dt><dd className="mono">{p.patient_id}</dd><dt>Date of birth</dt><dd>{text(p.dob)}</dd><dt>Age</dt><dd>{text(p.age)}</dd><dt>Gender</dt><dd>{text(p.gender)}</dd></dl></Card>
          <Card><CardHead title="Medicare / coverage" /><dl className="kv"><dt>Plan</dt><dd>{text(p.insurance_plan)}</dd><dt>Member ID</dt><dd className="mono">{text(p.member_id)}</dd>{p.summary_card_text ? <><dt>Summary</dt><dd>{text(p.summary_card_text)}</dd></> : null}</dl></Card>
          <Card className=""><CardHead title="Diagnosis history" sub={`${data.conditions.length} condition(s)`} /><RecordTable rows={data.conditions} cols={[{ key: 'diagnosis_code', label: 'Code' }, { key: 'diagnosis_name', label: 'Description' }, { key: 'onset_date', label: 'Onset' }]} empty="No conditions recorded." /></Card>
          <Card><CardHead title="Recent authorization requests" /><ul className="list-plain">{data.authorization_requests.slice(0, 5).map((r) => <li key={r.request_id} className="row between"><Link to={`/cases/${encodeURIComponent(r.request_id)}`}>{r.request_id}</Link><DispositionBadge value={r.current_recommendation} /></li>)}{data.authorization_requests.length === 0 && <li className="muted">None.</li>}</ul></Card>
        </div>
      )}
      {tab === 'clinical' && (
        <div className="stack">
          <Card><CardHead title="Conditions" /><RecordTable rows={data.conditions} cols={[{ key: 'diagnosis_code', label: 'Code' }, { key: 'diagnosis_name', label: 'Description' }, { key: 'onset_date', label: 'Onset' }]} empty="No conditions recorded." /></Card>
          <Card><CardHead title="Medications" /><RecordTable rows={data.medications} cols={[{ key: 'medication_name', label: 'Medication' }, { key: 'dosage', label: 'Dosage' }, { key: 'start_date', label: 'Start' }, { key: 'end_date', label: 'End' }]} empty="No medications recorded." /></Card>
          <Card><CardHead title="Procedures" /><RecordTable rows={data.procedures} cols={[{ key: 'procedure_code', label: 'Code' }, { key: 'procedure_name', label: 'Description' }, { key: 'procedure_date', label: 'Date' }]} empty="No procedures recorded." /></Card>
          <Card><CardHead title="Diagnostic results" /><RecordTable rows={data.diagnostic_results} cols={[{ key: 'test_name', label: 'Test' }, { key: 'result_value', label: 'Result' }, { key: 'reference_range', label: 'Reference' }, { key: 'test_date', label: 'Date' }]} empty="No results recorded." /></Card>
        </div>
      )}
      {tab === 'auths' && <Card>{data.authorization_requests.length === 0 ? <EmptyState title="No authorization requests" /> : <div className="table-wrap"><table className="data stack-sm"><thead><tr><th>Request</th><th>Service</th><th>Diagnosis</th><th>Date</th><th>Recommendation</th></tr></thead><tbody>{data.authorization_requests.map((r) => <tr key={r.request_id}><td data-label="Request"><Link to={`/cases/${encodeURIComponent(r.request_id)}`}>{r.request_id}</Link></td><td data-label="Service" className="mono">{codeText(r.requested_procedure_code)}</td><td data-label="Diagnosis">{codeText(r.diagnosis_code)}</td><td data-label="Date">{fmtDate(r.request_date)}</td><td data-label="Recommendation"><DispositionBadge value={r.current_recommendation} /></td></tr>)}</tbody></table></div>}</Card>}
      {tab === 'docs' && <Card><RecordTable rows={data.documents} cols={[{ key: 'filename', label: 'File' }, { key: 'file_type', label: 'Type' }, { key: 'upload_status', label: 'Status' }, { key: 'authorization_id', label: 'Linked request' }, { key: 'created_at', label: 'Uploaded' }]} empty="No uploaded documents for this patient." /></Card>}
      {tab === 'timeline' && <Card><CardHead title="Patient-specific timeline" />{timeline.length === 0 ? <p className="muted">No dated events.</p> : <ul className="timeline">{timeline.map((t, i) => <li key={i} className="tl-item"><Badge>{humanize(t.kind)}</Badge> {t.to ? <Link to={t.to}>{t.label}</Link> : t.label} {t.disp && <DispositionBadge value={t.disp} />}<div className="muted small">{fmtDate(t.at)}</div></li>)}</ul>}</Card>}
    </>
  );
}
