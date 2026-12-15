import { Link } from 'react-router-dom';
import type { DecisionFactor, Disposition, EvaluationBundle, Json, PatientEvidence, ReviewCase, RequirementEvaluation, Validation } from '../../api/types';
import { arr, rec, text } from '../../lib/guards';
import { fmtDate } from '../../lib/format';
import { Alert, Badge, Card, CardHead, EmptyState, StatusBadge } from '../ui/primitives';

/* ───────── Evidence ───────── */

export type EvidenceClass = 'VERIFIED' | 'UNVERIFIED' | 'MISSING' | 'CONFLICTING' | 'UNSUPPORTED';
export const EVIDENCE_META: Record<EvidenceClass, { label: string; tone: string; help: string }> = {
  VERIFIED: { label: 'Verified', tone: 'success', help: 'Structured record or reviewer-confirmed document fact matched to a requirement.' },
  UNVERIFIED: { label: 'Extracted, unverified', tone: 'warning', help: 'Extracted from free text / unconfirmed document facts. Needs reviewer confirmation.' },
  MISSING: { label: 'Missing', tone: 'neutral', help: 'The policy requires information that was not found.' },
  CONFLICTING: { label: 'Conflicting', tone: 'danger', help: 'Evidence contradicts the requirement.' },
  UNSUPPORTED: { label: 'Unsupported / unmapped', tone: 'info', help: 'Present in the evidence packet but not tied to any extracted policy requirement.' },
};

export function classifyEvidence(e: PatientEvidence, provenance: Json[]): EvidenceClass {
  const prov = provenance.find((p) => text(p.source_record_id, '') === e.source_record_id);
  const conf = text(prov?.confirmation_status ?? e.evidence_quality, '');
  if (e.evidence_quality === 'EXTRACTED_FROM_TEXT' || e.evidence_quality === 'PATIENT_REPORTED' || (conf && conf !== 'CONFIRMED' && conf !== 'STRUCTURED')) return 'UNVERIFIED';
  return 'VERIFIED';
}

export function EvidenceChip({ c }: { c: EvidenceClass }) {
  const m = EVIDENCE_META[c];
  return <span title={m.help} className={`badge ${m.tone}`}>{m.label}</span>;
}

export function evidenceStats(bundle: EvaluationBundle | null, packet: Json) {
  const provenance = arr(packet.provenance);
  const reqs = bundle?.requirement_evaluations ?? [];
  const mapped = new Set<string>();
  let verified = 0, unverified = 0, conflicting = 0, missing = 0;
  for (const r of reqs) {
    r.matching_evidence.forEach((e) => { mapped.add(e.source_record_id); if (classifyEvidence(e, provenance) === 'VERIFIED') verified++; else unverified++; });
    r.contradicting_evidence.forEach((e) => { mapped.add(e.source_record_id); conflicting++; });
    if (r.status === 'UNCLEAR' || r.missing_information.length) missing += Math.max(1, r.missing_information.length);
  }
  const unsupported = provenance.filter((p) => !mapped.has(text(p.source_record_id, ''))).length;
  const total = bundle?.summary?.requirements_total ?? reqs.length;
  const met = bundle?.summary?.met ?? reqs.filter((r) => r.status === 'MET').length;
  return { verified, unverified, conflicting, missing, unsupported, total, met, completeness: total ? met / total : null, mapped };
}

