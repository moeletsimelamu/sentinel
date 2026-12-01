"""Model monitoring: input/score drift (PSI) and performance from analyst outcomes.

The two are kept apart on purpose (docs/MODEL_EVALUATION.md §6): drift says the *data*
changed; only closed alerts and cases say whether the model is *wrong*, and those labels
arrive late and only for what was reviewed.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sentinel.core.config import Settings
from sentinel.core.errors import ValidationFailedError
from sentinel.features import MODEL_FEATURES, FeatureReference, FeatureRow, to_model_vector
from sentinel.inference.drift import bin_proportions, classify, psi
from sentinel.modules.alerts.models import Alert, AlertTransaction
from sentinel.modules.cases.models import Case
from sentinel.modules.jobs import kinds
from sentinel.modules.jobs import service as jobs
from sentinel.modules.jobs.models import ProcessingJob
from sentinel.modules.models.models import ModelStatus, ModelVersion
from sentinel.modules.monitoring.models import DriftSnapshot
from sentinel.modules.scoring.models import RiskAssessment
from sentinel.modules.transactions.models import Transaction

DEFAULT_WINDOW_DAYS = 30


def _active(db: Session) -> ModelVersion:
    model = db.scalar(select(ModelVersion).where(ModelVersion.status == ModelStatus.ACTIVE))
    if model is None:
        raise ValidationFailedError("No model is active; drift needs one", code="no_active_model")
    return model


def _row(features: dict[str, Any]) -> FeatureRow:
    return FeatureRow(**{**features, "transaction_id": uuid.UUID(features["transaction_id"])})


def compute_drift(db: Session, *, window_days: int = DEFAULT_WINDOW_DAYS) -> DriftSnapshot:
    """PSI per model input and for the score over the latest ``window_days`` of data."""
    model = _active(db)
    manifest = model.manifest
    reference = manifest.get("drift_reference")
    if not reference:
        raise ValidationFailedError("The active model has no drift reference", code="no_reference")
    feature_ref = FeatureReference.from_dict(manifest["feature_reference"])

    scored = (
        select(Transaction.occurred_at)
        .join(RiskAssessment, RiskAssessment.transaction_id == Transaction.id)
        .where(RiskAssessment.model_version_id == model.id)
    )
    end = db.scalar(select(func.max(scored.subquery().c.occurred_at)))
    if end is None:
        raise ValidationFailedError("The active model has not scored anything yet", code="no_data")
    start = end - timedelta(days=window_days)
    latest = db.scalars(
        select(RiskAssessment)
        .join(Transaction, Transaction.id == RiskAssessment.transaction_id)
        .where(
            RiskAssessment.model_version_id == model.id,
            Transaction.occurred_at > start,
            Transaction.occurred_at <= end,
        )
        .ext(distinct_on(RiskAssessment.transaction_id))
        .order_by(RiskAssessment.transaction_id, RiskAssessment.assessed_at.desc())
    ).all()

    vectors = [to_model_vector(_row(a.features), feature_ref) for a in latest]
    feature_psi: dict[str, Any] = {}
    for name in MODEL_FEATURES:
        bins = reference["features"].get(name)
        if not bins:
            continue
        actual = bin_proportions((v[name] for v in vectors), bins["edges"])
        value = psi(bins["proportions"], actual)
        feature_psi[name] = {"psi": round(value, 4), "status": classify(value)}
    scores = [a.model_score for a in latest if a.model_score is not None]
    score_value = None
    if scores and reference.get("score"):
        score_bins = reference["score"]
        score_value = round(
            psi(score_bins["proportions"], bin_proportions(scores, score_bins["edges"])), 4
        )
    alert_count = (
        db.scalar(
            select(func.count(func.distinct(AlertTransaction.alert_id)))
            .join(Transaction, Transaction.id == AlertTransaction.transaction_id)
            .where(Transaction.occurred_at > start, Transaction.occurred_at <= end)
        )
        or 0
    )
    snapshot = DriftSnapshot(
        model_version_id=model.id,
        window_start=start,
        window_end=end,
        feature_psi=feature_psi,
        score_psi=score_value,
        prediction_count=len(latest),
        alert_count=alert_count,
    )
    db.add(snapshot)
    db.flush()
    return snapshot


def process_drift_job(db: Session, payload: dict[str, Any]) -> dict[str, Any]:
    snapshot = compute_drift(db, window_days=int(payload.get("window_days", DEFAULT_WINDOW_DAYS)))
    worst = sorted(snapshot.feature_psi.items(), key=lambda kv: -kv[1]["psi"])[:3]
    return {
        "snapshot_id": str(snapshot.id),
        "predictions": snapshot.prediction_count,
        "score_psi": snapshot.score_psi,
        "most_drifted": {k: v["psi"] for k, v in worst},
    }


def request_drift(db: Session, settings: Settings, window_days: int) -> ProcessingJob:
    _active(db)  # fail fast with a clear message
    job = jobs.enqueue(db, kinds.COMPUTE_DRIFT, {"window_days": window_days}, settings=settings)
    db.commit()
    return job


def snapshots(db: Session, limit: int = 20) -> Sequence[DriftSnapshot]:
    return db.scalars(
        select(DriftSnapshot).order_by(DriftSnapshot.created_at.desc()).limit(limit)
    ).all()


def outcome_performance(db: Session) -> dict[str, Any]:
    """What analysts concluded about alerts and cases. Labels exist only for reviewed work."""
    alert_counts = {
        (status, reason): n
        for status, reason, n in db.execute(
            select(Alert.status, Alert.resolution_reason, func.count()).group_by(
                Alert.status, Alert.resolution_reason
            )
        )
    }
    case_outcomes = {
        outcome: n
        for outcome, n in db.execute(
            select(Case.outcome, func.count()).where(Case.status == "closed").group_by(Case.outcome)
        )
    }
    reviewed = sum(n for (s, _), n in alert_counts.items() if s in ("closed", "escalated"))
    open_ = sum(n for (s, _), n in alert_counts.items() if s in ("new", "assigned", "in_review"))
    false_positive = sum(
        n
        for (s, r), n in alert_counts.items()
        if s == "closed" and r in ("false_positive_explained", "legitimate_customer_behaviour")
    )
    confirmed = case_outcomes.get("suspicious_activity_confirmed", 0)
    return {
        "alerts_open": open_,
        "alerts_reviewed": reviewed,
        "alerts_closed_as_benign": false_positive,
        "benign_rate_among_reviewed": (false_positive / reviewed) if reviewed else None,
        "cases_closed_by_outcome": case_outcomes,
        "cases_confirmed": confirmed,
        "label_coverage_note": (
            "Outcomes exist only for alerts and cases analysts have closed. Unreviewed "
            "transactions have no label, so these figures describe reviewed work, not the model's "
            "true error rate, and they arrive with a delay."
        ),
    }


def score_distribution(db: Session) -> list[dict[str, Any]]:
    """Latest risk score per transaction, in bands of 10."""
    latest = (
        select(RiskAssessment.risk_score)
        .ext(distinct_on(RiskAssessment.transaction_id))
        .order_by(RiskAssessment.transaction_id, RiskAssessment.assessed_at.desc())
        .subquery()
    )
    # Floor division: in SQLAlchemy 2 "/" on integers is true division (would bin 0.3, 0.7, ...).
    bucket = func.least(latest.c.risk_score // 10, 9)
    rows = db.execute(select(bucket, func.count()).group_by(bucket).order_by(bucket)).all()
    counts = {int(b): int(n) for b, n in rows}
    return [
        {"from": b * 10, "to": b * 10 + 9 if b < 9 else 100, "count": counts.get(b, 0)}
        for b in range(10)
    ]


def active_model_summary(db: Session) -> dict[str, Any] | None:
    model = db.scalar(select(ModelVersion).where(ModelVersion.status == ModelStatus.ACTIVE))
    if model is None:
        return None
    return {"id": str(model.id), "version": model.version, "family": model.family,
            "activated_at": model.activated_at}  # fmt: skip
