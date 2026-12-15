from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api.policy import router as policy_router
from app.api.policy_rag import router as policy_rag_router
from app.api.prior_auth import router as prior_auth_router
from app.api.evaluation import router as evaluation_router
from app.api.decision import router as decision_router
from app.api.review import router as review_router
from app.api.documents import router as documents_router
from app.api.catalog import router as catalog_router
from app.api.workflow import router as workflow_router
from app.core.auth import router as auth_router, auth_middleware

app = FastAPI(
    title="CMS Prior Authorization Decision-Support System",
    description="A decision-support system to assist with U.S. CMS/Medicare prior-authorization workflows.",
    version="0.1.0"
)

# Configure dev CORS
origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
]
# Deployed frontend origin(s), comma separated, e.g. CORS_ORIGINS=https://prior-auth.vercel.app
import os as _os
origins += [o.strip() for o in _os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]

app.middleware("http")(auth_middleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(policy_router)
app.include_router(policy_rag_router)
app.include_router(prior_auth_router)
app.include_router(evaluation_router)
app.include_router(decision_router)
app.include_router(review_router)
app.include_router(documents_router)
app.include_router(catalog_router)
app.include_router(workflow_router)
app.include_router(auth_router)

@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "service": "cms-prior-auth-backend"
    }

@app.get("/health/db")
def db_health_check():
    """Neon PostgreSQL health (primary and only database) plus CMS reference corpus size."""
    from app.db import pg
    out = pg.check_health()
    if out.get("status") == "healthy":
        try:
            from app.db.ref import get_ref_db
            out["cms_reference_collections"] = len(get_ref_db().list_collection_names())
        except Exception:
            out["cms_reference_collections"] = None
    return out


from fastapi.responses import JSONResponse
from app.db.pg import DatabaseNotConfigured


@app.exception_handler(DatabaseNotConfigured)
async def _db_not_configured(_request, _exc):
    return JSONResponse(status_code=503, content={"detail": "Database is not configured (NEON_DATABASE_URL)."})


if _os.environ.get("VERCEL"):
    # Vercel's FastAPI runtime hands the app the *rewritten* path ("/api/index"), so vercel.json
    # rewrites "/(.*)" -> "/api/index?__p=$1" and this wrapper restores the original path (the auth
    # middleware and routing both match on it). Only active on Vercel, so tests/local runs keep the plain FastAPI app.
    from urllib.parse import parse_qsl as _pq, quote as _quote, urlencode as _ue

    _fastapi_app = app

    async def app(scope, receive, send):  # noqa: F811
        if scope["type"] == "http" and scope["path"].startswith("/api/index"):
            pairs = _pq(scope.get("query_string", b"").decode(), keep_blank_values=True)
            orig = next((v for k, v in pairs if k == "__p"), "")
            rest = [(k, v) for k, v in pairs if k != "__p"]
            path = "/" + orig.lstrip("/")
            scope = dict(scope, path=path, raw_path=_quote(path).encode(), query_string=_ue(rest).encode())
        await _fastapi_app(scope, receive, send)
