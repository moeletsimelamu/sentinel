import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { ErrorNotice, humanize, Loading, PageHead, Panel, SeverityBadge, Status, when } from "../components/ui";
import { ActionForm } from "./AlertQueue";

type RuleVersion = {
  id: string;
  version: number;
  params: Record<string, unknown>;
  weight: number;
  severity: string;
  force_alert: boolean;
  is_active: boolean;
  change_reason: string;
  created_at: string;
};
type Rule = { code: string; name: string; description: string; category: string; current: RuleVersion };
type ScoringConfig = {
  id: string;
  version: number;
  w_rule: number;
  w_model: number;
  rule_cap: number;
  bands: { name: string; min_score: number }[];
  alert_threshold: number;
  is_active: boolean;
  change_reason: string;
  created_at: string;
};

export function RulesAndScoring() {
  const rules = useQuery({ queryKey: ["rules"], queryFn: () => api<Rule[]>("/rules") });
  return (
    <div className="stack">
      <PageHead
        title="Rules and scoring"
        intro="Detection rules and the formula that combines them with the model. Every change creates a new version with a reason, and only applies to transactions scored afterwards."
      />
      <ScoringPanel />
      <ErrorNotice error={rules.error} />
      <Panel title="Detection rules" flush>
        {rules.isLoading ? <Loading /> : <RuleTable rules={rules.data ?? []} />}
      </Panel>
    </div>
  );
}

function RuleTable({ rules }: { rules: Rule[] }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Rule</th><th>Category</th><th className="num">Version</th><th className="num">Weight</th><th>Severity</th><th>Always review</th><th>Status</th><th>Parameters</th>
          {can("rules:configure") && <th />}
        </tr>
      </thead>
      <tbody>
        {rules.map((r) => (
          <RuleRow key={r.code} rule={r} editing={editing === r.code} onEdit={() => setEditing(editing === r.code ? null : r.code)} onDone={() => setEditing(null)} />
        ))}
      </tbody>
    </table>
  );
}

