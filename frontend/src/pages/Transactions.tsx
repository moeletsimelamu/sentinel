import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api } from "../api/client";
import { CHANNELS, TXN_STATUSES, type Assessment, type CursorPage, type Transaction, type TransactionLinks } from "../api/types";
import {
  ContributionBars,
  Empty,
  ErrorNotice,
  humanize,
  Loading,
  money,
  PageHead,
  Panel,
  Ref,
  SeverityBadge,
  Status,
  when,
} from "../components/ui";

type Filters = { customer_ref: string; status: string; channel: string; min_amount: string; occurred_from: string; occurred_to: string };
const NO_FILTERS: Filters = { customer_ref: "", status: "", channel: "", min_amount: "", occurred_from: "", occurred_to: "" };

function query(filters: Filters, cursor: string | null): string {
  const p = new URLSearchParams({ limit: "50" });
  if (filters.customer_ref) p.set("customer_ref", filters.customer_ref.trim());
  if (filters.status) p.set("status", filters.status);
  if (filters.channel) p.set("channel", filters.channel);
  if (filters.min_amount) p.set("min_amount", filters.min_amount);
  if (filters.occurred_from) p.set("occurred_from", `${filters.occurred_from}T00:00:00Z`);
  if (filters.occurred_to) p.set("occurred_to", `${filters.occurred_to}T23:59:59Z`);
  if (cursor) p.set("cursor", cursor);
  return p.toString();
}

/** Cursor pagination with a back stack, so "Previous" works without offset queries. */
export function useCursorPages() {
  const [stack, setStack] = useState<(string | null)[]>([null]);
  const cursor = stack[stack.length - 1] ?? null;
  return {
    cursor,
    page: stack.length,
    next: (c: string) => setStack((s) => [...s, c]),
    prev: () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)),
    reset: () => setStack([null]),
  };
}

export function Pager({ page, hasNext, onPrev, onNext }: { page: number; hasNext: boolean; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="row spread pager">
      <span className="muted">Page {page}</span>
      <div className="row">
        <button className="btn" type="button" onClick={onPrev} disabled={page <= 1}>Previous</button>
        <button className="btn" type="button" onClick={onNext} disabled={!hasNext}>Next</button>
      </div>
    </div>
  );
}

