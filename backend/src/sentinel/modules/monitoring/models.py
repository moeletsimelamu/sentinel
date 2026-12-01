from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Double, ForeignKey, Index, Integer, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from sentinel.core.db import Base
from sentinel.core.ids import uuid7


class DriftSnapshot(Base):
    """PSI of model inputs and scores over a data window vs. the training reference."""

    __tablename__ = "drift_snapshots"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid7)
    model_version_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("model_versions.id"), nullable=False
    )
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    window_end: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    feature_psi: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    score_psi: Mapped[float | None] = mapped_column(Double)
    prediction_count: Mapped[int] = mapped_column(Integer, nullable=False)
    alert_count: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (Index("ix_drift_snapshots_model_time", "model_version_id", "created_at"),)
