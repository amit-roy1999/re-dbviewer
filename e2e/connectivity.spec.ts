import { test, expect } from "./fixtures";
import { lastInvokes } from "./helpers";
import type { Page } from "@playwright/test";

async function newConn(page: Page, engine: string) {
  await page.goto("/");
  await page.getByTestId("btn-new-connection").click();
  await page.getByTestId("conn-engine").selectOption(engine);
  return page.getByRole("dialog");
}

async function openSection(page: Page, id: string) {
  const sec = page.getByTestId(id);
  await sec.getByRole("button").first().click();
  return sec;
}

test("TLS require shows verify warning", async ({ page }) => {
  await newConn(page, "postgres");
  await openSection(page, "tls-section");
  await expect(page.getByTestId("tls-verify-warning")).toHaveCount(0);
  await page.getByTestId("ssl-mode").selectOption("require");
  await expect(page.getByTestId("tls-verify-warning")).toBeVisible();
});

test("SSH password auth, alias, host key trust", async ({ page }) => {
  await newConn(page, "postgres");
  await openSection(page, "ssh-section");
  await page.getByTestId("ssh-auth").selectOption("password");
  await expect(page.getByTestId("ssh-password")).toBeVisible();
  await expect(page.getByLabel("SSH private key file")).toHaveCount(0);
  await page.getByTestId("ssh-jump-hosts").fill("jump@j1:22");
  await expect(page.getByTestId("ssh-jump-hosts")).toHaveValue("jump@j1:22");

  await page.getByTestId("ssh-alias").selectOption("bastion");
  await expect(page.getByLabel("SSH host")).toHaveValue("10.0.0.5");
  await expect(page.getByLabel("SSH user")).toHaveValue("deploy");
  await expect(page.getByLabel("SSH port")).toHaveValue("2222");

  await page.getByTestId("ssh-test-host-key").click();
  await expect(page.getByTestId("host-key-fingerprints")).toContainText("SHA256:abcdEFGH");
  await page.getByTestId("host-key-trust").click();
  await expect
    .poll(async () => (await lastInvokes(page)).filter((i) => i.cmd === "ssh_trust_host").length)
    .toBe(1);
});

test("MySQL shows the p12 hint", async ({ page }) => {
  await newConn(page, "mysql");
  await openSection(page, "tls-section");
  await expect(page.getByTestId("mysql-p12-hint")).toBeVisible();
});

test("AWS IAM hides password and shows region/profile", async ({ page }) => {
  await newConn(page, "postgres");
  await expect(page.locator("#conn-password")).toBeVisible();
  await page.getByTestId("auth-method").selectOption("aws-iam");
  await expect(page.getByTestId("aws-region")).toBeVisible();
  await expect(page.getByTestId("aws-profile")).toBeVisible();
  await expect(page.locator("#conn-password")).toHaveCount(0);
});

test("save sends SSH secrets once and list never returns them", async ({ page }) => {
  const dialog = await newConn(page, "postgres");
  await page.locator("#conn-name").fill("Tunnelled");
  await dialog.getByPlaceholder("127.0.0.1").fill("db.internal");
  await openSection(page, "ssh-section");
  await page.getByLabel("SSH host").fill("bastion.example.com");
  await page.getByTestId("ssh-auth").selectOption("password");
  await page.getByTestId("ssh-password").fill("ssh-pw-123");
  await openSection(page, "tls-section");
  await page.getByTestId("ssl-mode").selectOption("verify-full");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  const inv = await lastInvokes(page);
  const save = inv.find((i) => i.cmd === "save_connection");
  expect(save).toBeTruthy();
  const cfg = (save!.args as { config: Record<string, unknown> }).config;
  expect(cfg.sshPassword).toBe("ssh-pw-123");
  expect(cfg.sshHost).toBe("bastion.example.com");

  const listed = await page.evaluate(
    () => (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string) => Promise<unknown> } })
      .__TAURI_INTERNALS__.invoke("list_connections"),
  );
  expect(JSON.stringify(listed)).not.toContain("ssh-pw-123");
});

test("export connections", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("btn-connections-io").click();
  await page.getByTestId("menu-export-connections").click();
  await expect(page.getByText("Exported 2 connections (passwords not included)")).toBeVisible();
  const inv = await lastInvokes(page);
  const ex = inv.find((i) => i.cmd === "export_connections");
  expect(ex?.args.path).toBe("/tmp/e2e-export.sql");
});

test("import connections shows report", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as unknown as { __E2E__: { dialogOpenResult: string } }).__E2E__.dialogOpenResult =
      "/tmp/e2e-connections.json";
  });
  await page.getByTestId("btn-connections-io").click();
  await page.getByTestId("menu-import-connections").click();
  const rep = page.getByTestId("import-report");
  await expect(rep).toContainText("Demo → Demo (2)");
  await expect(rep).toContainText("Bad: unknown engine");
});
