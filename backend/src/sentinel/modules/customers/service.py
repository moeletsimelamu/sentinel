"""Read models that join across modules: a customer's activity, and the links from a
transaction to the alerts and cases that cover it. Composes other modules' services."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sentinel.core.errors import NotFoundError
from sentinel.modules.alerts import service as alerts
from sentinel.modules.alerts.models import Alert
from sentinel.modules.cases import service as cases
from sentinel.modules.cases.models import Case
from sentinel.modules.scoring.models import RiskAssessment
from sentinel.modules.transactions import service as transactions
from sentinel.modules.transactions.models import Customer, Transaction

RECENT = 25


@dataclass
class Activity:
    customer: Customer
    stats: dict[str, Any]
    recent: list[tuple[Transaction, RiskAssessment | None]] = field(default_factory=list)
    alerts: list[Alert] = field(default_factory=list)
    cases: list[Case] = field(default_factory=list)


def latest_assessments(db: Session, txn_ids: list[uuid.UUID]) -> dict[uuid.UUID, RiskAssessment]:
    if not txn_ids:
        return {}
    rows = db.scalars(
        select(RiskAssessment)
        .where(RiskAssessment.transaction_id.in_(txn_ids))
        .ext(distinct_on(RiskAssessment.transaction_id))
        .order_by(RiskAssessment.transaction_id, RiskAssessment.assessed_at.desc())
    )
    return {a.transaction_id: a for a in rows}


def customer_activity(db: Session, customer_ref: str) -> Activity:
    customer = db.scalar(select(Customer).where(Customer.external_ref == customer_ref))
    if customer is None:
        raise NotFoundError("Customer not found")
    count, first, last = db.execute(
        select(
            func.count(), func.min(Transaction.occurred_at), func.max(Transaction.occurred_at)
        ).where(Transaction.customer_id == customer.id)
    ).one()
    by_currency = {
        cur: total
        for cur, total in db.execute(
            select(Transaction.currency, func.sum(Transaction.amount))
            .where(Transaction.customer_id == customer.id, Transaction.status == "completed")
            .group_by(Transaction.currency)
        )
    }
    recent = list(
        db.scalars(
            select(Transaction)
            .where(Transaction.customer_id == customer.id)
            .order_by(Transaction.occurred_at.desc(), Transaction.id.desc())
            .limit(RECENT)
        )
    )
    latest = latest_assessments(db, [t.id for t in recent])
    stats: dict[str, Any] = {
        "transaction_count": int(count),
        "first_seen": first,
        "last_seen": last,
        "completed_totals": {k: Decimal(v) for k, v in sorted(by_currency.items())},
    }
    return Activity(
        customer=customer,
        stats=stats,
        recent=[(t, latest.get(t.id)) for t in recent],
        alerts=list(alerts.alerts_for_customer(db, customer.id)),
        cases=list(cases.cases_for_customer(db, customer.id)),
    )


@dataclass
class TransactionLinks:
    transaction: Transaction
    latest: RiskAssessment | None
    alerts: list[Alert]
    cases: list[Case]


def transaction_links(db: Session, transaction_id: uuid.UUID) -> TransactionLinks:
    txn = transactions.get_transaction(db, transaction_id)
    return TransactionLinks(
        transaction=txn,
        latest=latest_assessments(db, [txn.id]).get(txn.id),
        alerts=list(alerts.alerts_for_transaction(db, txn.id)),
        cases=list(cases.cases_for_transaction(db, txn.id)),
    )
