import { lazy, Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/endpoints';
import { useAsync } from '../hooks/useAsync';
import { useData } from '../context/DataContext';
import { Card, CardHead, DispositionBadge, EmptyState, ErrorState, PageHead, Skeleton, SkeletonBlock, Stat } from '../components/ui/primitives';
import { Donut, dispositionSlices, StackedBars } from '../components/ui/Charts';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { DISP_COLOR, DISP_META, fmtDateTime, fmtDuration, pct } from '../lib/format';
import { DISPOSITIONS } from '../api/types';

const DataGlobe = lazy(() => import('../components/three/DataGlobe'));

export default function Overview() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [grain, setGrain] = useState<'monthly' | 'weekly'>('monthly');
  const { data, error, loading, reload } = useAsync(() => api.analytics({ date_from: from || undefined, date_to: to || undefined }), [from, to]);
  const { cases, notifications, casesLoading } = useData();

  const trend = useMemo(() => (data ? (grain === 'monthly' ? data.trend_monthly : data.trend_weekly) : []), [data, grain]);
  const pending = useMemo(() => (cases ?? []).filter((c) => c.human_review_required && c.current_recommendation !== 'AWAITING_INTAKE').slice(0, 6), [cases]);
  const recent = useMemo(() => [...(cases ?? [])].sort((a, b) => String(b.last_updated).localeCompare(String(a.last_updated))).slice(0, 6), [cases]);
  const dist = data?.decision_distribution;
  const stackKeys = [...DISPOSITIONS.map((k) => ({ key: k, label: DISP_META[k].label, color: DISP_COLOR[k] })), { key: 'AWAITING_INTAKE', label: DISP_META.AWAITING_INTAKE.label, color: DISP_COLOR.AWAITING_INTAKE }];

  return (
    <>
      <PageHead title="Overview" desc="Live metrics calculated from stored authorization requests, evaluations and decision-support results."
        actions={<div className="row"><label className="small muted" htmlFor="df">From</label><input id="df" type="date" className="input" style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} /><label className="small muted" htmlFor="dt">To</label><input id="dt" type="date" className="input" style={{ width: 150 }} value={to} onChange={(e) => setTo(e.target.value)} />{(from || to) && <button className="btn sm" onClick={() => { setFrom(''); setTo(''); }}>Clear</button>}</div>} />

      <div className="hero-3d" style={{ marginBottom: 16 }}>
        <ErrorBoundary label="3D view unavailable">
          <Suspense fallback={<div style={{ position: 'absolute', inset: 0 }}><Skeleton h={260} r={14} /></div>}>
            {dist && <DataGlobe distribution={dist} total={data?.total_requests ?? 0} />}
          </Suspense>
        </ErrorBoundary>
        <div className="overlay-text">
          <div><h3>Authorization activity</h3><div className="small" style={{ opacity: 0.8 }}>Each node is a real request, coloured by its latest recommendation (up to 60 shown).</div></div>
          <div className="small" style={{ opacity: 0.8, alignSelf: 'flex-end' }}>{data ? `${data.total_requests} request(s) in range` : ''}</div>
        </div>
      </div>

      {error ? <Card><ErrorState error={error} onRetry={reload} title="Could not load analytics" /></Card> : loading && !data ? (
        <div className="grid stats">{Array.from({ length: 8 }).map((_, i) => <Card key={i}><SkeletonBlock rows={3} /></Card>)}</div>
      ) : data && (<>
        <div className="grid stats">
          <Stat label="Total requests" value={data.total_requests} icon="requests" note={`${data.awaiting_intake} awaiting evaluation`} />
          <Stat label="Approve (recommended)" value={dist?.APPROVE ?? 0} icon="check" tone={DISP_COLOR.APPROVE} />
          <Stat label="Deny (recommended)" value={dist?.DENY ?? 0} icon="x" tone={DISP_COLOR.DENY} />
          <Stat label="Pend" value={dist?.PEND ?? 0} icon="clock" tone={DISP_COLOR.PEND} />
          <Stat label="Nurse review" value={dist?.NURSE_REVIEW ?? 0} icon="user" tone={DISP_COLOR.NURSE_REVIEW} />
          <Stat label="Decision support unavailable" value={dist?.DECISION_SUPPORT_UNAVAILABLE ?? 0} icon="alert" tone={DISP_COLOR.DECISION_SUPPORT_UNAVAILABLE} />
          <Stat label="Avg processing time" value={data.avg_processing_seconds} format={fmtDuration} icon="clock" note={data.processing_samples ? `${data.processing_samples} timed case(s)` : 'No timed cases'} />
          <Stat label="Evidence completeness" value={data.evidence_completeness} format={pct} icon="evidence" note={`Requirements met across ${data.evaluations_counted} evaluation(s)`} />
        </div>
        <p className="muted small" style={{ margin: '8px 2px 16px' }}>Counts reflect <em>decision-support recommendations</em>, not final determinations. A human reviewer decides.</p>

        <div className="grid split">
          <Card>
            <CardHead title="Request volume by recommendation" actions={<div className="seg" role="group" aria-label="Trend granularity"><button aria-pressed={grain === 'monthly'} onClick={() => setGrain('monthly')}>Monthly</button><button aria-pressed={grain === 'weekly'} onClick={() => setGrain('weekly')}>Weekly</button></div>} />
            {trend.length === 0 ? <EmptyState icon="chart" title="No dated requests in this range" /> : <StackedBars data={trend} keys={stackKeys} />}
          </Card>
          <Card>
            <CardHead title="Status distribution" />
            {dist && <Donut slices={dispositionSlices(dist, { awaiting: data.awaiting_intake })} centerLabel="Requests" />}
          </Card>
        </div>
      </>)}

      <div className="grid c3" style={{ marginTop: 16 }}>
        <Card>
          <CardHead title="Pending reviewer tasks" actions={<Link to="/queue" className="small">Queue</Link>} />
          {casesLoading && !cases ? <SkeletonBlock /> : pending.length === 0 ? <p className="muted">Nothing awaiting review.</p> : (
            <ul className="list-plain">{pending.map((c) => <li key={c.authorization_id} className="row between"><Link to={`/cases/${encodeURIComponent(c.authorization_id)}`}>{c.authorization_id}</Link><DispositionBadge value={c.current_recommendation} /></li>)}</ul>)}
        </Card>
        <Card>
          <CardHead title="Recent patient cases" actions={<Link to="/requests" className="small">All</Link>} />
          {casesLoading && !cases ? <SkeletonBlock /> : recent.length === 0 ? <p className="muted">No cases.</p> : (
            <ul className="list-plain">{recent.map((c) => <li key={c.authorization_id}><Link to={`/cases/${encodeURIComponent(c.authorization_id)}`}>{c.patient_name}</Link><div className="muted small">{c.requested_service} · {fmtDateTime(c.last_updated)}</div></li>)}</ul>)}
        </Card>
        <Card>
          <CardHead title="Recent authorization activity" actions={<Link to="/notifications" className="small">All</Link>} />
          {notifications.length === 0 ? <p className="muted">No server activity recorded.</p> : (
            <ul className="timeline">{notifications.slice(0, 5).map((n) => <li key={n.id} className={`tl-item ${n.severity === 'warning' ? 'warn' : n.severity === 'error' ? 'err' : ''}`}><div className="small" style={{ fontWeight: 600 }}>{n.title}</div><div className="muted small">{n.authorization_id} · {fmtDateTime(n.timestamp)}</div></li>)}</ul>)}
        </Card>
      </div>
    </>
  );
}