function RuleRow({ rule: r, editing, onEdit, onDone }: { rule: Rule; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const v = r.current;

  async function save(f: FormData) {
    let params: unknown;
    try {
      params = JSON.parse(String(f.get("params")));
    } catch {
      setError(new Error("Parameters must be valid JSON."));
      return;
    }
    try {
      await api(`/rules/${r.code}/versions`, {
        method: "POST",
        body: {
          expected_version: v.version,
          change_reason: f.get("change_reason"),
          weight: Number(f.get("weight")),
          severity: f.get("severity"),
          force_alert: f.get("force_alert") === "on",
          is_active: f.get("is_active") === "on",
          params,
        },
      });
      setError(null);
      onDone();
      void qc.invalidateQueries({ queryKey: ["rules"] });
    } catch (err) {
      setError(err);
      void qc.invalidateQueries({ queryKey: ["rules"] });
    }
  }

  return (
    <>
      <tr>
        <td>
          <strong>{r.name}</strong> <span className="mono small muted">{r.code}</span>
          <div className="muted small">{r.description}</div>
        </td>
        <td>{humanize(r.category)}</td>
        <td className="num">{v.version}</td>
        <td className="num">{v.weight}</td>
        <td><SeverityBadge level={v.severity} /></td>
        <td>{v.force_alert ? "Yes" : "No"}</td>
        <td><Status value={v.is_active ? "active" : "inactive"} /></td>
        <td className="mono small">{Object.entries(v.params).map(([k, val]) => `${k}=${JSON.stringify(val)}`).join(", ")}</td>
        {can("rules:configure") && (
          <td><button className="btn link" type="button" onClick={onEdit}>{editing ? "Cancel" : "Change"}</button></td>
        )}
      </tr>
      {editing && (
        <tr>
          <td colSpan={9}>
            {error instanceof Error && !("status" in error) ? <div className="notice error" role="alert">{error.message}</div> : <ErrorNotice error={error} />}
            <ActionForm label="Save new version" onCancel={onDone} onSubmit={(f) => void save(f)}>
              <div className="filters">
                <label className="field">Weight<input name="weight" type="number" min={0} max={100} defaultValue={v.weight} required /></label>
                <label className="field">
                  Severity
                  <select name="severity" defaultValue={v.severity}>
                    {["low", "medium", "high", "critical"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
                  </select>
                </label>
                <label className="check"><input name="force_alert" type="checkbox" defaultChecked={v.force_alert} /> Always send for review</label>
                <label className="check"><input name="is_active" type="checkbox" defaultChecked={v.is_active} /> Active</label>
              </div>
              <label className="field">
                Parameters (JSON)
                <textarea name="params" className="mono" defaultValue={JSON.stringify(v.params, null, 2)} />
                <span className="hint">Validated against the rule's schema on save.</span>
              </label>
              <label className="field">Reason for the change<textarea name="change_reason" required minLength={10} maxLength={500} /></label>
            </ActionForm>
          </td>
        </tr>
      )}
    </>
  );
}

function ScoringPanel() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const active = useQuery({ queryKey: ["scoring-config"], queryFn: () => api<ScoringConfig>("/scoring-config") });
  const history = useQuery({ queryKey: ["scoring-configs"], queryFn: () => api<ScoringConfig[]>("/scoring-configs") });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const c = active.data;

  async function save(f: FormData) {
    if (!c) return;
    const bands = c.bands.map((b) => ({ name: b.name, min_score: Number(f.get(`band_${b.name}`)) }));
    try {
      await api("/scoring-configs", {
        method: "POST",
        body: {
          expected_version: c.version,
          w_rule: Number(f.get("w_rule")),
          rule_cap: Number(f.get("rule_cap")),
          alert_threshold: Number(f.get("alert_threshold")),
          bands,
          change_reason: f.get("change_reason"),
        },
      });
      setEditing(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["scoring-config"] });
      void qc.invalidateQueries({ queryKey: ["scoring-configs"] });
    } catch (err) {
      setError(err);
    }
  }

  if (active.isLoading) return <Panel><Loading /></Panel>;
  if (active.error || !c) return <ErrorNotice error={active.error} />;
  return (
    <Panel
      title={<h2>Scoring formula, version {c.version}</h2>}
      actions={can("scoring:configure") && !editing && <button className="btn" type="button" onClick={() => setEditing(true)}>Change</button>}
    >
      <div className="stack">
        <p className="formula">
          Risk score = round({c.w_rule.toFixed(2)} × rule score + {c.w_model.toFixed(2)} × 100 × model probability)
        </p>
        <p className="muted small">
          Rule score is the sum of triggered rule weights, capped at {c.rule_cap}. Transactions scoring {c.alert_threshold} or more,
          or matching an always-review rule, raise an alert. Without an active model, the rule score is used on its own.
        </p>
        <div className="row">
          {c.bands.map((b, i) => (
            <span key={b.name} className="band">
              <strong>{humanize(b.name)}</strong> {b.min_score} to {(c.bands[i + 1]?.min_score ?? 101) - 1}
            </span>
          ))}
        </div>
        <p className="muted small">Changed {when(c.created_at)}: {c.change_reason}</p>
        <ErrorNotice error={error} />
        {editing && (
          <ActionForm label="Save new version" onCancel={() => setEditing(false)} onSubmit={(f) => void save(f)}>
            <div className="filters">
              <label className="field">
                Rule weight
                <input name="w_rule" type="number" min={0} max={1} step={0.05} defaultValue={c.w_rule} required />
                <span className="hint">Model weight is 1 minus this.</span>
              </label>
              <label className="field">Rule score cap<input name="rule_cap" type="number" min={1} max={100} defaultValue={c.rule_cap} required /></label>
              <label className="field">Alert threshold<input name="alert_threshold" type="number" min={1} max={100} defaultValue={c.alert_threshold} required /></label>
              {c.bands.map((b, i) => (
                <label key={b.name} className="field">
                  {humanize(b.name)} starts at
                  <input name={`band_${b.name}`} type="number" min={0} max={100} defaultValue={b.min_score} readOnly={i === 0} required />
                </label>
              ))}
            </div>
            <label className="field">Reason for the change<textarea name="change_reason" required minLength={10} maxLength={500} /></label>
          </ActionForm>
        )}
        {history.data && history.data.length > 1 && (
          <details>
            <summary>Earlier versions</summary>
            <table className="table">
              <thead><tr><th className="num">Version</th><th>Created</th><th className="num">Rule weight</th><th className="num">Threshold</th><th>Reason</th></tr></thead>
              <tbody>
                {history.data.map((h) => (
                  <tr key={h.id}>
                    <td className="num">{h.version}</td><td>{when(h.created_at)}</td><td className="num">{h.w_rule.toFixed(2)}</td>
                    <td className="num">{h.alert_threshold}</td><td>{h.change_reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>
    </Panel>
  );
}
