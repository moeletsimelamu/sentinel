import { useQuery } from "@tanstack/react-query";
import { Fragment, useState, type FormEvent } from "react";

import { api } from "../api/client";
import { Empty, ErrorNotice, humanize, Loading, PageHead, Panel, Ref, when } from "../components/ui";
import { Pager } from "./Transactions";

type AuditEntry = {
  id: number;
  occurred_at: string;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  request_id: string | null;
};
type AuditPage = { items: AuditEntry[]; next_cursor: number | null };
type Filters = { entity_type: string; entity_id: string; action: string };
const NONE: Filters = { entity_type: "", entity_id: "", action: "" };

export function AuditLog() {
  const [draft, setDraft] = useState<Filters>(NONE);
  const [filters, setFilters] = useState<Filters>(NONE);
  const [stack, setStack] = useState<(number | null)[]>([null]);
  const [open, setOpen] = useState<number | null>(null);
  const cursor = stack[stack.length - 1] ?? null;

  const params = new URLSearchParams({ limit: "50" });
  for (const [k, v] of Object.entries(filters)) if (v.trim()) params.set(k, v.trim());
  if (cursor) params.set("cursor", String(cursor));
  const { data, error, isLoading } = useQuery({ queryKey: ["audit", filters, cursor], queryFn: () => api<AuditPage>(`/audit-log?${params}`) });

  function apply(e: FormEvent) {
    e.preventDefault();
    setFilters(draft);
    setStack([null]);
  }

  return (
    <div className="stack">
      <PageHead
        title="Audit log"
        intro="Every change made through Sentinel, newest first. Entries cannot be edited or deleted. Sensitive fields are redacted before they are stored."
      />
      <form className="filters" onSubmit={apply} aria-label="Filter audit log">
        <label className="field">Entity type<input value={draft.entity_type} onChange={(e) => setDraft({ ...draft, entity_type: e.target.value })} placeholder="alert, case, user…" /></label>
        <label className="field">Entity ID<input value={draft.entity_id} onChange={(e) => setDraft({ ...draft, entity_id: e.target.value })} /></label>
        <label className="field">Action<input value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })} placeholder="alert.closed" /></label>
        <button className="btn primary" type="submit">Apply filters</button>
        <button className="btn" type="button" onClick={() => { setDraft(NONE); setFilters(NONE); setStack([null]); }}>Clear</button>
      </form>
      <ErrorNotice error={error} />
      <Panel flush>
        {isLoading ? (
          <Loading />
        ) : !data?.items.length ? (
          <Empty>No audit entries match these filters.</Empty>
        ) : (
          <table className="table">
            <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Actor</th><th>Request</th><th /></tr></thead>
            <tbody>
              {data.items.map((e) => (
                <Fragment key={e.id}>
                  <tr>
                    <td>{when(e.occurred_at)}</td>
                    <td className="mono">{e.action}</td>
                    <td>
                      {humanize(e.entity_type)} {e.entity_id && <Ref>{e.entity_id.slice(0, 13)}</Ref>}
                    </td>
                    <td>{e.actor_role ? humanize(e.actor_role) : "System"}</td>
                    <td><Ref>{e.request_id?.slice(0, 8) ?? "—"}</Ref></td>
                    <td>
                      {(e.before || e.after) && (
                        <button className="btn link" type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
                          {open === e.id ? "Hide change" : "Show change"}
                        </button>
                      )}
                    </td>
                  </tr>
                  {open === e.id && (
                    <tr>
                      <td colSpan={6}>
                        <div className="grid-2">
                          <div><h3>Before</h3><pre className="json">{e.before ? JSON.stringify(e.before, null, 2) : "—"}</pre></div>
                          <div><h3>After</h3><pre className="json">{e.after ? JSON.stringify(e.after, null, 2) : "—"}</pre></div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {data && (
        <Pager
          page={stack.length}
          hasNext={!!data.next_cursor}
          onPrev={() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))}
          onNext={() => data.next_cursor && setStack((s) => [...s, data.next_cursor])}
        />
      )}
    </div>
  );
}