export function RequirementCard({ r, provenance }: { r: RequirementEvaluation; provenance: Json[] }) {
  const pr = r.policy_requirement;
  return (
    <div className="card" style={{ padding: 16, boxShadow: 'none' }}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div className="row" style={{ gap: 6 }}><StatusBadge status={r.status} />{pr.mandatory ? <Badge tone="info">Mandatory</Badge> : <Badge>Optional</Badge>}{pr.conditional && <Badge tone="warning">Conditional</Badge>}<Badge>{pr.requirement_type}</Badge></div>
          <p style={{ marginTop: 8 }}>{pr.requirement_text}</p>
          {pr.conditional && pr.condition_text && <p className="muted small">Condition: {pr.condition_text}</p>}
        </div>
        <code className="muted" title="Policy citation">{r.policy_citation}</code>
      </div>
      <p className="muted small" style={{ marginTop: 8 }}>{r.rationale}</p>
      {(r.matching_evidence.length > 0 || r.contradicting_evidence.length > 0 || r.missing_information.length > 0) && <div className="divider" />}
      <ul className="list-plain">
        {r.matching_evidence.map((e) => (
          <li key={e.evidence_id} className="row" style={{ gap: 8 }}><EvidenceChip c={classifyEvidence(e, provenance)} /><span><strong>{e.display_value || e.value}</strong> <span className="muted small">· {e.fact_type} · {e.source_collection}/{e.source_field}{e.date ? ` · ${fmtDate(e.date)}` : ''}</span></span></li>
        ))}
        {r.contradicting_evidence.map((e) => (
          <li key={e.evidence_id} className="row" style={{ gap: 8 }}><EvidenceChip c="CONFLICTING" /><span><strong>{e.display_value || e.value}</strong> <span className="muted small">· {e.fact_type} · {e.source_collection}/{e.source_field}</span></span></li>
        ))}
        {r.missing_information.map((m, i) => (
          <li key={i} className="row" style={{ gap: 8 }}><EvidenceChip c="MISSING" /><span>{m}</span></li>
        ))}
      </ul>
    </div>
  );
}

