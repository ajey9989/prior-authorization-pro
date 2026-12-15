from alembic import context
from sqlalchemy import text
from app.db import models  # noqa: F401  (register tables)
from app.db.models import Base
from app.db.pg import get_engine

target_metadata = Base.metadata


def include_object(obj, name, type_, reflected, compare_to):
    # ref_documents is managed by raw-SQL migrations (expression indexes), not by the ORM models
    return not (type_ == 'table' and name == 'ref_documents') and not (type_ == 'index' and name.startswith(('ix_ref_', 'uq_ref_')))


def run_migrations_online() -> None:
    engine = get_engine()
    with engine.connect() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        conn.commit()
        context.configure(connection=conn, target_metadata=target_metadata, compare_type=True, include_object=include_object)
        with context.begin_transaction():
            context.run_migrations()


run_migrations_online()
