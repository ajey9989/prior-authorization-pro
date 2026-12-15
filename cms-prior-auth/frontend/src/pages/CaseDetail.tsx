import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/endpoints';
import { errorMessage } from '../api/client';
import type { Disposition, ReviewCase } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { useSession } from '../context/SessionContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Alert, Badge, Card, CardHead, DispositionBadge, EmptyState, ErrorState, Field, Modal, PageHead, SkeletonBlock, Tabs } from '../components/ui/primitives';
import { Icon } from '../components/ui/Icon';
import { DecisionPanel, EvidencePanel, PolicyPanel } from '../components/domain/case';
import { codeText, DISP_META, fmtDateTime, humanize } from '../lib/format';
import { rec, text } from '../lib/guards';

const ACTIONS = [
  { v: 'ACCEPT_RECOMMENDATION', label: 'Accept recommendation', help: 'Record that you reviewed and agree with the decision-support output.' },
  { v: 'REQUEST_MORE_INFORMATION', label: 'Request more information', help: 'Ask for additional documentation before proceeding.' },
  { v: 'ESCALATE', label: 'Escalate', help: 'Send to a senior or specialist reviewer.' },
  { v: 'OVERRIDE_RECOMMENDATION', label: 'Override recommendation', help: 'Record a different disposition. Requires a documented rationale.' },
];
const OVERRIDE_TARGETS: Disposition[] = ['APPROVE', 'DENY', 'PEND', 'NURSE_REVIEW'];

function ReviewPanel({ c, onDone }: { c: ReviewCase; onDone: () => void }) {
  const { session, can } = useSession();
  const { refresh } = useData();
  const { toast } = useToast();
  const [action, setAction] = useState(ACTIONS[0].v);
  const [disp, setDisp] = useState<Disposition>('PEND');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = c.decision_support_result?.recommended_disposition;
  const targets = current === 'DECISION_SUPPORT_UNAVAILABLE' ? OVERRIDE_TARGETS.filter((t) => t !== 'APPROVE') : OVERRIDE_TARGETS.filter((t) => t !== current);
  const reasonErr = touched && reason.trim().length < 10 ? 'Enter a rationale of at least 10 characters.' : undefined;
  const isOverride = action === 'OVERRIDE_RECOMMENDATION';

  const submit = async () => {
    if (busy || !session) return;
    setBusy(true);
    try {
      await api.recordAction(c.authorization_id, { action, reason: reason.trim(), reviewer_id: session.reviewerId, intended_disposition: isOverride ? disp : undefined });
      toast('Reviewer action recorded and audited.', 'success');
      setConfirm(false); setReason(''); setTouched(false);
      await refresh(); onDone();
    } catch (e) { toast(errorMessage(e), 'error'); setConfirm(false); } finally { setBusy(false); }
  };

  return (
    <div className="grid split">
      <Card>
        <CardHead title="Record reviewer action" sub={`Recorded as ${session?.reviewerId} · timestamp assigned by the server`} />
        {!c.decision_support_result && <Alert tone="warning">There is no decision-support result to review yet.</Alert>}
        {!can('review') && <Alert tone="info">Your role ({session?.role}) is read-only for review actions.</Alert>}
        <form className="stack" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); setTouched(true); if (reason.trim().length >= 10) setConfirm(true); }}>
          <Field label="Action" required>{(p) => (<select {...p} className="select" value={action} onChange={(e) => setAction(e.target.value)}>{ACTIONS.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}</select>)}</Field>
          <p className="muted small">{ACTIONS.find((a) => a.v === action)?.help}</p>
          {isOverride && <Field label="Intended disposition" required hint={current === 'DECISION_SUPPORT_UNAVAILABLE' ? 'An unavailable result cannot be converted to approval from this screen.' : undefined}>{(p) => (<select {...p} className="select" value={disp} onChange={(e) => setDisp(e.target.value as Disposition)}>{targets.map((t) => <option key={t} value={t}>{DISP_META[t].label}</option>)}</select>)}</Field>}
          <Field label="Rationale" required error={reasonErr}>{(p) => (<textarea {...p} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} onBlur={() => setTouched(true)} placeholder="Document the clinical or administrative basis for this action." />)}</Field>
          <div><button className="btn primary" disabled={!can('review') || !c.decision_support_result || busy}><Icon name="check" size={16} />Review & submit</button></div>
        </form>
        <Modal open={confirm} onClose={() => setConfirm(false)} title={isOverride ? 'Confirm override' : 'Confirm action'}
          footer={<><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><button className={`btn ${isOverride ? 'danger' : 'primary'}`} disabled={busy} onClick={submit}>{busy ? 'Recording…' : 'Confirm and record'}</button></>}>
          <p>This writes a permanent entry to the audit log for <strong>{c.authorization_id}</strong>.</p>
          <dl className="kv" style={{ marginTop: 12 }}><dt>Action</dt><dd>{humanize(action)}</dd>{isOverride && <><dt>Recommendation</dt><dd>{current ? DISP_META[current].label : '—'} → <strong>{DISP_META[disp].label}</strong></dd></>}<dt>Reviewer</dt><dd>{session?.reviewerId}</dd><dt>Rationale</dt><dd>{reason}</dd></dl>
        </Modal>
      </Card>
      <Card>
        <CardHead title="Review history" sub={`${c.review_history.length} action(s)`} />
        {c.review_history.length === 0 ? <p className="muted">No reviewer actions recorded.</p> : (
          <ul className="timeline">{c.review_history.map((r) => (
            <li key={r.review_id} className={`tl-item ${r.action === 'OVERRIDE_RECOMMENDATION' ? 'warn' : ''}`}>
              <div><strong>{humanize(r.action)}</strong>{r.intended_disposition && <> → <DispositionBadge value={r.intended_disposition} /></>}</div>
              <div className="small">{r.reason}</div><div className="muted small">{r.reviewer_id} · {fmtDateTime(r.timestamp)}</div>
            </li>))}</ul>)}
      </Card>
    </div>
  );
}