export function EvidencePanel({ c }: { c: ReviewCase }) {
  const packet = rec(c.clinical_evidence_packet);
  const bundle = c.evaluation_bundle;
  const provenance = arr(packet.provenance);
  const st = evidenceStats(bundle, packet);
  if (!bundle && Object.keys(packet).length === 0) return <EmptyState title="No clinical evidence compiled yet" text="Run the analysis pipeline for this request to build the clinical evidence packet." action={<Link className="btn primary" to={`/analysis?case=${encodeURIComponent(c.authorization_id)}`}>Open AI Analysis</Link>} />;
  const unmapped = provenance.filter((p) => !st.mapped.has(text(p.source_record_id, '')));
  return (
    <div className="stack">
      <div className="grid stats">
        {(['VERIFIED', 'UNVERIFIED', 'MISSING', 'CONFLICTING', 'UNSUPPORTED'] as EvidenceClass[]).map((k) => (
          <Card key={k}><div className="stat-label"><EvidenceChip c={k} /></div><div className="stat-value">{k === 'VERIFIED' ? st.verified : k === 'UNVERIFIED' ? st.unverified : k === 'MISSING' ? st.missing : k === 'CONFLICTING' ? st.conflicting : st.unsupported}</div><div className="stat-note">{EVIDENCE_META[k].help}</div></Card>
        ))}
      </div>
      <Card>
        <CardHead title="Requirement ↔ evidence mapping" sub={bundle ? `${st.met} of ${st.total} requirements met · evaluation ${bundle.evaluation_id}` : undefined} />
        {bundle && bundle.requirement_evaluations.length > 0
          ? <div className="stack">{bundle.requirement_evaluations.map((r) => <RequirementCard key={r.requirement_id} r={r} provenance={provenance} />)}</div>
          : <EmptyState title="No requirements evaluated" text="No policy requirements were extracted for this case, so no evidence could be mapped." />}
      </Card>
      <Card>
        <CardHead title="Extracted clinical facts & sources" sub={`${provenance.length} facts with provenance`} />
        {provenance.length === 0 ? <p className="muted">No provenance records stored for this evidence packet.</p> : (
          <div className="table-wrap"><table className="data stack-sm">
            <thead><tr><th>Fact</th><th>Value</th><th>Source</th><th>Method</th><th>Review</th></tr></thead>
            <tbody>{provenance.slice(0, 200).map((p, i) => (
              <tr key={i}><td data-label="Fact">{text(p.fact_type)}</td><td data-label="Value">{text(p.value)}</td><td data-label="Source" className="mono">{text(p.source_collection)}{p.document_id ? ` · ${text(p.document_id)} p.${text(p.page_number)}` : ''}</td><td data-label="Method">{text(p.extraction_method, 'STRUCTURED')}</td>
                <td data-label="Review">{st.mapped.has(text(p.source_record_id, '')) ? <Badge tone="success">Mapped</Badge> : <Badge tone="info">Unmapped</Badge>} {p.confirmation_status ? <Badge>{text(p.confirmation_status)}</Badge> : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {unmapped.length > 0 && <p className="muted small" style={{ marginTop: 8 }}>{unmapped.length} fact(s) are not tied to any extracted requirement (“unsupported / unmapped”).</p>}
      </Card>
      {Array.isArray(packet.missing_information) && (packet.missing_information as string[]).length > 0 && (
        <Alert tone="warning" title="Gaps identified while building the evidence packet"><ul style={{ margin: '4px 0 0 18px' }}>{(packet.missing_information as string[]).map((m, i) => <li key={i}>{m}</li>)}</ul></Alert>
      )}
    </div>
  );
}

/* ───────── Policy ───────── */

export function PolicyPanel({ c }: { c: ReviewCase }) {
  const routing = rec(c.policy_routing_result);
  const ncds = arr(routing.applicable_ncds), lcds = arr(routing.applicable_lcds), arts = arr(routing.related_articles);
  const juris = rec(routing.jurisdiction), contractor = rec(routing.contractor);
  if (Object.keys(routing).length === 0) return <EmptyState icon="policy" title="No policy routing stored" text="Policy routing has not been run for this request." action={<Link className="btn primary" to={`/analysis?case=${encodeURIComponent(c.authorization_id)}`}>Run analysis</Link>} />;
  const list = (title: string, items: Json[], kind: string) => (
    <div>
      <h4 style={{ marginBottom: 8 }}>{title} <span className="muted">({items.length})</span></h4>
      {items.length === 0 ? <p className="muted small">None matched.</p> : (
        <ul className="list-plain">{items.map((d, i) => (
          <li key={i} className="card" style={{ padding: 12, boxShadow: 'none' }}>
            <div className="row between"><strong>{text(d.display_id ?? d.document_display_id ?? d.article_id ?? d.lcd_id ?? d.ncd_id ?? d.id)}</strong><Badge>{kind}{d.version || d.lcd_version || d.document_version ? ` v${text(d.version ?? d.lcd_version ?? d.document_version)}` : ''}</Badge></div>
            <div className="small">{text(d.title)}</div>
            <div className="muted small">{d.effective_date ? `Effective ${fmtDate(String(d.effective_date))}` : 'Effective date not provided'}{d.match_reason ? ` · ${text(d.match_reason)}` : ''}</div>
          </li>))}</ul>
      )}
    </div>
  );
  return (
    <div className="stack">
      <Card>
        <CardHead title="Why these policies were matched" actions={<Badge tone={routing.routing_status === 'RESOLVED' ? 'success' : 'warning'}>{text(routing.routing_status)}</Badge>} sub={`Routing confidence ${routing.routing_confidence != null ? Math.round(Number(routing.routing_confidence) * 100) + '%' : 'n/a'}`} />
        <dl className="kv">
          <dt>Jurisdiction</dt><dd>{text(juris.jurisdiction ?? juris.state ?? juris.name)}</dd>
          <dt>MAC contractor</dt><dd>{text(contractor.contractor_name ?? contractor.name ?? contractor.contractor_id)}</dd>
          <dt>Coding context</dt><dd className="mono">{text(routing.coding_context)}</dd>
        </dl>
        {arr<string>(routing.warnings).map((w, i) => <Alert key={i} tone="warning">{w}</Alert>)}
        {arr(routing.routing_trace).length > 0 && (
          <details style={{ marginTop: 12 }}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Routing trace ({arr(routing.routing_trace).length} steps)</summary>
            <ol style={{ paddingLeft: 18 }}>{arr(routing.routing_trace).map((s, i) => <li key={i} className="small"><strong>{text(s.action)}</strong> — <span className="muted">{text(s.result)}</span></li>)}</ol></details>
        )}
      </Card>
      <div className="grid c3">{list('National Coverage Determinations', ncds, 'NCD')}{list('Local Coverage Determinations', lcds, 'LCD')}{list('Billing & coding articles', arts, 'Article')}</div>
      {arr(routing.unresolved_references).length > 0 && <Alert tone="warning" title="Unresolved policy references">{arr(routing.unresolved_references).map((u, i) => <div key={i} className="small">{text(u.referenced_id)} — {text(u.reason)}</div>)}</Alert>}
      <Card>
        <CardHead title="Retrieved policy passages" sub="Restricted CMS RAG results (verbatim from indexed policy text)" />
        {c.retrieved_policy_sections.length === 0 ? <p className="muted">No passages stored.</p> : (
          <ul className="list-plain">{c.retrieved_policy_sections.slice(0, 20).flatMap((s) => arr(rec(s).results ?? rec(s).chunks ?? [s])).slice(0, 20).map((ch, i) => (
            <li key={i} className="card" style={{ padding: 12, boxShadow: 'none' }}><code className="muted">{text(ch.citation ?? ch.chunk_id)}</code><p className="small" style={{ marginTop: 6 }}>{text(ch.text ?? ch.chunk_text ?? ch.content)}</p></li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}

/* ───────── Decision (all five outcomes) ───────── */

const failing = (v: Validation) => ['FAIL', 'WARNING', 'MANUAL_REVIEW_REQUIRED', 'UNKNOWN'].includes(v.status);

function FactorList({ factors, effects, title, tone }: { factors: DecisionFactor[]; effects: string[]; title: string; tone: string }) {
  const f = factors.filter((x) => effects.includes(x.effect));
  if (!f.length) return null;
  return (
    <Card>
      <CardHead title={title} />
      <ul className="list-plain">{f.map((x) => (
        <li key={x.factor_id} className="row" style={{ alignItems: 'flex-start', gap: 10 }}><Badge tone={tone}>{x.factor_type.replace(/_/g, ' ')}</Badge><div style={{ flex: 1 }}>{x.description}{x.policy_citation && <div className="muted small mono">{x.policy_citation}</div>}</div></li>
      ))}</ul>
    </Card>
  );
}

function ValidationList({ title, items }: { title: string; items: Validation[] }) {
  return (
    <Card>
      <CardHead title={title} />
      {items.length === 0 ? <p className="muted">No validations recorded.</p> : (
        <ul className="list-plain">{items.map((v, i) => (
          <li key={i} className="row" style={{ alignItems: 'flex-start', gap: 10 }}><StatusBadge status={v.status} /><div style={{ flex: 1 }}><strong>{v.validator}</strong> <span className="muted small">· {v.subject}{v.policy_document ? ` · ${v.policy_document}` : ''}</span><div className="small">{v.reason}</div>{v.warnings.map((w, j) => <div key={j} className="small muted">⚠ {w}</div>)}</div></li>
        ))}</ul>
      )}
    </Card>
  );
}

export function DecisionPanel({ c }: { c: ReviewCase }) {
  const d = c.decision_support_result, b = c.evaluation_bundle;
  if (!d) {
    return <EmptyState icon="ai" title="No decision-support result yet" text="The analysis pipeline has not produced a recommendation for this request. Nothing is assumed in the meantime." action={<Link className="btn primary" to={`/analysis?case=${encodeURIComponent(c.authorization_id)}`}>Run analysis</Link>} />;
  }
  const disp = d.recommended_disposition as Disposition;
  const provenance = arr(rec(c.clinical_evidence_packet).provenance);
  const reqs = b?.requirement_evaluations ?? [];
  const met = reqs.filter((r) => r.status === 'MET' && r.policy_requirement.mandatory);
  const notMet = reqs.filter((r) => r.status === 'NOT_MET');
  const unclear = reqs.filter((r) => r.status === 'UNCLEAR');
  const coding = b?.coding_validations ?? [], admin = b?.administrative_validations ?? [];
  const routing = rec(c.policy_routing_result);
  const ex = c.decision_explanation;
  const reviewerNotes = c.review_history;

  return (
    <div className="stack">
      {ex && (
        <Card glass>
          <CardHead title="Decision explanation" sub={ex.generated_by && Object.keys(ex.generated_by).length ? `Generated by ${text(rec(ex.generated_by).method ?? rec(ex.generated_by).provider ?? 'deterministic rules')}` : undefined} />
          <p>{ex.summary}</p>
          {ex.why.length > 0 && <ul style={{ margin: '10px 0 0 18px' }}>{ex.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        </Card>
      )}

      {disp === 'APPROVE' && (<>
        <Card><CardHead title="Mandatory requirements passed" sub={`${met.length} satisfied`} />
          {met.length === 0 ? <p className="muted">No mandatory requirements recorded in the evaluation bundle.</p> : <div className="stack">{met.map((r) => <RequirementCard key={r.requirement_id} r={r} provenance={provenance} />)}</div>}</Card>
        <ValidationList title="Coding validation" items={coding} />
      </>)}

      {disp === 'DENY' && (<>
        <Alert tone="danger" title="Why this was flagged for denial">A failed requirement or non-covered condition was identified. A human reviewer must confirm; this is not a final determination.</Alert>
        <Card><CardHead title="Failed requirements" sub={`${notMet.length} not met`} />
          {notMet.length === 0 ? <p className="muted">No individual requirement is marked NOT_MET; see decision factors below.</p> : <div className="stack">{notMet.map((r) => <RequirementCard key={r.requirement_id} r={r} provenance={provenance} />)}</div>}</Card>
        <FactorList title="Blocking factors" factors={d.decision_factors} effects={['BLOCKING_FAILURE']} tone="danger" />
        <ValidationList title="Coding validation" items={coding.filter(failing).length ? coding.filter(failing) : coding} />
      </>)}

      {disp === 'PEND' && (<>
        <Alert tone="warning" title="Documentation needed to continue">Evaluation cannot conclude until the items below are provided.</Alert>
        <Card><CardHead title="Required follow-up" sub={`${d.missing_information.length} item(s)`} />
          {d.missing_information.length === 0 ? <p className="muted">No structured follow-up requests were generated.</p> : (
            <ul className="list-plain">{d.missing_information.map((m, i) => (
              <li key={i} className="row" style={{ gap: 10, alignItems: 'flex-start' }}><Badge tone={m.priority === 'REQUIRED' ? 'warning' : 'neutral'}>{m.priority}</Badge><div style={{ flex: 1 }}>{m.description}<div className="muted small">{m.request_type.replace(/_/g, ' ')}{m.policy_citation ? ` · ${m.policy_citation}` : ''}</div></div></li>
            ))}</ul>)}</Card>
        {unclear.length > 0 && <Card><CardHead title="Unclear requirements" sub={`${unclear.length} outstanding`} /><div className="stack">{unclear.map((r) => <RequirementCard key={r.requirement_id} r={r} provenance={provenance} />)}</div></Card>}
      </>)}

      {disp === 'NURSE_REVIEW' && (<>
        <Alert tone="info" title="Qualified clinical review required">Geographic policy conflicts, missing jurisdiction information, or other issues need a nurse/clinical reviewer.</Alert>
        <ValidationList title="Administrative & jurisdiction checks" items={admin.filter(failing).length ? admin.filter(failing) : admin} />
        <FactorList title="Issues requiring human review" factors={d.decision_factors} effects={['REQUIRES_HUMAN_REVIEW', 'BLOCKING_MISSING_INFORMATION']} tone="nurse" />
        <Card><CardHead title="Reviewer assignment & notes" />
          <p className="muted small">Assign the case from the Assignment card above. Notes below are the recorded reviewer actions for this case.</p>
          {reviewerNotes.length === 0 ? <p>No reviewer notes yet.</p> : <ul className="list-plain" style={{ marginTop: 8 }}>{reviewerNotes.map((r) => <li key={r.review_id}><strong>{r.reviewer_id}</strong> · {r.action.replace(/_/g, ' ')}<div className="small">{r.reason}</div></li>)}</ul>}
        </Card>
      </>)}

      {disp === 'DECISION_SUPPORT_UNAVAILABLE' && (<>
        <Alert tone="warning" title="Decision support unavailable — this is NOT an approval">The system could not establish applicable guidance. No clinical recommendation is made.</Alert>
        <Card><CardHead title="Why guidance could not be found" />
          <dl className="kv">
            <dt>Routing status</dt><dd>{text(routing.routing_status)}</dd>
            <dt>Reason codes</dt><dd>{d.reason_codes.length ? d.reason_codes.join(', ') : '—'}</dd>
            <dt>Intake status</dt><dd>{text(rec(b?.provenance).intake_status)}</dd>
          </dl>
          {[...arr<string>(routing.warnings), ...(b?.warnings ?? []), ...d.warnings].map((w, i) => <Alert key={i} tone="warning">{w}</Alert>)}
          {arr(routing.unresolved_references).length > 0 && <div style={{ marginTop: 8 }}><h4>Unresolved references</h4><ul>{arr(routing.unresolved_references).map((u, i) => <li key={i} className="small">{text(u.referenced_id)} — {text(u.reason)}</li>)}</ul></div>}
        </Card>
        <Card><CardHead title="Information that is available" />
          <dl className="kv"><dt>Requested service</dt><dd>{text(rec(c.clinical_evidence_packet).requested_service)}</dd><dt>Diagnosis codes</dt><dd>{arr<string>(rec(c.clinical_evidence_packet).diagnosis_codes).join(', ') || '—'}</dd><dt>Patient</dt><dd>{text(c.patient_summary.first_name)} {text(c.patient_summary.last_name, '')}</dd></dl>
          <div className="divider" />
          <h4>Recommended next administrative step</h4>
          <p className="small">Verify the HCPCS/CPT code, diagnosis codes and service state, then re-run the analysis; if guidance still cannot be established, escalate to a qualified reviewer for manual policy research. <span className="muted">(Interface guidance — not generated by the decision engine.)</span></p>
        </Card>
      </>)}

      {(d.missing_information.length > 0 && disp !== 'PEND') && (
        <Card><CardHead title="Outstanding information" /><ul className="list-plain">{d.missing_information.map((m, i) => <li key={i}>• {m.description}</li>)}</ul></Card>
      )}
      <Card>
        <CardHead title="Policy references" />
        {d.policy_citations.length === 0 ? <p className="muted">No policy citations were attached to this decision.</p> : <div className="row">{d.policy_citations.map((p) => <code key={p} className="badge info">{p}</code>)}</div>}
      </Card>
      {d.decision_factors.length > 0 && (
        <Card>
          <CardHead title="All decision factors" sub={`Rule version ${d.rule_version}`} />
          <div className="table-wrap"><table className="data stack-sm"><thead><tr><th>Type</th><th>Effect</th><th>Status</th><th>Description</th></tr></thead>
            <tbody>{d.decision_factors.map((f) => <tr key={f.factor_id}><td data-label="Type">{f.factor_type.replace(/_/g, ' ')}</td><td data-label="Effect"><Badge tone={f.effect === 'SUPPORTS_APPROVAL' ? 'success' : f.effect.startsWith('BLOCKING') ? 'danger' : f.effect === 'REQUIRES_HUMAN_REVIEW' ? 'nurse' : 'neutral'}>{f.effect.replace(/_/g, ' ')}</Badge></td><td data-label="Status">{f.status}</td><td data-label="Description">{f.description}</td></tr>)}</tbody></table></div>
        </Card>
      )}
    </div>
  );
}
