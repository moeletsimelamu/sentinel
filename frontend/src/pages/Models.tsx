import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { day, Empty, ErrorNotice, featureLabel, Figures, humanize, Loading, PageHead, Panel, Ref, Status, when } from "../components/ui";
import { ActionForm } from "./AlertQueue";

type ModelSummary = {
  id: string;
  name: string;
  version: string;
  family: string;
  status: string;
  training_dataset_version: string;
  registered_at: string;
  test_pr_auc: number | null;
  test_recall_at_budget: number | null;
  test_precision_at_budget: number | null;
  test_alerts_per_1000: number | null;
};
type Evaluation = {
  split: string;
  threshold_kind: string;
  threshold: number | null;
  metrics: Record<string, number>;
  curves: { pr?: [number, number][] } | null;
};
type ModelDetail = ModelSummary & { feature_schema_hash: string; calibration: string | null; evaluations: Evaluation[] };

export type DriftSnapshot = {
  id: string;
  model_version_id: string;
  window_start: string;
  window_end: string;
  feature_psi: Record<string, { psi: number; status: string }>;
  score_psi: number | null;
  prediction_count: number;
  alert_count: number;
  created_at: string;
};
type MonitoringOverview = {
  active_model: { id: string; version: string; family: string; activated_at: string | null } | null;
  score_distribution: { from: number; to: number; count: number }[];
  outcomes: {
    alerts_open: number;
    alerts_reviewed: number;
    alerts_closed_as_benign: number;
    benign_rate_among_reviewed: number | null;
    cases_closed_by_outcome: Record<string, number>;
    cases_confirmed: number;
    label_coverage_note: string;
  };
  latest_drift: DriftSnapshot | null;
};

const FAMILIES: Record<string, string> = {
  logreg: "Logistic regression",
  random_forest: "Random forest",
  isolation_forest: "Isolation forest",
  rules_baseline: "Rules baseline",
};
const family = (f: string) => FAMILIES[f] ?? humanize(f);

const METRIC_LABELS = {
  precision: "Precision",
  recall: "Recall",
  f1: "F1",
  fpr: "False positive rate",
  alerts_per_1000: "Alerts per 1,000",
  fp_per_1000: "False positives per 1,000",
} as const;

