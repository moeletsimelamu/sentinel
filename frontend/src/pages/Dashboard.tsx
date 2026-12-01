import { useQuery } from "@tanstack/react-query";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { api } from "../api/client";
import { day, ErrorNotice, Figures, humanize, Loading, PageHead, Panel, SeverityBadge } from "../components/ui";

type Overview = {
  transactions_total: number;
  data_as_of: string | null;
  imports_total: number;
  alerts_by_status: Record<string, number>;
  open_alerts_by_severity: Record<string, number>;
  cases_by_status: Record<string, number>;
  case_outcomes: Record<string, number>;
  risk_categories: Record<string, number>;
  top_rules: { rule: string; hits: number }[];
  daily: { date: string; transactions: number; alerts: number }[];
};

const OPEN = ["new", "assigned", "in_review"];
const SEVERITIES = ["critical", "high", "medium", "low"];

export function Dashboard() {
  const { data, error, isLoading } = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/reports/overview") });
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNotice error={error} />;

  const openAlerts = OPEN.reduce((n, s) => n + (data.alerts_by_status[s] ?? 0), 0);
  const openCases = (data.cases_by_status.open ?? 0) + (data.cases_by_status.in_progress ?? 0) + (data.cases_by_status.pending_review ?? 0);
  const totalRisk = Object.values(data.risk_categories).reduce((a, b) => a + b, 0) || 1;

  return (
    <div className="stack">
      <PageHead
        title="Overview"
        intro={`Activity up to ${day(data.data_as_of)} (data time). Alerts are items flagged for review, not findings.`}
      />
      <Figures
        items={[
          { label: "Transactions ingested", value: data.transactions_total.toLocaleString() },
          { label: "Open alerts", value: openAlerts.toLocaleString() },
          { label: "Awaiting second review", value: (data.cases_by_status.pending_review ?? 0).toLocaleString() },
          { label: "Open investigations", value: openCases.toLocaleString() },
          { label: "Imports", value: data.imports_total.toLocaleString() },
        ]}
      />
      <Panel title="Last 30 days of activity">
        <div style={{ width: "100%", height: 260 }} aria-label="Transactions and alerts per day">
          <ResponsiveContainer>
            <ComposedChart data={data.daily} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="#d2d6cf" vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} tick={{ fontSize: 12, fill: "#5b6577" }} interval={4} />
              <YAxis yAxisId="t" tick={{ fontSize: 12, fill: "#5b6577" }} width={48} />
              <YAxis yAxisId="a" orientation="right" tick={{ fontSize: 12, fill: "#5b6577" }} width={36} />
              <Tooltip />
              <Bar yAxisId="t" dataKey="transactions" name="Transactions" fill="#c9cec5" />
              <Line yAxisId="a" dataKey="alerts" name="Alerts" stroke="#0b5d6b" strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Panel>
      <div className="grid-3">
        <Panel title="Open alerts by severity">
          <table className="table">
            <tbody>
              {SEVERITIES.map((s) => (
                <tr key={s}>
                  <td><SeverityBadge level={s} /></td>
                  <td className="num">{(data.open_alerts_by_severity[s] ?? 0).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Latest risk category per transaction">
          <table className="table">
            <tbody>
              {SEVERITIES.map((s) => (
                <tr key={s}>
                  <td>{humanize(s)}</td>
                  <td className="num">{(data.risk_categories[s] ?? 0).toLocaleString()}</td>
                  <td className="num muted">{(((data.risk_categories[s] ?? 0) / totalRisk) * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Case outcomes">
          {Object.keys(data.case_outcomes).length === 0 ? (
            <p className="muted">No investigations closed yet.</p>
          ) : (
            <table className="table">
              <tbody>
                {Object.entries(data.case_outcomes).map(([k, v]) => (
                  <tr key={k}>
                    <td>{humanize(k)}</td>
                    <td className="num">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
      <Panel title="Rules triggered most often (latest assessments)">
        <table className="table">
          <thead>
            <tr><th>Rule</th><th className="num">Transactions</th></tr>
          </thead>
          <tbody>
            {data.top_rules.map((r) => (
              <tr key={r.rule}>
                <td className="mono">{r.rule}</td>
                <td className="num">{r.hits.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