function AssignmentCard({ id }: { id: string }) {
  const { session, can, serverAuth } = useSession();
  const { assignments, refresh } = useData();
  const { toast } = useToast();
  const cur = assignments.find((a) => a.authorization_id === id);
  const [assignee, setAssignee] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const me = session?.reviewerId ?? '';
  const isAdmin = session?.role === 'ADMIN';
  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); toast(okMsg, 'success'); setNote(''); setAssignee(''); await refresh(); } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHead title="Assignment" sub={cur ? `Assigned by ${cur.assigned_by} · ${fmtDateTime(cur.assigned_at)}` : 'Not assigned'} />
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div>{cur ? <><strong>{cur.assignee_id}</strong>{cur.assignee_id === me && <Badge tone="info"> You</Badge>}{cur.note && <div className="small muted">{cur.note}</div>}</> : <span className="muted">Nobody is responsible for this case yet.</span>}</div>
        {can('review') && (
          <div className="row">
            {cur?.assignee_id !== me && <button className="btn sm primary" disabled={busy} onClick={() => act(() => api.assign(id, me, me, note), 'Case assigned to you.')}>{cur ? 'Take over' : 'Assign to me'}</button>}
            {cur && (cur.assignee_id === me || isAdmin) && <button className="btn sm" disabled={busy} onClick={() => act(() => api.unassign(id, me), 'Case unassigned.')}>Unassign</button>}
          </div>)}
      </div>
      {can('review') && <div className="row" style={{ marginTop: 10 }}>
        <input className="input" style={{ flex: '1 1 220px' }} aria-label="Assignment note" placeholder="Optional note for the assignee" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        {(isAdmin || !serverAuth) && <><input className="input" style={{ width: 180 }} aria-label="Assign to reviewer ID" placeholder="Assign to reviewer ID" value={assignee} onChange={(e) => setAssignee(e.target.value)} /><button className="btn sm" disabled={busy || !/^[A-Za-z0-9_.@-]{1,64}$/.test(assignee)} onClick={() => act(() => api.assign(id, assignee, me, note), `Case assigned to ${assignee}.`)}>Assign</button></>}
      </div>}
    </Card>
  );
}

