"""Operational commands: ``python -m sentinel.cli <command>``.

seed-demo-users
    Creates one demo user per role (plus a lead analyst). The password is read from
    ``SENTINEL_DEMO_PASSWORD``; the command refuses to run when ``SENTINEL_ENV=production``.
    Idempotent: existing users are left untouched.

ensure-runtime-login
    Creates (or updates the password of) the database login used by the API and worker, as a
    member of the least-privilege ``sentinel_app`` role from migration 0008. Reads
    ``SENTINEL_RUNTIME_DB_USER`` (default ``sentinel_api``) and ``SENTINEL_RUNTIME_DB_PASSWORD``.
    Must run with the owner connection, after migrations. Idempotent.

register-models
    Registers every ``<family>/<version>/manifest.json`` under ``SENTINEL_MODELS_DIR``.
    Verifies feature schema and artefact SHA-256; never unpickles. Idempotent.
"""

from __future__ import annotations

import argparse
import os
import re
import sys

from psycopg import sql
from sqlalchemy import Connection, create_engine, text

from sentinel.core.config import get_settings
from sentinel.core.db import get_session_factory
from sentinel.core.permissions import Permission, Role
from sentinel.core.security import hash_password
from sentinel.modules.audit import service as audit
from sentinel.modules.audit.context import Actor, RequestContext
from sentinel.modules.auth import repository as repo
from sentinel.modules.auth.models import User, UserPermissionGrant
from sentinel.modules.auth.service import validate_password_policy

DEMO_USERS: list[tuple[str, str, Role, tuple[Permission, ...]]] = [
    ("admin@sentinel.local", "Ada Administrator", Role.ADMIN, ()),
    ("analyst@sentinel.local", "Ari Analyst", Role.ANALYST, ()),
    (
        "lead.analyst@sentinel.local",
        "Lee Lead-Analyst",
        Role.ANALYST,
        (Permission.ALERTS_ASSIGN_OTHERS,),
    ),
    ("auditor@sentinel.local", "Avery Auditor", Role.AUDITOR, ()),
]


def seed_demo_users() -> int:
    settings = get_settings()
    if settings.env == "production":
        print("Refusing to seed demo users in production.", file=sys.stderr)  # noqa: T201
        return 2
    password = os.environ.get("SENTINEL_DEMO_PASSWORD", "")
    if not password:
        print("Set SENTINEL_DEMO_PASSWORD (see .env.example).", file=sys.stderr)  # noqa: T201
        return 2

    created = 0
    with get_session_factory()() as db:
        for email, name, role_name, grants in DEMO_USERS:
            if repo.get_user_by_email(db, email) is not None:
                continue
            validate_password_policy(settings, password, email)
            role = repo.get_role_by_name(db, role_name.value)
            if role is None:
                print("Roles missing — run `alembic upgrade head` first.", file=sys.stderr)  # noqa: T201
                return 1
            user = User(
                email=email,
                full_name=name,
                password_hash=hash_password(password),
                role=role,
                role_id=role.id,
            )
            db.add(user)
            db.flush()
            for perm in grants:
                user.grants.append(UserPermissionGrant(user_id=user.id, permission=perm.value))
            audit.record(
                db,
                actor=Actor.system(),
                ctx=RequestContext.offline(),
                action="user.seeded",
                entity_type="user",
                entity_id=user.id,
                after={
                    "email": email,
                    "role": role_name.value,
                    "grants": [g.value for g in grants],
                },
            )
            created += 1
        db.commit()
    print(f"Demo users ready ({created} created, {len(DEMO_USERS) - created} already existed).")  # noqa: T201
    return 0


def register_models() -> int:
    from sentinel.modules.models import service as models

    settings = get_settings()
    folders = models.discover(settings)
    if not folders:
        print(f"No model manifests under {settings.models_dir}", file=sys.stderr)  # noqa: T201
        return 1
    failures = 0
    with get_session_factory()() as db:
        for folder in folders:
            try:
                model, created = models.register(
                    db, settings, folder, actor=Actor.system(), ctx=RequestContext.offline()
                )
            except models.RegistrationError as exc:
                db.rollback()
                failures += 1
                print(f"REFUSED  {folder.name}: {exc}", file=sys.stderr)  # noqa: T201
                continue
            state = "registered" if created else "exists  "
            print(f"{state} {model.version}")  # noqa: T201
    return 1 if failures else 0


RUNTIME_ROLE = "sentinel_app"
_ROLE_NAME = re.compile(r"^[a-z][a-z0-9_]{2,62}$")


def ensure_runtime_login(conn: Connection, user: str, password: str) -> bool:
    """Create or update a login role in ``sentinel_app``. Returns True when it was created."""
    if not _ROLE_NAME.match(user) or user == RUNTIME_ROLE:
        raise ValueError("Runtime user must be 3-63 lowercase letters, digits or '_'")
    if len(password) < 16:
        raise ValueError("Runtime database password must be at least 16 characters")
    exists = conn.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :u"), {"u": user}).scalar()
    raw = conn.connection.driver_connection
    if raw is None:  # pragma: no cover - only without a live connection
        raise RuntimeError("No database connection")
    verb = "ALTER" if exists else "CREATE"
    statement = sql.SQL(
        "{} ROLE {} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}"
    ).format(sql.SQL(verb), sql.Identifier(user), sql.Literal(password))
    with raw.cursor() as cur:
        cur.execute(statement)
        cur.execute(
            sql.SQL("GRANT {} TO {}").format(sql.Identifier(RUNTIME_ROLE), sql.Identifier(user))
        )
    return not exists


def ensure_runtime_login_command() -> int:
    user = os.environ.get("SENTINEL_RUNTIME_DB_USER", "sentinel_api")
    password = os.environ.get("SENTINEL_RUNTIME_DB_PASSWORD", "")
    if not password:
        print("Set SENTINEL_RUNTIME_DB_PASSWORD.", file=sys.stderr)  # noqa: T201
        return 1
    engine = create_engine(get_settings().database_url)
    try:
        with engine.begin() as conn:
            created = ensure_runtime_login(conn, user, password)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)  # noqa: T201
        return 1
    finally:
        engine.dispose()
    print(f"{'created' if created else 'updated'} runtime login {user}")  # noqa: T201
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sentinel")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("seed-demo-users", help="Create demo admin/analyst/auditor accounts")
    sub.add_parser("register-models", help="Register trained models from SENTINEL_MODELS_DIR")
    sub.add_parser("ensure-runtime-login", help="Create/update the API's least-privilege DB login")
    args = parser.parse_args(argv)
    if args.command == "seed-demo-users":
        return seed_demo_users()
    if args.command == "ensure-runtime-login":
        return ensure_runtime_login_command()
    if args.command == "register-models":
        return register_models()
    return 1  # pragma: no cover


if __name__ == "__main__":
    sys.exit(main())
