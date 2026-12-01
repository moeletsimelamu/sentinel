import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api } from "../api/client";
import type { OffsetPage } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ErrorNotice, humanize, Loading, PageHead, Panel, Status, when } from "../components/ui";
import { ActionForm } from "./AlertQueue";

type User = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  is_locked: boolean;
  grants: string[];
  last_login_at: string | null;
  created_at: string;
  version: number;
};

const ROLES = ["analyst", "auditor", "admin"];
const LEAD = "alerts:assign_others";

export function Users() {
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: ["users"], queryFn: () => api<OffsetPage<User>>("/users?limit=200") });
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      setActionError(null);
      setCreating(false);
    } catch (err) {
      setActionError(err);
    } finally {
      void qc.invalidateQueries({ queryKey: ["users"] });
      void qc.invalidateQueries({ queryKey: ["analysts"] });
    }
  }

  return (
    <div className="stack">
      <PageHead title="Users" intro="People who can sign in, and what their role lets them do. Lead analysts can assign work to others and reopen alerts.">
        {!creating && <button className="btn primary" type="button" onClick={() => setCreating(true)}>Add user</button>}
      </PageHead>
      <ErrorNotice error={actionError} />
      {creating && (
        <Panel title="New user">
          <ActionForm
            label="Create user"
            onCancel={() => setCreating(false)}
            onSubmit={(f) =>
              void act(() =>
                api("/users", {
                  method: "POST",
                  body: { email: f.get("email"), full_name: f.get("full_name"), role: f.get("role"), password: f.get("password") },
                }),
              )
            }
          >
            <div className="filters">
              <label className="field">Full name<input name="full_name" required maxLength={120} /></label>
              <label className="field">Work email<input name="email" type="email" required autoComplete="off" /></label>
              <label className="field">
                Role
                <select name="role" defaultValue="analyst">
                  {ROLES.map((r) => <option key={r} value={r}>{humanize(r)}</option>)}
                </select>
              </label>
              <label className="field">
                Initial password
                <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
                <span className="hint">At least 12 characters. Share it with the person directly.</span>
              </label>
            </div>
          </ActionForm>
        </Panel>
      )}
      <ErrorNotice error={error} />
      <Panel flush>
        {isLoading ? (
          <Loading />
        ) : (
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th /></tr>
            </thead>
            <tbody>
              {data?.items.map((u) => {
                const lead = u.grants.includes(LEAD);
                return (
                  <tr key={u.id}>
                    <td>
                      {u.full_name}
                      {lead && <span className="muted small"> lead analyst</span>}
                    </td>
                    <td>{u.email}</td>
                    <td>{humanize(u.role)}</td>
                    <td>
                      <Status value={!u.is_active ? "deactivated" : u.is_locked ? "locked" : "active"} />
                    </td>
                    <td>{when(u.last_login_at)}</td>
                    <td className="row">
                      {u.id !== me?.id && (
                        <button
                          className={`btn link${u.is_active ? " danger" : ""}`}
                          type="button"
                          onClick={() => void act(() => api(`/users/${u.id}`, { method: "PATCH", body: { version: u.version, is_active: !u.is_active } }))}
                        >
                          {u.is_active ? "Deactivate" : "Reactivate"}
                        </button>
                      )}
                      {u.role === "analyst" && (
                        <button
                          className="btn link"
                          type="button"
                          onClick={() =>
                            void act(() =>
                              lead
                                ? api(`/users/${u.id}/grants/${encodeURIComponent(LEAD)}?version=${u.version}`, { method: "DELETE" })
                                : api(`/users/${u.id}/grants`, { method: "POST", body: { version: u.version, permission: LEAD } }),
                            )
                          }
                        >
                          {lead ? "Remove lead role" : "Make lead analyst"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
