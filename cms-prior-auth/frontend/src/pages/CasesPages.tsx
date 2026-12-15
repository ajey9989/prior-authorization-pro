import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/endpoints';
import { useAsync } from '../hooks/useAsync';
import { useData } from '../context/DataContext';
import type { Assignment, CaseState, CaseSummary } from '../api/types';
import { useSession } from '../context/SessionContext';
import { DISPOSITIONS } from '../api/types';
import { Alert, Badge, Card, CardHead, DispositionBadge, EmptyState, ErrorState, PageHead, Pager, SkeletonBlock, Tabs } from '../components/ui/primitives';
import { Icon } from '../components/ui/Icon';
import { DISP_META, downloadCsv, fmtDateTime, humanize } from '../lib/format';

const PAGE = 15;

function CaseTable({ rows, assignments }: { rows: CaseSummary[]; assignments?: Map<string, Assignment> }) {
  const nav = useNavigate();
  if (rows.length === 0) return <EmptyState title="No matching cases" text="Adjust the filters or create a new authorization." />;
  return (
    <div className="table-wrap">
      <table className="data stack-sm">
        <thead><tr><th>Authorization</th><th>Patient</th><th>Service</th><th>Recommendation</th><th>Open items</th>{assignments && <th>Assignee</th>}<th>Updated</th></tr></thead>
        <tbody>{rows.map((c) => (
          <tr key={c.authorization_id} className="clickable" onClick={() => nav(`/cases/${encodeURIComponent(c.authorization_id)}`)}>
            <td data-label="Authorization"><Link to={`/cases/${encodeURIComponent(c.authorization_id)}`} onClick={(e) => e.stopPropagation()}>{c.authorization_id}</Link></td>
            <td data-label="Patient">{c.patient_name}</td><td data-label="Service" className="mono">{c.requested_service}</td>
            <td data-label="Recommendation"><DispositionBadge value={c.current_recommendation} /></td>
            <td data-label="Open items">{c.missing_information_count > 0 ? <Badge tone="warning">{c.missing_information_count} missing</Badge> : <span className="muted">—</span>}</td>
            {assignments && <td data-label="Assignee">{assignments.get(c.authorization_id)?.assignee_id ?? <span className="muted">Unassigned</span>}</td>}
            <td data-label="Updated" className="muted">{fmtDateTime(c.last_updated)}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

const STATES_FILTER: (CaseState | 'ALL')[] = ['ALL', ...DISPOSITIONS, 'AWAITING_INTAKE'];

export function Requests() {
  const { cases, casesError, casesLoading, refresh } = useData();
  const [sp, setSp] = useSearchParams();
  const f = (sp.get('state') ?? 'ALL') as CaseState | 'ALL';
  const q = sp.get('q') ?? '';
  const [skip, setSkip] = useState(0);
  const rows = useMemo(() => (cases ?? []).filter((c) => (f === 'ALL' || c.current_recommendation === f) && (!q || `${c.authorization_id} ${c.patient_name} ${c.requested_service}`.toLowerCase().includes(q.toLowerCase()))), [cases, f, q]);
  const setParam = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v && v !== 'ALL') n.set(k, v); else n.delete(k); setSp(n, { replace: true }); setSkip(0); };
  return (
    <>
      <PageHead title="Authorization requests" desc="All prior authorization requests with their latest decision-support recommendation."
        actions={<><button className="btn" onClick={() => downloadCsv('authorization-requests.csv', [['authorization_id', 'patient', 'service', 'recommendation', 'missing_items', 'updated'], ...rows.map((c) => [c.authorization_id, c.patient_name, c.requested_service, c.current_recommendation, c.missing_information_count, c.last_updated])])} disabled={!rows.length}><Icon name="download" size={16} />CSV</button><Link className="btn primary" to="/new"><Icon name="plus" size={16} />New</Link></>} />
      <Card>
        <div className="row" style={{ marginBottom: 14 }}>
          <label className="sr-only" htmlFor="q">Search requests</label>
          <input id="q" className="input" style={{ maxWidth: 320 }} placeholder="Search ID, patient or service code" value={q} onChange={(e) => setParam('q', e.target.value)} />
          <div className="seg" role="group" aria-label="Filter by recommendation">{STATES_FILTER.map((s) => <button key={s} aria-pressed={f === s} onClick={() => setParam('state', s)}>{s === 'ALL' ? 'All' : DISP_META[s].label}</button>)}</div>
        </div>
        {casesError ? <ErrorState error={casesError} onRetry={() => void refresh()} /> : casesLoading && !cases ? <SkeletonBlock rows={6} /> : (<><CaseTable rows={rows.slice(skip, skip + PAGE)} /><Pager skip={skip} limit={PAGE} total={rows.length} onChange={setSkip} /></>)}
      </Card>
    </>
  );
}

const TRIAGE: Record<string, number> = { NURSE_REVIEW: 0, PEND: 1, DENY: 2, DECISION_SUPPORT_UNAVAILABLE: 3, APPROVE: 4 };

export function ReviewQueue() {
  const { cases, casesError, casesLoading, refresh, assignments } = useData();
  const { session } = useSession();
  const analytics = useAsync(() => api.analytics(), []);
  const [tab, setTab] = useState('mine');
  const pendingIds = useMemo(() => new Set(analytics.data?.pending_review_ids ?? []), [analytics.data]);
  const byCase = useMemo(() => new Map(assignments.map((a) => [a.authorization_id, a])), [assignments]);
  const all = cases ?? [];
  const triage = (a: CaseSummary, b: CaseSummary) => (TRIAGE[a.current_recommendation] ?? 9) - (TRIAGE[b.current_recommendation] ?? 9);
  const needsReview = all.filter((c) => pendingIds.has(c.authorization_id));
  const mine = all.filter((c) => byCase.get(c.authorization_id)?.assignee_id === session?.reviewerId).sort(triage);
  const unassigned = needsReview.filter((c) => !byCase.get(c.authorization_id)).sort(triage);
  const others = all.filter((c) => { const a = byCase.get(c.authorization_id); return a && a.assignee_id !== session?.reviewerId; }).sort(triage);
  const reviewed = all.filter((c) => c.current_recommendation !== 'AWAITING_INTAKE' && !pendingIds.has(c.authorization_id));
  const awaiting = all.filter((c) => c.current_recommendation === 'AWAITING_INTAKE');
  const rows = { mine, unassigned, others, reviewed, awaiting }[tab] ?? [];
  return (
    <>
      <PageHead title="Review queue" desc="Cases that need human review. Open a case to inspect evidence and policy references, claim it, and record an action." />
      <Alert tone="info">Ordering is a UI triage aid (nurse review, pend, deny first), not a clinical priority score; the API does not provide priority.</Alert>
      <div style={{ height: 16 }} />
      <Card>
        <Tabs value={tab} onChange={setTab} tabs={[{ id: 'mine', label: 'Assigned to me', count: mine.length }, { id: 'unassigned', label: 'Unassigned', count: unassigned.length }, { id: 'others', label: 'Assigned to others', count: others.length }, { id: 'reviewed', label: 'Action recorded', count: reviewed.length }, { id: 'awaiting', label: 'Not yet evaluated', count: awaiting.length }]} />
        {casesError ? <ErrorState error={casesError} onRetry={() => void refresh()} /> : (casesLoading && !cases) || analytics.loading ? <SkeletonBlock rows={5} /> : analytics.error ? <ErrorState error={analytics.error} onRetry={analytics.reload} title="Could not determine review status" /> : <CaseTable rows={rows} assignments={byCase} />}
      </Card>
    </>
  );
}

export function DecisionHistory() {
  const { cases } = useData();
  const [sp, setSp] = useSearchParams();
  const id = sp.get('case') ?? '';
  const runs = useAsync(() => (id ? api.decisionHistory(id) : Promise.resolve([])), [id]);
  const actions = useAsync(() => (id ? api.caseHistory(id) : Promise.resolve([])), [id]);
  const decided = (cases ?? []).filter((c) => c.current_recommendation !== 'AWAITING_INTAKE');
  return (
    <>
      <PageHead title="Decision history" desc="Every decision-support run and reviewer action is retained for audit." />
      <div className="grid split">
        <Card>
          <CardHead title="Cases with decisions" sub={`${decided.length}`} />
          <ul className="list-plain" style={{ maxHeight: 520, overflowY: 'auto' }}>
            {decided.map((c) => <li key={c.authorization_id}><button className="btn ghost" style={{ width: '100%', justifyContent: 'space-between' }} aria-pressed={id === c.authorization_id} onClick={() => setSp({ case: c.authorization_id })}><span>{c.authorization_id}</span><DispositionBadge value={c.current_recommendation} /></button></li>)}
            {decided.length === 0 && <li className="muted">No evaluated cases yet.</li>}
          </ul>
        </Card>
        <div className="stack">
          {!id ? <Card><EmptyState icon="history" title="Select a case" text="Choose a case to see its decision runs and reviewer actions." /></Card> : (<>
            <Card>
              <CardHead title={`Decision runs · ${id}`} actions={<Link to={`/cases/${encodeURIComponent(id)}`} className="small">Open case</Link>} />
              {runs.loading ? <SkeletonBlock /> : runs.error ? <ErrorState error={runs.error} onRetry={runs.reload} /> : (runs.data ?? []).length === 0 ? <p className="muted">No runs.</p> : (
                <ul className="timeline">{(runs.data ?? []).map((r) => <li key={r.decision_id} className="tl-item"><DispositionBadge value={r.recommended_disposition} /> <span className="muted small">certainty {r.decision_certainty} · rule {r.rule_version}</span><div className="muted small">{fmtDateTime(r.created_at)} · {r.decision_id}</div></li>)}</ul>)}
            </Card>
            <Card>
              <CardHead title="Reviewer actions" />
              {actions.loading ? <SkeletonBlock /> : actions.error ? <ErrorState error={actions.error} onRetry={actions.reload} /> : (actions.data ?? []).length === 0 ? <p className="muted">No reviewer actions recorded.</p> : (
                <ul className="timeline">{(actions.data ?? []).map((a) => <li key={a.review_id} className={`tl-item ${a.action === 'OVERRIDE_RECOMMENDATION' ? 'warn' : ''}`}><strong>{humanize(a.action)}</strong>{a.intended_disposition && <> → <DispositionBadge value={a.intended_disposition} /></>}<div className="small">{a.reason}</div><div className="muted small">{a.reviewer_id} · {fmtDateTime(a.timestamp)}</div></li>)}</ul>)}
            </Card>
          </>)}
        </div>
      </div>
    </>
  );
}
