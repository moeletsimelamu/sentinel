import type { ReactNode } from "react";

import { errorMessage } from "../api/client";

const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Severity is shown by text and bar count, never by colour alone. */
export function SeverityBadge({ level }: { level: string }) {
  const rank = Math.max(0, SEVERITIES.indexOf(level as Severity));
  return (
    <span className={`sev ${level}`}>
      <span className="sev-bars" aria-hidden="true">
        {SEVERITIES.map((s, i) => (
          <i key={s} className={i <= rank ? "on" : undefined} />
        ))}
      </span>
      {level.charAt(0).toUpperCase() + level.slice(1)}
    </span>
  );
}

export function Status({ value }: { value: string }) {
  return <span className={`status ${value}`}>{humanize(value)}</span>;
}

export function humanize(value: string): string {
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function Ref({ children }: { children: ReactNode }) {
  return <span className="mono">{children}</span>;
}

export function money(amount: string | number, currency: string): string {
  const value = typeof amount === "string" ? Number(amount) : amount;
  return `${currency} ${value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

export function day(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-ZA", { dateStyle: "medium", timeZone: "UTC" });
}

export function PageHead({ title, intro, children }: { title: string; intro?: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {intro && <p>{intro}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </header>
  );
}

export function Panel({ title, actions, children, flush }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          {typeof title === "string" ? <h2>{title}</h2> : title}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={flush ? undefined : "panel-body"}>{children}</div>
    </section>
  );
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="notice error" role="alert">
      {errorMessage(error)}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Loading() {
  return <div className="empty" aria-busy="true">Loading…</div>;
}

export function Figures({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <div className="figures">
      {items.map((f) => (
        <div className="figure" key={f.label}>
          <div className="value">{f.value}</div>
          <div className="label">{f.label}</div>
        </div>
      ))}
    </div>
  );
}

export type Contribution = { feature: string; value: number; contribution: number };

/** Signed model contributions; bars grow right (raised the score) or left (lowered it). */
export function ContributionBars({ items, space }: { items: Contribution[]; space?: string }) {
  if (!items.length) return <p className="muted">No model explanation for this assessment.</p>;
  const max = Math.max(...items.map((c) => Math.abs(c.contribution))) || 1;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="contrib" role="list" aria-label="Model feature contributions">
        {items.map((c) => {
          const width = `${(Math.abs(c.contribution) / max) * 50}%`;
          const up = c.contribution > 0;
          return (
            <div role="listitem" key={c.feature} style={{ display: "contents" }}>
              <span>{featureLabel(c.feature)}</span>
              <span className="bar" aria-hidden="true">
                <span className={up ? "up" : "down"} style={{ width }} />
              </span>
              <span className="num">
                {up ? "+" : "−"}
                {Math.abs(c.contribution).toFixed(3)}
              </span>
            </div>
          );
        })}
      </div>
      {space && <p className="disclaimer">Contributions to the {space}; they indicate what was unusual, not proof of anything.</p>}
    </div>
  );
}

const FEATURE_LABELS: Record<string, string> = {
  log_amount_zar: "Amount",
  log_amount_vs_cust_median_90d: "Amount vs customer's usual",
  amount_vs_category_p95: "Amount vs category norm",
  is_new_device_90d: "New device",
  is_new_city_90d: "New city",
  is_new_category_90d: "New merchant category",
  log_secs_since_prev_txn: "Time since previous transaction",
  log_implied_speed_kmh: "Implied travel speed",
  log_km_from_prev_txn: "Distance from previous",
  failed_count_24h: "Failed attempts in 24h",
  txn_count_1h: "Transactions in the last hour",
  txn_count_24h: "Transactions in 24h",
  hour_rarity_cust: "Unusual hour for customer",
  channel_online: "Online channel",
  channel_card_present: "Card-present channel",
  channel_mobile_app: "Mobile app channel",
  high_risk_category: "High-risk category",
  outflow_vs_inflow_24h: "Outflow vs money just received",
  history_span_days_90d: "Customer history length",
};

export function featureLabel(feature: string): string {
  return FEATURE_LABELS[feature] ?? humanize(feature);
}

export type TimelineEvent = { id: number; event_type: string; created_at: string; actor_id: string | null; payload: Record<string, unknown> };

export function Timeline<E extends TimelineEvent>({ events, describe }: { events: E[]; describe?: (e: E) => ReactNode }) {
  if (!events.length) return <p className="muted">Nothing has happened yet.</p>;
  return (
    <ol className="timeline">
      {events.map((e) => (
        <li key={e.id}>
          <div className="row spread">
            <strong>{humanize(e.event_type)}</strong>
            <span className="muted">{when(e.created_at)}</span>
          </div>
          {describe?.(e)}
          {!e.actor_id && <span className="muted">by the system</span>}
        </li>
      ))}
    </ol>
  );
}
