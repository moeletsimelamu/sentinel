import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { useAction, useAnalysts } from "../api/hooks";
import { api } from "../api/client";
import { ALERT_RESOLUTIONS, type AlertDetail, type AlertSummary, type CaseDetail, type CursorPage, type WorkEvent } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Empty, ErrorNotice, humanize, Loading, money, PageHead, Panel, Ref, SeverityBadge, Status, Timeline, when } from "../components/ui";
import { AssessmentView } from "./Transactions";

const VIEWS = [
  { key: "open", label: "All open", params: "" },
  { key: "mine", label: "Assigned to me", params: "assignee=me" },
  { key: "unassigned", label: "Unassigned", params: "assignee=unassigned" },
  { key: "closed", label: "Closed", params: "status=closed&status=escalated" },
] as const;
type View = (typeof VIEWS)[number]["key"];

export function AlertQueue() {
  const { alertId } = useParams();
  const navigate = useNavigate();
  const [view, setView] = useState<View>("open");
  const [severity, setSeverity] = useState("");
  const params = [VIEWS.find((v) => v.key === view)?.params, severity && `severity=${severity}`, "limit=100"].filter(Boolean).join("&");
  const list = useQuery({ queryKey: ["alerts", view, severity], queryFn: () => api<CursorPage<AlertSummary>>(`/alerts?${params}`) });
  const items = list.data?.items ?? [];

  // Open the first alert when nothing is selected, so the detail pane is never blank.
  useEffect(() => {
    if (!alertId && items[0]) navigate(`/alerts/${items[0].id}`, { replace: true });
  }, [alertId, items, navigate]);

  return (
    <div className="stack">
      <PageHead title="Alert queue" intro="Highest priority first, then oldest. An alert is a prompt to review activity, not a finding about the customer.">
        <span className="muted kbd-hint">
          <kbd>j</kbd> <kbd>k</kbd> to move through the queue
        </span>
      </PageHead>
      <div className="row tabs" role="tablist" aria-label="Queue view">
        {VIEWS.map((v) => (
          <button key={v.key} role="tab" aria-selected={view === v.key} className="tab" type="button" onClick={() => setView(v.key)}>
            {v.label}
          </button>
        ))}
        <label className="field inline">
          Severity
          <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
            <option value="">Any</option>
            {["critical", "high", "medium", "low"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
          </select>
        </label>
      </div>
      <ErrorNotice error={list.error} />
      <div className="queue">
        <Panel flush>
          {list.isLoading ? <Loading /> : <QueueList items={items} selectedId={alertId} onSelect={(id) => navigate(`/alerts/${id}`)} />}
        </Panel>
        {alertId ? <AlertPane key={alertId} alertId={alertId} />: <Panel><Empty>Select an alert to review it.</Empty></Panel>}
      </div>
    </div>
  );
}

/** The queue column. j / k (or the arrow keys while the list has focus) move the selection. */
export function QueueList({ items, selectedId, onSelect }: { items: AlertSummary[]; selectedId?: string; onSelect: (id: string) => void }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const step = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!step || !items.length) return;
      e.preventDefault();
      const index = items.findIndex((a) => a.id === selectedId);
      const next = items[Math.min(items.length - 1, Math.max(0, index + step))];
      if (next) {
        onSelect(next.id);
        refs.current[next.id]?.scrollIntoView({ block: "nearest" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selectedId, onSelect]);

  if (!items.length) return <Empty>The queue is clear for this view.</Empty>;
  return (
    <div className="queue-list" role="listbox" aria-label="Alerts">
      {items.map((a) => (
        <button
          key={a.id}
          ref={(el) => { refs.current[a.id] = el; }}
          type="button"
          role="option"
          aria-selected={a.id === selectedId}
          className="queue-item"
          onClick={() => onSelect(a.id)}
        >
          <span className={`spine ${a.severity}`} aria-hidden="true" />
          <span className="score num" aria-label={`Priority ${a.priority_score}`}>{a.priority_score}</span>
          <span className="queue-meta">
            <span className="row spread">
              <Ref>{a.reference}</Ref>
              <SeverityBadge level={a.severity} />
            </span>
            <span className="muted small">
              Customer {a.customer_ref}, {a.transaction_count} transaction{a.transaction_count === 1 ? "" : "s"}
            </span>
            <span className="row spread small">
              <Status value={a.status} />
              <span className="muted">{a.assignee_name ?? "Unassigned"}</span>
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

function AlertPane({ alertId }: { alertId: string }) {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const key = ["alert", alertId];
  const { data: a, error, isLoading } = useQuery({ queryKey: key, queryFn: () => api<AlertDetail>(`/alerts/${alertId}`) });
  const action = useAction<AlertDetail>(key, [["alerts"], ["overview"]]);
  const analysts = useAnalysts();
  const [form, setForm] = useState<"close" | "reopen" | "assign" | "case" | null>(null);
  const [caseError, setCaseError] = useState<unknown>(null);

  if (isLoading) return <Panel><Loading /></Panel>;
  if (error || !a) return <ErrorNotice error={error} />;

  const mine = a.assignee_id === user?.id;
  const open = ["new", "assigned", "in_review"].includes(a.status);
  const run = (path: string, body: Record<string, unknown> = {}) =>
    action.mutate({ path: `/alerts/${a.id}/${path}`, body: { version: a.version, ...body } }, { onSuccess: () => setForm(null) });

  async function openCase(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const title = String(new FormData(e.currentTarget).get("title") ?? "");
    try {
      setCaseError(null);
      const created = await api<CaseDetail>("/cases", { method: "POST", body: { title, alerts: [{ id: a!.id, version: a!.version }] } });
      void qc.invalidateQueries({ queryKey: ["alerts"] });
      navigate(`/cases/${created.id}`);
    } catch (err) {
      setCaseError(err);
    }
  }

  return (
    <div className="stack">
      <Panel
        title={
          <div className="stack" style={{ gap: 4 }}>
            <div className="row">
              <h2><Ref>{a.reference}</Ref></h2>
              <SeverityBadge level={a.severity} />
              <Status value={a.status} />
            </div>
            <span className="muted small">
              Customer <Ref>{a.customer_ref}</Ref>. Opened {when(a.opened_at)}. {a.assignee_name ? `Assigned to ${a.assignee_name}.` : "Not assigned."}
            </span>
          </div>
        }
        actions={
          <>
            {can("alerts:work") && a.status === "new" && <button className="btn primary" type="button" onClick={() => run("claim")}>Claim</button>}
            {can("alerts:work") && mine && a.status === "assigned" && <button className="btn primary" type="button" onClick={() => run("start")}>Start review</button>}
            {can("alerts:work") && mine && a.status === "in_review" && (
              <>
                <button className="btn" type="button" onClick={() => setForm("case")}>Open investigation</button>
                <button className="btn primary" type="button" onClick={() => setForm("close")}>Close alert</button>
              </>
            )}
            {can("alerts:assign_others") && open && <button className="btn" type="button" onClick={() => setForm("assign")}>Assign</button>}
            {can("alerts:assign_others") && can("alerts:work") && a.status === "closed" && <button className="btn" type="button" onClick={() => setForm("reopen")}>Reopen</button>}
            {a.case_id && <Link className="btn" to={`/cases/${a.case_id}`}>View investigation</Link>}
          </>
        }
      >
        <ErrorNotice error={action.error} />
        {a.resolution_reason && <p>Closed as <strong>{humanize(a.resolution_reason)}</strong> on {when(a.closed_at)}.</p>}
        {form === "close" && (
          <ActionForm
            label="Close alert"
            onCancel={() => setForm(null)}
            onSubmit={(f) => run("close", { resolution_reason: f.get("resolution_reason"), note: f.get("note") })}
          >
            <label className="field">
              Resolution
              <select name="resolution_reason" required defaultValue="">
                <option value="" disabled>Choose a resolution</option>
                {ALERT_RESOLUTIONS.map((r) => <option key={r} value={r}>{humanize(r)}</option>)}
              </select>
            </label>
            <label className="field">
              What you found
              <textarea name="note" required minLength={10} maxLength={4000} />
              <span className="hint">At least 10 characters. Describe the evidence, not the customer.</span>
            </label>
          </ActionForm>
        )}
        {form === "reopen" && (
          <ActionForm label="Reopen alert" onCancel={() => setForm(null)} onSubmit={(f) => run("reopen", { reason: f.get("reason") })}>
            <label className="field">Reason for reopening<textarea name="reason" required minLength={10} maxLength={4000} /></label>
          </ActionForm>
        )}
        {form === "assign" && (
          <ActionForm label="Assign" onCancel={() => setForm(null)} onSubmit={(f) => run("assign", { assignee_id: f.get("assignee_id") })}>
            <label className="field">
              Analyst
              <select name="assignee_id" required defaultValue="">
                <option value="" disabled>Choose an analyst</option>
                {analysts.data?.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
              </select>
            </label>
          </ActionForm>
        )}
        {form === "case" && (
          <form className="stack action-form" onSubmit={openCase} aria-label="Open investigation">
            <ErrorNotice error={caseError} />
            <label className="field">
              Investigation title
              <input name="title" required minLength={5} maxLength={200} defaultValue={`Review of activity for ${a.customer_ref}`} />
              <span className="hint">The alert is escalated into the new investigation, which is assigned to you.</span>
            </label>
            <div className="row">
              <button className="btn primary" type="submit">Open investigation</button>
              <button className="btn" type="button" onClick={() => setForm(null)}>Cancel</button>
            </div>
          </form>
        )}
      </Panel>
      {a.transactions.map(({ transaction: t, assessment }) => (
        <Panel
          key={t.id}
          title={
            <div className="row">
              <h2>{money(t.amount, t.currency)}</h2>
              <span className="muted">
                {humanize(t.txn_type)}, {humanize(t.merchant_category)}, {humanize(t.channel)}, {when(t.occurred_at)}
              </span>
            </div>
          }
          actions={<Link to={`/transactions/${t.id}`}>Transaction <Ref>{t.external_id}</Ref></Link>}
        >
          <AssessmentView a={assessment} />
        </Panel>
      ))}
      <Panel title="Activity">
        {can("alerts:work") && <NoteForm alertId={a.id} />}
        <Timeline events={[...a.events].reverse()} describe={describeEvent} />
      </Panel>
    </div>
  );
}

export function describeEvent(e: WorkEvent) {
  const p = e.payload;
  const text = (p.note ?? p.body ?? p.reason) as string | undefined;
  return (
    <div className="small">
      {e.from_status && e.to_status && e.from_status !== e.to_status && (
        <div className="muted">{humanize(e.from_status)} to {humanize(e.to_status)}</div>
      )}
      {typeof p.resolution_reason === "string" && <div>Resolution: {humanize(p.resolution_reason)}</div>}
      {typeof p.outcome === "string" && <div>Outcome: {humanize(p.outcome)}</div>}
      {text && <div className="note-body">{text}</div>}
    </div>
  );
}

function NoteForm({ alertId }: { alertId: string }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [error, setError] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api<WorkEvent>(`/alerts/${alertId}/notes`, { method: "POST", body: { body } });
      setBody("");
      setError(null);
      void qc.invalidateQueries({ queryKey: ["alert", alertId] });
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="stack note-form" onSubmit={submit} aria-label="Add note">
      <ErrorNotice error={error} />
      <label className="field">
        Add a note
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} required />
        <span className="hint">Notes are permanent. To fix a mistake, add a correcting note.</span>
      </label>
      <div><button className="btn" type="submit" disabled={!body.trim()}>Add note</button></div>
    </form>
  );
}

export function ActionForm({
  label,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  onSubmit: (data: FormData) => void;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  return (
    <form
      className="stack action-form"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(new FormData(e.currentTarget));
      }}
    >
      {children}
      <div className="row">
        <button className="btn primary" type="submit">{label}</button>
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
