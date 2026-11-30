"""Investigation workflow (docs/REQUIREMENTS.md §5.3)::

    OPEN --start--> IN_PROGRESS --escalate--> PENDING_REVIEW --close (reviewer)--> CLOSED
                         |   ^                     |
                         |   +------ return -------+
                         +---------- close (assignee, if never escalated) --------> CLOSED

* A case is opened from alerts the analyst is reviewing; those alerts become ESCALATED
  and their transactions are linked to the case.
* **Four-eyes:** once a case has been escalated it can only be closed by the second
  reviewer, never by the assignee — enforced here and by a database CHECK.
* Closing records the **outcome**: the only place a confirmed finding may appear.
* Notes, evidence references, linked transactions and events are append-only.
* Every mutation of the case row checks ``version`` (409 when stale) and is audited.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from sentinel.core.errors import ConflictError, ForbiddenError, NotFoundError, ValidationFailedError
from sentinel.core.permissions import Permission
from sentinel.modules.alerts import service as alerts
from sentinel.modules.alerts.models import SEVERITY_RANK, Alert, Severity
from sentinel.modules.audit import service as audit
from sentinel.modules.audit.context import Actor, RequestContext
from sentinel.modules.auth import repository as users
from sentinel.modules.auth.schemas import Principal
from sentinel.modules.cases.models import (
    Case,
    CaseEvent,
    CaseEvidence,
    CaseNote,
    CaseOutcome,
    CasePriority,
    CaseStatus,
    CaseTransaction,
    EvidenceKind,
)
from sentinel.modules.ingestion.validation import contains_card_number
from sentinel.modules.transactions.models import Customer, Transaction


def _now() -> datetime:
    return datetime.now(UTC)


def _actor(by: Principal) -> Actor:
    return Actor(by.id, by.role.value)


def _event(
    db: Session,
    case: Case,
    event_type: str,
    by: Principal,
    *,
    from_status: str | None = None,
    to_status: str | None = None,
    payload: dict[str, Any] | None = None,
) -> None:
    db.add(
        CaseEvent(
            case_id=case.id,
            actor_id=by.id,
            event_type=event_type,
            from_status=from_status,
            to_status=to_status,
            payload=payload or {},
        )
    )


def _audit(
    db: Session,
    case: Case,
    action: str,
    by: Principal,
    ctx: RequestContext,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
) -> None:
    audit.record(
        db,
        actor=_actor(by),
        ctx=ctx,
        action=f"case.{action}",
        entity_type="case",
        entity_id=case.id,
        before=before,
        after=after,
    )


def _require_analyst(db: Session, user_id: uuid.UUID, role: str) -> None:
    user = users.get_user(db, user_id)
    if user is None or not user.is_active or Permission.CASES_WORK.value not in user.permissions:
        raise ValidationFailedError(f"The {role} must be an active analyst", code=f"invalid_{role}")


# --------------------------------------------------------------------- open


@dataclass(frozen=True)
class AlertRef:
    id: uuid.UUID
    version: int


def open_from_alerts(
    db: Session,
    *,
    title: str,
    alert_refs: Sequence[AlertRef],
    priority: CasePriority | None,
    by: Principal,
    ctx: RequestContext,
) -> Case:
    """Open a case from alerts the caller is reviewing (all for the same customer)."""
    if len({a.id for a in alert_refs}) != len(alert_refs):
        raise ValidationFailedError("Each alert may appear only once", code="duplicate_alerts")
    found = alerts.alerts_by_ids(db, [a.id for a in alert_refs])
    if len(found) != len(alert_refs):
        raise NotFoundError("Alert not found")
    customers = {a.customer_id for a in found}
    if len(customers) != 1:
        raise ValidationFailedError(
            "A case covers one customer; open separate cases for different customers",
            code="mixed_customers",
        )
    seq = db.execute(text("SELECT nextval('case_reference_seq')")).scalar_one()
    worst = max((Severity(a.severity) for a in found), key=lambda s: SEVERITY_RANK[s])
    case = Case(
        reference=f"CASE-{seq:05d}",
        title=title,
        customer_id=customers.pop(),
        status=CaseStatus.OPEN,
        priority=(priority or CasePriority(worst.value)).value,
        assignee_id=by.id,
        opened_by_id=by.id,
        review_required=False,
        version=1,
    )
    db.add(case)
    db.flush()
    escalated = alerts.escalate_to_case(
        db,
        [(a.id, a.version) for a in alert_refs],
        case_id=case.id,
        case_reference=case.reference,
        by=by,
        ctx=ctx,
    )
    covered = alerts.transaction_ids(db, [a.id for a in escalated])
    linked = 0
    for alert in escalated:
        for txn_id in covered[alert.id]:
            db.add(
                CaseTransaction(
                    case_id=case.id,
                    transaction_id=txn_id,
                    added_by_id=by.id,
                    reason=f"Covered by alert {alert.reference}",
                )
            )
            linked += 1
    refs = [a.reference for a in escalated]
    _event(
        db,
        case,
        "opened",
        by,
        to_status=CaseStatus.OPEN,
        payload={"alerts": refs, "transactions_linked": linked},
    )
    _audit(db, case, "opened", by, ctx, after={"reference": case.reference, "alerts": refs})
    db.commit()
    db.refresh(case)
    return case


# ------------------------------------------------------------------ lifecycle


def _locked(db: Session, case_id: uuid.UUID, version: int) -> Case:
    case = db.scalar(select(Case).where(Case.id == case_id).with_for_update())
    if case is None:
        raise NotFoundError("Case not found")
    if case.version != version:
        raise ConflictError(
            "This case changed since you loaded it. Reload and try again.",
            code="stale_version",
            details={"current_version": case.version},
        )
    return case


def _require_status(case: Case, action: str, allowed: set[CaseStatus]) -> None:
    if CaseStatus(case.status) not in allowed:
        raise ConflictError(
            f"Cannot {action} a case that is {case.status.replace('_', ' ')}",
            code="invalid_transition",
            details={
                "status": case.status,
                "action": action,
                "allowed_from": sorted(s.value for s in allowed),
            },
        )


def _require_assignee(case: Case, by: Principal, action: str) -> None:
    if case.assignee_id != by.id:
        raise ForbiddenError(
            f"Only the assigned analyst can {action} this case", code="not_assignee"
        )


def _move(
    db: Session,
    case: Case,
    by: Principal,
    ctx: RequestContext,
    event: str,
    to_status: CaseStatus,
    payload: dict[str, Any] | None = None,
) -> Case:
    before = {"status": case.status}
    from_status = case.status
    case.status = to_status
    case.version += 1
    _event(db, case, event, by, from_status=from_status, to_status=to_status, payload=payload)
    _audit(db, case, event, by, ctx, before=before, after={"status": to_status, **(payload or {})})
    db.commit()
    db.refresh(case)
    return case


def start(
    db: Session, case_id: uuid.UUID, version: int, by: Principal, ctx: RequestContext
) -> Case:
    case = _locked(db, case_id, version)
    _require_status(case, "start work on", {CaseStatus.OPEN})
    _require_assignee(case, by, "start work on")
    return _move(db, case, by, ctx, "started", CaseStatus.IN_PROGRESS)


def assign(
    db: Session,
    case_id: uuid.UUID,
    version: int,
    assignee_id: uuid.UUID,
    by: Principal,
    ctx: RequestContext,
) -> Case:
    """Hand a case to another analyst: by its assignee, or by a lead analyst."""
    case = _locked(db, case_id, version)
    _require_status(
        case, "reassign", {CaseStatus.OPEN, CaseStatus.IN_PROGRESS, CaseStatus.PENDING_REVIEW}
    )
    if case.assignee_id != by.id and Permission.ALERTS_ASSIGN_OTHERS not in by.permissions:
        raise ForbiddenError(
            "Only the assignee or a lead analyst can reassign a case", code="not_assignee"
        )
    _require_analyst(db, assignee_id, "assignee")
    if assignee_id == case.escalated_to_id:
        raise ValidationFailedError(
            "The second reviewer cannot also be the assignee", code="four_eyes"
        )
    previous = case.assignee_id
    case.assignee_id = assignee_id
    payload = {"assignee_id": str(assignee_id), "previous_assignee_id": str(previous)}
    return _move(db, case, by, ctx, "assigned", CaseStatus(case.status), payload)


def escalate(
    db: Session,
    case_id: uuid.UUID,
    version: int,
    reviewer_id: uuid.UUID,
    note: str,
    by: Principal,
    ctx: RequestContext,
) -> Case:
    """Send to a second reviewer. From now on only a different analyst can close it."""
    case = _locked(db, case_id, version)
    _require_status(case, "escalate", {CaseStatus.IN_PROGRESS})
    _require_assignee(case, by, "escalate")
    if reviewer_id == case.assignee_id:
        raise ValidationFailedError("Choose a different analyst as reviewer", code="four_eyes")
    _require_analyst(db, reviewer_id, "reviewer")
    case.escalated_to_id = reviewer_id
    case.review_required = True
    return _move(
        db,
        case,
        by,
        ctx,
        "escalated",
        CaseStatus.PENDING_REVIEW,
        {"reviewer_id": str(reviewer_id), "note": note},
    )


def return_for_work(
    db: Session, case_id: uuid.UUID, version: int, note: str, by: Principal, ctx: RequestContext
) -> Case:
    """The reviewer sends the case back to the assignee for more work."""
    case = _locked(db, case_id, version)
    _require_status(case, "return", {CaseStatus.PENDING_REVIEW})
    if case.escalated_to_id != by.id:
        raise ForbiddenError("Only the second reviewer can return this case", code="not_reviewer")
    reviewer = case.escalated_to_id
    case.escalated_to_id = None
    return _move(
        db,
        case,
        by,
        ctx,
        "returned",
        CaseStatus.IN_PROGRESS,
        {"reviewer_id": str(reviewer), "note": note},
    )


def close(
    db: Session,
    case_id: uuid.UUID,
    version: int,
    outcome: CaseOutcome,
    summary: str,
    by: Principal,
    ctx: RequestContext,
) -> Case:
    case = _locked(db, case_id, version)
    _require_status(case, "close", {CaseStatus.IN_PROGRESS, CaseStatus.PENDING_REVIEW})
    if case.status == CaseStatus.PENDING_REVIEW:
        if case.escalated_to_id != by.id:
            raise ForbiddenError(
                "Only the second reviewer can close an escalated case", code="not_reviewer"
            )
    else:
        _require_assignee(case, by, "close")
        if case.review_required:
            raise ConflictError(
                "This case was escalated; it must be closed by a second reviewer",
                code="review_required",
            )
    case.outcome = outcome.value
    case.outcome_summary = summary
    case.closed_at = _now()
    case.closed_by_id = by.id
    return _move(db, case, by, ctx, "closed", CaseStatus.CLOSED, {"outcome": outcome.value})


# ------------------------------------------------------------- append-only


def _get(db: Session, case_id: uuid.UUID) -> Case:
    case = db.get(Case, case_id)
    if case is None:
        raise NotFoundError("Case not found")
    return case


def _require_participant(case: Case, by: Principal) -> None:
    if by.id not in {case.assignee_id, case.escalated_to_id}:
        raise ForbiddenError(
            "Only the assignee or the reviewer can change this case's records",
            code="not_participant",
        )


def link_transaction(
    db: Session,
    case_id: uuid.UUID,
    transaction_id: uuid.UUID,
    reason: str,
    by: Principal,
    ctx: RequestContext,
) -> CaseTransaction:
    case = _get(db, case_id)
    _require_status(
        case,
        "link transactions to",
        {CaseStatus.OPEN, CaseStatus.IN_PROGRESS, CaseStatus.PENDING_REVIEW},
    )
    _require_participant(case, by)
    if db.get(Transaction, transaction_id) is None:
        raise NotFoundError("Transaction not found")
    link = CaseTransaction(
        case_id=case.id, transaction_id=transaction_id, added_by_id=by.id, reason=reason
    )
    db.add(link)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise ConflictError("The transaction is already linked", code="already_linked") from None
    payload = {"transaction_id": str(transaction_id), "reason": reason}
    _event(db, case, "transaction_linked", by, payload=payload)
    _audit(db, case, "transaction_linked", by, ctx, after=payload)
    db.commit()
    return link


def add_note(
    db: Session,
    case_id: uuid.UUID,
    body: str,
    supersedes_note_id: int | None,
    by: Principal,
    ctx: RequestContext,
) -> CaseNote:
    """Notes are never edited; a correction is a new note that supersedes the original."""
    case = _get(db, case_id)
    if supersedes_note_id is not None:
        original = db.get(CaseNote, supersedes_note_id)
        if original is None or original.case_id != case.id:
            raise ValidationFailedError("The superseded note does not exist on this case")
    note = CaseNote(
        case_id=case.id, author_id=by.id, body=body, supersedes_note_id=supersedes_note_id
    )
    db.add(note)
    db.flush()
    payload = {"note_id": note.id, "supersedes_note_id": supersedes_note_id}
    _event(db, case, "note_added", by, payload=payload)
    _audit(db, case, "note_added", by, ctx, after={**payload, "length": len(body)})
    db.commit()
    db.refresh(note)
    return note


def add_evidence(
    db: Session,
    case_id: uuid.UUID,
    kind: EvidenceKind,
    reference: str,
    description: str,
    by: Principal,
    ctx: RequestContext,
) -> CaseEvidence:
    """Record a *reference* to evidence held elsewhere; nothing is uploaded."""
    case = _get(db, case_id)
    _require_status(
        case,
        "add evidence to",
        {CaseStatus.OPEN, CaseStatus.IN_PROGRESS, CaseStatus.PENDING_REVIEW},
    )
    _require_participant(case, by)
    if contains_card_number(reference) or contains_card_number(description):
        raise ValidationFailedError(
            "Evidence references must not contain card numbers", code="sensitive_data_detected"
        )
    if kind is EvidenceKind.TRANSACTION:
        try:
            txn_id = uuid.UUID(reference)
        except ValueError:
            raise ValidationFailedError(
                "A transaction reference must be a transaction id"
            ) from None
        if db.get(Transaction, txn_id) is None:
            raise NotFoundError("Transaction not found")
    evidence = CaseEvidence(
        case_id=case.id,
        kind=kind.value,
        reference=reference,
        description=description,
        added_by_id=by.id,
    )
    db.add(evidence)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise ConflictError(
            "This evidence reference is already recorded", code="duplicate_evidence"
        ) from None
    payload = {"evidence_id": evidence.id, "kind": kind.value}
    _event(db, case, "evidence_added", by, payload=payload)
    _audit(db, case, "evidence_added", by, ctx, after=payload)
    db.commit()
    db.refresh(evidence)
    return evidence


# -------------------------------------------------------------------- reads


@dataclass(frozen=True)
class CaseFilters:
    statuses: tuple[str, ...] | None = None
    assignee_id: uuid.UUID | None = None
    reviewer_id: uuid.UUID | None = None
    customer_ref: str | None = None


def list_cases(
    db: Session, f: CaseFilters, *, limit: int, offset: int
) -> tuple[Sequence[Case], int]:
    stmt = select(Case)
    if f.statuses:
        stmt = stmt.where(Case.status.in_(f.statuses))
    if f.assignee_id:
        stmt = stmt.where(Case.assignee_id == f.assignee_id)
    if f.reviewer_id:
        stmt = stmt.where(Case.escalated_to_id == f.reviewer_id)
    if f.customer_ref:
        stmt = stmt.join(Customer, Customer.id == Case.customer_id).where(
            Customer.external_ref == f.customer_ref
        )
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(
        stmt.order_by(Case.opened_at.desc(), Case.id).limit(limit).offset(offset)
    ).all()
    return rows, total


def get_case(db: Session, case_id: uuid.UUID) -> Case:
    return _get(db, case_id)


def notes(db: Session, case_id: uuid.UUID) -> Sequence[CaseNote]:
    return db.scalars(
        select(CaseNote).where(CaseNote.case_id == case_id).order_by(CaseNote.id)
    ).all()


def evidence(db: Session, case_id: uuid.UUID) -> Sequence[CaseEvidence]:
    return db.scalars(
        select(CaseEvidence).where(CaseEvidence.case_id == case_id).order_by(CaseEvidence.id)
    ).all()


def events(db: Session, case_id: uuid.UUID) -> Sequence[CaseEvent]:
    return db.scalars(
        select(CaseEvent).where(CaseEvent.case_id == case_id).order_by(CaseEvent.id)
    ).all()


def linked_transactions(
    db: Session, case_id: uuid.UUID
) -> list[tuple[CaseTransaction, Transaction]]:
    rows = db.execute(
        select(CaseTransaction, Transaction)
        .join(Transaction, Transaction.id == CaseTransaction.transaction_id)
        .where(CaseTransaction.case_id == case_id)
        .order_by(Transaction.occurred_at, Transaction.id)
    ).all()
    return [(link, txn) for link, txn in rows]


def linked_alerts(db: Session, case_id: uuid.UUID) -> Sequence[Alert]:
    return db.scalars(select(Alert).where(Alert.case_id == case_id).order_by(Alert.opened_at)).all()


def cases_for_transaction(db: Session, transaction_id: uuid.UUID) -> Sequence[Case]:
    return db.scalars(
        select(Case)
        .join(CaseTransaction, CaseTransaction.case_id == Case.id)
        .where(CaseTransaction.transaction_id == transaction_id)
        .order_by(Case.opened_at)
    ).all()


def cases_for_customer(db: Session, customer_id: uuid.UUID) -> Sequence[Case]:
    return db.scalars(
        select(Case).where(Case.customer_id == customer_id).order_by(Case.opened_at.desc())
    ).all()


def names_and_refs(
    db: Session, cases: Sequence[Case]
) -> tuple[dict[uuid.UUID, str], dict[uuid.UUID, str]]:
    """Customer refs and assignee names for a page of cases (two queries, no N+1)."""
    from sentinel.modules.auth.models import User

    cust_ids = {c.customer_id for c in cases}
    user_ids = {c.assignee_id for c in cases}
    refs: dict[uuid.UUID, str] = {}
    names: dict[uuid.UUID, str] = {}
    if cust_ids:
        stmt = select(Customer.id, Customer.external_ref).where(Customer.id.in_(cust_ids))
        refs = {cid: ref for cid, ref in db.execute(stmt)}
    if user_ids:
        user_stmt = select(User.id, User.full_name).where(User.id.in_(user_ids))
        names = {uid: name for uid, name in db.execute(user_stmt)}
    return refs, names
