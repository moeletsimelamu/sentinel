from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from sentinel.modules.cases.models import CaseOutcome, CasePriority, EvidenceKind

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]
Body = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class AlertVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    version: int = Field(ge=1)


class OpenCaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=200)]
    alerts: list[AlertVersion] = Field(min_length=1, max_length=50)
    priority: CasePriority | None = Field(
        default=None, description="Defaults to the highest severity among the alerts"
    )


class VersionedAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = Field(ge=1)


class AssignCaseRequest(VersionedAction):
    assignee_id: uuid.UUID


class EscalateRequest(VersionedAction):
    reviewer_id: uuid.UUID
    note: Short


class ReturnRequest(VersionedAction):
    note: Short


class CloseCaseRequest(VersionedAction):
    outcome: CaseOutcome
    outcome_summary: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=20, max_length=8000)
    ]


class LinkTransactionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    transaction_id: uuid.UUID
    reason: Short


class NoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: Body
    supersedes_note_id: int | None = None


class EvidenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: EvidenceKind
    reference: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)
    ]
    description: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)
    ]


class CaseSummary(BaseModel):
    id: uuid.UUID
    reference: str
    title: str
    customer_ref: str
    status: str
    priority: str
    assignee_id: uuid.UUID
    assignee_name: str | None
    escalated_to_id: uuid.UUID | None
    review_required: bool
    outcome: str | None
    opened_at: datetime
    closed_at: datetime | None
    version: int


class CasePage(BaseModel):
    items: list[CaseSummary]
    total: int
    limit: int
    offset: int


class NoteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    author_id: uuid.UUID
    body: str
    supersedes_note_id: int | None
    created_at: datetime


class EvidenceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    reference: str
    description: str
    added_by_id: uuid.UUID
    created_at: datetime


class CaseEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    event_type: str
    actor_id: uuid.UUID | None
    from_status: str | None
    to_status: str | None
    payload: dict[str, Any]
    created_at: datetime


class CaseTransactionOut(BaseModel):
    transaction_id: uuid.UUID
    external_id: str
    occurred_at: datetime
    amount: Decimal
    currency: str
    merchant_category: str
    status: str
    reason: str
    added_by_id: uuid.UUID
    added_at: datetime


class LinkedAlertOut(BaseModel):
    id: uuid.UUID
    reference: str
    severity: str
    priority_score: int
    status: str


class CaseDetail(CaseSummary):
    opened_by_id: uuid.UUID
    outcome_summary: str | None
    closed_by_id: uuid.UUID | None
    alerts: list[LinkedAlertOut]
    transactions: list[CaseTransactionOut]
    notes: list[NoteOut]
    evidence: list[EvidenceOut]
    events: list[CaseEventOut]
