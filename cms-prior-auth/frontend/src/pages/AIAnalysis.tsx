import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { api, type RouteOverrides } from '../api/endpoints';
import { errorMessage } from '../api/client';
import type { DecisionResult, EvaluationBundle, Explanation, Json } from '../api/types';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Alert, Badge, Card, CardHead, DispositionBadge, Field, PageHead, StatusBadge } from '../components/ui/primitives';
import { Icon } from '../components/ui/Icon';
import { STATES } from '../lib/validation';
import { arr, rec, text } from '../lib/guards';

type StageState = 'pending' | 'active' | 'done' | 'failed' | 'unavailable' | 'skipped';
interface Stage { id: number; title: string; call: 'A' | 'B' | 'C' | 'D'; state: StageState; detail: string }

const BASE: Omit<Stage, 'state' | 'detail'>[] = [
  { id: 1, title: 'Clinical evidence packet construction', call: 'A' },
  { id: 2, title: 'CMS policy routing', call: 'A' },
  { id: 3, title: 'NCD / LCD matching', call: 'A' },
  { id: 4, title: 'Restricted CMS RAG retrieval', call: 'A' },
  { id: 5, title: 'Requirement extraction', call: 'B' },
  { id: 6, title: 'Patient evidence matching', call: 'B' },
  { id: 7, title: 'Coding validation', call: 'B' },
  { id: 8, title: 'Administrative validation', call: 'B' },
  { id: 9, title: 'Decision-support evaluation', call: 'C' },
  { id: 10, title: 'Explanation generation', call: 'D' },
];
const CALL_LABEL = { A: 'Evidence + routing + retrieval', B: 'Policy evaluation', C: 'Decision support', D: 'Explanation' } as const;
const fresh = (): Stage[] => BASE.map((s) => ({ ...s, state: 'pending', detail: '' }));

interface Results { intake?: Json; bundle?: EvaluationBundle; decision?: DecisionResult; explanation?: Explanation }

