"""Rate limits on authentication and ingestion endpoints (login is covered in test_auth_flow)."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from sentinel.core.permissions import Role
from sentinel.core.rate_limit import limiter
from tests.conftest import AuthHeaders

pytestmark = pytest.mark.integration


def _statuses(n: int, call: Callable[[], Response]) -> list[int]:
    limiter.enabled = True
    return [call().status_code for _ in range(n)]


def _assert_limited_after(statuses: list[int], allowed: int) -> None:
    assert 429 not in statuses[:allowed], statuses
    assert statuses[allowed] == 429, statuses


def test_refresh_is_limited_per_client(client: TestClient) -> None:
    statuses = _statuses(11, lambda: client.post("/api/v1/auth/refresh"))
    _assert_limited_after(statuses, 10)


def test_rest_ingestion_is_limited(client: TestClient, auth_headers: AuthHeaders) -> None:
    headers = auth_headers(Role.ANALYST)
    body = {"source_system": "rate_test", "records": [{"external_id": "only-an-id"}]}
    statuses = _statuses(
        31, lambda: client.post("/api/v1/transactions", json=body, headers=headers)
    )
    _assert_limited_after(statuses, 30)


def test_csv_upload_is_limited(client: TestClient, auth_headers: AuthHeaders) -> None:
    headers = {**auth_headers(Role.ANALYST), "Content-Type": "text/csv"}
    statuses = _statuses(
        31, lambda: client.post("/api/v1/imports", content=b"external_id\nx\n", headers=headers)
    )
    _assert_limited_after(statuses, 30)


def test_limited_response_uses_the_error_envelope(client: TestClient) -> None:
    limiter.enabled = True
    for _ in range(10):
        client.post("/api/v1/auth/refresh")
    resp = client.post("/api/v1/auth/refresh")
    assert resp.status_code == 429
    assert resp.json()["error"]["code"] == "rate_limited"
