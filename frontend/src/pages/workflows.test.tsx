import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Me } from "../api/client";
import type { AlertDetail, CaseDetail } from "../api/types";
import { App } from "../App";
import { renderWithProviders } from "../test/render";
import { fakeApi, person } from "../test/server";

afterEach(() => vi.unstubAllGlobals());
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

const analysts = () => [
  { id: "analyst-id", full_name: "Test analyst" },
  { id: "reviewer-id", full_name: "Second reviewer" },
];

function alertDetail(overrides: Partial<AlertDetail> = {}): AlertDetail {
  return {
    id: "a1",
    reference: "ALR-000001",
    customer_ref: "C-00001",
    severity: "high",
    priority_score: 88,
    status: "new",
    assignee_id: null,
    assignee_name: null,
    transaction_count: 1,
    resolution_reason: null,
    opened_at: "2026-03-01T10:00:00Z",
    last_activity_at: "2026-03-01T10:00:00Z",
    closed_at: null,
    version: 3,
    case_id: null,
    transactions: [],
    events: [],
    ...overrides,
  };
}

function alertRoutes(detail: AlertDetail, onClaim?: (body: unknown) => AlertDetail) {
  return {
    "GET /alerts": () => ({ items: [detail], next_cursor: null }),
    "GET /alerts/a1": () => detail,
    "GET /users/analysts": analysts,
    "POST /alerts/a1/claim": (init: RequestInit | undefined) => onClaim?.(JSON.parse(String(init?.body))),
  };
}

describe("alert review", () => {
  it("claims an alert with its current version and moves it to the next step", async () => {
    let sent: unknown;
    fakeApi(
      person("analyst"),
      alertRoutes(alertDetail(), (body) => {
        sent = body;
        return alertDetail({ status: "assigned", assignee_id: "analyst-id", assignee_name: "Test analyst", version: 4 });
      }),
    );
    renderWithProviders(<App />, "/alerts/a1");
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    expect(await screen.findByRole("button", { name: "Start review" })).toBeInTheDocument();
    expect(sent).toEqual({ version: 3 });
  });

  it("does not offer review actions to admins, who configure but do not adjudicate", async () => {
    fakeApi(person("admin"), alertRoutes(alertDetail()));
    renderWithProviders(<App />, "/alerts/a1");
    expect(await screen.findByRole("heading", { name: "ALR-000001" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Assign" })).toBeInTheDocument();
  });

  it("requires a resolution and findings before closing", async () => {
    const mine = alertDetail({ status: "in_review", assignee_id: "analyst-id", assignee_name: "Test analyst" });
    fakeApi(person("analyst"), alertRoutes(mine));
    renderWithProviders(<App />, "/alerts/a1");
    await userEvent.click(await screen.findByRole("button", { name: "Close alert" }));
    const form = screen.getByRole("form", { name: "Close alert" });
    expect(within(form).getByLabelText("Resolution")).toBeRequired();
    expect(within(form).getByLabelText(/What you found/)).toHaveAttribute("minLength", "10");
    // Alerts are closed with review resolutions; confirmed outcomes belong to cases only.
    const options = within(form).getAllByRole("option").map((o) => o.textContent);
    expect(options.join(" ")).not.toMatch(/confirmed/i);
  });
});

function caseDetail(overrides: Partial<CaseDetail> = {}): CaseDetail {
  return {
    id: "c1",
    reference: "CASE-000001",
    title: "Review of activity for C-00001",
    customer_ref: "C-00001",
    status: "in_progress",
    priority: "high",
    assignee_id: "analyst-id",
    assignee_name: "Test analyst",
    escalated_to_id: null,
    review_required: false,
    outcome: null,
    opened_at: "2026-03-01T10:00:00Z",
    closed_at: null,
    version: 2,
    opened_by_id: "analyst-id",
    outcome_summary: null,
    closed_by_id: null,
    alerts: [],
    transactions: [],
    notes: [],
    evidence: [],
    events: [],
    ...overrides,
  };
}

function renderCase(user: Me, detail: CaseDetail) {
  fakeApi(user, { "GET /cases/c1": () => detail, "GET /users/analysts": analysts });
  renderWithProviders(<App />, "/cases/c1");
}

describe("four-eyes review in the case workspace", () => {
  it("lets the assignee record an outcome before any escalation", async () => {
    renderCase(person("analyst"), caseDetail());
    expect(await screen.findByRole("button", { name: "Record outcome" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send for second review" })).toBeInTheDocument();
  });

  it("stops the assignee closing a case that was sent for second review", async () => {
    renderCase(person("analyst"), caseDetail({ review_required: true, escalated_to_id: "reviewer-id" }));
    expect(await screen.findByText(/a different analyst must record the outcome/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record outcome" })).not.toBeInTheDocument();
  });

  it("gives the named reviewer the outcome and return actions", async () => {
    const reviewer = { ...person("analyst"), id: "reviewer-id" };
    renderCase(reviewer, caseDetail({ status: "pending_review", review_required: true, escalated_to_id: "reviewer-id" }));
    expect(await screen.findByRole("button", { name: "Record outcome" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return to assignee" })).toBeInTheDocument();
  });

  it("does not offer the assignee as their own second reviewer", async () => {
    renderCase(person("analyst"), caseDetail());
    await userEvent.click(await screen.findByRole("button", { name: "Send for second review" }));
    const select = screen.getByLabelText("Second reviewer");
    const names = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(names).toContain("Second reviewer");
    expect(names).not.toContain("Test analyst");
  });

  it("is read-only for auditors", async () => {
    renderCase(person("auditor"), caseDetail());
    expect(await screen.findByRole("heading", { name: "Review of activity for C-00001" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record outcome" })).not.toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Add case note" })).not.toBeInTheDocument();
  });
});
