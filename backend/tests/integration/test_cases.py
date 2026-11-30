"""Investigations: lifecycle, four-eyes review, append-only records, traceability."""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from sentinel.modules.alerts.models import ResolutionReason
from sentinel.modules.audit.models import AuditLog
from sentinel.modules.cases.models import CaseOutcome
from tests.integration.test_alerts import T0, act, alerts, ingest, travel_pair

pytestmark = pytest.mark.integration


def reviewing_alert(
    client: TestClient, h: dict[str, str], customer: str, db: Session
) -> dict[str, Any]:
    ingest(client, h, travel_pair(f"X-{customer}", customer, T0), db)
    (alert,) = alerts(client, h, customer_ref=customer)
    claimed = act(client, h, alert, "claim").json()
    return dict(act(client, h, claimed, "start").json())


def open_case(client: TestClient, h: dict[str, str], *alerts_: dict[str, Any], **kw: Any) -> Any:
    body = {
        "title": "Card used in two countries within an hour",
        "alerts": [{"id": a["id"], "version": a["version"]} for a in alerts_],
        **kw,
    }
    return client.post("/api/v1/cases", json=body, headers=h)


def case_act(
    client: TestClient, h: dict[str, str], case: dict[str, Any], action: str, **body: Any
) -> Any:
    return client.post(
        f"/api/v1/cases/{case['id']}/{action}", json={"version": case["version"], **body}, headers=h
    )


CLOSE = {
    "outcome": "no_suspicious_activity",
    "outcome_summary": "Customer was travelling; card used by the owner.",
}


@pytest.fixture
def case(client: TestClient, people: dict[str, Any], db: Session) -> dict[str, Any]:
    alert = reviewing_alert(client, people["h"]["analyst"], "C-CASE-1", db)
    resp = open_case(client, people["h"]["analyst"], alert)
    assert resp.status_code == 201, resp.text
    return dict(resp.json())


# ---------------------------------------------------------------------- open


def test_opening_a_case_escalates_alerts_and_links_transactions(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
    db: Session,
) -> None:
    assert case["reference"].startswith("CASE-") and case["status"] == "open"
    assert case["assignee_id"] == str(people["analyst"].id) and case["priority"] == "high"
    (alert,) = case["alerts"]
    assert alert["status"] == "escalated"
    assert [t["external_id"] for t in case["transactions"]] == ["X-C-CASE-1-L"]
    assert [e["event_type"] for e in case["events"]] == ["opened"]
    detail = client.get(f"/api/v1/alerts/{alert['id']}", headers=people["h"]["analyst"]).json()
    assert detail["case_id"] == case["id"]
    assert detail["resolution_reason"] == ResolutionReason.ESCALATED_TO_CASE
    assert detail["events"][-1]["event_type"] == "escalated"
    actions = set(
        db.scalars(
            select(AuditLog.action).where(AuditLog.action.in_(["case.opened", "alert.escalated"]))
        )
    )
    assert actions == {"case.opened", "alert.escalated"}


def test_only_reviewing_assignee_can_open(
    client: TestClient,
    people: dict[str, Any],
    db: Session,
) -> None:
    h = people["h"]["analyst"]
    ingest(client, h, travel_pair("N1", "C-CASE-2", T0), db)
    (new_alert,) = alerts(client, h, customer_ref="C-CASE-2")
    resp = open_case(client, h, new_alert)  # not yet in review
    assert resp.status_code == 409 and resp.json()["error"]["code"] == "invalid_transition"
    reviewing = reviewing_alert(client, people["h"]["other"], "C-CASE-3", db)
    assert open_case(client, h, reviewing).status_code == 403  # someone else's alert
    stale = {**reviewing, "version": 1}
    assert open_case(client, people["h"]["other"], stale).status_code == 409
    assert open_case(client, people["h"]["admin"], reviewing).status_code == 403  # no cases:work


