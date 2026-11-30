from __future__ import annotations

import uuid
from collections.abc import Sequence

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from sentinel.core.db import get_db
from sentinel.core.errors import ValidationFailedError
from sentinel.core.permissions import Permission
from sentinel.modules.audit.context import RequestContext, get_request_context
from sentinel.modules.auth.dependencies import RequirePermission
from sentinel.modules.auth.schemas import Principal
from sentinel.modules.cases import service
from sentinel.modules.cases.models import Case, CaseStatus
from sentinel.modules.cases.schemas import (
    AssignCaseRequest,
    CaseDetail,
    CaseEventOut,
    CasePage,
    CaseSummary,
    CaseTransactionOut,
    CloseCaseRequest,
    EscalateRequest,
    EvidenceOut,
    EvidenceRequest,
    LinkedAlertOut,
    LinkTransactionRequest,
    NoteOut,
    NoteRequest,
    OpenCaseRequest,
    ReturnRequest,
    VersionedAction,
)

router = APIRouter(prefix="/cases", tags=["cases"])

_read = RequirePermission(Permission.CASES_READ)
_work = RequirePermission(Permission.CASES_WORK)


def _summaries(db: Session, cases: Sequence[Case]) -> list[CaseSummary]:
    refs, names = service.names_and_refs(db, cases)
    return [
        CaseSummary(
            id=c.id,
            reference=c.reference,
            title=c.title,
            customer_ref=refs.get(c.customer_id, "?"),
            status=c.status,
            priority=c.priority,
            assignee_id=c.assignee_id,
            assignee_name=names.get(c.assignee_id),
            escalated_to_id=c.escalated_to_id,
            review_required=c.review_required,
            outcome=c.outcome,
            opened_at=c.opened_at,
            closed_at=c.closed_at,
            version=c.version,
        )
        for c in cases
    ]


def _detail(db: Session, case: Case) -> CaseDetail:
    (summary,) = _summaries(db, [case])
    return CaseDetail(
        **summary.model_dump(),
        opened_by_id=case.opened_by_id,
        outcome_summary=case.outcome_summary,
        closed_by_id=case.closed_by_id,
        alerts=[
            LinkedAlertOut(
                id=a.id,
                reference=a.reference,
                severity=a.severity,
                priority_score=a.priority_score,
                status=a.status,
            )
            for a in service.linked_alerts(db, case.id)
        ],
        transactions=[
            CaseTransactionOut(
                transaction_id=t.id,
                external_id=t.external_id,
                occurred_at=t.occurred_at,
                amount=t.amount,
                currency=t.currency,
                merchant_category=t.merchant_category,
                status=t.status,
                reason=link.reason,
                added_by_id=link.added_by_id,
                added_at=link.added_at,
            )
            for link, t in service.linked_transactions(db, case.id)
        ],
        notes=[NoteOut.model_validate(n) for n in service.notes(db, case.id)],
        evidence=[EvidenceOut.model_validate(e) for e in service.evidence(db, case.id)],
        events=[CaseEventOut.model_validate(e) for e in service.events(db, case.id)],
    )


@router.get("", response_model=CasePage)
def list_cases(
    status_: list[CaseStatus] | None = Query(default=None, alias="status"),
    assignee: str | None = Query(default=None, max_length=40, description="'me' or a user id"),
    reviewer: str | None = Query(default=None, max_length=40, description="'me' or a user id"),
    customer_ref: str | None = Query(default=None, max_length=64),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(_read),
    db: Session = Depends(get_db),
) -> CasePage:
    def person(value: str | None) -> uuid.UUID | None:
        if value is None:
            return None
        if value == "me":
            return principal.id
        try:
            return uuid.UUID(value)
        except ValueError:
            raise ValidationFailedError("Use 'me' or a user id") from None

    filters = service.CaseFilters(
        statuses=tuple(s.value for s in status_) if status_ else None,
        assignee_id=person(assignee),
        reviewer_id=person(reviewer),
        customer_ref=customer_ref,
    )
    rows, total = service.list_cases(db, filters, limit=limit, offset=offset)
    return CasePage(items=_summaries(db, rows), total=total, limit=limit, offset=offset)


