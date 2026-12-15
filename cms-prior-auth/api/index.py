"""Vercel serverless entrypoint for the single-project deployment (frontend static + FastAPI under /api).

vercel.json rewrites /api/* and /health* to /api/index?__p=<original path>; app.main restores the
original path when running on Vercel (see the wrapper at the bottom of backend/app/main.py)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backend"))

from app.main import app  # noqa: E402,F401
