from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from sentinel.core.db import get_db
from sentinel.core.permissions import Permission
from sentinel.modules.auth.dependencies import RequirePermission
from sentinel.modules.reporting import service

router = APIRouter(prefix="/reports", tags=["reports"])


class Overview(BaseModel):
    transactions_total: int
    data_as_of: datetime | None
    imports_total: int
    alerts_by_status: dict[str, int]
    open_alerts_by_severity: dict[str, int]
    cases_by_status: dict[str, int]
    case_outcomes: dict[str, int]
    risk_categories: dict[str, int]
    top_rules: list[dict[str, Any]]
    daily: list[dict[str, Any]]


@router.get(
    "/overview",
    response_model=Overview,
    dependencies=[Depends(RequirePermission(Permission.REPORTS_READ))],
)
def overview(db: Session = Depends(get_db)) -> Overview:
    """Operational dashboard figures: volumes, alerts, cases, risk mix and top rules."""
    return Overview(**service.overview(db))