@router.post("", response_model=CaseDetail, status_code=status.HTTP_201_CREATED)
def open_case(
    body: OpenCaseRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    """Open a case from alerts you are reviewing; they become ESCALATED."""
    case = service.open_from_alerts(
        db,
        title=body.title,
        alert_refs=[service.AlertRef(a.id, a.version) for a in body.alerts],
        priority=body.priority,
        by=by,
        ctx=ctx,
    )
    return _detail(db, case)


@router.get("/{case_id}", response_model=CaseDetail, dependencies=[Depends(_read)])
def get_case(case_id: uuid.UUID, db: Session = Depends(get_db)) -> CaseDetail:
    """Case with linked alerts, transactions, notes, evidence and the full timeline."""
    return _detail(db, service.get_case(db, case_id))


@router.post("/{case_id}/start", response_model=CaseDetail)
def start_case(
    case_id: uuid.UUID,
    body: VersionedAction,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    return _detail(db, service.start(db, case_id, body.version, by, ctx))


@router.post("/{case_id}/assign", response_model=CaseDetail)
def assign_case(
    case_id: uuid.UUID,
    body: AssignCaseRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    """Hand over to another analyst (the current assignee, or a lead analyst)."""
    return _detail(db, service.assign(db, case_id, body.version, body.assignee_id, by, ctx))


@router.post("/{case_id}/escalate", response_model=CaseDetail)
def escalate_case(
    case_id: uuid.UUID,
    body: EscalateRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    """Send to a second reviewer (four-eyes): only they can close it from now on."""
    return _detail(
        db, service.escalate(db, case_id, body.version, body.reviewer_id, body.note, by, ctx)
    )


@router.post("/{case_id}/return", response_model=CaseDetail)
def return_case(
    case_id: uuid.UUID,
    body: ReturnRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    return _detail(db, service.return_for_work(db, case_id, body.version, body.note, by, ctx))


@router.post("/{case_id}/close", response_model=CaseDetail)
def close_case(
    case_id: uuid.UUID,
    body: CloseCaseRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    """Record the outcome — the only place a confirmed finding may be recorded."""
    return _detail(
        db,
        service.close(db, case_id, body.version, body.outcome, body.outcome_summary, by, ctx),
    )


@router.post(
    "/{case_id}/transactions", response_model=CaseDetail, status_code=status.HTTP_201_CREATED
)
def link_transaction(
    case_id: uuid.UUID,
    body: LinkTransactionRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> CaseDetail:
    service.link_transaction(db, case_id, body.transaction_id, body.reason, by, ctx)
    return _detail(db, service.get_case(db, case_id))


@router.post("/{case_id}/notes", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
def add_note(
    case_id: uuid.UUID,
    body: NoteRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> NoteOut:
    return NoteOut.model_validate(
        service.add_note(db, case_id, body.body, body.supersedes_note_id, by, ctx)
    )


@router.post("/{case_id}/evidence", response_model=EvidenceOut, status_code=status.HTTP_201_CREATED)
def add_evidence(
    case_id: uuid.UUID,
    body: EvidenceRequest,
    by: Principal = Depends(_work),
    db: Session = Depends(get_db),
    ctx: RequestContext = Depends(get_request_context),
) -> EvidenceOut:
    """Record a reference to evidence held elsewhere. Files are never uploaded."""
    return EvidenceOut.model_validate(
        service.add_evidence(db, case_id, body.kind, body.reference, body.description, by, ctx)
    )


@router.get("/{case_id}/timeline", response_model=list[CaseEventOut], dependencies=[Depends(_read)])
def timeline(case_id: uuid.UUID, db: Session = Depends(get_db)) -> list[CaseEventOut]:
    service.get_case(db, case_id)
    return [CaseEventOut.model_validate(e) for e in service.events(db, case_id)]
