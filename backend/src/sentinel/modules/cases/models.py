"""Investigation cases: analyst-owned containers for alerts, transactions, notes and
evidence references, ending in a recorded outcome.

``cases`` is the only mutable table (optimistic locking via ``version``). Notes, evidence,
linked transactions and the event timeline are append-only (database trigger).

The outcome is the **only** place a confirmed finding may be recorded, and only a human
records it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from sentinel.core.db import Base
from sentinel.core.ids import uuid7


class CaseStatus(StrEnum):
    OPEN = "open"
    IN_PROGRESS = "in_progress"
    PENDING_REVIEW = "pending_review"  # escalated to a second reviewer (four-eyes)
    CLOSED = "closed"


class CaseOutcome(StrEnum):
    NO_SUSPICIOUS_ACTIVITY = "no_suspicious_activity"
    SUSPICIOUS_ACTIVITY_CONFIRMED = "suspicious_activity_confirmed"
    INCONCLUSIVE = "inconclusive"
    REFERRED_EXTERNALLY_SIMULATED = "referred_externally_simulated"


class CasePriority(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"


class EvidenceKind(StrEnum):
    TRANSACTION = "transaction"
    DOCUMENT_REF = "document_ref"
    EXTERNAL_REF = "external_ref"
    SCREENSHOT_REF = "screenshot_ref"


class Case(Base):
    __tablename__ = "cases"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid7)
    reference: Mapped[str] = mapped_column(String(16), unique=True, nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    customer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("customers.id"), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=CaseStatus.OPEN)
    priority: Mapped[str] = mapped_column(String(16), nullable=False)
    assignee_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    opened_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    escalated_to_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    # Set on first escalation and never cleared: the assignee can then never close.
    review_required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    outcome: Mapped[str | None] = mapped_column(String(40))
    outcome_summary: Mapped[str | None] = mapped_column(Text)
    opened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    closed_by_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    __table_args__ = (
        CheckConstraint(
            "status IN ('closed', 'in_progress', 'open', 'pending_review')", name="status_valid"
        ),
        CheckConstraint("priority IN ('critical', 'high', 'low', 'medium')", name="priority_valid"),
        CheckConstraint(
            "outcome IS NULL OR outcome IN ('inconclusive', 'no_suspicious_activity', "
            "'referred_externally_simulated', 'suspicious_activity_confirmed')",
            name="outcome_valid",
        ),
        CheckConstraint(
            "(status = 'closed') = (outcome IS NOT NULL AND outcome_summary IS NOT NULL "
            "AND closed_at IS NOT NULL AND closed_by_id IS NOT NULL)",
            name="closed_has_outcome",
        ),
        CheckConstraint(
            "status <> 'pending_review' OR escalated_to_id IS NOT NULL",
            name="review_has_reviewer",
        ),
        CheckConstraint(
            "NOT (review_required AND status = 'closed' AND closed_by_id = assignee_id)",
            name="four_eyes",
        ),
        CheckConstraint("version >= 1", name="version_positive"),
        Index("ix_cases_queue", "status", "priority", "opened_at"),
        Index(
            "ix_cases_open_assignee",
            "assignee_id",
            postgresql_where=text("status <> 'closed'"),
        ),
        Index("ix_cases_customer", "customer_id", "opened_at"),
    )


class CaseTransaction(Base):
    __tablename__ = "case_transactions"

    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"), primary_key=True)
    transaction_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("transactions.id"), primary_key=True
    )
    added_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    reason: Mapped[str] = mapped_column(String(500), nullable=False)
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (Index("ix_case_transactions_transaction", "transaction_id"),)


class CaseNote(Base):
    __tablename__ = "case_notes"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"), nullable=False)
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    supersedes_note_id: Mapped[int | None] = mapped_column(ForeignKey("case_notes.id"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (Index("ix_case_notes_case", "case_id", "created_at"),)


class CaseEvidence(Base):
    """A reference to evidence held elsewhere. No file uploads of real documents."""

    __tablename__ = "case_evidence"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    reference: Mapped[str] = mapped_column(String(500), nullable=False)
    description: Mapped[str] = mapped_column(String(1000), nullable=False)
    added_by_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        CheckConstraint(
            "kind IN ('document_ref', 'external_ref', 'screenshot_ref', 'transaction')",
            name="kind_valid",
        ),
        UniqueConstraint("case_id", "kind", "reference", name="uq_case_evidence_reference"),
        Index("ix_case_evidence_case", "case_id"),
    )


class CaseEvent(Base):
    __tablename__ = "case_events"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    case_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("cases.id"), nullable=False)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    from_status: Mapped[str | None] = mapped_column(String(16))
    to_status: Mapped[str | None] = mapped_column(String(16))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (Index("ix_case_events_case_time", "case_id", "created_at"),)
