"""CMS reference corpus on Neon PostgreSQL.

The NCD/LCD/Article tables (~40k rows) are read-only reference data loaded from CMS CSV exports. They are stored in one
``ref_documents`` table (``collection`` + JSONB ``doc``) with b-tree expression indexes on the lookup keys, behind a small
query API (``find``/``find_one``/``count_documents``/``distinct`` with equality, $in, $or, $and, $exists, $ne, $nin, $regex,
$gt/$gte/$lt/$lte). This keeps the routing / coding-validation logic unchanged while the data lives in PostgreSQL.

Everything is parameterised (no string interpolation of values) and the JSON path segments are validated.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import threading
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from sqlalchemy import text

from app.db.pg import session_scope

_SEG = re.compile(r"^[A-Za-z0-9_]+$")

# Read-through cache. The CMS corpus is static reference data and every lookup is a network round trip to Neon,
# so identical reads within REF_CACHE_TTL seconds are served from memory. Any write through this module clears it.
REF_CACHE_TTL = 600.0
_cache: Dict[str, Tuple[float, Any]] = {}
_cache_lock = threading.Lock()


def clear_ref_cache() -> None:
    with _cache_lock:
        _cache.clear()


def _cached(key: str, loader):
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < REF_CACHE_TTL:
            return copy.deepcopy(hit[1])
    value = loader()
    with _cache_lock:
        if len(_cache) > 5000:
            _cache.clear()
        _cache[key] = (now, copy.deepcopy(value))
    return value


def _jsonable(v: Any) -> Any:
    from app.db.repos.core import jsonable
    return jsonable(v)


def _path(key: str) -> List[str]:
    parts = key.split(".")
    for p in parts:
        if not _SEG.match(p):
            raise ValueError(f"Invalid field path: {key!r}")
    return parts


class _Q:
    """Collects SQL fragments and bound parameters."""

    def __init__(self) -> None:
        self.params: Dict[str, Any] = {}
        self.n = 0

    def bind(self, value: Any) -> str:
        self.n += 1
        name = f"p{self.n}"
        self.params[name] = value
        return f":{name}"

    def json(self, value: Any) -> str:
        return f"CAST({self.bind(json.dumps(_jsonable(value)))} AS jsonb)"

    def path(self, key: str) -> str:
        return f"(doc #> CAST({self.bind(_path(key))} AS text[]))"

    def text_path(self, key: str) -> str:
        return f"(doc #>> CAST({self.bind(_path(key))} AS text[]))"


def _compile(flt: Optional[Dict[str, Any]], q: _Q) -> str:
    if not flt:
        return "TRUE"
    parts: List[str] = []
    for key, val in flt.items():
        if key in ("$or", "$and"):
            subs = [_compile(f, q) for f in val]
            if not subs:
                parts.append("TRUE" if key == "$and" else "FALSE")
            else:
                parts.append("(" + (" OR " if key == "$or" else " AND ").join(subs) + ")")
            continue
        if key.startswith("$"):
            raise ValueError(f"Unsupported operator {key}")
        col = q.path(key)
        if isinstance(val, dict) and val and all(k.startswith("$") for k in val):
            for op, arg in val.items():
                if op == "$in":
                    arg = list(arg)
                    parts.append("FALSE" if not arg else f"{col} = ANY(ARRAY[{', '.join(q.json(a) for a in arg)}])")
                elif op == "$nin":
                    arg = list(arg)
                    if arg:
                        parts.append(f"({col} IS NULL OR NOT ({col} = ANY(ARRAY[{', '.join(q.json(a) for a in arg)}])))")
                elif op == "$ne":
                    parts.append(f"{col} IS DISTINCT FROM {q.json(arg)}")
                elif op == "$exists":
                    parts.append(f"{col} IS {'NOT ' if arg else ''}NULL")
                elif op == "$regex":
                    flag = "~*" if "i" in str(val.get("$options", "")) else "~"
                    parts.append(f"{q.text_path(key)} {flag} {q.bind(str(arg))}")
                elif op == "$options":
                    continue
                elif op in ("$gt", "$gte", "$lt", "$lte"):
                    sym = {"$gt": ">", "$gte": ">=", "$lt": "<", "$lte": "<="}[op]
                    parts.append(f"{col} {sym} {q.json(arg)}")
                else:
                    raise ValueError(f"Unsupported operator {op}")
        elif val is None:
            parts.append(f"({col} IS NULL OR {col} = 'null'::jsonb)")
        else:
            parts.append(f"{col} = {q.json(val)}")
    return "(" + " AND ".join(parts) + ")" if parts else "TRUE"


def _order(sort: Optional[Sequence[Tuple[str, int]]], q: _Q) -> str:
    if not sort:
        return "ORDER BY id"
    return "ORDER BY " + ", ".join(f"{q.path(k)} {'DESC' if d < 0 else 'ASC'}" for k, d in sort) + ", id"


class RefCursor:
    def __init__(self, coll: "RefCollection", flt: Optional[Dict[str, Any]]):
        self.coll, self.flt = coll, flt
        self._limit: Optional[int] = None
        self._skip = 0
        self._sort: Optional[List[Tuple[str, int]]] = None

    def limit(self, n: int) -> "RefCursor":
        self._limit = int(n) if n else None
        return self

    def skip(self, n: int) -> "RefCursor":
        self._skip = int(n)
        return self

    def sort(self, key_or_list: Any, direction: int = 1) -> "RefCursor":
        self._sort = list(key_or_list) if isinstance(key_or_list, list) else [(key_or_list, direction)]
        return self

    def _run(self) -> List[Dict[str, Any]]:
        key = json.dumps(["find", self.coll.name, self.flt, self._sort, self._limit, self._skip], sort_keys=True, default=str)
        return _cached(key, self._query)

    def _query(self) -> List[Dict[str, Any]]:
        q = _Q()
        where = _compile(self.flt, q)
        order = _order(self._sort, q)
        sql = f"SELECT doc FROM ref_documents WHERE collection = {q.bind(self.coll.name)} AND {where} {order}"
        if self._limit:
            sql += f" LIMIT {q.bind(self._limit)}"
        if self._skip:
            sql += f" OFFSET {q.bind(self._skip)}"
        with session_scope() as s:
            return [dict(r[0]) for r in s.execute(text(sql), q.params)]

    def __iter__(self):
        return iter(self._run())

    def __len__(self) -> int:
        return len(self._run())


class RefCollection:
    def __init__(self, name: str):
        self.name = name

    def find(self, flt: Optional[Dict[str, Any]] = None, projection: Any = None, sort: Any = None, limit: int = 0) -> RefCursor:
        c = RefCursor(self, flt)
        if sort:
            c.sort(sort)
        return c.limit(limit) if limit else c

    def find_one(self, flt: Optional[Dict[str, Any]] = None, projection: Any = None, sort: Any = None) -> Optional[Dict[str, Any]]:
        rows = self.find(flt, sort=sort, limit=1)._run()
        return rows[0] if rows else None

    def count_documents(self, flt: Optional[Dict[str, Any]] = None) -> int:
        return _cached(json.dumps(["count", self.name, flt], sort_keys=True, default=str), lambda: self._count(flt))

    def _count(self, flt: Optional[Dict[str, Any]]) -> int:
        q = _Q()
        where = _compile(flt, q)
        with session_scope() as s:
            return int(s.execute(text(f"SELECT count(*) FROM ref_documents WHERE collection = {q.bind(self.name)} AND {where}"), q.params).scalar() or 0)

    def distinct(self, key: str, flt: Optional[Dict[str, Any]] = None) -> List[Any]:
        return _cached(json.dumps(["distinct", self.name, key, flt], sort_keys=True, default=str), lambda: self._distinct(key, flt))

    def _distinct(self, key: str, flt: Optional[Dict[str, Any]]) -> List[Any]:
        q = _Q()
        where = _compile(flt, q)
        with session_scope() as s:
            rows = s.execute(text(f"SELECT DISTINCT {q.path(key)} FROM ref_documents WHERE collection = {q.bind(self.name)} AND {where}"), q.params).all()
        return [r[0] for r in rows if r[0] is not None]

    def insert_one(self, doc: Dict[str, Any]) -> None:
        clear_ref_cache()
        with session_scope() as s:
            s.execute(text("INSERT INTO ref_documents(collection, doc) VALUES (:c, CAST(:d AS jsonb))"), {"c": self.name, "d": json.dumps(_jsonable(doc))})

    def insert_many(self, docs: Iterable[Dict[str, Any]]) -> None:
        for d in docs:
            self.insert_one(d)

    def update_one(self, flt: Dict[str, Any], update: Dict[str, Any], upsert: bool = False) -> None:
        clear_ref_cache()
        sets = _jsonable(update.get("$set", {}))
        q = _Q()
        where = _compile(flt, q)
        with session_scope() as s:
            row = s.execute(text(f"SELECT id FROM ref_documents WHERE collection = {q.bind(self.name)} AND {where} ORDER BY id LIMIT 1"), q.params).first()
            if row:
                s.execute(text("UPDATE ref_documents SET doc = doc || CAST(:d AS jsonb) WHERE id = :i"), {"d": json.dumps(sets), "i": row[0]})
            elif upsert:
                s.execute(text("INSERT INTO ref_documents(collection, doc) VALUES (:c, CAST(:d AS jsonb))"), {"c": self.name, "d": json.dumps({**{k: v for k, v in flt.items() if not k.startswith('$') and '.' not in k and not isinstance(v, dict)}, **sets})})

    def delete_many(self, flt: Optional[Dict[str, Any]] = None) -> int:
        clear_ref_cache()
        q = _Q()
        where = _compile(flt, q)
        with session_scope() as s:
            return s.execute(text(f"DELETE FROM ref_documents WHERE collection = {q.bind(self.name)} AND {where}"), q.params).rowcount

    def bulk_upsert(self, docs: Iterable[Dict[str, Any]], unique_fields: Sequence[str], batch: int = 2000) -> int:
        """Idempotent load keyed on ``unique_fields`` (dotted paths). Returns rows written."""
        clear_ref_cache()
        def key_of(d: Dict[str, Any]) -> str:
            vals = []
            for f in unique_fields:
                v: Any = d
                for p in f.split("."):
                    v = v.get(p) if isinstance(v, dict) else None
                vals.append(str(v))
            return hashlib.sha1("\x1f".join(vals).encode("utf-8")).hexdigest()

        rows, written = [], 0
        sql = text("INSERT INTO ref_documents(collection, key_hash, doc) VALUES (:c, :k, CAST(:d AS jsonb)) "
                   "ON CONFLICT (collection, key_hash) WHERE key_hash IS NOT NULL DO UPDATE SET doc = EXCLUDED.doc")
        seen = set()
        for d in docs:
            k = key_of(d)
            if k in seen:
                continue
            seen.add(k)
            rows.append({"c": self.name, "k": k, "d": json.dumps(_jsonable(d))})
            if len(rows) >= batch:
                with session_scope() as s:
                    s.execute(sql, rows)
                written += len(rows)
                rows = []
        if rows:
            with session_scope() as s:
                s.execute(sql, rows)
            written += len(rows)
        return written

    def create_index(self, *_a: Any, **_k: Any) -> None:  # indexes are defined by Alembic
        return None


class RefDB:
    name = "neon:ref_documents"

    def __getitem__(self, collection: str) -> RefCollection:
        if not _SEG.match(collection):
            raise ValueError("Invalid collection name")
        return RefCollection(collection)

    def list_collection_names(self) -> List[str]:
        with session_scope() as s:
            return [r[0] for r in s.execute(text("SELECT DISTINCT collection FROM ref_documents ORDER BY 1"))]


_ref = RefDB()


def get_ref_db() -> RefDB:
    return _ref
