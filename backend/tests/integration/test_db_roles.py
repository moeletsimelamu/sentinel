"""The API and worker run as a least-privilege role (migration 0008)."""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from sentinel.cli import RUNTIME_ROLE, ensure_runtime_login

pytestmark = pytest.mark.integration

PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE")


def _tables(db: Session) -> list[str]:
    return list(
        db.execute(
            text(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
            )
        ).scalars()
    )


def _append_only(db: Session) -> set[str]:
    return set(
        db.execute(
            text(
                "SELECT DISTINCT tgrelid::regclass::text FROM pg_trigger "
                "WHERE NOT tgisinternal AND tgname LIKE '%\\_append\\_only'"
            )
        ).scalars()
    )


def _granted(db: Session, table: str) -> set[str]:
    return {
        p
        for p in PRIVILEGES
        if db.execute(
            text("SELECT has_table_privilege(:r, :t, :p)"), {"r": RUNTIME_ROLE, "t": table, "p": p}
        ).scalar()
    }


def test_runtime_role_grants_follow_table_kind(db: Session) -> None:
    append_only = _append_only(db)
    assert {"audit_log", "transactions", "risk_assessments", "case_notes"} <= append_only
    for table in _tables(db):
        granted = _granted(db, table)
        if table == "alembic_version":
            assert granted == {"SELECT"}, table
        elif table in append_only:
            assert granted == {"SELECT", "INSERT"}, table
        else:
            assert granted == {"SELECT", "INSERT", "UPDATE", "DELETE"}, table


def _as_runtime(db: Session, statement: str) -> None:
    with db.begin_nested():
        db.execute(text(f"SET LOCAL ROLE {RUNTIME_ROLE}"))
        db.execute(text(statement))


def test_runtime_role_cannot_change_or_unprotect_history(db: Session) -> None:
    _as_runtime(db, "SELECT count(*) FROM audit_log")  # reading is fine
    for statement in (
        "UPDATE audit_log SET action = action WHERE false",
        "DELETE FROM case_notes WHERE false",
        "TRUNCATE risk_assessments",
        "DROP TRIGGER audit_log_append_only ON audit_log",
        "ALTER TABLE users ADD COLUMN x int",
        "UPDATE alembic_version SET version_num = version_num",
    ):
        with pytest.raises(DBAPIError) as exc:
            _as_runtime(db, statement)
        assert "permission denied" in str(exc.value) or "must be owner" in str(exc.value)


def test_ensure_runtime_login_creates_a_member_login(db: Session) -> None:
    conn = db.connection()
    assert ensure_runtime_login(conn, "sentinel_api_test", "x" * 20) is True
    row = conn.execute(
        text(
            "SELECT rolcanlogin, rolsuper, pg_has_role(rolname, :g, 'MEMBER') "
            "FROM pg_roles WHERE rolname = 'sentinel_api_test'"
        ),
        {"g": RUNTIME_ROLE},
    ).one()
    assert tuple(row) == (True, False, True)
    assert ensure_runtime_login(conn, "sentinel_api_test", "y" * 20) is False  # idempotent


@pytest.mark.parametrize(
    ("user", "password"),
    [("sentinel_api_test", "short"), ("Bad-Name", "x" * 20), (RUNTIME_ROLE, "x" * 20)],
)
def test_ensure_runtime_login_rejects_bad_input(db: Session, user: str, password: str) -> None:
    with pytest.raises(ValueError):
        ensure_runtime_login(db.connection(), user, password)
