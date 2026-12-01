import { useState, type FormEvent, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";

import { useAuth } from "./auth/AuthContext";
import { Shell } from "./components/Shell";
import { Empty, ErrorNotice, Loading } from "./components/ui";
import { AlertQueue } from "./pages/AlertQueue";
import { AuditLog } from "./pages/AuditLog";
import { CaseList, CaseWorkspace } from "./pages/Cases";
import { Dashboard } from "./pages/Dashboard";
import { DataImports } from "./pages/DataImports";
import { Models } from "./pages/Models";
import { RulesAndScoring } from "./pages/RulesAndScoring";
import { TransactionDetail, Transactions } from "./pages/Transactions";
import { Users } from "./pages/Users";

export function App() {
  const { user, ready } = useAuth();
  if (!ready) return <Loading />;
  if (!user) return <Login />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Guard permission="reports:read" fallback="/alerts"><Dashboard /></Guard>} />
        <Route path="alerts" element={<Guard permission="alerts:read"><AlertQueue /></Guard>} />
        <Route path="alerts/:alertId" element={<Guard permission="alerts:read"><AlertQueue /></Guard>} />
        <Route path="cases" element={<Guard permission="cases:read"><CaseList /></Guard>} />
        <Route path="cases/:caseId" element={<Guard permission="cases:read"><CaseWorkspace /></Guard>} />
        <Route path="transactions" element={<Guard permission="transactions:read"><Transactions /></Guard>} />
        <Route path="transactions/:transactionId" element={<Guard permission="transactions:read"><TransactionDetail /></Guard>} />
        <Route path="data" element={<Guard permission="transactions:read"><DataImports /></Guard>} />
        <Route path="models" element={<Guard permission="models:read"><Models /></Guard>} />
        <Route path="rules" element={<Guard permission="rules:read"><RulesAndScoring /></Guard>} />
        <Route path="users" element={<Guard permission="users:manage"><Users /></Guard>} />
        <Route path="audit" element={<Guard permission="audit:read"><AuditLog /></Guard>} />
        <Route path="*" element={<Empty>That page does not exist. Use the menu on the left.</Empty>} />
      </Route>
    </Routes>
  );
}

function Guard({ permission, fallback, children }: { permission: string; fallback?: string; children: ReactNode }) {
  const { can } = useAuth();
  const location = useLocation();
  if (can(permission)) return <>{children}</>;
  if (fallback) return <Navigate to={fallback} replace state={{ from: location }} />;
  return <Empty>Your role does not include access to this page.</Empty>;
}

export function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form onSubmit={submit} aria-label="Sign in">
        <div>
          <div className="title">Sentinel</div>
          <p className="muted">Fraud detection and investigation console. Synthetic data only.</p>
        </div>
        <ErrorNotice error={error} />
        <label className="field">
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
