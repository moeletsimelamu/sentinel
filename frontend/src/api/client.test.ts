import { fakeApi, json, person } from "../test/server";
import { api, ApiError, refreshSession, setAccessToken } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(null);
});

it("refreshes once on 401 and retries the request with the new token", async () => {
  let attempts = 0;
  const { fn } = fakeApi(person("analyst"), {
    "GET /alerts": (init) => {
      attempts += 1;
      const auth = new Headers(init?.headers).get("Authorization");
      return auth === "Bearer t" ? { items: [], next_cursor: null } : json({ error: { code: "unauthenticated", message: "expired" } }, 401);
    },
  });
  setAccessToken("old");
  await expect(api("/alerts")).resolves.toEqual({ items: [], next_cursor: null });
  expect(attempts).toBe(2);
  expect(fn.mock.calls.filter(([u]) => String(u).endsWith("/auth/refresh"))).toHaveLength(1);
});

it("shares one refresh request between concurrent callers (refresh tokens rotate)", async () => {
  const { fn } = fakeApi(person("analyst"));
  const [a, b] = await Promise.all([refreshSession(), refreshSession()]);
  expect(a?.user.role).toBe("analyst");
  expect(b).toBe(a);
  expect(fn).toHaveBeenCalledTimes(1);
});

it("surfaces API errors with their code", async () => {
  fakeApi(person("analyst"), {
    "POST /alerts/x/claim": () => json({ error: { code: "invalid_transition", message: "Already claimed" } }, 409),
  });
  setAccessToken("t");
  const err = await api("/alerts/x/claim", { method: "POST", body: { version: 1 } }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).code).toBe("invalid_transition");
});

it("sends CSV uploads as the raw request body", async () => {
  const { fn } = fakeApi(person("analyst"), { "POST /imports": () => ({ id: "b1" }) });
  setAccessToken("t");
  await api("/imports", { method: "POST", raw: "a,b\n1,2\n" });
  const init = fn.mock.calls[0]?.[1];
  expect(new Headers(init?.headers).get("Content-Type")).toBe("text/csv");
  expect(init?.body).toBe("a,b\n1,2\n");
});
