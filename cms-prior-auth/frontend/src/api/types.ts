/** Types mirror backend Pydantic models (app/models/*). Unknown/extra fields stay loosely typed. */

export type Disposition = 'APPROVE' | 'DENY' | 'PEND' | 'NURSE_REVIEW' | 'DECISION_SUPPORT_UNAVAILABLE';
export type CaseState = Disposition | 'AWAITING_INTAKE';

export const DISPOSITIONS: Disposition[] = ['APPROVE', 'DENY', 'PEND', 'NURSE_REVIEW', 'DECISION_SUPPORT_UNAVAILABLE'];

export type Json = Record<string, unknown>;

export interface NormalizedCode {
  source_value?: string;
  canonical_value?: string;
  display_value?: string;
}

export interface AuthRequest {
  request_id: string;
  patient_id: string;
  provider_id: string;
  requested_procedure_code?: NormalizedCode;
  diagnosis_code?: NormalizedCode | NormalizedCode[];
  request_date?: string;
  requested_quantity?: number | null;
  requested_duration_days?: number | null;
  clinical_indication?: string;
  medical_necessity?: string;
  provider_justification?: string;
  previous_treatment_info?: string;
  urgency?: string;
  state_code?: string | null;
  source?: string;
  status?: string;
}

export interface CaseSummary {
  authorization_id: string;
  patient_name: string;
  requested_service: string;
  urgency: string;
  current_recommendation: CaseState;
  missing_information_count: number;
  human_review_required: boolean;
  last_updated: string;
}

export interface PatientRow {
  patient_id: string;
  first_name?: string;
  last_name?: string;
  dob?: string;
  age?: number;
  gender?: string;
  insurance_plan?: string;
  member_id?: string;
  authorization_count: number;
  [k: string]: unknown;
}

export interface PatientDetail {
  patient: Json & { patient_id: string };
  conditions: Json[];
  medications: Json[];
  procedures: Json[];
  diagnostic_results: Json[];
  encounters: Json[];
  authorization_requests: (AuthRequest & { current_recommendation: CaseState })[];
  documents: Json[];
}

export interface PolicyRow {
  doc_type: 'NCD' | 'LCD' | 'ARTICLE';
  id: string | null;
  canonical_id: string | null;
  version: string | null;
  title: string | null;
  effective_date: string | null;
  end_date: string | null;
  status: string | null;
  jurisdiction: string | null;
  source_file?: string | null;
  url?: string | null;
}

export interface PolicyRequirement {
  requirement_id: string;
  document_type: string;
  document_id: string;
  document_version: string;
  section: string;
  citation: string;
  policy_role: string;
  requirement_text: string;
  requirement_type: string;
  mandatory: boolean;
  conditional: boolean;
  condition_text?: string | null;
}

export interface PatientEvidence {
  evidence_id: string;
  fact_type: string;
  value: string;
  display_value: string;
  date?: string | null;
  source_collection: string;
  source_record_id: string;
  source_field: string;
  evidence_quality: string;
}

export interface RequirementEvaluation {
  requirement_id: string;
  status: 'MET' | 'NOT_MET' | 'UNCLEAR' | 'NOT_APPLICABLE';
  policy_requirement: PolicyRequirement;
  matching_evidence: PatientEvidence[];
  contradicting_evidence: PatientEvidence[];
  missing_information: string[];
  rationale: string;
  policy_citation: string;
  patient_provenance: Json[];
}

export interface Validation {
  validator: string;
  status: string;
  subject: string;
  policy_document?: string | null;
  reason: string;
  warnings: string[];
}

export interface EvaluationBundle {
  authorization_id: string;
  evaluation_id: string;
  policy_context: Record<string, string[]>;
  requirements: PolicyRequirement[];
  requirement_evaluations: RequirementEvaluation[];
  coding_validations: Validation[];
  administrative_validations: Validation[];
  summary: Record<string, number>;
  missing_information: string[];
  warnings: string[];
  provenance: Json;
}

export interface DecisionFactor {
  factor_id: string;
  factor_type: string;
  status: string;
  effect: string;
  description: string;
  policy_citation?: string | null;
  patient_provenance: Json[];
}

export interface MissingInfoRequest {
  request_type: string;
  requirement_id?: string | null;
  description: string;
  policy_citation?: string | null;
  priority: string;
}

