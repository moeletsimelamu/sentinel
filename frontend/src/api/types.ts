/** Response shapes from the Sentinel API (mirrors the backend Pydantic schemas). */

export type Transaction = {
  id: string;
  external_id: string;
  source_system: string;
  customer_ref: string;
  amount: string;
  currency: string;
  occurred_at: string;
  txn_type: string;
  channel: string;
  merchant_category: string;
  status: string;
  city: string | null;
  country: string | null;
  has_device_id: boolean;
  batch_id: string;
  ingested_at: string;
};

export type CursorPage<T> = { items: T[]; next_cursor: string | null };
export type OffsetPage<T> = { items: T[]; total: number; limit: number; offset: number };

export type RuleHit = {
  rule_code: string;
  weight_applied: number;
  severity: string;
  force_alert: boolean;
  observed: Record<string, unknown>;
  threshold: Record<string, unknown>;
  explanation: string;
};

export type Assessment = {
  id: string;
  transaction_id: string;
  mode: string;
  risk_score: number;
  risk_category: string;
  rule_score: number;
  model_score: number | null;
  model_version_id: string | null;
  force_alert: boolean;
  reasons: string[];
  contributions: { space: string; items: { feature: string; value: number; contribution: number }[] } | null;
  hits: RuleHit[];
  assessed_at: string;
};

export type AlertBrief = {
  id: string;
  reference: string;
  status: string;
  severity: string;
  priority_score: number;
  opened_at: string;
  case_id: string | null;
};

export type CaseBrief = {
  id: string;
  reference: string;
  title: string;
  status: string;
  priority: string;
  outcome: string | null;
  opened_at: string;
};

export type TransactionLinks = {
  transaction: Transaction;
  latest_risk: { risk_score: number; risk_category: string; force_alert: boolean; assessed_at: string } | null;
  alerts: AlertBrief[];
  cases: CaseBrief[];
};

export type WorkEvent = {
  id: number;
  event_type: string;
  actor_id: string | null;
  from_status: string | null;
  to_status: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

export type AlertSummary = {
  id: string;
  reference: string;
  customer_ref: string;
  severity: string;
  priority_score: number;
  status: string;
  assignee_id: string | null;
  assignee_name: string | null;
  transaction_count: number;
  resolution_reason: string | null;
  opened_at: string;
  last_activity_at: string;
  closed_at: string | null;
  version: number;
};

export type AlertDetail = AlertSummary & {
  case_id: string | null;
  transactions: { transaction: Transaction; assessment: Assessment }[];
  events: WorkEvent[];
};

export type CaseSummary = {
  id: string;
  reference: string;
  title: string;
  customer_ref: string;
  status: string;
  priority: string;
  assignee_id: string;
  assignee_name: string | null;
  escalated_to_id: string | null;
  review_required: boolean;
  outcome: string | null;
  opened_at: string;
  closed_at: string | null;
  version: number;
};

export type CaseDetail = CaseSummary & {
  opened_by_id: string;
  outcome_summary: string | null;
  closed_by_id: string | null;
  alerts: { id: string; reference: string; severity: string; priority_score: number; status: string }[];
  transactions: {
    transaction_id: string;
    external_id: string;
    occurred_at: string;
    amount: string;
    currency: string;
    merchant_category: string;
    status: string;
    reason: string;
    added_at: string;
  }[];
  notes: { id: number; author_id: string; body: string; supersedes_note_id: number | null; created_at: string }[];
  evidence: { id: number; kind: string; reference: string; description: string; added_by_id: string; created_at: string }[];
  events: WorkEvent[];
};

export type Analyst = { id: string; full_name: string };

export const TXN_STATUSES = ["completed", "declined", "failed"];
export const CHANNELS = ["card_present", "online", "mobile_app", "atm", "bank_transfer"];
export const ALERT_RESOLUTIONS = [
  "false_positive_explained",
  "legitimate_customer_behaviour",
  "duplicate_alert",
  "insufficient_information",
];
export const CASE_OUTCOMES = [
  "no_suspicious_activity",
  "suspicious_activity_confirmed",
  "inconclusive",
  "referred_externally_simulated",
];
export const EVIDENCE_KINDS = ["transaction", "document_ref", "external_ref", "screenshot_ref"];