export default function AIAnalysis() {
  const [sp, setSp] = useSearchParams();
  const caseId = sp.get('case') ?? '';
  const { cases, refresh } = useData();
  const { toast } = useToast();
  const reduce = useReducedMotion();
  const [stages, setStages] = useState<Stage[]>(fresh);
  const [res, setRes] = useState<Results>({});
  const [running, setRunning] = useState(false);
  const [failedCall, setFailedCall] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState('');
  const [date, setDate] = useState('');
  const runningRef = useRef(false);

  const patch = useCallback((ids: number[], state: StageState, detail?: (id: number) => string) =>
    setStages((s) => s.map((x) => (ids.includes(x.id) ? { ...x, state, detail: detail ? detail(x.id) : x.detail } : x))), []);

  const run = useCallback(async (from: 'A' | 'B' | 'C' | 'D' = 'A') => {
    if (!caseId || runningRef.current) return;
    runningRef.current = true; setRunning(true); setError(null); setFailedCall(null);
    const o: RouteOverrides = { override_state: state || undefined, override_date: date || undefined };
    const order = ['A', 'B', 'C', 'D'] as const;
    const idsOf = (c: string) => BASE.filter((b) => b.call === c).map((b) => b.id);
    const startIdx = order.indexOf(from);
    if (from === 'A') { setStages(fresh()); setRes({}); }
    else patch(order.slice(startIdx).flatMap(idsOf), 'pending', () => '');
    let local: Results = from === 'A' ? {} : { ...res };
    try {
      for (const call of order.slice(startIdx)) {
        patch(idsOf(call), 'active', () => `Running — backend executes “${CALL_LABEL[call]}” as one call…`);
        try {
          if (call === 'A') {
            const intake = await api.routeAndRetrieve(caseId, o);
            local = { ...local, intake }; setRes(local);
            const packet = rec(intake.clinical_evidence_packet), routing = rec(intake.policy_routing), retr = rec(intake.policy_retrieval);
            const miss = arr<string>(packet.missing_information).length;
            const nNcd = arr(routing.applicable_ncds).length, nLcd = arr(routing.applicable_lcds).length;
            const results = arr(retr.results ?? retr.chunks);
            const routed = routing.routing_status === 'RESOLVED';
            patch([1], 'done', () => `${arr(packet.provenance).length} sourced facts · ${miss} gap(s) flagged`);
            patch([2], routed ? 'done' : 'unavailable', () => `Routing status: ${text(routing.routing_status)}${arr<string>(routing.warnings)[0] ? ` — ${arr<string>(routing.warnings)[0]}` : ''}`);
            patch([3], nNcd + nLcd > 0 ? 'done' : 'unavailable', () => `${nNcd} NCD · ${nLcd} LCD applicable`);
            patch([4], results.length > 0 ? 'done' : 'unavailable', () => results.length ? `${results.length} policy passage(s) retrieved` : `No passages retrieved${arr<string>(retr.warnings)[0] ? ` — ${arr<string>(retr.warnings)[0]}` : ''}`);
          } else if (call === 'B') {
            const bundle = await api.evaluate(caseId, o);
            local = { ...local, bundle }; setRes(local);
            const s = bundle.summary;
            patch([5], bundle.requirements.length ? 'done' : 'unavailable', () => `${bundle.requirements.length} requirement(s) extracted`);
            patch([6], bundle.requirement_evaluations.length ? 'done' : 'unavailable', () => `${s.met ?? 0} met · ${s.not_met ?? 0} not met · ${s.unclear ?? 0} unclear`);
            patch([7], bundle.coding_validations.length ? 'done' : 'unavailable', () => `${bundle.coding_validations.filter((v) => v.status === 'PASS').length}/${bundle.coding_validations.length} passed`);
            patch([8], bundle.administrative_validations.length ? 'done' : 'unavailable', () => `${bundle.administrative_validations.filter((v) => v.status === 'PASS').length}/${bundle.administrative_validations.length} passed`);
          } else if (call === 'C') {
            const decision = await api.computeDecision(caseId);
            local = { ...local, decision }; setRes(local);
            patch([9], decision.recommended_disposition === 'DECISION_SUPPORT_UNAVAILABLE' ? 'unavailable' : 'done', () => `Recommendation: ${decision.recommended_disposition} (${decision.decision_certainty} certainty)`);
          } else {
            const explanation = await api.explain(caseId);
            local = { ...local, explanation }; setRes(local);
            patch([10], 'done', () => 'Explanation generated');
          }
        } catch (e) {
          const msg = errorMessage(e);
          patch(idsOf(call), 'failed', () => msg);
          patch(order.slice(order.indexOf(call) + 1).flatMap(idsOf), 'skipped', () => 'Not run because an earlier stage failed');
          setFailedCall(call); setError(`${CALL_LABEL[call]} failed: ${msg}`);
          toast(`Analysis stopped: ${msg}`, 'error');
          return;
        }
      }
      toast('Analysis complete. Recommendation is advisory and requires human review.', 'success');
      await refresh();
    } finally { runningRef.current = false; setRunning(false); }
  }, [caseId, state, date, res, patch, refresh, toast]);

  const auto = sp.get('auto') === '1';
  useEffect(() => {
    if (auto && caseId) { const n = new URLSearchParams(sp); n.delete('auto'); setSp(n, { replace: true }); void run('A'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bundle = res.bundle, decision = res.decision;
  const intakeWarnings = arr<string>(res.intake?.warnings);
  const doneCount = stages.filter((s) => s.state === 'done' || s.state === 'unavailable').length;

  return (
    <>
      <PageHead title="AI analysis" desc="Runs the real decision-support pipeline for a request and shows each stage as the backend reports it. Failures are shown as failures; nothing is simulated." />
      <Card>
        <div className="form-grid" style={{ gridTemplateColumns: 'minmax(0,2fr) repeat(2, minmax(0,1fr)) auto', alignItems: 'end' }}>
          <Field label="Authorization request" required>
            {(p) => (<>
              <input {...p} list="cases-list" className="input" placeholder="AUTH-…" value={caseId} disabled={running} onChange={(e) => { const n = new URLSearchParams(sp); n.set('case', e.target.value); setSp(n, { replace: true }); }} />
              <datalist id="cases-list">{(cases ?? []).map((c) => <option key={c.authorization_id} value={c.authorization_id}>{c.patient_name} · {c.requested_service}</option>)}</datalist>
            </>)}
          </Field>
          <Field label="State override" hint="Optional">{(p) => <select {...p} className="select" value={state} disabled={running} onChange={(e) => setState(e.target.value)}><option value="">From request</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select>}</Field>
          <Field label="Service date override" hint="Optional">{(p) => <input {...p} type="date" className="input" value={date} disabled={running} onChange={(e) => setDate(e.target.value)} />}</Field>
          {running
            ? <button className="btn" disabled aria-busy="true">Running…</button>
            : <button className="btn primary" disabled={!caseId} onClick={() => void run('A')}><Icon name="ai" size={16} />Run analysis</button>}
        </div>
      </Card>

      {error && (
        <div style={{ marginTop: 16 }}>
          <Alert tone="danger" title="Processing error">{error}
            <div className="row" style={{ marginTop: 8 }}>
              {failedCall && <button className="btn sm" onClick={() => void run(failedCall)} disabled={running}><Icon name="refresh" size={14} />Retry from “{CALL_LABEL[failedCall]}”</button>}
              <span className="small muted">No result is assumed for the failed stage.</span>
            </div>
          </Alert>
        </div>
      )}

      <div className="grid split" style={{ marginTop: 16 }}>
        <Card>
          <CardHead title="Processing pipeline" sub={`${doneCount} of ${stages.length} stages reported`} />
          <div className="progress" style={{ marginBottom: 14 }}><motion.div initial={false} animate={{ width: `${(doneCount / stages.length) * 100}%` }} /></div>
          <ol className="pipeline" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {stages.map((s) => (
              <motion.li key={s.id} className={`stage ${s.state === 'done' ? 'done' : s.state === 'active' ? 'active' : s.state === 'failed' ? 'failed' : s.state === 'unavailable' ? 'unavailable' : ''}`}
                layout={!reduce} aria-live={s.state === 'active' ? 'polite' : undefined}>
                <span className="num" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'unavailable' ? '∅' : s.id}</span>
                <div><div style={{ fontWeight: 600 }}>{s.title}</div><div className="muted small">{s.detail || (s.state === 'pending' ? 'Waiting' : '')}</div></div>
                <Badge tone={s.state === 'done' ? 'success' : s.state === 'failed' ? 'danger' : s.state === 'active' ? 'info' : s.state === 'unavailable' ? 'warning' : 'neutral'}>
                  {s.state === 'active' && !reduce ? <motion.span animate={{ opacity: [1, 0.4, 1] }} transition={{ repeat: Infinity, duration: 1.2 }}>running</motion.span> : s.state === 'unavailable' ? 'no data' : s.state}
                </Badge>
              </motion.li>))}
          </ol>
        </Card>

        <div className="stack">
          <Card>
            <CardHead title="Outcome" />
            {decision ? (<div className="stack">
              <DispositionBadge value={decision.recommended_disposition} />
              <p className="small muted">Advisory only. A qualified reviewer must act on this recommendation.</p>
              <Link className="btn primary" to={`/cases/${encodeURIComponent(caseId)}`}>Open case workspace</Link>
            </div>) : <p className="muted">No decision yet for this run.</p>}
          </Card>
          {res.explanation && <Card glass><CardHead title="Decision-support explanation" /><p>{res.explanation.summary}</p>{res.explanation.why.length > 0 && <ul style={{ margin: '8px 0 0 18px' }}>{res.explanation.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}</Card>}
        </div>
      </div>

      {(res.intake || bundle) && (
        <div className="grid c2" style={{ marginTop: 16 }}>
          {res.intake && (
            <Card>
              <CardHead title="Extracted clinical facts" sub="From the compiled evidence packet" />
              {(() => {
                const p = rec(res.intake.clinical_evidence_packet);
                const rows: [string, number][] = [['Conditions', arr(p.conditions).length], ['Medications', arr(p.medications).length], ['Procedures', arr(p.procedures).length], ['Diagnostic results', arr(p.diagnostic_results).length], ['Prior treatments', arr(p.prior_treatments).length], ['Clinical text inputs', arr(p.clinical_text).length]];
                return <dl className="kv" style={{ gridTemplateColumns: '1fr auto' }}>{rows.map(([k, v]) => <><dt key={k}>{k}</dt><dd key={k + 'v'}>{v}</dd></>)}</dl>;
              })()}
              {[...intakeWarnings, ...arr<string>(rec(res.intake.clinical_evidence_packet).missing_information)].map((w, i) => <div key={i} style={{ marginTop: 8 }}><Alert tone="warning">{w}</Alert></div>)}
            </Card>
          )}
          {bundle && (
            <Card>
              <CardHead title="Requirement matching" sub={`${bundle.summary.met ?? 0} met · ${bundle.summary.not_met ?? 0} not met · ${bundle.summary.unclear ?? 0} unclear`} />
              {bundle.requirement_evaluations.length === 0 ? <p className="muted">No requirements were evaluated.</p> : (
                <ul className="list-plain" style={{ maxHeight: 360, overflowY: 'auto' }}>{bundle.requirement_evaluations.map((r) => (
                  <li key={r.requirement_id} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}><StatusBadge status={r.status} /><div className="small">{r.policy_requirement.requirement_text}<div className="muted">{r.policy_citation} · {r.matching_evidence.length} evidence ref(s){r.missing_information.length ? ` · missing: ${r.missing_information.join('; ')}` : ''}</div></div></li>))}</ul>)}
            </Card>
          )}
          {bundle && (
            <Card>
              <CardHead title="Validation results" />
              <ul className="list-plain">{[...bundle.coding_validations, ...bundle.administrative_validations].map((v, i) => <li key={i} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}><StatusBadge status={v.status} /><div className="small"><strong>{v.validator}</strong> — {v.reason}</div></li>)}
                {bundle.coding_validations.length + bundle.administrative_validations.length === 0 && <li className="muted">No validations returned.</li>}</ul>
            </Card>
          )}
          {bundle && (bundle.missing_information.length > 0 || bundle.warnings.length > 0) && (
            <Card><CardHead title="Missing requirements & warnings" />
              <ul className="list-plain">{bundle.missing_information.map((m, i) => <li key={`m${i}`} className="small">• {m}</li>)}{bundle.warnings.map((m, i) => <li key={`w${i}`} className="small muted">⚠ {m}</li>)}</ul></Card>
          )}
        </div>
      )}
    </>
  );
}
