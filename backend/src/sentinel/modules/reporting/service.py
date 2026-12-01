"""Dashboard aggregates. Read-only; every figure is a count of system records, not a
finding about anyone. Time series use *data* time (when transactions occurred)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import Date, cast, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sentinel.modules.alerts.models import Alert
from sentinel.modules.cases.models import Case
from sentinel.modules.ingestion.models import ImportBatch
from sentinel.modules.scoring.models import RiskAssessment, RuleHitRow
from sentinel.modules.transactions.models import Transaction

SERIES_DAYS = 30


def _counts(db: Session, column: Any, *where: Any) -> dict[str, int]:
    stmt = select(column, func.count()).group_by(column)
    for w in where:
        stmt = stmt.where(w)
    return {str(k): int(n) for k, n in db.execute(stmt) if k is not None}


def overview(db: Session) -> dict[str, Any]:
    last = db.scalar(select(func.max(Transaction.occurred_at)))
    total = db.scalar(select(func.count()).select_from(Transaction)) or 0
    series: list[dict[str, Any]] = []
    if last is not None:
        start = (last - timedelta(days=SERIES_DAYS - 1)).date()
        day = cast(Transaction.occurred_at, Date)
        txn_stmt = select(day, func.count()).where(day >= start).group_by(day)
        txns = {d: n for d, n in db.execute(txn_stmt)}
        alert_day = cast(Alert.last_activity_at, Date)
        alerts = {
            d: n
            for d, n in db.execute(
                select(alert_day, func.count()).where(alert_day >= start).group_by(alert_day)
            )
        }
        series = [
            {
                "date": (start + timedelta(days=i)).isoformat(),
                "transactions": int(txns.get(start + timedelta(days=i), 0)),
                "alerts": int(alerts.get(start + timedelta(days=i), 0)),
            }
            for i in range(SERIES_DAYS)
        ]

    latest = (
        select(RiskAssessment.id, RiskAssessment.risk_category)
        .ext(distinct_on(RiskAssessment.transaction_id))
        .order_by(RiskAssessment.transaction_id, RiskAssessment.assessed_at.desc())
        .subquery()
    )
    categories = {
        str(c): int(n)
        for c, n in db.execute(
            select(latest.c.risk_category, func.count()).group_by(latest.c.risk_category)
        )
    }
    rules = [
        {"rule": code, "hits": int(n)}
        for code, n in db.execute(
            select(RuleHitRow.rule_code, func.count())
            .join(latest, latest.c.id == RuleHitRow.assessment_id)
            .group_by(RuleHitRow.rule_code)
            .order_by(func.count().desc())
            .limit(8)
        )
    ]
    return {
        "transactions_total": int(total),
        "data_as_of": last,
        "imports_total": int(db.scalar(select(func.count()).select_from(ImportBatch)) or 0),
        "alerts_by_status": _counts(db, Alert.status),
        "open_alerts_by_severity": _counts(
            db, Alert.severity, Alert.status.in_(["new", "assigned", "in_review"])
        ),
        "cases_by_status": _counts(db, Case.status),
        "case_outcomes": _counts(db, Case.outcome, Case.status == "closed"),
        "risk_categories": categories,
        "top_rules": rules,
        "daily": series,
    }
