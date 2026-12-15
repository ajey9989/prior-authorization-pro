import { request, asArray } from './client';
import type {
  AnalyticsSummary, Assignment, AuditEvent, AuthConfig, HcpcsHit, LoginResult, AuthRequest, CaseSummary, DecisionResult, DocumentMeta, EvaluationBundle, ExtractedDocument,
  Explanation, Json, NewAuthPayload, PatientDetail, PatientRow, PolicyRow, ReviewCase, ReviewerAction, ServerNotification,
} from './types';

/** Pipeline calls hit the LLM / vector search, so they get a long ceiling. */
const LONG = 120000;

export interface RouteOverrides {
  override_state?: string;
  override_date?: string;
}

export const api = {
  health: () => request<{ status: string }>('/health', { timeoutMs: 5000 }),
  healthDb: () => request<Json>('/health/db', { timeoutMs: 8000 }),

  // ---- Authorization requests
  listRequests: async () => asArray<AuthRequest>(await request<unknown>('/api/prior-auth')),
  getRequest: (id: string) => request<AuthRequest>(`/api/prior-auth/${encodeURIComponent(id)}`),
  createRequest: (payload: NewAuthPayload) => request<AuthRequest>('/api/prior-auth', { method: 'POST', body: payload }),

  // ---- Pipeline stages
  buildEvidence: (id: string, o: RouteOverrides = {}) =>
    request<{ evidence_packet: Json; provider: Json | null }>(`/api/prior-auth/${encodeURIComponent(id)}/build-evidence`, { method: 'POST', query: { ...o }, timeoutMs: LONG }),
  routeAndRetrieve: (id: string, o: RouteOverrides = {}) =>
    request<Json>(`/api/prior-auth/${encodeURIComponent(id)}/route-and-retrieve`, { method: 'POST', query: { ...o }, timeoutMs: LONG }),
  evaluate: (id: string, o: RouteOverrides = {}) =>
    request<EvaluationBundle>(`/api/prior-auth/${encodeURIComponent(id)}/evaluate`, { method: 'POST', query: { ...o }, timeoutMs: LONG }),
  getEvaluation: (id: string) => request<EvaluationBundle>(`/api/prior-auth/${encodeURIComponent(id)}/evaluation`),
  computeDecision: (id: string) => request<DecisionResult>(`/api/prior-auth/${encodeURIComponent(id)}/decision-support`, { method: 'POST', timeoutMs: LONG }),
  getDecision: (id: string) => request<DecisionResult>(`/api/prior-auth/${encodeURIComponent(id)}/decision-support`),
  decisionHistory: async (id: string) => asArray<DecisionResult>(await request<unknown>(`/api/prior-auth/${encodeURIComponent(id)}/decision-history`)),
  explain: (id: string) => request<Explanation>(`/api/review/cases/${encodeURIComponent(id)}/explain`, { method: 'POST', timeoutMs: LONG }),

  // ---- Review workspace
  listCases: async () => asArray<CaseSummary>(await request<unknown>('/api/review/cases', { timeoutMs: 40000 })),
  getCase: (id: string) => request<ReviewCase>(`/api/review/cases/${encodeURIComponent(id)}`, { timeoutMs: 40000 }),
  recordAction: (id: string, p: { action: string; reason: string; reviewer_id: string; intended_disposition?: string }) =>
    request<ReviewerAction>(`/api/review/cases/${encodeURIComponent(id)}/action`, { method: 'POST', query: { ...p } }),
  caseHistory: async (id: string) => asArray<ReviewerAction>(await request<unknown>(`/api/review/cases/${encodeURIComponent(id)}/history`)),
  caseAudit: async (id: string) => asArray<AuditEvent>(await request<unknown>(`/api/review/cases/${encodeURIComponent(id)}/audit`)),

  // ---- Documents (existing intake)
  uploadDocument: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<DocumentMeta>('/api/documents/upload', { method: 'POST', form, timeoutMs: 60000 });
  },
  extractDocument: (docId: string) => request<ExtractedDocument>(`/api/documents/${encodeURIComponent(docId)}/extract`, { method: 'POST', timeoutMs: LONG }),
  saveExtraction: (docId: string, facts: ExtractedDocument, reviewerId: string) =>
    request<ExtractedDocument>(`/api/documents/${encodeURIComponent(docId)}/extraction`, { method: 'PATCH', query: { reviewer_id: reviewerId }, body: facts }),
  confirmExtraction: (docId: string, reviewerId: string) =>
    request<Json>(`/api/documents/${encodeURIComponent(docId)}/confirm`, { method: 'POST', query: { reviewer_id: reviewerId } }),
  evaluateDocument: (docId: string, q: { reviewer_id: string; hcpcs_override?: string; state_override?: string; dos_override?: string }) =>
    request<Json>(`/api/documents/${encodeURIComponent(docId)}/evaluate`, { method: 'POST', query: { ...q }, timeoutMs: 240000 }),
  attachDocument: (authId: string, docId: string, reviewerId: string) =>
    request<Json>(`/api/prior-auth/${encodeURIComponent(authId)}/documents`, { method: 'POST', query: { document_id: docId, reviewer_id: reviewerId } }),

  // ---- Policy
  searchPolicies: (q: { q?: string; doc_type?: string; hcpcs?: string; limit?: number }) => request<{ total: number; items: PolicyRow[] }>('/api/policies', { query: { ...q } }),
  getNcd: (id: string) => request<Json>(`/api/policy/ncd/${encodeURIComponent(id)}`),
  getLcd: (id: string) => request<Json>(`/api/policy/lcd/${encodeURIComponent(id)}`),
  getArticle: (id: string) => request<Json>(`/api/policy/article/${encodeURIComponent(id)}`),

  // ---- Catalog / analytics / notifications (read-only)
  listPatients: (q: { q?: string; gender?: string; insurance_plan?: string; limit?: number; skip?: number }) =>
    request<{ total: number; skip: number; limit: number; items: PatientRow[] }>('/api/patients', { query: { ...q } }),
  patientFilters: () => request<{ genders: string[]; insurance_plans: string[] }>('/api/patients/filters'),
  getPatient: (id: string) => request<PatientDetail>(`/api/patients/${encodeURIComponent(id)}`),
  listProviders: async (q?: string) => asArray<Json>(await request<unknown>('/api/providers', { query: { q } })),
  analytics: (q: { date_from?: string; date_to?: string } = {}) => request<AnalyticsSummary>('/api/analytics/summary', { query: { ...q }, timeoutMs: 40000 }),
  notifications: async () => asArray<ServerNotification>(await request<unknown>('/api/notifications')),
  readState: (reviewerId: string) => request<{ read_up_to: string }>('/api/notifications/read-state', { query: { reviewer_id: reviewerId } }),
  markRead: (reviewerId: string, upTo: string) => request<{ read_up_to: string }>('/api/notifications/read', { method: 'POST', query: { reviewer_id: reviewerId, up_to: upTo } }),

  // ---- Assignment
  assignments: async () => asArray<Assignment>(await request<unknown>('/api/review/assignments')),
  assign: (id: string, assigneeId: string, assignedBy: string, note: string) =>
    request<Assignment>(`/api/review/cases/${encodeURIComponent(id)}/assignment`, { method: 'PUT', query: { assignee_id: assigneeId, assigned_by: assignedBy, note } }),
  unassign: (id: string, assignedBy: string) => request<Json>(`/api/review/cases/${encodeURIComponent(id)}/assignment`, { method: 'DELETE', query: { assigned_by: assignedBy } }),

  // ---- Codes & auth
  hcpcs: async (q: string) => asArray<HcpcsHit>(await request<unknown>('/api/codes/hcpcs', { query: { q } })),
  authConfig: () => request<AuthConfig>('/api/auth/config', { timeoutMs: 6000 }),
  login: (userId: string, password: string) => request<LoginResult>('/api/auth/login', { method: 'POST', body: { user_id: userId, password } }),
};
