import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api } from "../api/client";
import { useAction, useAnalysts } from "../api/hooks";
import { CASE_OUTCOMES, EVIDENCE_KINDS, type CaseDetail, type CaseSummary, type OffsetPage } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Empty, ErrorNotice, humanize, Loading, money, PageHead, Panel, Ref, SeverityBadge, Status, Timeline, when } from "../components/ui";
import { ActionForm, describeEvent } from "./AlertQueue";

const STATUS_VIEWS = [
  { key: "active", label: "Active", params: "status=open&status=in_progress&status=pending_review" },
  { key: "mine", label: "Assigned to me", params: "assignee=me" },
  { key: "review", label: "Awaiting my review", params: "reviewer=me&status=pending_review" },
  { key: "closed", label: "Closed", params: "status=closed" },
] as const;
const PAGE = 50;

export function CaseList() {
  const [view, setView] = useState<(typeof STATUS_VIEWS)[number]["key"]>("active");
  const [offset, setOffset] = useState(0);
  const navigate = useNavigate();
  const params = `${STATUS_VIEWS.find((v) => v.key === view)?.params}&limit=${PAGE}&offset=${offset}`;
  const { data, error, isLoading } = useQuery({ queryKey: ["cases", view, offset], queryFn: () => api<OffsetPage<CaseSummary>>(`/cases?${params}`) });

  return (
    <div className="stack">
      <PageHead
        title="Investigations"
        intro="Cases group related alerts for one customer. Outcomes are recorded here, and an escalated case can only be closed by a second analyst."
      />
      <div className="row tabs" role="tablist" aria-label="Investigation view">
        {STATUS_VIEWS.map((v) => (
          <button key={v.key} role="tab" aria-selected={view === v.key} className="tab" type="button" onClick={() => { setView(v.key); setOffset(0); }}>
            {v.label}
          </button>
        ))}
      </div>
      <ErrorNotice error={error} />
      <Panel flush>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty>No investigations in this view.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr><th>Reference</th><th>Title</th><th>Customer</th><th>Priority</th><th>Status</th><th>Assignee</th><th>Opened</th><th>Outcome</th></tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => navigate(`/cases/${c.id}`)}>
                  <td><Link to={`/cases/${c.id}`} onClick={(e) => e.stopPropagation()}><Ref>{c.reference}</Ref></Link></td>
                  <td>{c.title}</td>
                  <td><Ref>{c.customer_ref}</Ref></td>
                  <td><SeverityBadge level={c.priority} /></td>
                  <td>
                    <Status value={c.status} />
                    {c.review_required && c.status !== "closed" && <span className="muted small"> second review</span>}
                  </td>
                  <td>{c.assignee_name ?? "—"}</td>
                  <td>{when(c.opened_at)}</td>
                  <td>{c.outcome ? humanize(c.outcome) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {data && data.total > PAGE && (
        <div className="row spread pager">
          <span className="muted">
            {offset + 1} to {Math.min(offset + PAGE, data.total)} of {data.total}
          </span>
          <div className="row">
            <button className="btn" type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
            <button className="btn" type="button" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}

type CaseForm = "escalate" | "return" | "close" | "assign" | null;

export function CaseWorkspace() {
  const { caseId = "" } = useParams();
  const { user, can } = useAuth();
  const key = ["case", caseId];
  const { data: c, error, isLoading } = useQuery({ queryKey: key, queryFn: () => api<CaseDetail>(`/cases/${caseId}`) });
  const action = useAction<CaseDetail>(key, [["cases"], ["overview"]]);
  const analysts = useAnalysts();
  const [form, setForm] = useState<CaseForm>(null);

  if (isLoading) return <Loading />;
  if (error || !c) return <ErrorNotice error={error} />;

  const work = can("cases:work");
  const assignee = c.assignee_id === user?.id;
  const reviewer = c.escalated_to_id === user?.id;
  const active = c.status !== "closed";
  const canClose = work && ((c.status === "in_progress" && assignee && !c.review_required) || (c.status === "pending_review" && reviewer));
  const name = (id: string | null) => analysts.data?.find((u) => u.id === id)?.full_name ?? (id ? "another user" : "—");
  const run = (path: string, body: Record<string, unknown> = {}) =>
    action.mutate({ path: `/cases/${c.id}/${path}`, body: { version: c.version, ...body } }, { onSuccess: () => setForm(null) });

  return (
    <div className="stack">
      <PageHead title={c.title} intro={`Investigation ${c.reference} for customer ${c.customer_ref}. Opened ${when(c.opened_at)}.`}>
        <Link className="btn" to="/cases">Back to investigations</Link>
      </PageHead>
      <Panel
        title={
          <div className="row">
            <Status value={c.status} />
            <SeverityBadge level={c.priority} />
            <span className="muted small">
              Assigned to {c.assignee_name ?? name(c.assignee_id)}
              {c.escalated_to_id && `. Second reviewer: ${name(c.escalated_to_id)}`}
            </span>
          </div>
        }
        actions={
          work && (
            <>
              {c.status === "open" && assignee && <button className="btn primary" type="button" onClick={() => run("start")}>Start work</button>}
              {c.status === "in_progress" && assignee && !c.review_required && (
                <button className="btn" type="button" onClick={() => setForm("escalate")}>Send for second review</button>
              )}
              {c.status === "pending_review" && reviewer && <button className="btn" type="button" onClick={() => setForm("return")}>Return to assignee</button>}
              {active && (assignee || can("alerts:assign_others")) && <button className="btn" type="button" onClick={() => setForm("assign")}>Reassign</button>}
              {canClose && <button className="btn primary" type="button" onClick={() => setForm("close")}>Record outcome</button>}
            </>
          )
        }
      >
        <ErrorNotice error={action.error} />
        {c.review_required && c.status === "in_progress" && (
          <p className="notice">This case was sent for second review, so a different analyst must record the outcome.</p>
        )}
        {c.status === "closed" && c.outcome && (
          <div className="stack" style={{ gap: 4 }}>
            <p>Outcome: <strong>{humanize(c.outcome)}</strong>, recorded {when(c.closed_at)}.</p>
            {c.outcome_summary && <p className="note-body">{c.outcome_summary}</p>}
          </div>
        )}
        {form === "escalate" && (
          <ActionForm label="Send for second review" onCancel={() => setForm(null)} onSubmit={(f) => run("escalate", { reviewer_id: f.get("reviewer_id"), note: f.get("note") })}>
            <AnalystSelect name="reviewer_id" label="Second reviewer" exclude={c.assignee_id} options={analysts.data} />
            <label className="field">Note for the reviewer<textarea name="note" required minLength={10} maxLength={500} /></label>
          </ActionForm>
        )}
        {form === "return" && (
          <ActionForm label="Return to assignee" onCancel={() => setForm(null)} onSubmit={(f) => run("return", { note: f.get("note") })}>
            <label className="field">What needs more work<textarea name="note" required minLength={10} maxLength={500} /></label>
          </ActionForm>
        )}
        {form === "assign" && (
          <ActionForm label="Reassign" onCancel={() => setForm(null)} onSubmit={(f) => run("assign", { assignee_id: f.get("assignee_id") })}>
            <AnalystSelect name="assignee_id" label="New assignee" exclude={c.escalated_to_id} options={analysts.data} />
          </ActionForm>
        )}
        {form === "close" && (
          <ActionForm label="Record outcome" onCancel={() => setForm(null)} onSubmit={(f) => run("close", { outcome: f.get("outcome"), outcome_summary: f.get("outcome_summary") })}>
            <label className="field">
              Outcome
              <select name="outcome" required defaultValue="">
                <option value="" disabled>Choose an outcome</option>
                {CASE_OUTCOMES.map((o) => <option key={o} value={o}>{humanize(o)}</option>)}
              </select>
            </label>
            <label className="field">
              Summary of findings
              <textarea name="outcome_summary" required minLength={20} maxLength={8000} />
              <span className="hint">At least 20 characters. Base it on the evidence recorded in this case.</span>
            </label>
          </ActionForm>
        )}
      </Panel>
      <div className="grid-2">
        <Panel title="Alerts in this investigation" flush>
          <table className="table">
            <tbody>
              {c.alerts.map((a) => (
                <tr key={a.id}>
                  <td><Link to={`/alerts/${a.id}`}><Ref>{a.reference}</Ref></Link></td>
                  <td><SeverityBadge level={a.severity} /></td>
                  <td className="num">{a.priority_score}</td>
                  <td><Status value={a.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Evidence">
          {c.evidence.length === 0 ? (
            <p className="muted">No evidence recorded yet.</p>
          ) : (
            <ul className="plain">
              {c.evidence.map((e) => (
                <li key={e.id}>
                  <strong>{humanize(e.kind)}</strong> <Ref>{e.reference}</Ref>
                  <div className="small">{e.description}</div>
                </li>
              ))}
            </ul>
          )}
          {work && active && (assignee || reviewer) && <EvidenceForm caseId={c.id} />}
        </Panel>
      </div>
      <Panel title="Transactions under review" flush>
        {c.transactions.length === 0 ? (
          <Empty>No transactions linked.</Empty>
        ) : (
          <table className="table">
            <thead><tr><th>Transaction</th><th>Occurred</th><th>Merchant category</th><th>Status</th><th className="num">Amount</th><th>Why it is linked</th></tr></thead>
            <tbody>
              {c.transactions.map((t) => (
                <tr key={t.transaction_id}>
                  <td><Link to={`/transactions/${t.transaction_id}`}><Ref>{t.external_id}</Ref></Link></td>
                  <td>{when(t.occurred_at)}</td>
                  <td>{humanize(t.merchant_category)}</td>
                  <td><Status value={t.status} /></td>
                  <td className="num">{money(t.amount, t.currency)}</td>
                  <td>{t.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {work && active && (assignee || reviewer) && <div className="panel-body"><LinkTransactionForm caseId={c.id} /></div>}
      </Panel>
      <div className="grid-2">
        <Panel title="Notes">
          {work && active && <CaseNoteForm caseId={c.id} />}
          {c.notes.length === 0 ? (
            <p className="muted">No notes yet.</p>
          ) : (
            <ol className="timeline">
              {[...c.notes].reverse().map((n) => (
                <li key={n.id}>
                  <div className="row spread"><strong>{name(n.author_id) === "another user" ? "Note" : name(n.author_id)}</strong><span className="muted">{when(n.created_at)}</span></div>
                  {n.supersedes_note_id && <div className="muted small">Corrects an earlier note</div>}
                  <div className="note-body">{n.body}</div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel title="History">
          <Timeline events={[...c.events].reverse()} describe={describeEvent} />
        </Panel>
      </div>
    </div>
  );
}

function AnalystSelect({ name, label, exclude, options }: { name: string; label: string; exclude: string | null; options?: { id: string; full_name: string }[] }) {
  return (
    <label className="field">
      {label}
      <select name={name} required defaultValue="">
        <option value="" disabled>Choose an analyst</option>
        {options?.filter((u) => u.id !== exclude).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
      </select>
    </label>
  );
}

function usePost(caseId: string) {
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  async function post(path: string, body: unknown): Promise<boolean> {
    try {
      await api(`/cases/${caseId}/${path}`, { method: "POST", body });
      setError(null);
      void qc.invalidateQueries({ queryKey: ["case", caseId] });
      return true;
    } catch (err) {
      setError(err);
      return false;
    }
  }
  return { error, post };
}

function CaseNoteForm({ caseId }: { caseId: string }) {
  const { error, post } = usePost(caseId);
  const [body, setBody] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await post("notes", { body })) setBody("");
  }
  return (
    <form className="stack note-form" onSubmit={submit} aria-label="Add case note">
      <ErrorNotice error={error} />
      <label className="field">
        Add a note
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={8000} required />
        <span className="hint">Notes are permanent. Record observations about activity, not judgements about the customer.</span>
      </label>
      <div><button className="btn" type="submit" disabled={!body.trim()}>Add note</button></div>
    </form>
  );
}

function EvidenceForm({ caseId }: { caseId: string }) {
  const { error, post } = usePost(caseId);
  const [open, setOpen] = useState(false);
  if (!open) return <button className="btn link" type="button" onClick={() => setOpen(true)}>Add evidence reference</button>;
  return (
    <form
      className="stack action-form"
      aria-label="Add evidence"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (await post("evidence", { kind: f.get("kind"), reference: f.get("reference"), description: f.get("description") })) setOpen(false);
      }}
    >
      <ErrorNotice error={error} />
      <label className="field">
        Kind
        <select name="kind" required defaultValue="document_ref">
          {EVIDENCE_KINDS.map((k) => <option key={k} value={k}>{humanize(k)}</option>)}
        </select>
      </label>
      <label className="field">
        Reference
        <input name="reference" required maxLength={500} />
        <span className="hint">A pointer such as a document ID. Never paste card numbers or credentials.</span>
      </label>
      <label className="field">Description<input name="description" required maxLength={1000} /></label>
      <div className="row">
        <button className="btn primary" type="submit">Add evidence</button>
        <button className="btn" type="button" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

function LinkTransactionForm({ caseId }: { caseId: string }) {
  const { error, post } = usePost(caseId);
  const [open, setOpen] = useState(false);
  if (!open) return <button className="btn link" type="button" onClick={() => setOpen(true)}>Link another transaction</button>;
  return (
    <form
      className="stack action-form"
      aria-label="Link transaction"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (await post("transactions", { transaction_id: String(f.get("transaction_id")).trim(), reason: f.get("reason") })) setOpen(false);
      }}
    >
      <ErrorNotice error={error} />
      <label className="field">
        Transaction ID
        <input name="transaction_id" required pattern="[0-9a-fA-F-]{36}" />
        <span className="hint">The internal ID from the transaction's page. It must belong to this case's customer.</span>
      </label>
      <label className="field">Why it is relevant<input name="reason" required minLength={10} maxLength={500} /></label>
      <div className="row">
        <button className="btn primary" type="submit">Link transaction</button>
        <button className="btn" type="button" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
