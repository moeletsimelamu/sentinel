// API client. The access token lives in memory only (never localStorage); the refresh
// token is an HttpOnly cookie scoped to /api/v1/auth, sent automatically by the browser.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let onSessionEnded: () => void = () => {};

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function onSessionExpired(handler: () => void): void {
  onSessionEnded = handler;
}

type Options = { method?: string; body?: unknown; raw?: BodyInit; contentType?: string };

async function send(path: string, opts: Options): Promise<Response> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
    headers["Content-Type"] = opts.contentType ?? "text/csv";
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  return fetch(`/api/v1${path}`, {
    method: opts.method ?? (body ? "POST" : "GET"),
    headers,
    body,
    credentials: "same-origin",
  });
}

let inflight: Promise<TokenResponse | null> | null = null;

/**
 * Exchange the refresh cookie for a new access token. Refresh tokens rotate and reuse is
 * treated as theft, so concurrent callers (several 401s at once, or React StrictMode running
 * the session-restore effect twice) must share one request rather than each sending the cookie.
 */
export function refreshSession(): Promise<TokenResponse | null> {
  inflight ??= (async () => {
    const resp = await fetch("/api/v1/auth/refresh", { method: "POST", credentials: "same-origin" });
    if (!resp.ok) return null;
    const data = (await resp.json()) as TokenResponse;
    setAccessToken(data.access_token);
    return data;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function errorFrom(resp: Response): Promise<ApiError> {
  try {
    const data = (await resp.json()) as { error?: { code: string; message: string; details?: unknown } };
    if (data.error) return new ApiError(resp.status, data.error.code, data.error.message, data.error.details);
  } catch {
    /* not JSON */
  }
  return new ApiError(resp.status, "http_error", `Request failed (${resp.status})`);
}

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  let resp = await send(path, opts);
  if (resp.status === 401 && !path.startsWith("/auth/")) {
    if ((await refreshSession()) !== null) {
      resp = await send(path, opts);
    } else {
      onSessionEnded();
    }
  }
  if (!resp.ok) throw await errorFrom(resp);
  if (resp.status === 204) return undefined as T;
  const type = resp.headers.get("content-type") ?? "";
  return (type.includes("application/json") ? await resp.json() : await resp.text()) as T;
}

export type Me = {
  id: string;
  email: string;
  full_name: string;
  role: "admin" | "analyst" | "auditor";
  permissions: string[];
};

export type TokenResponse = { access_token: string; expires_at: string; user: Me };

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "stale_version") return "Someone else changed this item. It has been reloaded — check it and try again.";
    return err.message;
  }
  return "Something went wrong reaching the server. Check your connection and try again.";
}