const pct = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(digits)}%`);

export function Models() {
  const models = useQuery({ queryKey: ["models"], queryFn: () => api<ModelSummary[]>("/models") });
  const overview = useQuery({ queryKey: ["monitoring"], queryFn: () => api<MonitoringOverview>("/monitoring/overview"), retry: false });
  const [selected, setSelected] = useState<string | null>(null);
  const active = models.data?.find((m) => m.status === "active");
  const shown = selected ?? active?.id ?? models.data?.[0]?.id ?? null;

  return (
    <div className="stack">
      <PageHead
        title="Models and drift"
        intro="Registered models with their offline test results, and how live scoring compares with the training data. All figures come from synthetic data."
      />
      <ErrorNotice error={models.error} />
      <Panel title="Model registry" flush>
        {models.isLoading ? (
          <Loading />
        ) : !models.data?.length ? (
          <Empty>No models registered. Register one with the command-line tool.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Model</th><th>Family</th><th>Status</th><th>Training data</th>
                <th className="num">PR-AUC</th><th className="num">Recall at budget</th><th className="num">Precision at budget</th><th className="num">Alerts per 1,000</th>
              </tr>
            </thead>
            <tbody>
              {models.data.map((m) => (
                <tr key={m.id} className={`clickable${m.id === shown ? " selected" : ""}`} onClick={() => setSelected(m.id)} aria-selected={m.id === shown}>
                  <td><strong>{m.name}</strong> <Ref>{m.version}</Ref></td>
                  <td>{family(m.family)}</td>
                  <td><Status value={m.status} /></td>
                  <td><Ref>{m.training_dataset_version}</Ref></td>
                  <td className="num">{m.test_pr_auc?.toFixed(3) ?? "—"}</td>
                  <td className="num">{pct(m.test_recall_at_budget)}</td>
                  <td className="num">{pct(m.test_precision_at_budget)}</td>
                  <td className="num">{m.test_alerts_per_1000?.toFixed(1) ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {shown && <ModelPanel key={shown} modelId={shown} />}
      <MonitoringSection overview={overview.data} error={overview.error} loading={overview.isLoading} />
    </div>
  );
}

function ModelPanel({ modelId }: { modelId: string }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { data: m, error } = useQuery({ queryKey: ["model", modelId], queryFn: () => api<ModelDetail>(`/models/${modelId}`) });
  const [form, setForm] = useState<"activate" | "deactivate" | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  if (error) return <ErrorNotice error={error} />;
  if (!m) return <Panel><Loading /></Panel>;

  const test = m.evaluations.find((e) => e.split === "test" && e.threshold_kind === "budget");
  const curve = (test?.curves?.pr ?? []).map(([recall, precision]) => ({ recall, precision }));

  async function change(kind: "activate" | "deactivate", reason: FormDataEntryValue | null) {
    try {
      await api(`/models/${modelId}/${kind}`, { method: "POST", body: { reason } });
      setForm(null);
      setActionError(null);
      for (const k of [["models"], ["model", modelId], ["monitoring"]]) void qc.invalidateQueries({ queryKey: k });
    } catch (err) {
      setActionError(err);
    }
  }

  return (
    <Panel
      title={<h2>{m.name} <Ref>{m.version}</Ref></h2>}
      actions={
        can("models:activate") &&
        (m.status === "active" ? (
          <button className="btn danger" type="button" onClick={() => setForm("deactivate")}>Deactivate</button>
        ) : (
          <button className="btn primary" type="button" onClick={() => setForm("activate")}>Activate for scoring</button>
        ))
      }
    >
      <ErrorNotice error={actionError} />
      {form && (
        <ActionForm label={form === "activate" ? "Activate model" : "Deactivate model"} onCancel={() => setForm(null)} onSubmit={(f) => void change(form, f.get("reason"))}>
          <label className="field">
            Reason for the change
            <textarea name="reason" required minLength={10} maxLength={500} />
            <span className="hint">
              {form === "activate"
                ? "New transactions will be scored with this model. Existing assessments are not changed."
                : "Scoring falls back to rules only."}
            </span>
          </label>
        </ActionForm>
      )}
      <div className="grid-2">
        <div className="stack">
          <dl className="facts">
            <dt>Family</dt><dd>{family(m.family)}</dd>
            <dt>Calibration</dt><dd>{m.calibration ? humanize(m.calibration) : "None"}</dd>
            <dt>Registered</dt><dd>{when(m.registered_at)}</dd>
            <dt>Feature schema</dt><dd><Ref>{m.feature_schema_hash}</Ref></dd>
            <dt>Alert-budget threshold</dt><dd>{test?.threshold?.toFixed(4) ?? "—"}</dd>
          </dl>
          {test && (
            <table className="table">
              <thead><tr><th>Test split, at the alert budget</th><th className="num">Value</th></tr></thead>
              <tbody>
                {(["precision", "recall", "f1", "fpr", "alerts_per_1000", "fp_per_1000"] as const).map((k) => (
                  <tr key={k}>
                    <td>{METRIC_LABELS[k]}</td>
                    <td className="num">
                      {k.endsWith("1000") ? test.metrics[k]?.toFixed(1) : k === "fpr" ? pct(test.metrics[k], 2) : pct(test.metrics[k])}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <h3>Precision and recall on the test split</h3>
          {curve.length ? (
            <div style={{ width: "100%", height: 240 }} aria-label="Precision-recall curve">
              <ResponsiveContainer>
                <LineChart data={curve} margin={{ top: 8, right: 12, bottom: 16, left: 0 }}>
                  <CartesianGrid stroke="#d2d6cf" />
                  <XAxis dataKey="recall" type="number" domain={[0, 1]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={{ fontSize: 12, fill: "#5b6577" }} label={{ value: "Recall", position: "insideBottom", offset: -8, fontSize: 12, fill: "#5b6577" }} />
                  <YAxis domain={[0, 1]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={{ fontSize: 12, fill: "#5b6577" }} width={44} />
                  <Tooltip formatter={(v) => pct(Number(v))} labelFormatter={(v) => `Recall ${pct(Number(v))}`} />
                  <Line dataKey="precision" name="Precision" stroke="#0b5d6b" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="muted">No curve stored for this model.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}

function MonitoringSection({ overview, error, loading }: { overview?: MonitoringOverview; error: unknown; loading: boolean }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  // While a run is queued, holds the id of the newest snapshot seen before it ("" if none).
  // A different id at the top of the history means the worker finished. Ids avoid comparing
  // the browser clock with the database clock.
  const [queued, setQueued] = useState<{ before: string } | null>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const history = useQuery({
    queryKey: ["drift-history"],
    queryFn: () => api<DriftSnapshot[]>("/monitoring/drift"),
    refetchInterval: queued ? 3000 : false,
  });
  const newestId = history.data?.[0]?.id ?? "";
  useEffect(() => {
    if (queued && newestId && newestId !== queued.before) {
      setQueued(null);
      void qc.invalidateQueries({ queryKey: ["monitoring"] });
    }
  }, [queued, newestId, qc]);

  async function runDrift(windowDays: number) {
    try {
      setRunError(null);
      await api("/monitoring/drift-runs", { method: "POST", body: { window_days: windowDays } });
      const marker = { before: newestId };
      setQueued(marker);
      // Stop polling after a minute even if the worker is not running.
      setTimeout(() => setQueued((q) => (q === marker ? null : q)), 60_000);
    } catch (err) {
      setRunError(err);
    }
  }

  if (loading) return <Panel><Loading /></Panel>;
  if (error || !overview) {
    return (
      <Panel title="Live monitoring">
        <ErrorNotice error={error} />
      </Panel>
    );
  }
  const drift = overview.latest_drift;
  const features = drift ? Object.entries(drift.feature_psi).sort((a, b) => b[1].psi - a[1].psi) : [];
  const shifted = features.filter(([, f]) => f.status !== "stable").length;
  const o = overview.outcomes;

  return (
    <>
      <Panel
        title="Input and score drift"
        actions={
          can("detection:run") && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                void runDrift(Number(new FormData(e.currentTarget).get("window_days")));
              }}
            >
              <label className="field inline">
                Window
                <select name="window_days" defaultValue="30">
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                </select>
              </label>
              <button className="btn primary" type="submit" disabled={!!queued}>{queued ? "Computing…" : "Compute drift now"}</button>
            </form>
          )
        }
      >
        <ErrorNotice error={runError} />
        {!drift ? (
          <p className="muted">No drift snapshot yet for the active model.</p>
        ) : (
          <div className="stack">
            <Figures
              items={[
                { label: "Score PSI", value: drift.score_psi?.toFixed(3) ?? "—" },
                { label: "Features that moved", value: `${shifted} of ${features.length}` },
                { label: "Transactions in window", value: drift.prediction_count.toLocaleString() },
                { label: "Alerts in window", value: drift.alert_count.toLocaleString() },
              ]}
            />
            <p className="muted small">
              Window {day(drift.window_start)} to {day(drift.window_end)} (data time), computed {when(drift.created_at)}. Population
              stability index against the training reference: below 0.10 stable, 0.10 to 0.25 moderate, 0.25 or more significant.
              Drift says the inputs changed, not that the model is wrong.
            </p>
            <table className="table psi-table">
              <thead><tr><th>Feature</th><th className="num">PSI</th><th>Status</th><th aria-hidden="true" /></tr></thead>
              <tbody>
                {features.map(([name, f]) => (
                  <tr key={name}>
                    <td>{featureLabel(name)}</td>
                    <td className="num">{f.psi.toFixed(3)}</td>
                    <td><span className={`drift ${f.status}`}>{humanize(f.status)}</span></td>
                    <td className="psi-cell" aria-hidden="true"><span className={`psi-bar ${f.status}`} style={{ width: `${Math.min(100, (f.psi / 0.5) * 100)}%` }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <div className="grid-2">
        <Panel title="Score distribution, latest assessment per transaction">
          <div style={{ width: "100%", height: 220 }} aria-label="Risk score distribution">
            <ResponsiveContainer>
              <BarChart data={overview.score_distribution} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="#d2d6cf" vertical={false} />
                <XAxis dataKey="from" tickFormatter={(v: number) => `${v}`} tick={{ fontSize: 12, fill: "#5b6577" }} />
                <YAxis scale="sqrt" tick={{ fontSize: 12, fill: "#5b6577" }} width={52} />
                <Tooltip labelFormatter={(v) => `Risk ${v} to ${Number(v) === 90 ? 100 : Number(v) + 9}`} />
                <Bar dataKey="count" name="Transactions" fill="#0b5d6b" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="muted small">Square-root scale, so the few high scores stay visible.</p>
        </Panel>
        <Panel title="Review outcomes (kept separate from model metrics)">
          <table className="table">
            <tbody>
              <tr><td>Alerts still open</td><td className="num">{o.alerts_open.toLocaleString()}</td></tr>
              <tr><td>Alerts reviewed and closed</td><td className="num">{o.alerts_reviewed.toLocaleString()}</td></tr>
              <tr><td>Closed as explained or legitimate</td><td className="num">{o.alerts_closed_as_benign.toLocaleString()}</td></tr>
              <tr><td>Share of reviewed alerts that were benign</td><td className="num">{pct(o.benign_rate_among_reviewed)}</td></tr>
              <tr><td>Investigations confirming suspicious activity</td><td className="num">{o.cases_confirmed.toLocaleString()}</td></tr>
            </tbody>
          </table>
          <p className="disclaimer">{o.label_coverage_note}</p>
        </Panel>
      </div>
      {history.data && history.data.length > 1 && (
        <Panel title="Earlier drift snapshots" flush>
          <table className="table">
            <thead><tr><th>Computed</th><th>Window</th><th className="num">Score PSI</th><th className="num">Features that moved</th><th className="num">Transactions</th></tr></thead>
            <tbody>
              {history.data.map((s) => (
                <tr key={s.id}>
                  <td>{when(s.created_at)}</td>
                  <td>{day(s.window_start)} to {day(s.window_end)}</td>
                  <td className="num">{s.score_psi?.toFixed(3) ?? "—"}</td>
                  <td className="num">{Object.values(s.feature_psi).filter((f) => f.status !== "stable").length}</td>
                  <td className="num">{s.prediction_count.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </>
  );
}