def test_one_customer_per_case_and_no_duplicates(
    client: TestClient,
    people: dict[str, Any],
    db: Session,
) -> None:
    h = people["h"]["analyst"]
    a = reviewing_alert(client, h, "C-CASE-4", db)
    b = reviewing_alert(client, h, "C-CASE-5", db)
    mixed = open_case(client, h, a, b)
    assert mixed.status_code == 422 and mixed.json()["error"]["code"] == "mixed_customers"
    dup = open_case(client, h, a, a)
    assert dup.status_code == 422


# ----------------------------------------------------------------- lifecycle


def test_close_without_review(
    client: TestClient, people: dict[str, Any], case: dict[str, Any]
) -> None:
    h = people["h"]["analyst"]
    started = case_act(client, h, case, "start").json()
    assert started["status"] == "in_progress"
    closed = case_act(client, h, started, "close", **CLOSE)
    assert closed.status_code == 200, closed.text
    c = closed.json()
    assert c["status"] == "closed" and c["outcome"] == "no_suspicious_activity"
    assert c["closed_by_id"] == str(people["analyst"].id)
    assert [e["event_type"] for e in c["events"]] == ["opened", "started", "closed"]


def test_four_eyes_review(client: TestClient, people: dict[str, Any], case: dict[str, Any]) -> None:
    h, reviewer = people["h"]["analyst"], people["h"]["other"]
    started = case_act(client, h, case, "start").json()
    esc = case_act(
        client,
        h,
        started,
        "escalate",
        reviewer_id=str(people["other"].id),
        note="Large amounts; please check.",
    )
    assert esc.status_code == 200 and esc.json()["status"] == "pending_review"
    pending = esc.json()
    own = case_act(client, h, pending, "close", **CLOSE)
    assert own.status_code == 403 and own.json()["error"]["code"] == "not_reviewer"
    done = case_act(
        client, reviewer, pending, "close",
        outcome="suspicious_activity_confirmed",
        outcome_summary="Device and location pattern consistent with account takeover.",
    )  # fmt: skip
    assert done.status_code == 200
    d = done.json()
    assert d["outcome"] == CaseOutcome.SUSPICIOUS_ACTIVITY_CONFIRMED
    assert d["closed_by_id"] == str(people["other"].id) != d["assignee_id"]


