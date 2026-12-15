# Web console redesign: audit, scope and backend gaps

Audience: engineers and product owners picking up this repository.

## 1. What existed before

| Area | Finding |
|---|---|
| Frontend | One 2,140-line `App.tsx` (kept for reference in `frontend/legacy/`), inline styles, `any` types, hard-coded `http://localhost:8000`, no routing, no tests. |
| Working flows in the old UI | Request picker → route/retrieve → evaluate → decision-support; reviewer queue; reviewer action/override; document upload → extract → correct → confirm → evaluate; audit trail. **All of these are preserved** in the new console (see mapping below). |
| Decision outcomes | Old UI styled a colour per disposition but had no outcome-specific views. The new console has a dedicated panel for each of APPROVE, DENY, PEND, NURSE_REVIEW and DECISION_SUPPORT_UNAVAILABLE. |
| Backend | FastAPI + Neon PostgreSQL (pgvector) + OpenRouter. The database was migrated from MongoDB, see `NEON_MIGRATION.md`. |

## 2. Old feature → new location

| Old behaviour | New location |
|---|---|
| Request picker + run pipeline | **AI Analysis** (`/analysis`) and **Authorization Requests** |
| Evidence / routing / policy / evaluation / decision tabs | **Case workspace** (`/cases/:id`) |
| Reviewer action + override with reason | Case workspace → *Review actions* (adds confirmation dialog) |
| Review history, audit timeline | Case workspace → *Review actions* / *Audit trail*; **Decision History** |
| Document upload / extract / edit / confirm / evaluate | **New authorization → From clinical document** |

## 3. Backend changes (additive only)

* `backend/app/api/catalog.py` (new, **read-only**): `GET /api/patients`, `/api/patients/filters`, `/api/patients/{id}`, `/api/providers`, `/api/policies`, `/api/analytics/summary`, `/api/notifications`. Analytics are computed from stored requests, latest evaluation bundles, latest decision results, reviewer actions and audit events. Nothing is cached or mocked. Regex input is escaped.
* `POST /api/prior-auth` previously accepted `state_code` but did **not persist it**; it is now stored (it drives LCD routing).
* `scripts/audit_cms_datasets.py` and `scripts/ingest_cms_data.py` hard-coded the original developer's macOS paths and made the test suite un-importable on any other machine; they now resolve paths relative to the script.
* CORS: added the Vite preview origin (`4173`).
* Tests: `backend/tests/test_catalog.py` (real Neon database inside rolled-back transactions).

## 4. Backend gaps (updated)

**Closed since the first pass** (see `docs/NEON_MIGRATION.md` for storage details):
authentication/roles (opt-in HMAC token, server-side role checks), case assignment, persisted notification read-state,
HCPCS lookup, attaching an uploaded document to a case, review comments, patient/provider CRUD.

**Still open (not faked in the UI):**
1. Real identity provider (OIDC/SSO), MFA, session revocation. The built-in token auth is a minimal, opt-in mechanism.
2. Finer-grained pipeline stage progress; `urgency` is still a constant placeholder and is not shown as priority.
3. ICD-10 code search (no endpoint). Codes are format-validated only.
4. PDF export is browser Print-to-PDF only.
5. Clinical fact tables now exist in Neon (migration 0005); the patient page shows medications, diagnostics and encounters, other fact types are served by the API only.
6. Fact tables beyond diagnoses/procedures (medications, vitals, labs, encounters) are not in Neon yet.

## 5. Frontend architecture

```
frontend/src
  api/         client.ts (timeouts, safe errors), endpoints.ts, types.ts
  context/     Session (local), Data (cases + notifications, refresh after mutations), Toast
  hooks/       useAsync (abortable fetch), useCountUp
  components/  ui/ (primitives, charts, icons), layout/AppShell, domain/case.tsx, three/DataGlobe
  pages/       Overview, NewAuthorization, DocumentIntake, AIAnalysis, CaseDetail, CasesPages,
               PatientsPages, EvidencePolicy, Misc (reports, notifications, settings, login)
  styles/      tokens.css (design tokens, light/dark), global.css
```

* All routes are lazy-loaded; the Three.js bundle (~245 kB gzip) loads only on the Overview page.
* The globe is decorative-but-honest: one node per real request (max 60), coloured by its latest recommendation. It pauses under `prefers-reduced-motion`.
* `VITE_API_BASE_URL` overrides the API origin (default `http://localhost:8000`).

## 6. Running

```bash
cd backend && uvicorn app.main:app --reload --port 8000
cd frontend && npm install && npm run dev      # http://localhost:5173
npm run build && npm run lint
cd backend && python -m pytest tests/test_catalog.py
```