export interface DecisionResult {
  decision_id: string;
  evaluation_id: string;
  authorization_id: string;
  recommended_disposition: Disposition;
  decision_type: string;
  requires_human_review: boolean;
  reason_codes: string[];
  decision_factors: DecisionFactor[];
  missing_information: MissingInfoRequest[];
  warnings: string[];
  policy_citations: string[];
  patient_provenance: Json[];
  decision_certainty: string;
  rule_version: string;
  created_at: string;
}

export interface Explanation {
  decision_id: string;
  recommended_disposition: string;
  summary: string;
  why: string[];
  satisfied_requirements: string[];
  blocking_requirements: string[];
  missing_information: string[];
  coding_summary: string[];
  policy_summary: string[];
  policy_citations: string[];
  patient_provenance: Json[];
  generated_by: Json;
  created_at?: string | null;
}

export interface ReviewerAction {
  review_id: string;
  authorization_id: string;
  decision_id: string;
  evaluation_id: string;
  reviewer_id: string;
  action: string;
  intended_disposition?: string | null;
  reason: string;
  timestamp: string;
}

export interface AuditEvent {
  event_id: string;
  authorization_id: string;
  event_type: string;
  actor_type: string;
  actor_id: string;
  timestamp: string;
  related_object_id?: string | null;
  metadata: Json;
}

export interface ReviewCase {
  authorization_id: string;
  patient_summary: Json;
  clinical_evidence_packet: Json;
  policy_routing_result: Json;
  retrieved_policy_sections: Json[];
  evaluation_bundle: EvaluationBundle | null;
  decision_support_result: DecisionResult | null;
  decision_explanation: Explanation | null;
  review_history: ReviewerAction[];
  audit_events: AuditEvent[];
}

export interface AnalyticsSummary {
  date_from: string | null;
  date_to: string | null;
  total_requests: number;
  awaiting_intake: number;
  decision_distribution: Record<Disposition, number>;
  evidence_completeness: number | null;
  evaluations_counted: number;
  avg_processing_seconds: number | null;
  processing_samples: number;
  trend_monthly: ({ period: string; total: number } & Record<string, number | string>)[];
  trend_weekly: ({ period: string; total: number } & Record<string, number | string>)[];
  procedures: { code: string; total: number; by_disposition: Record<string, number> }[];
  policy_citations: { citation: string; count: number }[];
  reviewer_workload: { reviewer_id: string; actions: number }[];
  reviewer_action_types: Record<string, number>;
  pending_review_count: number;
  pending_review_ids: string[];
}

export interface ServerNotification {
  id: string;
  authorization_id: string;
  event_type: string;
  title: string;
  severity: 'info' | 'warning' | 'error';
  actor_id: string;
  actor_type: string;
  timestamp: string;
  metadata: Json;
}

/** Document intake */
export interface DocumentMeta {
  document_id: string;
  filename: string;
  file_type: string;
  upload_status: string;
  page_count: number;
  authorization_id?: string | null;
  patient_id?: string | null;
  created_at: string;
}

export interface ExtractedDocument {
  document_id: string;
  status: string;
  patient: { name?: string; dob?: string; age?: number; gender?: string };
  requested_service: { code?: string; code_system?: string; description?: string; date_of_service?: string };
  diagnoses: { code?: string; description?: string; code_status?: string }[];
  prior_treatments: { treatment_type: string; name: string; duration?: string; status?: string; failed?: boolean }[];
  diagnostic_results: { test_name: string; result: string; date?: string }[];
  clinical_indication?: string | null;
  provider_justification?: string | null;
  provider: { name?: string; provider_type?: string; facility?: string; npi?: string };
  geography: { state?: string; zip?: string };
  missing_fields: string[];
  provenance_records: { fact_id: string; fact_type: string; value: string; page_number: number; source_text: string; confidence?: number | null }[];
  edit_history: Json[];
  [k: string]: unknown;
}

export interface NewAuthPayload {
  authorization_id: string;
  patient_id: string;
  provider_id: string;
  requested_service: Record<string, string>;
  diagnosis_codes: string[];
  request_date: string;
  quantity?: number | null;
  duration?: number | null;
  clinical_indication: string;
  provider_justification: string;
  state_code?: string | null;
  source: string;
}

export interface Assignment { authorization_id: string; assignee_id: string; assigned_by: string; note: string; assigned_at: string }
export interface AuthConfig { enabled: boolean; roles: string[] }
export interface LoginResult { token: string; user: { id: string; name: string; role: 'REVIEWER' | 'INTAKE' | 'ADMIN' | 'VIEWER' }; expires_in: number }
export interface HcpcsHit { code: string; policy_references: number }
