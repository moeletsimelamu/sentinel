import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "./App";
import { renderWithProviders } from "./test/render";
import { fakeApi, json, person } from "./test/server";

afterEach(() => vi.unstubAllGlobals());

const emptyOffsetPage = { items: [], total: 0, limit: 50, offset: 0 };

describe("sign-in", () => {
  it("shows the reason from the API when sign-in fails", async () => {
    fakeApi(null, {
      "POST /auth/login": () => json({ error: { code: "invalid_credentials", message: "Email or password is incorrect" } }, 401),
    });
    renderWithProviders(<App />);
    await userEvent.type(await screen.findByLabelText("Email"), "analyst@example.test");
    await userEvent.type(screen.getByLabelText("Password"), "wrong-password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Email or password is incorrect");
  });

  it("does not send a failed login through the token-refresh retry", async () => {
    const { calls } = fakeApi(null, {
      "POST /auth/login": () => json({ error: { code: "invalid_credentials", message: "nope" } }, 401),
    });
    renderWithProviders(<App />);
    await userEvent.type(await screen.findByLabelText("Email"), "a@example.test");
    await userEvent.type(screen.getByLabelText("Password"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    // Only the session-restore refresh on page load; none triggered by the failed login.
    expect(calls.filter((c) => c === "POST /auth/refresh")).toHaveLength(1);
  });
});

describe("navigation by role", () => {
  const navLinks = async () => {
    const nav = await screen.findByRole("navigation", { name: "Main" });
    return within(nav).getAllByRole("link").map((a) => a.textContent);
  };

  it("gives auditors read-only areas and the audit log, but not user management", async () => {
    fakeApi(person("auditor"), { "GET /audit-log": () => ({ items: [], next_cursor: null }) });
    renderWithProviders(<App />, "/audit");
    const links = await navLinks();
    expect(links).toContain("Audit log");
    expect(links).toContain("Investigations");
    expect(links).not.toContain("Users");
  });

  it("hides the audit log and user management from analysts", async () => {
    fakeApi(person("analyst"), { "GET /cases": () => emptyOffsetPage });
    renderWithProviders(<App />, "/cases");
    const links = await navLinks();
    expect(links).toContain("Alerts");
    expect(links).not.toContain("Audit log");
    expect(links).not.toContain("Users");
  });

  it("blocks a page the role cannot use, even by direct URL", async () => {
    fakeApi(person("analyst"));
    renderWithProviders(<App />, "/users");
    expect(await screen.findByText("Your role does not include access to this page.")).toBeInTheDocument();
  });

  it("hides the upload form from auditors", async () => {
    fakeApi(person("auditor"), { "GET /imports": () => emptyOffsetPage });
    renderWithProviders(<App />, "/data");
    expect(await screen.findByText("Nothing has been imported yet.")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Upload CSV" })).not.toBeInTheDocument();
  });

  it("shows the upload form to analysts", async () => {
    fakeApi(person("analyst"), { "GET /imports": () => emptyOffsetPage });
    renderWithProviders(<App />, "/data");
    expect(await screen.findByRole("form", { name: "Upload CSV" })).toBeInTheDocument();
  });
});