function AuditPanel({ c }: { c: ReviewCase }) {
  return (
    <Card>
      <CardHead title="Audit trail" sub="Immutable server-recorded workflow events" />
      {c.audit_events.length === 0 ? <EmptyState icon="history" title="No audit events" /> : (
        <ul className="timeline">{c.audit_events.map((e) => (
          <li key={e.event_id} className={`tl-item ${e.event_type.includes('OVERRIDE') ? 'warn' : e.event_type.includes('FAIL') ? 'err' : ''}`}>
            <strong>{humanize(e.event_type)}</strong><div className="muted small">{e.actor_type} · {e.actor_id} · {fmtDateTime(e.timestamp)}</div>
            {Object.keys(e.metadata).length > 0 && <div className="small mono muted">{text(e.metadata)}</div>}
          </li>))}</ul>)}
    </Card>
  );
}

export default function CaseDetail() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'decision';
  const { data: c, error, loading, reload } = useAsync((s) => { void s; return api.getCase(id); }, [id]);
  const { data: req } = useAsync(() => api.getRequest(id).catch(() => null), [id]);

  if (loading && !c) return <><PageHead title={`Case ${id}`} /><Card><SkeletonBlock rows={6} /></Card></>;
  if (error || !c) return <><PageHead title={`Case ${id}`} /><Card><ErrorState error={error ?? new Error('Case not found')} onRetry={reload} title={error && 'status' in error && (error as { status?: number }).status === 404 ? 'Case not found' : undefined} /></Card></>;

  const d = c.decision_support_result;
  const ps = rec(c.patient_summary);
  const disp = d?.recommended_disposition ?? 'AWAITING_INTAKE';
  const name = `${text(ps.first_name, '')} ${text(ps.last_name, '')}`.trim() || 'Unknown patient';
  return (
    <>
      <PageHead title={`Case ${c.authorization_id}`} desc="Decision-support workspace. Recommendations are advisory; a qualified human reviewer holds decision authority."
        actions={<><Link className="btn" to={`/analysis?case=${encodeURIComponent(id)}`}><Icon name="ai" size={16} />Run / re-run analysis</Link><button className="btn" onClick={reload}><Icon name="refresh" size={16} />Refresh</button></>} />
      <Card glass className="" >
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div>
            <div className="row"><DispositionBadge value={disp} />{d && <Badge>Certainty: {d.decision_certainty}</Badge>}{d?.requires_human_review !== false && <Badge tone="info">Human review required</Badge>}</div>
            <p className="muted small" style={{ marginTop: 6 }}>{DISP_META[disp].blurb}</p>
          </div>
          <dl className="kv" style={{ gridTemplateColumns: '110px auto', minWidth: 260 }}>
            <dt>Patient</dt><dd><Link to={`/patients/${encodeURIComponent(text(ps.patient_id, ''))}`}>{name}</Link> <span className="muted small">({text(ps.patient_id)})</span></dd>
            <dt>Service</dt><dd>{codeText(req?.requested_procedure_code)}</dd><dt>Diagnosis</dt><dd>{codeText(req?.diagnosis_code)}</dd>
            <dt>Request date</dt><dd>{req?.request_date ?? '—'}</dd><dt>Plan</dt><dd>{text(ps.insurance_plan)}</dd>
          </dl>
        </div>
      </Card>
      <div style={{ height: 16 }} />
      <Tabs value={tab} onChange={(t) => setSp({ tab: t }, { replace: true })} tabs={[{ id: 'decision', label: 'Decision' }, { id: 'evidence', label: 'Clinical evidence' }, { id: 'policy', label: 'Policy' }, { id: 'review', label: 'Review actions', count: c.review_history.length }, { id: 'audit', label: 'Audit trail', count: c.audit_events.length }]} />
      {tab === 'decision' && <><AssignmentCard id={c.authorization_id} /><div style={{ height: 16 }} /><DecisionPanel c={c} /></>}
      {tab === 'evidence' && <EvidencePanel c={c} />}
      {tab === 'policy' && <PolicyPanel c={c} />}
      {tab === 'review' && <ReviewPanel c={c} onDone={reload} />}
      {tab === 'audit' && <AuditPanel c={c} />}
    </>
  );
}
