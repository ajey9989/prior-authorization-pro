import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/endpoints';
import { API_BASE, errorMessage } from '../api/client';
import { useAsync } from '../hooks/useAsync';
import { ROLE_LABEL, useSession, type Role } from '../context/SessionContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Alert, Badge, Card, CardHead, EmptyState, ErrorState, Field, PageHead, SkeletonBlock, Stat, Tabs } from '../components/ui/primitives';
import { Donut, dispositionSlices, HBars, StackedBars } from '../components/ui/Charts';
import { Icon } from '../components/ui/Icon';
import { DISPOSITIONS } from '../api/types';
import { DISP_COLOR, DISP_META, downloadCsv, fmtDateTime, fmtDuration, humanize, pct } from '../lib/format';

/* ───────────────── Reports & analytics ───────────────── */

export function Reports() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { data, error, loading, reload } = useAsync(() => api.analytics({ date_from: from || undefined, date_to: to || undefined }), [from, to]);
  const keys = [...DISPOSITIONS.map((k) => ({ key: k, label: DISP_META[k].label, color: DISP_COLOR[k] })), { key: 'AWAITING_INTAKE', label: 'Awaiting evaluation', color: DISP_COLOR.AWAITING_INTAKE }];
  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`analytics-${from || 'all'}-${to || 'all'}.csv`, [
      ['section', 'key', 'value'],
      ['summary', 'total_requests', data.total_requests], ['summary', 'awaiting_intake', data.awaiting_intake],
      ['summary', 'avg_processing_seconds', data.avg_processing_seconds], ['summary', 'evidence_completeness', data.evidence_completeness],
      ...Object.entries(data.decision_distribution).map(([k, v]) => ['decision_distribution', k, v]),
      ...data.trend_monthly.map((t) => ['monthly_total', t.period, t.total]),
      ...data.procedures.map((p) => ['procedure', p.code, p.total]),
      ...data.policy_citations.map((c) => ['policy_citation', c.citation, c.count]),
      ...data.reviewer_workload.map((r) => ['reviewer_actions', r.reviewer_id, r.actions]),
    ]);
  };
  return (
    <>
      <PageHead title="Reports & analytics" desc="All figures are calculated from stored records for the selected date range (by request date)."
        actions={<><input aria-label="From date" type="date" className="input" style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} /><input aria-label="To date" type="date" className="input" style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} />
          <button className="btn" onClick={exportCsv} disabled={!data}><Icon name="download" size={16} />CSV</button><button className="btn" onClick={() => window.print()} disabled={!data}>Print / PDF</button></>} />
      {error ? <Card><ErrorState error={error} onRetry={reload} /></Card> : loading && !data ? <Card><SkeletonBlock rows={8} /></Card> : data && (
        data.total_requests === 0 ? <Card><EmptyState icon="chart" title="No requests in this range" /></Card> : (
          <div className="stack">
            <div className="grid stats">
              <Stat label="Volume" value={data.total_requests} icon="requests" /><Stat label="Avg processing" value={data.avg_processing_seconds} format={fmtDuration} icon="clock" note={`${data.processing_samples} timed case(s)`} />
              <Stat label="Evidence completeness" value={data.evidence_completeness} format={pct} icon="evidence" /><Stat label="Pending reviewer action" value={data.pending_review_count} icon="queue" />
            </div>
            <div className="grid c2">
              <Card><CardHead title="Decision distribution" /><Donut slices={dispositionSlices(data.decision_distribution, { awaiting: data.awaiting_intake })} centerLabel="Requests" /></Card>
              <Card><CardHead title="Volume & recommendation trend (monthly)" />{data.trend_monthly.length ? <StackedBars data={data.trend_monthly} keys={keys} /> : <p className="muted">No dated requests.</p>}</Card>
              <Card><CardHead title="Procedure-level volume" sub="Top codes" />{data.procedures.length ? <HBars rows={data.procedures.map((p) => ({ label: p.code, value: p.total, sub: Object.entries(p.by_disposition).map(([k, v]) => `${v} ${k.toLowerCase().replace(/_/g, ' ')}`).join(', ') }))} /> : <p className="muted">None.</p>}</Card>
              <Card><CardHead title="Policy matching" sub="Most-cited policy documents in decisions" />{data.policy_citations.length ? <HBars color="var(--teal-400)" rows={data.policy_citations.map((c) => ({ label: c.citation, value: c.count }))} /> : <p className="muted">No citations recorded.</p>}</Card>
              <Card><CardHead title="Reviewer workload" />{data.reviewer_workload.length ? <HBars color="var(--cyan-400)" rows={data.reviewer_workload.map((r) => ({ label: r.reviewer_id, value: r.actions }))} /> : <p className="muted">No reviewer actions recorded.</p>}
                {Object.keys(data.reviewer_action_types).length > 0 && <div className="row" style={{ marginTop: 10 }}>{Object.entries(data.reviewer_action_types).map(([k, v]) => <Badge key={k}>{humanize(k)}: {v}</Badge>)}</div>}</Card>
              <Card><CardHead title="Historical comparison" />{data.trend_monthly.length < 2 ? <p className="muted">At least two months of data are needed for a comparison.</p> : (() => { const a = data.trend_monthly[data.trend_monthly.length - 2], b = data.trend_monthly[data.trend_monthly.length - 1]; const d = b.total - a.total; return <p>{b.period}: <strong>{b.total}</strong> request(s) vs {a.period}: <strong>{a.total}</strong> <Badge tone={d > 0 ? 'info' : 'neutral'}>{d >= 0 ? '+' : ''}{d}</Badge></p>; })()}</Card>
            </div>
          </div>))}
    </>
  );
}

