"""Request-size limit for non-CSV bodies."""

from __future__ import annotations

from collections.abc import Iterator

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from sentinel.core.middleware import BodySizeLimitMiddleware

LIMIT = 1024


def _client() -> TestClient:
    app = FastAPI()

    @app.post("/echo")
    async def echo(request: Request) -> dict[str, int]:
        return {"size": len(await request.body())}

    @app.post("/api/v1/imports")
    async def upload(request: Request) -> dict[str, int]:
        return {"size": len(await request.body())}

    app.add_middleware(
        BodySizeLimitMiddleware, max_bytes=LIMIT, exempt_paths=frozenset({"/api/v1/imports"})
    )
    return TestClient(app)


def test_small_body_passes() -> None:
    resp = _client().post("/echo", content=b"x" * LIMIT)
    assert resp.status_code == 200 and resp.json() == {"size": LIMIT}


def test_declared_length_over_limit_is_rejected_before_reading() -> None:
    resp = _client().post("/echo", content=b"x" * (LIMIT + 1))
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "payload_too_large"


def test_streamed_body_without_length_is_counted() -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(4):
            yield b"x" * 400

    resp = _client().post("/echo", content=chunks())
    assert resp.status_code == 413


def test_csv_upload_path_is_exempt() -> None:
    resp = _client().post("/api/v1/imports", content=b"x" * (LIMIT * 3))
    assert resp.status_code == 200
