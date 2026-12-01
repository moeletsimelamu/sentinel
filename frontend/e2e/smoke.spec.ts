import { expect, test, type Page } from "@playwright/test";

/**
 * One smoke path per role against the dev stack. Requires the demo users
 * (`python -m sentinel.cli seed-demo-users`) and SENTINEL_DEMO_PASSWORD set to their password.
 */
const PASSWORD = process.env.SENTINEL_DEMO_PASSWORD;

test.skip(!PASSWORD, "Set SENTINEL_DEMO_PASSWORD to the demo users' password");

async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

test("admin manages users, models and reads the audit log", async ({ page }) => {
  await signIn(page, "admin@sentinel.local");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("Transactions ingested")).toBeVisible();

  await nav(page).getByRole("link", { name: "Users" }).click();
  await expect(page.getByRole("cell", { name: "Ari Analyst" })).toBeVisible();

  await nav(page).getByRole("link", { name: "Models & drift" }).click();
  await expect(page.getByRole("heading", { name: "Model registry" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Input and score drift" })).toBeVisible();

  await nav(page).getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("cell", { name: "auth.login_succeeded" }).first()).toBeVisible();

  // Admins configure but do not adjudicate alerts.
  await nav(page).getByRole("link", { name: "Alerts" }).click();
  await expect(page.getByRole("heading", { name: "Alert queue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Claim" })).toHaveCount(0);
});

test("analyst works the alert queue and sees investigations", async ({ page }) => {
  await signIn(page, "analyst@sentinel.local");
  await expect(nav(page).getByRole("link", { name: "Users" })).toHaveCount(0);
  await expect(nav(page).getByRole("link", { name: "Audit log" })).toHaveCount(0);

  await nav(page).getByRole("link", { name: "Alerts" }).click();
  await expect(page.getByRole("heading", { name: "Alert queue" })).toBeVisible();
  const queue = page.getByRole("listbox", { name: "Alerts" });
  if ((await queue.getByRole("option").count()) > 1) {
    const first = await queue.getByRole("option", { selected: true }).textContent();
    await page.keyboard.press("j");
    await expect(queue.getByRole("option", { selected: true })).not.toHaveText(first ?? "");
    await expect(page.getByText("Why it was flagged").first()).toBeVisible();
  }

  await nav(page).getByRole("link", { name: "Investigations" }).click();
  await expect(page.getByRole("heading", { name: "Investigations" })).toBeVisible();

  await nav(page).getByRole("link", { name: "Data imports" }).click();
  await expect(page.getByRole("form", { name: "Upload CSV" })).toBeVisible();

  await nav(page).getByRole("link", { name: "Transactions" }).click();
  await expect(page.getByRole("form", { name: "Filter transactions" })).toBeVisible();
});

test("auditor reads everything but changes nothing", async ({ page }) => {
  await signIn(page, "auditor@sentinel.local");
  await expect(nav(page).getByRole("link", { name: "Audit log" })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Users" })).toHaveCount(0);

  await nav(page).getByRole("link", { name: "Data imports" }).click();
  await expect(page.getByRole("heading", { name: "Data imports" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Upload CSV" })).toHaveCount(0);

  await nav(page).getByRole("link", { name: "Rules & scoring" }).click();
  await expect(page.getByText(/Risk score = round/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Change" })).toHaveCount(0);

  await nav(page).getByRole("link", { name: "Models & drift" }).click();
  await expect(page.getByRole("button", { name: "Compute drift now" })).toHaveCount(0);

  await page.goto("/users");
  await expect(page.getByText("Your role does not include access to this page.")).toBeVisible();
});