/* ───────────────── Notifications ───────────────── */

export function Notifications() {
  const { notifications, notifError, unread, markAllRead, refresh, readUpTo } = useData();
  const { toast: notify } = useToast();
  const { localNotes, clearLocal } = useToast();
  const [tab, setTab] = useState('server');
  const seen = readUpTo;
  return (
    <>
      <PageHead title="Notifications & activity" desc="Server activity is derived from the persisted audit log and read state is saved per user on the server. Local messages are UI feedback from this browser session only and are not stored on the server."
        actions={<button className="btn" onClick={() => { markAllRead().catch((e) => notify(errorMessage(e), 'error')); }} disabled={!unread}>Mark all read ({unread})</button>} />
      <Card>
        <Tabs value={tab} onChange={setTab} tabs={[{ id: 'server', label: 'Server activity (persistent)', count: notifications.length }, { id: 'local', label: 'This session (local)', count: localNotes.length }]} />
        {tab === 'server' ? (notifError ? <ErrorState error={notifError} onRetry={() => void refresh()} /> : notifications.length === 0 ? <EmptyState icon="bell" title="No activity yet" text="Pipeline runs, reviewer actions and document attachments appear here." /> : (
          <ul className="timeline">{notifications.map((n) => (
            <li key={n.id} className={`tl-item ${n.severity === 'warning' ? 'warn' : n.severity === 'error' ? 'err' : ''}`}>
              <div className="row"><strong>{n.title}</strong>{n.timestamp > seen && <Badge tone="info">New</Badge>}</div>
              <div className="small"><Link to={`/cases/${encodeURIComponent(n.authorization_id)}`}>{n.authorization_id}</Link> · {n.actor_type.toLowerCase()} {n.actor_id}</div>
              <div className="muted small">{fmtDateTime(n.timestamp)}</div>
            </li>))}</ul>))
          : localNotes.length === 0 ? <EmptyState icon="bell" title="No local messages" /> : (<><button className="btn sm" onClick={clearLocal} style={{ marginBottom: 12 }}>Clear</button><ul className="list-plain">{localNotes.map((n) => <li key={n.id} className="row"><Badge tone={n.kind === 'error' ? 'danger' : n.kind === 'success' ? 'success' : 'info'}>{n.kind}</Badge>{n.text}<span className="muted small">{fmtDateTime(n.at)}</span></li>)}</ul></>)}
      </Card>
    </>
  );
}

/* ───────────────── Settings ───────────────── */

