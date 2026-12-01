from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from sentinel.core.config import Settings, get_settings
from sentinel.core.db import get_db
from sentinel.core.permissions import Permission
from sentinel.modules.auth.dependencies import RequirePermission
from sentinel.modules.monitoring import service

router = APIRouter(prefix="/monitoring", tags=["monitoring"])
_read = RequirePermission(Permission.MODELS_READ)
_run = RequirePermission(Permission.DETECTION_RUN)


class DriftRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    window_days: int = Field(default=service.DEFAULT_WINDOW_DAYS, ge=1, le=365)


class DriftRunOut(BaseModel):
    job_id: uuid.UUID
    status: str


class DriftSnapshotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    model_version_id: uuid.UUID
    window_start: datetime
    window_end: datetime
    feature_psi: dict[str, Any]
    score_psi: float | None
    prediction_count: int
    alert_count: int
    created_at: datetime


class MonitoringOverview(BaseModel):
    active_model: dict[str, Any] | None
    score_distribution: list[dict[str, Any]]
    outcomes: dict[str, Any]
    latest_drift: DriftSnapshotOut | None


@router.get("/overview", response_model=MonitoringOverview, dependencies=[Depends(_read)])
def overview(db: Session = Depends(get_db)) -> MonitoringOverview:
    """Model in use, score distribution, latest drift and outcome-based performance."""
    latest = service.snapshots(db, limit=1)
    return MonitoringOverview(
        active_model=service.active_model_summary(db),
        score_distribution=service.score_distribution(db),
        outcomes=service.outcome_performance(db),
        latest_drift=DriftSnapshotOut.model_validate(latest[0]) if latest else None,
    )


@router.get("/drift", response_model=list[DriftSnapshotOut], dependencies=[Depends(_read)])
def list_drift(db: Session = Depends(get_db)) -> list[DriftSnapshotOut]:
    return [DriftSnapshotOut.model_validate(s) for s in service.snapshots(db)]


@router.post(
    "/drift-runs",
    response_model=DriftRunOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(_run)],
)
def run_drift(
    body: DriftRunRequest,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DriftRunOut:
    """Queue a drift computation for the active model (runs in the worker)."""
    job = service.request_drift(db, settings, body.window_days)
    return DriftRunOut(job_id=job.id, status=job.status)
