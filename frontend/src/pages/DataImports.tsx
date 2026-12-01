import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";

import { api } from "../api/client";
import type { OffsetPage } from "../api/types";
import { Can } from "../auth/AuthContext";
import { Empty, ErrorNotice, humanize, Loading, PageHead, Panel, Ref, Status, when } from "../components/ui";

type ImportBatch = {
  id: string;
  source: string;
  source_system: string;
  filename: string | null;
  file_size_bytes: number | null;
  status: string;
  row_count: number;
  accepted_count: number;
  rejected_count: number;
  duplicate_count: number;
  possible_duplicate_count: number;
  ignored_columns: string[];
  file_error: { code: string; message: string } | null;
  identical_to_batch_id: string | null;
  created_at: string;
  finished_at: string | null;
};
type RowIssue = {
  row_number: number;
  outcome: string;
  external_id: string | null;
  transaction_id: string | null;
  reasons: { field: string | null; code: string; message: string }[];
};

const MAX_UPLOAD_MB = 64; // matches the API default import_max_bytes

export function DataImports() {
  const [selected, setSelected] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["imports"],
    queryFn: () => api<OffsetPage<ImportBatch>>("/imports?limit=50"),
    // Keep refreshing while any import is still being processed.
    refetchInterval: (q) => (q.state.data?.items.some((b) => ["queued", "processing"].includes(b.status)) ? 2500 : false),
  });

  return (
    <div className="stack">
      <PageHead
        title="Data imports"
        intro="CSV files of synthetic transactions. Each row is validated, de-duplicated and then scored. Card numbers, credentials and personal names are rejected."
      />
      <Can permission="ingestion:import">
        <UploadForm onUploaded={setSelected} />
      </Can>
      <ErrorNotice error={list.error} />
      <Panel title="Recent imports" flush>
        {list.isLoading ? (
          <Loading />
        ) : !list.data?.items.length ? (
          <Empty>Nothing has been imported yet.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Uploaded</th><th>File</th><th>Source system</th><th>Status</th>
                <th className="num">Rows</th><th className="num">Accepted</th><th className="num">Rejected</th><th className="num">Duplicates</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((b) => (
                <tr key={b.id} className={`clickable${b.id === selected ? " selected" : ""}`} onClick={() => setSelected(b.id)}>
                  <td>{when(b.created_at)}</td>
                  <td>{b.filename ?? humanize(b.source)}</td>
                  <td><Ref>{b.source_system}</Ref></td>
                  <td><Status value={b.status} /></td>
                  <td className="num">{b.row_count.toLocaleString()}</td>
                  <td className="num">{b.accepted_count.toLocaleString()}</td>
                  <td className="num">{b.rejected_count.toLocaleString()}</td>
                  <td className="num">{(b.duplicate_count + b.possible_duplicate_count).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {selected && list.data && <BatchPanel key={selected} batch={list.data.items.find((b) => b.id === selected)} batchId={selected} />}
    </div>
  );
}

function UploadForm({ onUploaded }: { onUploaded: (id: string) => void }) {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [sourceSystem, setSourceSystem] = useState("sentinel_generator");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const f = file.current?.files?.[0];
    if (!f) return;
    if (f.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(new Error(`The file is larger than ${MAX_UPLOAD_MB} MB.`));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const params = new URLSearchParams({ source_system: sourceSystem, filename: f.name });
      const batch = await api<ImportBatch>(`/imports?${params}`, { method: "POST", raw: f, contentType: "text/csv" });
      setNotice(`${f.name} is queued for validation.`);
      if (file.current) file.current.value = "";
      void qc.invalidateQueries({ queryKey: ["imports"] });
      onUploaded(batch.id);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Upload a CSV file">
      <form className="filters" onSubmit={submit} aria-label="Upload CSV">
        <label className="field">
          File
          <input ref={file} type="file" accept=".csv,text/csv" required />
        </label>
        <label className="field">
          Source system
          <input value={sourceSystem} onChange={(e) => setSourceSystem(e.target.value)} pattern="[a-z0-9][a-z0-9_\-]{1,31}" required />
        </label>
        <button className="btn primary" type="submit" disabled={busy}>{busy ? "Uploading…" : "Upload and validate"}</button>
      </form>
      {error instanceof Error && !("status" in error) ? <div className="notice error" role="alert">{error.message}</div> : <ErrorNotice error={error} />}
      {notice && <div className="notice ok" role="status">{notice}</div>}
    </Panel>
  );
}

function BatchPanel({ batch, batchId }: { batch?: ImportBatch; batchId: string }) {
  const issues = useQuery({
    queryKey: ["import-issues", batchId, batch?.status],
    queryFn: () => api<OffsetPage<RowIssue>>(`/imports/${batchId}/issues?limit=100`),
    enabled: !!batch && !["queued", "processing"].includes(batch.status),
  });
  if (!batch) return null;
  return (
    <Panel
      title={<h2>{batch.filename ?? "API import"}</h2>}
      actions={
        issues.data && issues.data.total > 0 && (
          <a className="btn" href={`/api/v1/imports/${batchId}/issues.csv`} onClick={(e) => downloadIssues(e, batchId, batch.filename)}>
            Download issues as CSV
          </a>
        )
      }
    >
      <div className="stack">
        {batch.file_error && <div className="notice error">{batch.file_error.message}</div>}
        {batch.identical_to_batch_id && <div className="notice">This file is identical to an earlier import, so no rows were added.</div>}
        {batch.ignored_columns.length > 0 && (
          <p className="muted small">Ignored columns (not used by Sentinel): {batch.ignored_columns.join(", ")}</p>
        )}
        {["queued", "processing"].includes(batch.status) ? (
          <Loading />
        ) : issues.isLoading ? (
          <Loading />
        ) : !issues.data?.items.length ? (
          <p className="muted">Every row was accepted.</p>
        ) : (
          <>
            <p className="muted small">
              Showing {issues.data.items.length} of {issues.data.total} rows that were rejected or flagged as duplicates.
            </p>
            <table className="table">
              <thead><tr><th className="num">Row</th><th>Outcome</th><th>External ID</th><th>Problems</th></tr></thead>
              <tbody>
                {issues.data.items.map((i) => (
                  <tr key={i.row_number}>
                    <td className="num">{i.row_number}</td>
                    <td><Status value={i.outcome} /></td>
                    <td>
                      {i.transaction_id ? (
                        <Link to={`/transactions/${i.transaction_id}`}><Ref>{i.external_id}</Ref></Link>
                      ) : (
                        <Ref>{i.external_id ?? "—"}</Ref>
                      )}
                    </td>
                    <td>
                      {i.reasons.map((r, n) => (
                        <div key={n}>
                          {r.field && <strong>{r.field}: </strong>}
                          {r.message}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </Panel>
  );
}

/** The issues CSV needs the bearer token, so fetch it through the API client rather than a plain link. */
async function downloadIssues(e: React.MouseEvent, batchId: string, filename: string | null) {
  e.preventDefault();
  const text = await api<string>(`/imports/${batchId}/issues.csv`);
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(filename ?? "import").replace(/\.csv$/i, "")}-issues.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