export function Transactions() {
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const pages = useCursorPages();
  const navigate = useNavigate();
  const { data, error, isLoading } = useQuery({
    queryKey: ["transactions", filters, pages.cursor],
    queryFn: () => api<CursorPage<Transaction>>(`/transactions?${query(filters, pages.cursor)}`),
  });

  function apply(e: FormEvent) {
    e.preventDefault();
    setFilters(draft);
    pages.reset();
  }
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });

  return (
    <div className="stack">
      <PageHead title="Transactions" intro="Ingested transactions, newest first. Amounts are synthetic." />
      <form className="filters" onSubmit={apply} aria-label="Filter transactions">
        <label className="field">Customer reference<input value={draft.customer_ref} onChange={set("customer_ref")} /></label>
        <label className="field">
          Status
          <select value={draft.status} onChange={set("status")}>
            <option value="">Any</option>
            {TXN_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
          </select>
        </label>
        <label className="field">
          Channel
          <select value={draft.channel} onChange={set("channel")}>
            <option value="">Any</option>
            {CHANNELS.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
          </select>
        </label>
        <label className="field">Minimum amount<input type="number" min="0" step="0.01" value={draft.min_amount} onChange={set("min_amount")} /></label>
        <label className="field">From<input type="date" value={draft.occurred_from} onChange={set("occurred_from")} /></label>
        <label className="field">To<input type="date" value={draft.occurred_to} onChange={set("occurred_to")} /></label>
        <button className="btn primary" type="submit">Apply filters</button>
        <button className="btn" type="button" onClick={() => { setDraft(NO_FILTERS); setFilters(NO_FILTERS); pages.reset(); }}>Clear</button>
      </form>
      <ErrorNotice error={error} />
      <Panel flush>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty>No transactions match these filters.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Occurred</th><th>Transaction</th><th>Customer</th><th>Type</th><th>Channel</th>
                <th>Merchant category</th><th>Status</th><th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.id} className="clickable" onClick={() => navigate(`/transactions/${t.id}`)}>
                  <td>{when(t.occurred_at)}</td>
                  <td><Link to={`/transactions/${t.id}`} onClick={(e) => e.stopPropagation()}><Ref>{t.external_id}</Ref></Link></td>
                  <td><Ref>{t.customer_ref}</Ref></td>
                  <td>{humanize(t.txn_type)}</td>
                  <td>{humanize(t.channel)}</td>
                  <td>{humanize(t.merchant_category)}</td>
                  <td><Status value={t.status} /></td>
                  <td className="num">{money(t.amount, t.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {data && (
        <Pager page={pages.page} hasNext={!!data.next_cursor} onPrev={pages.prev} onNext={() => data.next_cursor && pages.next(data.next_cursor)} />
      )}
    </div>
  );
}

export function TransactionDetail() {
  const { transactionId = "" } = useParams();
  const links = useQuery({
    queryKey: ["transaction-links", transactionId],
    queryFn: () => api<TransactionLinks>(`/transactions/${transactionId}/links`),
  });
  const assessments = useQuery({
    queryKey: ["assessments", transactionId],
    queryFn: () => api<Assessment[]>(`/transactions/${transactionId}/assessments`),
  });

  if (links.isLoading) return <Loading />;
  if (links.error || !links.data) return <ErrorNotice error={links.error} />;
  const { transaction: t, alerts, cases } = links.data;
  const latest = assessments.data?.[0];

  return (
    <div className="stack">
      <PageHead title={`Transaction ${t.external_id}`} intro={`${humanize(t.txn_type)} by customer ${t.customer_ref}, ${when(t.occurred_at)}.`}>
        <Link className="btn" to="/transactions">Back to transactions</Link>
      </PageHead>
      <div className="grid-2">
        <Panel title="Details">
          <dl className="facts">
            <dt>Amount</dt><dd className="num-left">{money(t.amount, t.currency)}</dd>
            <dt>Status</dt><dd><Status value={t.status} /></dd>
            <dt>Channel</dt><dd>{humanize(t.channel)}</dd>
            <dt>Merchant category</dt><dd>{humanize(t.merchant_category)}</dd>
            <dt>Location</dt><dd>{[t.city, t.country].filter(Boolean).join(", ") || "—"}</dd>
            <dt>Device recorded</dt><dd>{t.has_device_id ? "Yes (stored as a hash)" : "No"}</dd>
            <dt>Source system</dt><dd><Ref>{t.source_system}</Ref></dd>
            <dt>Internal ID</dt><dd><Ref>{t.id}</Ref></dd>
            <dt>Import batch</dt><dd><Ref>{t.batch_id.slice(0, 8)}</Ref></dd>
            <dt>Ingested</dt><dd>{when(t.ingested_at)}</dd>
          </dl>
        </Panel>
        <Panel title="Where this transaction appears">
          {alerts.length === 0 && cases.length === 0 ? (
            <p className="muted">No alert or investigation covers this transaction.</p>
          ) : (
            <ul className="plain">
              {alerts.map((a) => (
                <li key={a.id}>
                  Alert <Link to={`/alerts/${a.id}`}><Ref>{a.reference}</Ref></Link> <SeverityBadge level={a.severity} /> <Status value={a.status} />
                </li>
              ))}
              {cases.map((c) => (
                <li key={c.id}>
                  Investigation <Link to={`/cases/${c.id}`}><Ref>{c.reference}</Ref></Link> {c.title} <Status value={c.status} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <Panel title="Risk assessment">
        {assessments.isLoading ? <Loading /> : !latest ? <p className="muted">This transaction has not been scored yet.</p> : <AssessmentView a={latest} />}
      </Panel>
      {assessments.data && assessments.data.length > 1 && (
        <Panel title="Earlier assessments" flush>
          <table className="table">
            <thead><tr><th>Assessed</th><th>Mode</th><th className="num">Risk score</th><th>Category</th></tr></thead>
            <tbody>
              {assessments.data.slice(1).map((a) => (
                <tr key={a.id}>
                  <td>{when(a.assessed_at)}</td><td>{humanize(a.mode)}</td><td className="num">{a.risk_score}</td><td>{humanize(a.risk_category)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </div>
  );
}

/** One assessment: score breakdown, plain-language reasons, rule hits and model contributions. */
export function AssessmentView({ a }: { a: Assessment }) {
  return (
    <div className="stack">
      <div className="row" style={{ gap: 24, alignItems: "baseline" }}>
        <div><span className="big-num">{a.risk_score}</span><span className="muted"> / 100 risk score</span></div>
        <span>Category: <strong>{humanize(a.risk_category)}</strong></span>
        <span className="muted">
          Rule score {a.rule_score}
          {a.model_score !== null && `, model probability ${(a.model_score * 100).toFixed(1)}%`}
        </span>
        {a.force_alert && <span className="status">Always reviewed</span>}
      </div>
      <p className="disclaimer">
        A risk score shows how unusual this activity looks for review purposes. It is not a finding that anyone did anything wrong.
      </p>
      {a.reasons.length > 0 && (
        <div>
          <h3>Why it was flagged</h3>
          <ul className="reasons">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      )}
      {a.hits.length > 0 && (
        <div>
          <h3>Rules triggered</h3>
          <table className="table">
            <thead><tr><th>Rule</th><th>Severity</th><th className="num">Weight</th><th>Explanation</th></tr></thead>
            <tbody>
              {a.hits.map((h) => (
                <tr key={h.rule_code}>
                  <td className="mono">{h.rule_code}</td>
                  <td><SeverityBadge level={h.severity} /></td>
                  <td className="num">{h.weight_applied}</td>
                  <td>{h.explanation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {a.contributions && (
        <div>
          <h3>What moved the model score</h3>
          <ContributionBars items={a.contributions.items} space={a.contributions.space} />
        </div>
      )}
    </div>
  );
}
