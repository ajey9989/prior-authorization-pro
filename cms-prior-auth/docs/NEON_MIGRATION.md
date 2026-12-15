# Neon PostgreSQL migration report

Status: **partial**. Transactional data and the decision pipeline outputs are on Neon PostgreSQL. The CMS policy corpus,
document upload endpoints and the chunk indexer still use MongoDB. Everything below was run against a real Neon
database (PostgreSQL 18.7, pgvector 0.8.7), not a mock.

## Environment variables
| Variable | Purpose |
|---|---|
| `NEON_DATABASE_URL` | Neon connection string (pooled host). Server side only; never returned by an API or sent to the frontend. TLS is enforced (`sslmode=require` is added if absent). |
| `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_RECYCLE_SECONDS` | SQLAlchemy pool tuning (defaults 5 / 5 / 300) with `pool_pre_ping` for Neon auto-suspend. |
| `MONGODB_URI`, `MONGODB_DB` | Still required for the CMS policy corpus until it is migrated. |
| `OPENROUTER_API_KEY`, `EMBEDDING_*`, `LLM_*` | Unchanged. OpenRouter is preserved. |
| `AUTH_ENABLED`, `AUTH_SECRET`, `AUTH_USERS` | Opt-in API auth, unchanged. |

## Run
```
cd backend
pip install -r requirements.txt
alembic upgrade head            # creates 26 tables, enables pgvector, seeds roles
python -m scripts.seed_demo_data   # optional synthetic demo inputs
uvicorn app.main:app --port 8010
pytest tests/test_pg_repo.py tests/test_catalog.py tests/test_workflow_auth.py
```
Tests run against the Neon database inside a transaction that is rolled back; they are skipped when `NEON_DATABASE_URL` is unset.

## Schema (Alembic 0001, 0002)
Identity: `roles`, `users`. People: `patients`, `insurance_records`, `providers`.
Authorization: `authorization_requests`, `diagnoses`, `procedures`.
Evidence (metadata and structured facts only): `patient_documents`, `document_extractions`, `clinical_evidence`, `evidence_packets`.
Policy: `policy_records`, `policy_hcpcs`, `policy_requirements`, `policy_chunks` (pgvector `vector(1536)`).
Pipeline: `evaluations`, `evidence_matches`, `ai_analyses`, `authorization_decisions`.
Workflow: `reviewer_actions`, `reviewer_assignments`, `review_comments`, `audit_logs`, `notifications`, `notification_reads`.

Integrity enforced by the database: UUID PKs, unique business keys, foreign keys, CHECK constraints (the five dispositions,
review actions, non-blank reviewer reason, `requires_human_review` must be true, ICD/state/NPI formats), one active assignee per
case (partial unique index), indexes on lookup columns. A verified query shows **0 `bytea`/`oid` columns**; uploaded files are
parsed in memory and never stored (`patient_documents` keeps filename, type, page count and an optional SHA-256 fingerprint).

## Migrated
| Mongo collection | Neon |
|---|---|
| patients, patient_conditions | `patients`, `insurance_records`, `diagnoses` |
| providers | `providers` |
| authorization_requests | `authorization_requests` (+ `diagnoses`). `state_code` is persisted. |
| clinical_evidence_packets, policy_routing_results, policy_retrievals | `evidence_packets`, `ai_analyses` (stage ROUTE) |
| evaluation_bundles | `evaluations`, `evidence_matches` |
| decision_support_results, decision_explanations | `authorization_decisions` (result + explanation JSONB) |
| reviewer_actions | `reviewer_actions` |
| case_assignments | `reviewer_assignments` |
| audit_events | `audit_logs` |
| notification_reads; derived notifications | `notification_reads`, `notifications` |

Endpoints now on Neon: `/api/patients*` (list, detail, create, update, delete), `/api/providers*` (list, create, update),
`/api/prior-auth` (list, get, create, build-evidence, route-and-retrieve, evaluate, decision-support), `/api/review/*`
(cases, action, history, audit, assignments, comments), `/api/analytics/summary`, `/api/notifications*`, `/health/db`.
Response contracts are unchanged, with these deliberate differences: reviewer free-text reasons are no longer copied into audit
metadata (they live in `reviewer_actions`); `patients` for `medications`, `diagnostic_results`, `encounters` return empty lists.

## Retrieval (pgvector)
`PolicyRetrievalService` now queries `policy_chunks` with `embedding <=> query` (cosine) filtered by the routed policy scope.
If the query embedding fails (for example no OpenRouter key) it returns **no results plus a `SEMANTIC_SEARCH_UNAVAILABLE` warning**;
if no chunks are indexed it warns `POLICY_CHUNKS_NOT_INDEXED`. Verified locally: with no key every demo case lands on NURSE_REVIEW or
DECISION_SUPPORT_UNAVAILABLE, never APPROVE. pgvector similarity ordering is covered by an integration test. No ANN index is created yet
(exact search is fine until the corpus is large).

## Remaining MongoDB dependencies
- CMS corpus (`ncds, lcds, articles, *_hcpcs, relationships, icd10cm_*, contractors, ...`) read by policy routing, coding validation,
  requirement extraction and `/api/policies`, `/api/codes/hcpcs`. `policy_records`/`policy_hcpcs` tables exist but are not yet populated or read.
- `/api/documents/*` (`patient_documents`, `document_extractions` in Mongo) and `document_evaluation`/`document_mapper`.
- `scripts/ingest_cms_data.py` and `scripts/index_policy_chunks.py` (writes Atlas-style chunks to Mongo; Neon `policy_chunks` stays empty).
- Fact types without a Neon table: medications, vitals, labs, surgeries, encounters, allergies, etc. The evidence packet says so with a
  `FACT_SOURCES_NOT_MIGRATED` warning instead of silently omitting them.
- Pre-existing tests that need Mongo data, an LLM key or removed mock providers still fail; they were not part of this migration.

## Not verified
- End-to-end AI path with a real OpenRouter key and an embedded policy corpus (no key was available).
- Least-privilege database roles (the app currently connects as the project owner). Create a restricted role before real use.
- HIPAA/regulatory compliance: hosting on Neon does not establish it. A privacy and compliance review (BAA, encryption, retention,
  access logging) is required before real patient data.

## Deploying on Vercel
Two projects from this repo (see `.env.vercel.example` for every variable):
1. **Backend**: Root Directory `backend`. `api/index.py` exposes the FastAPI app, `vercel.json` routes everything to it.
   Run `alembic upgrade head` once from your machine against the Neon URL (migrations are not run on deploy).
2. **Frontend**: Root Directory `frontend`, framework Vite. `VITE_API_BASE_URL` is baked in at build time; set it to the backend URL
   and add the frontend URL to the backend's `CORS_ORIGINS`.

Caveats: the CMS corpus is still MongoDB, so the backend needs a hosted `MONGODB_URI` (localhost does not exist on Vercel).
Functions are time-limited (`maxDuration` 60 s; plan limits apply) and the evaluate step can be slow with an LLM. With
`AUTH_ENABLED=true` the SPA shows a password login; with it off the deployed API is unauthenticated, so do not deploy that with real data.
This Vercel setup was prepared but has **not** been deployed or tested on Vercel.
