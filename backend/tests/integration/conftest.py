"""Fixtures shared by the alert and case workflow tests."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from sentinel.core.permissions import Permission, Role
from tests.conftest import MakeUser, bearer, login


@pytest.fixture
def people(make_user: MakeUser, client: TestClient) -> dict[str, Any]:
    """Two analysts, a lead analyst, an admin and an auditor, with auth headers in ``h``."""
    users = {
        "analyst": make_user(Role.ANALYST),
        "other": make_user(Role.ANALYST),
        "lead": make_user(Role.ANALYST, grants=(Permission.ALERTS_ASSIGN_OTHERS,)),
        "admin": make_user(Role.ADMIN),
        "auditor": make_user(Role.AUDITOR),
    }
    out: dict[str, Any] = dict(users)
    out["h"] = {k: bearer(login(client, u.email)) for k, u in users.items()}
    return out
