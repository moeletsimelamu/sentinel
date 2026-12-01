import { NavLink, Outlet } from "react-router";

import { useAuth } from "../auth/AuthContext";
import { humanize } from "./ui";

const NAV: { to: string; label: string; permission: string }[] = [
  { to: "/", label: "Overview", permission: "reports:read" },
  { to: "/alerts", label: "Alerts", permission: "alerts:read" },
  { to: "/cases", label: "Investigations", permission: "cases:read" },
  { to: "/transactions", label: "Transactions", permission: "transactions:read" },
  { to: "/data", label: "Data imports", permission: "transactions:read" },
  { to: "/models", label: "Models & drift", permission: "models:read" },
  { to: "/rules", label: "Rules & scoring", permission: "rules:read" },
  { to: "/users", label: "Users", permission: "users:manage" },
  { to: "/audit", label: "Audit log", permission: "audit:read" },
];

export function Shell() {
  const { user, can, logout } = useAuth();
  return (
    <div className="shell">
      <aside className="rail">
        <div className="wordmark">
          Sentinel
          <small>Synthetic data — simulation only</small>
        </div>
        <nav className="nav" aria-label="Main">
          {NAV.filter((n) => can(n.permission)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="rail-foot">
          <span>
            {user?.full_name}
            <br />
            {humanize(user?.role ?? "")}
          </span>
          <button className="btn link" type="button" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
