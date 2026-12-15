# Neon PostgreSQL migration report

**Status: MongoDB is fully removed.** `pymongo`/`bson`/`mongomock` are no longer imported anywhere, are not in `requirements.txt`, and the
API runs with them uninstalled. Neon PostgreSQL (18.x, pgvector 0.8) is the only database. Everything below was run against a real Neon database.

## Environment variables
| Variable | Purpose |
|---|---|
| `NEON_DATABASE_URL` | Neon connection string (pooled host). Server side only; never returned by an API or sent to the frontend. TLS enforced (`sslmode=require` added if absent). |
| `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_RECYCLE_SECONDS` | SQLAlchemy pool tuning (defaults 5 / 5 / 300). `pool_pre_ping` on, prepared statements off (PgBouncer), TCP keepalives on. |
| `CORS_ORIGINS` | Extra allowed browser origins (comma separated), e.g. the deployed frontend. |
| `OPENROUTER_API_KEY`, `EMBEDDING_*`, `LLM_*` | Unchanged. OpenRouter is preserved. |
| `AUTH_ENABLED`, `AUTH_SECRET`, `AUTH_USERS` | Opt-in API auth, unchanged. |

## Run
```
cd backend
pip install -r requirements.txt
alembic upgrade head                 # 40 tables, pgvector, roles (migrations 0001-0005)
python -m scripts.ingest_cms_data    # one-time: loads the CMS corpus into Neon (about 10 minutes, about 400 MB)
python -m scripts.seed_demo_data     # optional synthetic demo inputs
uvicorn app.main:app --port 8010
pytest                               # 85+ tests, real Neon, each in a rolled-back transaction
```
Frontend: `cd frontend && VITE_API_BASE_URL=http://127.0.0.1:8010 npm run dev`.

## Schema
Identity: `roles`, `users`. People: `patients`, `insurance_records`, `providers`. Authorization: `authorization_requests`, `diagnoses`, `procedures`.
Evidence (metadata, extracted text and structured facts only): `patient_documents`, `document_extractions`, `clinical_evidence`, `evidence_packets`.
Policy: `policy_records`, `policy_hcpcs`, `policy_requirements` (defined, not yet populated), `policy_chunks` (pgvector `vector(1536)`), and
**`ref_documents`**: the CMS NCD/LCD/Article corpus (22 collections, about 255k rows) as JSONB with b-tree expression indexes, behind
`app/db/ref.py` (parameterised query API, injection-safe, 10 minute read cache cleared on writes).
Pipeline: `evaluations`, `evidence_matches`, `ai_analyses`, `authorization_decisions`.
Workflow: `reviewer_actions`, `reviewer_assignments`, `review_comments`, `audit_logs`, `notifications`, `notification_reads`.

Database-enforced integrity: UUID PKs, unique business keys, foreign keys, CHECKs (the five dispositions, review actions, non-blank reviewer reason,
`requires_human_review` must be true, ICD/state/NPI formats), one active assignee per case. A test asserts **0 `bytea`/`oid` columns and 0 large objects**.

## No file storage
Uploads are validated (extension, size, magic bytes), parsed **in memory**, then discarded. Neon keeps only metadata, a SHA-256 fingerprint,
the extracted text (`parsed_pages`) and structured extracted facts. Extraction later runs on the stored text, so the upload then extract
workflow is unchanged. A test verifies nothing is written to disk and the PDF bytes never reach the row.

## What changed for behaviour
- `POST /api/prior-auth/from-document` no longer invents a fallback diagnosis (`M17.11`) when the document has none, and no longer creates a
  `PROV_MOCK` provider. Missing facts stay missing and are flagged.
- Confirmed extractions are locked: `PATCH .../extraction` returns 409 after confirmation (the docstring always said "locking modifications").
- **A recommendation can no longer be APPROVE when policy requirements were not evaluated** (none extracted, or `SEMANTIC_SEARCH_UNAVAILABLE` /
  `POLICY_CHUNKS_NOT_INDEXED`). It becomes NURSE_REVIEW with reason `PA_REQUIREMENTS_NOT_EVALUATED`. Before this, an empty requirement list made
  "all mandatory criteria met" vacuously true and produced APPROVE.
- Reviewer free-text reasons are stored in `reviewer_actions`, not copied into audit metadata.
- `/api/patients/{id}` returns empty `medications`, `diagnostic_results`, `encounters` (no Neon tables yet).

## Retrieval (pgvector)
`PolicyRetrievalService` runs `embedding <=> query` (cosine) on `policy_chunks`, filtered to the routed policy scope. If the query embedding fails
(for example no OpenRouter key) it returns no results plus `SEMANTIC_SEARCH_UNAVAILABLE`; if nothing is indexed it warns `POLICY_CHUNKS_NOT_INDEXED`.
`python -m scripts.index_policy_chunks` chunks, embeds (OpenRouter) and upserts into Neon. No ANN index is created (exact search is fine at this scale).

## Removed
- `app/db/connection.py` (Mongo client), `pymongo`, all `mongomock` tests.
- `scripts/ingest_patient_data.py`, `scripts/classify_patient_codes.py`: they loaded patient CSVs (not in the repo) into Mongo collections that
  have no Neon equivalent yet.
- Eight legacy test modules (about 130 tests) were moved to `tests/legacy_pre_neon/` and are not collected. They seeded Mongo directly and most
  already failed (missing seed data, no LLM key, removed mock providers). They need porting to the Neon fixtures.

## Not done / not verified
- Clinical fact tables now exist (migration 0005): patient_medications, diagnostic_results, vital_signs, allergies, care_plans, surgeries, functional_status, clinical_assessments, family_history, referrals, encounters, medical_equipment, social_history. Managed via `/api/patients/{id}/facts/{fact_type}`; `seed_demo_data.py` adds 10 synthetic facts. The legacy CSV fact data was not bulk-imported.
- `policy_records` / `policy_hcpcs` / `policy_requirements` are not populated; the app reads policies from `ref_documents`.
- The full AI path was NOT exercised: no OpenRouter key was available, so embeddings, requirement extraction and LLM explanation did not run.
- Cold evaluation is slow (about 24 s the first time for a service/state, about 4 s when cached) because each lookup is a Neon round trip from this machine.
- Least-privilege DB roles (the app connects as the project owner), and HIPAA/regulatory review. Hosting on Neon does not establish compliance.

## Deploying on Vercel
Two projects (see `.env.vercel.example`): backend (Root `backend`, `api/index.py`, `vercel.json`) and frontend (Root `frontend`, Vite). Run
`alembic upgrade head` and `python -m scripts.ingest_cms_data` once from your machine against the Neon URL. Set `CORS_ORIGINS` on the backend and
`VITE_API_BASE_URL` on the frontend. Not deployed or tested on Vercel; serverless time limits apply to slow evaluations.
