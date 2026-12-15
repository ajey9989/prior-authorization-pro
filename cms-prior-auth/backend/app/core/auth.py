"""Opt-in API authentication (stdlib only).

Disabled by default so existing clients/tests keep working. Enable with:
    AUTH_ENABLED=true
    AUTH_SECRET=<long random string>
    AUTH_USERS='[{"id":"jsmith","name":"J Smith","role":"REVIEWER","password_hash":"pbkdf2$..."}]'
Generate a user entry with:  python -m scripts.create_auth_user

When enabled:
  * every /api/* request needs `Authorization: Bearer <token>` (from POST /api/auth/login);
  * the role is enforced server-side (VIEWER = read-only; only REVIEWER/ADMIN may record
    review actions or assignments);
  * `reviewer_id` / `assignee` identity on mutating calls is taken from the token, never from
    the client, so audit records cannot be spoofed.
"""
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qsl, urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.config import settings

ROLES = ("REVIEWER", "INTAKE", "ADMIN", "VIEWER")
TOKEN_TTL_SECONDS = 8 * 3600
PBKDF2_ITERATIONS = 240_000

router = APIRouter(prefix="/api/auth", tags=["Auth"])
_failures: Dict[str, List[float]] = {}


def auth_enabled() -> bool:
    return str(getattr(settings, "auth_enabled", "false")).lower() in ("1", "true", "yes")


def _secret() -> bytes:
    s = str(getattr(settings, "auth_secret", "") or "")
    if len(s) < 16:
        raise RuntimeError("AUTH_SECRET must be set to at least 16 characters when AUTH_ENABLED=true.")
    return s.encode()


def hash_password(password: str, iterations: int = PBKDF2_ITERATIONS) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), iterations).hex()
    return f"pbkdf2${iterations}${salt}${dk}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, iters, salt, dk = stored.split("$")
        if scheme != "pbkdf2":
            return False
        calc = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iters)).hex()
        return hmac.compare_digest(calc, dk)
    except Exception:
        return False


def _users() -> List[Dict[str, Any]]:
    raw = str(getattr(settings, "auth_users", "") or "[]")
    try:
        users = json.loads(raw)
    except json.JSONDecodeError:
        raise RuntimeError("AUTH_USERS is not valid JSON.")
    return [u for u in users if u.get("role") in ROLES and u.get("id") and u.get("password_hash")]


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def issue_token(user: Dict[str, Any], now: Optional[float] = None) -> str:
    body = _b64(json.dumps({"sub": user["id"], "name": user.get("name") or user["id"], "role": user["role"], "exp": int((now or time.time()) + TOKEN_TTL_SECONDS)}).encode())
    sig = _b64(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_token(token: str, now: Optional[float] = None) -> Optional[Dict[str, Any]]:
    try:
        body, sig = token.split(".")
        expected = _b64(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            return None
        data = json.loads(_unb64(body))
        if data.get("exp", 0) < (now or time.time()) or data.get("role") not in ROLES:
            return None
        return data
    except Exception:
        return None


# ----- authorization rules (method + path -> allowed roles) -----
_REVIEW_WRITE = re.compile(r"^/api/review/cases/[^/]+/(action|assignment)$")
_NOTIF_READ = re.compile(r"^/api/notifications/read$")


def roles_allowed(method: str, path: str) -> Optional[tuple]:
    """None = any authenticated role. Otherwise the tuple of roles that may call it."""
    if method in ("GET", "HEAD", "OPTIONS") or _NOTIF_READ.match(path):
        return None
    if _REVIEW_WRITE.match(path):
        return ("REVIEWER", "ADMIN")
    return ("REVIEWER", "INTAKE", "ADMIN")


OPEN_PATHS = ("/health", "/docs", "/openapi.json", "/redoc", "/api/auth/login", "/api/auth/config")


async def auth_middleware(request: Request, call_next):
    if request.method == "OPTIONS" or not auth_enabled() or request.url.path.startswith(OPEN_PATHS):
        return await call_next(request)
    hdr = request.headers.get("authorization", "")
    user = verify_token(hdr[7:]) if hdr.lower().startswith("bearer ") else None
    if not user:
        return JSONResponse({"detail": "Authentication required."}, status_code=401, headers={"WWW-Authenticate": "Bearer"})
    allowed = roles_allowed(request.method, request.url.path)
    if allowed and user["role"] not in allowed:
        return JSONResponse({"detail": f"Your role ({user['role']}) is not permitted to perform this action."}, status_code=403)
    request.state.user = user
    # Server-side identity: overwrite any client-supplied reviewer identity with the token subject.
    if request.method not in ("GET", "HEAD"):
        q = [(k, v) for k, v in parse_qsl(request.scope.get("query_string", b"").decode(), keep_blank_values=True) if k not in ("reviewer_id", "assigned_by")]
        q += [("reviewer_id", user["sub"]), ("assigned_by", user["sub"])]
        request.scope["query_string"] = urlencode(q).encode()
    return await call_next(request)


class LoginBody(BaseModel):
    user_id: str
    password: str


@router.get("/config")
def auth_config():
    return {"enabled": auth_enabled(), "roles": list(ROLES)}


@router.post("/login")
def login(body: LoginBody):
    if not auth_enabled():
        raise HTTPException(status_code=404, detail="Authentication is not enabled on this server.")
    key = body.user_id.lower()
    now = time.time()
    recent = [t for t in _failures.get(key, []) if now - t < 300]
    if len(recent) >= 5:
        raise HTTPException(status_code=429, detail="Too many failed attempts. Try again in a few minutes.")
    user = next((u for u in _users() if u["id"].lower() == key), None)
    # Always run a hash comparison so response time does not reveal whether the user exists.
    ok = verify_password(body.password, user["password_hash"] if user else hash_password("x", 1000))
    if not user or not ok:
        _failures[key] = recent + [now]
        raise HTTPException(status_code=401, detail="Invalid user ID or password.")
    _failures.pop(key, None)
    return {"token": issue_token(user), "user": {"id": user["id"], "name": user.get("name") or user["id"], "role": user["role"]}, "expires_in": TOKEN_TTL_SECONDS}


@router.get("/me")
def me(request: Request):
    u = getattr(request.state, "user", None)
    if not u:
        raise HTTPException(status_code=401, detail="Authentication required.")
    return {"id": u["sub"], "name": u["name"], "role": u["role"]}
