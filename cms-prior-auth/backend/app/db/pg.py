"""Neon PostgreSQL engine and session management (SQLAlchemy 2.0).

The connection string comes only from NEON_DATABASE_URL (see app/core/config.py).
It is never logged, never returned by an endpoint and never sent to the frontend.

Neon notes:
* The pooled (-pooler) host sits behind PgBouncer in transaction mode (so prepared statements are disabled), so we use a small
  client-side pool, ``pool_pre_ping`` (compute may have auto-suspended) and recycle
  connections before Neon's idle timeout.
* TLS is required. If the URL carries no sslmode we add sslmode=require.
"""
from __future__ import annotations

import logging
from contextlib import contextmanager
from typing import Iterator, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings

logger = logging.getLogger("cms-prior-auth")


class DatabaseNotConfigured(RuntimeError):
    """Raised when NEON_DATABASE_URL is missing. Callers should surface HTTP 503."""


def _sqlalchemy_url(raw: str) -> str:
    """Normalise a Neon URL for SQLAlchemy + psycopg 3 and enforce TLS."""
    parts = urlsplit(raw.strip())
    scheme = parts.scheme
    if scheme in ("postgres", "postgresql"):
        scheme = "postgresql+psycopg"
    query = dict(parse_qsl(parts.query))
    query.setdefault("sslmode", "require")
    return urlunsplit((scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


_engine: Optional[Engine] = None
_SessionFactory: Optional[sessionmaker] = None


def get_engine() -> Engine:
    global _engine, _SessionFactory
    if _engine is None:
        if not settings.neon_database_url.strip():
            raise DatabaseNotConfigured("NEON_DATABASE_URL is not set.")
        _engine = create_engine(
            _sqlalchemy_url(settings.neon_database_url),
            pool_size=settings.db_pool_size,
            max_overflow=settings.db_max_overflow,
            pool_pre_ping=True,
            pool_recycle=settings.db_pool_recycle_seconds,
            connect_args={
                "connect_timeout": 15,
                "prepare_threshold": None,  # no server-side prepared statements: required behind Neon's PgBouncer pooler
                "keepalives": 1, "keepalives_idle": 30, "keepalives_interval": 10, "keepalives_count": 5,
            },
        )
        _SessionFactory = sessionmaker(bind=_engine, expire_on_commit=False, future=True)
    return _engine


def reset_engine_for_tests(engine: Optional[Engine] = None) -> None:
    """Swap (or clear) the engine. Used by tests only."""
    global _engine, _SessionFactory
    if _engine is not None and engine is not _engine:
        _engine.dispose()
    _engine = engine
    _SessionFactory = sessionmaker(bind=engine, expire_on_commit=False, future=True) if engine is not None else None


@contextmanager
def session_scope() -> Iterator[Session]:
    """One transaction per unit of work: commit on success, roll back on any error."""
    get_engine()
    assert _SessionFactory is not None
    session = _SessionFactory()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def get_session() -> Iterator[Session]:
    """FastAPI dependency."""
    with session_scope() as s:
        yield s


def check_health() -> dict:
    try:
        with session_scope() as s:
            s.execute(text("select 1"))
            ext = s.execute(text("select extname from pg_extension where extname='vector'")).first()
            return {"status": "healthy", "database": "postgresql", "pgvector": bool(ext)}
    except DatabaseNotConfigured as e:
        return {"status": "unconfigured", "error": str(e)}
    except Exception as e:  # never echo the URL; driver messages do not contain the password
        return {"status": "unhealthy", "error": type(e).__name__}