def test_returned_case_still_needs_the_reviewer(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    h, reviewer = people["h"]["analyst"], people["h"]["other"]
    started = case_act(client, h, case, "start").json()
    pending = case_act(
        client,
        h,
        started,
        "escalate",
        reviewer_id=str(people["other"].id),
        note="Please review the evidence.",
    ).json()
    back = case_act(
        client, reviewer, pending, "return", note="Add the merchant confirmation first."
    )
    assert back.status_code == 200 and back.json()["status"] == "in_progress"
    blocked = case_act(client, h, back.json(), "close", **CLOSE)
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "review_required"
    again = case_act(
        client,
        h,
        back.json(),
        "escalate",
        reviewer_id=str(people["other"].id),
        note="Merchant confirmation added.",
    ).json()
    assert case_act(client, reviewer, again, "close", **CLOSE).status_code == 200


def test_database_enforces_four_eyes(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
    db: Session,
) -> None:
    db.execute(text("UPDATE cases SET review_required = true WHERE id = :id"), {"id": case["id"]})
    with pytest.raises(IntegrityError, match="four_eyes"), db.begin_nested():
        db.execute(
            text(
                "UPDATE cases SET status = 'closed', outcome = 'inconclusive', "
                "outcome_summary = 'x', closed_at = now(), closed_by_id = assignee_id "
                "WHERE id = :id"
            ),
            {"id": case["id"]},
        )


@pytest.mark.parametrize(
    ("reviewer", "code"), [("analyst", "four_eyes"), ("auditor", "invalid_reviewer")]
)
def test_invalid_reviewers(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
    reviewer: str,
    code: str,
) -> None:
    started = case_act(client, people["h"]["analyst"], case, "start").json()
    resp = case_act(
        client,
        people["h"]["analyst"],
        started,
        "escalate",
        reviewer_id=str(people[reviewer].id),
        note="Needs a second opinion.",
    )
    assert resp.status_code == 422 and resp.json()["error"]["code"] == code


def test_illegal_transitions_and_stale_versions(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    h = people["h"]["analyst"]
    early = case_act(client, h, case, "close", **CLOSE)
    assert early.status_code == 409 and early.json()["error"]["details"]["status"] == "open"
    started = case_act(client, h, case, "start")
    assert case_act(client, h, case, "start").status_code == 409  # stale version 1
    assert (
        case_act(client, h, started.json(), "start").json()["error"]["code"] == "invalid_transition"
    )
    assert (
        case_act(
            client,
            people["h"]["other"],
            started.json(),
            "escalate",
            reviewer_id=str(people["lead"].id),
            note="Not my case to escalate.",
        ).status_code
        == 403
    )


def test_reassignment(client: TestClient, people: dict[str, Any], case: dict[str, Any]) -> None:
    outsider = case_act(
        client, people["h"]["other"], case, "assign", assignee_id=str(people["other"].id)
    )
    assert outsider.status_code == 403
    handed = case_act(
        client, people["h"]["analyst"], case, "assign", assignee_id=str(people["other"].id)
    )
    assert handed.status_code == 200 and handed.json()["assignee_id"] == str(people["other"].id)
    lead = case_act(
        client, people["h"]["lead"], handed.json(), "assign", assignee_id=str(people["analyst"].id)
    )
    assert lead.status_code == 200 and lead.json()["assignee_id"] == str(people["analyst"].id)


# --------------------------------------------------------- records (append-only)


def test_link_transactions(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
    db: Session,
) -> None:
    h = people["h"]["analyst"]
    ingest(client, h, travel_pair("REL", "C-CASE-REL", T0 + timedelta(days=1)), db)
    other_txn = db.execute(
        text("SELECT id FROM transactions WHERE external_id = 'REL-H'")
    ).scalar_one()
    body = {"transaction_id": str(other_txn), "reason": "Received funds from the same device"}
    linked = client.post(f"/api/v1/cases/{case['id']}/transactions", json=body, headers=h)
    assert linked.status_code == 201 and len(linked.json()["transactions"]) == 2
    again = client.post(f"/api/v1/cases/{case['id']}/transactions", json=body, headers=h)
    assert again.status_code == 409 and again.json()["error"]["code"] == "already_linked"
    outsider = client.post(
        f"/api/v1/cases/{case['id']}/transactions", json=body, headers=people["h"]["other"]
    )
    assert outsider.status_code == 403


def test_notes_are_append_only(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
    db: Session,
) -> None:
    h = people["h"]["analyst"]
    first = client.post(
        f"/api/v1/cases/{case['id']}/notes", json={"body": "Spoke to the merchnat"}, headers=h
    ).json()
    fix = client.post(
        f"/api/v1/cases/{case['id']}/notes",
        json={"body": "Spoke to the merchant", "supersedes_note_id": first["id"]},
        headers=h,
    )
    assert fix.status_code == 201 and fix.json()["supersedes_note_id"] == first["id"]
    for stmt in (
        "UPDATE case_notes SET body = 'x'",
        "DELETE FROM case_events",
        "DELETE FROM case_transactions",
    ):
        with pytest.raises(DBAPIError, match="append-only"), db.begin_nested():
            db.execute(text(stmt))


def test_evidence_references(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    h, url = people["h"]["analyst"], f"/api/v1/cases/{case['id']}/evidence"
    ok = client.post(
        url,
        json={
            "kind": "document_ref",
            "reference": "DMS-2026-0042",
            "description": "Merchant letter",
        },
        headers=h,
    )
    assert ok.status_code == 201
    dup = client.post(
        url,
        json={"kind": "document_ref", "reference": "DMS-2026-0042", "description": "again"},
        headers=h,
    )
    assert dup.status_code == 409
    card = client.post(
        url,
        json={"kind": "external_ref", "reference": "card 4111 1111 1111 1111", "description": "x"},
        headers=h,
    )
    assert card.status_code == 422 and card.json()["error"]["code"] == "sensitive_data_detected"
    bad_txn = client.post(
        url, json={"kind": "transaction", "reference": "not-an-id", "description": "x"}, headers=h
    )
    assert bad_txn.status_code == 422
    txn = case["transactions"][0]["transaction_id"]
    assert (
        client.post(
            url,
            json={"kind": "transaction", "reference": txn, "description": "The flagged purchase"},
            headers=h,
        ).status_code
        == 201
    )


def test_closed_cases_accept_notes_but_not_new_evidence(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    h = people["h"]["analyst"]
    closed = case_act(client, h, case_act(client, h, case, "start").json(), "close", **CLOSE).json()
    assert (
        client.post(
            f"/api/v1/cases/{closed['id']}/notes", json={"body": "Follow-up call logged"}, headers=h
        ).status_code
        == 201
    )
    late = client.post(
        f"/api/v1/cases/{closed['id']}/evidence",
        json={"kind": "document_ref", "reference": "D-1", "description": "late"},
        headers=h,
    )
    assert late.status_code == 409


# -------------------------------------------------------------- traceability


def test_transaction_alert_case_traceability(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    auditor = people["h"]["auditor"]
    txn_id = case["transactions"][0]["transaction_id"]
    links = client.get(f"/api/v1/transactions/{txn_id}/links", headers=auditor).json()
    assert [a["reference"] for a in links["alerts"]] == [case["alerts"][0]["reference"]]
    assert [c["reference"] for c in links["cases"]] == [case["reference"]]
    assert links["alerts"][0]["case_id"] == case["id"] and links["latest_risk"]["force_alert"]
    detail = client.get(f"/api/v1/cases/{case['id']}", headers=auditor).json()
    assert detail["alerts"][0]["id"] == links["alerts"][0]["id"]
    timeline = client.get(f"/api/v1/cases/{case['id']}/timeline", headers=auditor).json()
    assert timeline[0]["event_type"] == "opened"


def test_customer_activity_view(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    view = client.get("/api/v1/customers/C-CASE-1", headers=people["h"]["auditor"]).json()
    assert view["transaction_count"] == 2 and len(view["recent_transactions"]) == 2
    assert all(t["latest_risk"] is not None for t in view["recent_transactions"])
    assert [a["status"] for a in view["alerts"]] == ["escalated"]
    assert [c["reference"] for c in view["cases"]] == [case["reference"]]
    assert set(view["completed_totals"]) == {"ZAR"}
    assert client.get("/api/v1/customers/NOBODY", headers=people["h"]["auditor"]).status_code == 404


def test_auditors_read_but_cannot_write(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    auditor = people["h"]["auditor"]
    assert client.get("/api/v1/cases", headers=auditor).json()["total"] >= 1
    note = client.post(
        f"/api/v1/cases/{case['id']}/notes", json={"body": "audit note"}, headers=auditor
    )
    assert note.status_code == 403


def test_case_queue_filters(
    client: TestClient,
    people: dict[str, Any],
    case: dict[str, Any],
) -> None:
    h = people["h"]["analyst"]
    mine = client.get(
        "/api/v1/cases", params={"assignee": "me", "status": "open"}, headers=h
    ).json()
    assert [c["id"] for c in mine["items"]] == [case["id"]]
    assert client.get("/api/v1/cases", params={"reviewer": "me"}, headers=h).json()["total"] == 0
    assert client.get(f"/api/v1/cases/{uuid.uuid4()}", headers=h).status_code == 404


def test_confirmed_language_lives_only_in_case_outcomes() -> None:
    assert not any("confirm" in r.value for r in ResolutionReason)
    assert "suspicious_activity_confirmed" in {o.value for o in CaseOutcome}
