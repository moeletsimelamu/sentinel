"""Investigation cases: cases, linked transactions, notes, evidence references, events.

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-30
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TZ = sa.DateTime(timezone=True)
APPEND_ONLY = ("case_transactions", "case_notes", "case_evidence", "case_events")


def _users_fk(table: str, column: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint([column], ["users.id"], name=op.f(f"fk_{table}_{column}_users"))


def upgrade() -> None:
    op.execute("CREATE SEQUENCE case_reference_seq START 1")
    op.create_table(
        "cases",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("reference", sa.String(16), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("priority", sa.String(16), nullable=False),
        sa.Column("assignee_id", sa.Uuid(), nullable=False),
        sa.Column("opened_by_id", sa.Uuid(), nullable=False),
        sa.Column("escalated_to_id", sa.Uuid()),
        sa.Column("review_required", sa.Boolean(), nullable=False),
        sa.Column("outcome", sa.String(40)),
        sa.Column("outcome_summary", sa.Text()),
        sa.Column("opened_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.Column("closed_at", TZ),
        sa.Column("closed_by_id", sa.Uuid()),
        sa.Column("updated_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cases")),
        sa.UniqueConstraint("reference", name=op.f("uq_cases_reference")),
        sa.ForeignKeyConstraint(
            ["customer_id"], ["customers.id"], name=op.f("fk_cases_customer_id_customers")
        ),
        _users_fk("cases", "assignee_id"),
        _users_fk("cases", "opened_by_id"),
        _users_fk("cases", "escalated_to_id"),
        _users_fk("cases", "closed_by_id"),
        sa.CheckConstraint(
            "status IN ('closed', 'in_progress', 'open', 'pending_review')",
            name=op.f("ck_cases_status_valid"),
        ),
        sa.CheckConstraint(
            "priority IN ('critical', 'high', 'low', 'medium')",
            name=op.f("ck_cases_priority_valid"),
        ),
        sa.CheckConstraint(
            "outcome IS NULL OR outcome IN ('inconclusive', 'no_suspicious_activity', "
            "'referred_externally_simulated', 'suspicious_activity_confirmed')",
            name=op.f("ck_cases_outcome_valid"),
        ),
        sa.CheckConstraint(
            "(status = 'closed') = (outcome IS NOT NULL AND outcome_summary IS NOT NULL "
            "AND closed_at IS NOT NULL AND closed_by_id IS NOT NULL)",
            name=op.f("ck_cases_closed_has_outcome"),
        ),
        sa.CheckConstraint(
            "status <> 'pending_review' OR escalated_to_id IS NOT NULL",
            name=op.f("ck_cases_review_has_reviewer"),
        ),
        sa.CheckConstraint(
            "NOT (review_required AND status = 'closed' AND closed_by_id = assignee_id)",
            name=op.f("ck_cases_four_eyes"),
        ),
        sa.CheckConstraint("version >= 1", name=op.f("ck_cases_version_positive")),
    )
    op.create_index("ix_cases_queue", "cases", ["status", "priority", "opened_at"])
    op.create_index(
        "ix_cases_open_assignee",
        "cases",
        ["assignee_id"],
        postgresql_where=sa.text("status <> 'closed'"),
    )
    op.create_index("ix_cases_customer", "cases", ["customer_id", "opened_at"])

    op.create_table(
        "case_transactions",
        sa.Column("case_id", sa.Uuid(), nullable=False),
        sa.Column("transaction_id", sa.Uuid(), nullable=False),
        sa.Column("added_by_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("added_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("case_id", "transaction_id", name=op.f("pk_case_transactions")),
        sa.ForeignKeyConstraint(
            ["case_id"], ["cases.id"], name=op.f("fk_case_transactions_case_id_cases")
        ),
        sa.ForeignKeyConstraint(
            ["transaction_id"],
            ["transactions.id"],
            name=op.f("fk_case_transactions_transaction_id_transactions"),
        ),
        _users_fk("case_transactions", "added_by_id"),
    )
    op.create_index("ix_case_transactions_transaction", "case_transactions", ["transaction_id"])

    op.create_table(
        "case_notes",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("case_id", sa.Uuid(), nullable=False),
        sa.Column("author_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("supersedes_note_id", sa.BigInteger()),
        sa.Column("created_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_case_notes")),
        sa.ForeignKeyConstraint(
            ["case_id"], ["cases.id"], name=op.f("fk_case_notes_case_id_cases")
        ),
        _users_fk("case_notes", "author_id"),
        sa.ForeignKeyConstraint(
            ["supersedes_note_id"],
            ["case_notes.id"],
            name=op.f("fk_case_notes_supersedes_note_id_case_notes"),
        ),
    )
    op.create_index("ix_case_notes_case", "case_notes", ["case_id", "created_at"])

    op.create_table(
        "case_evidence",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("case_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("reference", sa.String(500), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False),
        sa.Column("added_by_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_case_evidence")),
        sa.ForeignKeyConstraint(
            ["case_id"], ["cases.id"], name=op.f("fk_case_evidence_case_id_cases")
        ),
        _users_fk("case_evidence", "added_by_id"),
        sa.CheckConstraint(
            "kind IN ('document_ref', 'external_ref', 'screenshot_ref', 'transaction')",
            name=op.f("ck_case_evidence_kind_valid"),
        ),
        sa.UniqueConstraint("case_id", "kind", "reference", name="uq_case_evidence_reference"),
    )
    op.create_index("ix_case_evidence_case", "case_evidence", ["case_id"])

    op.create_table(
        "case_events",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), nullable=False),
        sa.Column("case_id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid()),
        sa.Column("event_type", sa.String(32), nullable=False),
        sa.Column("from_status", sa.String(16)),
        sa.Column("to_status", sa.String(16)),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", TZ, nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_case_events")),
        sa.ForeignKeyConstraint(
            ["case_id"], ["cases.id"], name=op.f("fk_case_events_case_id_cases")
        ),
        _users_fk("case_events", "actor_id"),
    )
    op.create_index("ix_case_events_case_time", "case_events", ["case_id", "created_at"])

    for table in APPEND_ONLY:
        op.execute(
            f"CREATE TRIGGER {table}_append_only BEFORE UPDATE OR DELETE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION forbid_modification()"
        )
        op.execute(
            f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
            "FOR EACH STATEMENT EXECUTE FUNCTION forbid_modification()"
        )

    op.create_foreign_key(op.f("fk_alerts_case_id_cases"), "alerts", "cases", ["case_id"], ["id"])


def downgrade() -> None:
    op.drop_constraint(op.f("fk_alerts_case_id_cases"), "alerts", type_="foreignkey")
    for table in APPEND_ONLY:
        op.execute(f"DROP TRIGGER IF EXISTS {table}_no_truncate ON {table}")
        op.execute(f"DROP TRIGGER IF EXISTS {table}_append_only ON {table}")
    for table in ("case_events", "case_evidence", "case_notes", "case_transactions", "cases"):
        op.drop_table(table)
    op.execute("DROP SEQUENCE IF EXISTS case_reference_seq")
