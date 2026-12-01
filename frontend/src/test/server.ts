import { vi } from "vitest";

import type { Me } from "../api/client";

type Handler = (init: RequestInit | undefined, url: URL) => unknown;

export const ROLE_PERMISSIONS: Record<Me["role"], string[]> = {
  admin: [
    "users:manage", "rules:read", "rules:configure", "scoring:configure", "models:read", "models:activate",
    "transactions:read", "ingestion:import", "detection:run", "alerts:read", "alerts:assign_others",
    "cases:read", "audit:read", "reports:read",
  ],
  analyst: [
    "rules:read", "models:read", "transactions:read", "ingestion:import", "detection:run", "alerts:read",
    "alerts:work", "cases:read", "cases:work", "reports:read",
  ],
  auditor: ["rules:read", "models:read", "transactions:read", "alerts:read", "cases:read", "audit:read", "reports:read"],
};

export function person(role: Me["role"]): Me {
  return { id: `${role}-id`, email: `${role}@example.test`, full_name: `Test ${role}`, role, permissions: ROLE_PERMISSIONS[role] };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/**
 * Stub fetch with a fake API. `signedIn` decides what the session-restoring refresh returns;
 * `routes` maps "METHOD /path" (no /api/v1 prefix, no query string) to a handler.
 */
export function fakeApi(signedIn: Me | null, routes: Record<string, Handler> = {}) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const key = `${(init?.method ?? "GET").toUpperCase()} ${path}`;
    calls.push(key);
    if (key === "POST /auth/refresh" && !(key in routes)) {
      return signedIn
        ? json({ access_token: "t", expires_at: "2099-01-01T00:00:00Z", user: signedIn })
        : json({ error: { code: "unauthenticated", message: "No session" } }, 401);
    }
    const handler = routes[key];
    if (!handler) return json({ error: { code: "not_found", message: `No fake for ${key}` } }, 404);
    const result = handler(init, url);
    return result instanceof Response ? result : json(result);
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}