export function Settings() {
  const { session, can, serverAuth } = useSession();
  const { toast } = useToast();
  const health = useAsync(async () => { const [a, b] = await Promise.allSettled([api.health(), api.healthDb()]); return { api: a.status === 'fulfilled', apiErr: a.status === 'rejected' ? (a.reason as Error).message : null, db: b.status === 'fulfilled' ? b.value : null, dbErr: b.status === 'rejected' ? (b.reason as Error).message : null }; }, []);
  return (
    <>
      <PageHead title="Settings" desc="Session, capabilities and service connectivity." />
      <div className="grid c2">
        <Card><CardHead title="Session" /><dl className="kv"><dt>Reviewer ID</dt><dd className="mono">{session?.reviewerId}</dd><dt>Name</dt><dd>{session?.displayName}</dd><dt>Role</dt><dd>{session && ROLE_LABEL[session.role]}</dd></dl>
          <div className="divider" /><h4>Capabilities</h4>
          <ul className="list-plain" style={{ marginTop: 8 }}>{[['Create authorizations', can('intake')], ['Record review actions / overrides', can('review')]].map(([l, ok]) => <li key={String(l)} className="row">{ok ? <Badge tone="success">Allowed</Badge> : <Badge>Not allowed</Badge>}{String(l)}</li>)}</ul>
          <div style={{ marginTop: 14 }}>{serverAuth ? <Alert tone="success" title="Server-verified session">Your identity and role are verified by the API (signed token). Role restrictions and audit attribution are enforced server-side.</Alert> : <Alert tone="warning" title="Local session, not authentication">Server authentication is off. Your reviewer ID labels audit records and roles only change this interface. Set AUTH_ENABLED=true (see backend/.env.example) before handling real PHI.</Alert>}</div></Card>
        <Card><CardHead title="Service connectivity" actions={<button className="btn sm" onClick={health.reload}><Icon name="refresh" size={14} />Check</button>} />
          {health.loading && !health.data ? <SkeletonBlock rows={3} /> : health.data && (<dl className="kv"><dt>API base</dt><dd className="mono">{API_BASE}</dd><dt>API</dt><dd>{health.data.api ? <Badge tone="success">Healthy</Badge> : <Badge tone="danger">Unreachable</Badge>} {health.data.apiErr && <span className="small muted">{health.data.apiErr}</span>}</dd><dt>Database</dt><dd>{health.data.db ? <Badge tone="success">Connected</Badge> : <Badge tone="danger">Unavailable</Badge>} {health.data.dbErr && <span className="small muted">{health.data.dbErr}</span>}</dd></dl>)}
          <div className="divider" /><button className="btn" onClick={() => { try { localStorage.removeItem('pa.draft.new-auth.v1'); } catch { /* ignore */ } toast('Local intake draft cleared.', 'success'); }}>Clear saved intake draft</button></Card>
      </div>
    </>
  );
}

/* ───────────────── Login ───────────────── */

export function Login() {
  const { session, signIn } = useSession();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const cfg = useAsync(() => api.authConfig(), []);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('REVIEWER');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (session) return <Navigate to={loc.state?.from ?? '/'} replace />;
  const serverAuth = cfg.data?.enabled === true;
  const idErr = touched && !/^[A-Za-z0-9_.@-]{3,64}$/.test(id) ? 'Use 3–64 letters, numbers, dots, dashes or underscores.' : undefined;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setTouched(true); setErr(null);
    if (!/^[A-Za-z0-9_.@-]{3,64}$/.test(id) || busy) return;
    if (serverAuth) {
      setBusy(true);
      try {
        const r = await api.login(id, password);
        signIn({ reviewerId: r.user.id, displayName: r.user.name, role: r.user.role, token: r.token });
        nav(loc.state?.from ?? '/', { replace: true });
      } catch (ex) { setErr(errorMessage(ex)); setPassword(''); } finally { setBusy(false); }
    } else {
      signIn({ reviewerId: id, displayName: name.trim() || id, role });
      nav(loc.state?.from ?? '/', { replace: true });
    }
  };
  return (
    <div className="login-wrap">
      <form className="card login-card stack" onSubmit={submit}>
        <div className="row"><div className="brand-mark"><Icon name="shield" size={18} stroke="#fff" /></div><h2>PriorAuth<span style={{ color: 'var(--blue-600)' }}>IQ</span></h2></div>
        <p className="muted">Medicare prior-authorization decision support. Recommendations are advisory; a human reviewer decides.</p>
        {cfg.loading && !cfg.data ? <p className="muted" role="status">Contacting server…</p> : cfg.error ? <Alert tone="warning" title="Server unreachable">{cfg.error.message} You can still continue in local mode, but the interface will have no data.</Alert> : null}
        <Field label={serverAuth ? 'User ID' : 'Reviewer ID'} required error={idErr} hint={serverAuth ? undefined : 'Recorded in audit logs for actions you take.'}>{(p) => <input {...p} className="input" autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} />}</Field>
        {serverAuth ? (
          <Field label="Password" required>{(p) => <input {...p} type="password" className="input" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        ) : (<>
          <Field label="Display name">{(p) => <input {...p} className="input" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Role">{(p) => <select {...p} className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>{(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>}</Field>
        </>)}
        {err && <Alert tone="danger">{err}</Alert>}
        {cfg.data && !serverAuth && <Alert tone="info">Server authentication is off, so this is a local session. It labels your audit entries but does not protect data. Set AUTH_ENABLED=true on the API to require passwords.</Alert>}
        <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Continue'}</button>
      </form>
    </div>
  );
}

export function NotFound() {
  return <EmptyState icon="alert" title="Page not found" text={`There is no page at this address.`} action={<Link className="btn primary" to="/">Back to overview</Link>} />;
}

