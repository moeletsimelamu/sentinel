"""Reporting dashboard, monitoring overview and a drift run end to end."""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from sentinel.core.permissions import Role
from sentinel.features import MODEL_FEATURES
from tests.conftest import AuthHeaders
from tests.integration.test_alerts import T0, ingest, travel_pair
from tests.integration.test_scoring_admin import activate, register, run_worker_with, settings  # noqa: F401

pytestmark = pytest.mark.integration


def test_reporting_overview(
    client: TestClient, auth_headers: AuthHeaders, people: dict[str, Any], db: Session
) -> None:
    ingest(client, people["h"]["analyst"], travel_pair("RP", "C-REP-1", T0), db)
    data = client.get("/api/v1/reports/overview", headers=auth_headers(Role.AUDITOR)).json()
    assert data["transactions_total"] >= 2
    assert data["alerts_by_status"].get("new", 0) >= 1
    assert data["open_alerts_by_severity"].get("high", 0) >= 1
    assert len(data["daily"]) == 30
    assert data["daily"][-1]["transactions"] >= 1 and data["daily"][-1]["alerts"] >= 1
    assert any(r["rule"] == "IMPOSSIBLE_TRAVEL" for r in data["top_rules"])


def test_score_distribution_counts_every_scored_transaction_once(
    client: TestClient, auth_headers: AuthHeaders, people: dict[str, Any], db: Session
) -> None:
    ingest(client, people["h"]["analyst"], travel_pair("SD", "C-DIST-1", T0), db)
    latest = db.execute(
        text(
            "select distinct on (transaction_id) risk_score from risk_assessments"
            " order by transaction_id, assessed_at desc"
        )
    ).scalars()
    expected = [0] * 10
    for score in latest:
        expected[min(score // 10, 9)] += 1
    data = client.get("/api/v1/monitoring/overview", headers=auth_headers(Role.AUDITOR)).json()
    counts = [band["count"] for band in data["score_distribution"]]
    assert counts == expected
    assert sum(counts) >= 2 and sum(counts[1:]) >= 1  # the travel pair scores above band 0


def test_monitoring_overview_without_a_model(client: TestClient, auth_headers: AuthHeaders) -> None:
    data = client.get("/api/v1/monitoring/overview", headers=auth_headers(Role.AUDITOR)).json()
    assert data["active_model"] is None and data["latest_drift"] is None
    assert len(data["score_distribution"]) == 10
    assert "label" in data["outcomes"]["label_coverage_note"].lower()
    run = client.post("/api/v1/monitoring/drift-runs", json={}, headers=auth_headers(Role.ANALYST))
    assert run.status_code == 422 and run.json()["error"]["code"] == "no_active_model"


def test_drift_run_with_active_model(
    client: TestClient,
    auth_headers: AuthHeaders,
    people: dict[str, Any],
    db: Session,
    settings,  # type: ignore[no-untyped-def]  # noqa: F811
) -> None:
    rf = register(db, settings)
    # give the fixture model a drift reference like sentinel-ml writes
    manifest_path = settings.models_dir / "random_forest" / rf.version / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    bins = {"edges": [0.0], "proportions": [0.5, 0.5]}
    rf.manifest = {
        **rf.manifest,
        "drift_reference": {"features": {f: bins for f in MODEL_FEATURES}, "score": bins},
    }
    db.flush()
    assert manifest["version"] == rf.version
    assert activate(client, auth_headers(Role.ADMIN), rf.id).status_code == 200

    analyst = people["h"]["analyst"]
    client.post(
        "/api/v1/transactions",
        json={"source_system": "drift_test", "records": travel_pair("DR", "C-DRIFT", T0)},
        headers=analyst,
    )
    run_worker_with(db, settings)
    run = client.post("/api/v1/monitoring/drift-runs", json={"window_days": 30}, headers=analyst)
    assert run.status_code == 202
    run_worker_with(db, settings)
    snapshots = client.get("/api/v1/monitoring/drift", headers=analyst).json()
    assert len(snapshots) == 1
    snap = snapshots[0]
    assert snap["prediction_count"] == 2 and snap["alert_count"] == 1
    assert set(snap["feature_psi"]) == set(MODEL_FEATURES)
    assert all(
        v["status"] in {"stable", "moderate", "significant"} for v in snap["feature_psi"].values()
    )
    assert snap["score_psi"] is not None
    overview = client.get("/api/v1/monitoring/overview", headers=analyst).json()
    assert overview["active_model"]["version"] == rf.version
    assert overview["latest_drift"]["id"] == snap["id"]


def test_auditors_cannot_start_drift_runs(client: TestClient, auth_headers: AuthHeaders) -> None:
    resp = client.post("/api/v1/monitoring/drift-runs", json={}, headers=auth_headers(Role.AUDITOR))
    assert resp.status_code == 403
