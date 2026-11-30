from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from sentinel.core.db import get_db
from sentinel.core.permissions import Permission
from sentinel.modules.alerts.models import Alert
from sentinel.modules.auth.dependencies import RequirePermission
from sentinel.modules.cases.models import Case
from sentinel.modules.customers import service
from sentinel.modules.scoring.models import RiskAssessment
from sentinel.modules.transactions.schemas import TransactionOut

customers_router = APIRouter(prefix="/customers", tags=["customers"])
links_router = APIRouter(prefix="/transactions", tags=["customers"])

_read = RequirePermission(Permission.TRANSACTIONS_READ)


class RiskBrief(BaseModel):
    risk_score: int
    risk_category: str
    force_alert: bool
    assessed_at: datetime


class TransactionWithRisk(BaseModel):
    transaction: TransactionOut
    latest_risk: RiskBrief | None


class AlertBrief(BaseModel):
    id: uuid.UUID
    reference: str
    status: str
    severity: str
    priority_score: int
    opened_at: datetime
    case_id: uuid.UUID | None


class CaseBrief(BaseModel):
    id: uuid.UUID
    reference: str
    title: str
    status: str
    priority: str
    outcome: str | None
    opened_at: datetime


class CustomerActivity(BaseModel):
    """Behavioural history for review. Customers are pseudonymous; no personal data."""

    customer_ref: str
    first_seen: datetime | None
    last_seen: datetime | None
    transaction_count: int
    completed_totals: dict[str, Decimal]
    recent_transactions: list[TransactionWithRisk]
    alerts: list[AlertBrief]
    cases: list[CaseBrief]


class TransactionLinksOut(BaseModel):
    transaction: TransactionOut
    latest_risk: RiskBrief | None
    alerts: list[AlertBrief]
    cases: list[CaseBrief]


def _risk(a: RiskAssessment | None) -> RiskBrief | None:
    if a is None:
        return None
    return RiskBrief(
        risk_score=a.risk_score,
        risk_category=a.risk_category,
        force_alert=a.force_alert,
        assessed_at=a.assessed_at,
    )


def _alert(a: Alert) -> AlertBrief:
    return AlertBrief(
        id=a.id,
        reference=a.reference,
        status=a.status,
        severity=a.severity,
        priority_score=a.priority_score,
        opened_at=a.opened_at,
        case_id=a.case_id,
    )


def _case(c: Case) -> CaseBrief:
    return CaseBrief(
        id=c.id,
        reference=c.reference,
        title=c.title,
        status=c.status,
        priority=c.priority,
        outcome=c.outcome,
        opened_at=c.opened_at,
    )


@customers_router.get(
    "/{customer_ref}", response_model=CustomerActivity, dependencies=[Depends(_read)]
)
def customer_activity(customer_ref: str, db: Session = Depends(get_db)) -> CustomerActivity:
    """Recent transactions with their latest risk, plus every alert and case."""
    act = service.customer_activity(db, customer_ref)
    return CustomerActivity(
        customer_ref=act.customer.external_ref,
        first_seen=act.stats["first_seen"],
        last_seen=act.stats["last_seen"],
        transaction_count=act.stats["transaction_count"],
        completed_totals=act.stats["completed_totals"],
        recent_transactions=[
            TransactionWithRisk(transaction=TransactionOut.from_model(t), latest_risk=_risk(a))
            for t, a in act.recent
        ],
        alerts=[_alert(a) for a in act.alerts],
        cases=[_case(c) for c in act.cases],
    )


@links_router.get(
    "/{transaction_id}/links", response_model=TransactionLinksOut, dependencies=[Depends(_read)]
)
def transaction_links(
    transaction_id: uuid.UUID, db: Session = Depends(get_db)
) -> TransactionLinksOut:
    """Traceability: the alerts and cases that cover this transaction."""
    links = service.transaction_links(db, transaction_id)
    return TransactionLinksOut(
        transaction=TransactionOut.from_model(links.transaction),
        latest_risk=_risk(links.latest),
        alerts=[_alert(a) for a in links.alerts],
        cases=[_case(c) for c in links.cases],
    )
