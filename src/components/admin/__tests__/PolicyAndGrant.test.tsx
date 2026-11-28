import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedConnection } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

const runSql = vi.fn();
const runScript = vi.fn();
vi.mock("@/lib/dbApi", async (orig) => ({
  ...(await orig<object>()),
  runSql: (...a: unknown[]) => runSql(...a),
  runScript: (...a: unknown[]) => runScript(...a),
}));
const confirm = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: (...a: unknown[]) => confirm(...a) }));

import { PolicyDialog } from "@/components/admin/PolicyDialog";
import { GrantWizardDialog } from "@/components/admin/GrantWizardDialog";
import { RlsView } from "@/components/admin/RlsView";
import { TopQueriesView } from "@/components/admin/TopQueriesView";
import { InnodbStatusView } from "@/components/admin/InnodbStatusView";

const conn = (engine = "postgres", allowDdl = true): SavedConnection => ({
  id: "c1",
  name: "X",
  engine,
  isFavorite: false,
  accentColor: "#000",
  config: { host: "h", port: 1 },
  permissions: { ...FULL_PERMISSIONS, allowDdl },
});
const res = (columns: string[], rows: unknown[][]) => ({ columns, rows, rowsAffected: null });

beforeEach(() => {
  runSql.mockReset();
  runScript.mockReset().mockResolvedValue(0);
  confirm.mockReset().mockResolvedValue(true);
});

describe("PolicyDialog", () => {
  const tables = [{ schema: "public", table: "docs" }];
  it("previews CREATE POLICY and applies it via runScript", async () => {
    render(<PolicyDialog open onOpenChange={vi.fn()} connection={conn()} tables={tables} />);
    await userEvent.type(screen.getByLabelText("Name"), "own_rows");
    await userEvent.type(screen.getByLabelText("USING expression"), "owner = current_user");
    expect(screen.getByTestId("policy-preview").textContent).toBe(
      'CREATE POLICY "own_rows" ON "public"."docs" AS PERMISSIVE FOR ALL TO PUBLIC USING (owner = current_user)',
    );
    await userEvent.click(screen.getByRole("button", { name: "Create policy" }));
    await waitFor(() => expect(runScript).toHaveBeenCalledTimes(1));
  });
  it("disables apply without DDL permission", () => {
    render(<PolicyDialog open onOpenChange={vi.fn()} connection={conn("postgres", false)} tables={tables} />);
    expect(screen.getByRole("button", { name: "Create policy" })).toBeDisabled();
  });
});

describe("GrantWizardDialog", () => {
  it("previews a PostgreSQL grant", async () => {
    render(<GrantWizardDialog open onOpenChange={vi.fn()} connection={conn()} defaultGrantee="app" />);
    await userEvent.type(screen.getByLabelText(/Table names/), "users");
    await userEvent.click(screen.getByLabelText("SELECT"));
    expect(screen.getByTestId("grant-preview").textContent).toBe('GRANT SELECT ON TABLE "public"."users" TO "app"');
    await userEvent.click(screen.getByRole("button", { name: "Grant" }));
    await waitFor(() => expect(runScript).toHaveBeenCalledWith('GRANT SELECT ON TABLE "public"."users" TO "app"', "c1"));
  });
  it("previews a MySQL account grant and confirms revoke", async () => {
    render(<GrantWizardDialog open onOpenChange={vi.fn()} connection={conn("mysql")} defaultGrantee="bob" />);
    await userEvent.type(screen.getByLabelText("Database"), "shop");
    await userEvent.type(screen.getByLabelText(/Table names/), "orders");
    await userEvent.click(screen.getByLabelText("SELECT"));
    expect(screen.getByTestId("grant-preview").textContent).toContain("`shop`.`orders` TO 'bob'@'%'");
    await userEvent.selectOptions(screen.getByLabelText("Action"), "revoke");
    confirm.mockResolvedValueOnce(false);
    await userEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(runScript).not.toHaveBeenCalled();
  });
});

describe("RlsView", () => {
  it("confirms DROP POLICY and runs it", async () => {
    runSql.mockImplementation(async (sql: string) =>
      sql.includes("pg_policies")
        ? res(["schema", "table", "name", "permissive", "roles", "command", "using", "with_check"], [["public", "docs", "p1", "PERMISSIVE", "", "ALL", "true", null]])
        : sql.includes("pg_class")
          ? res(["schema", "table", "rls_enabled", "rls_forced", "policies"], [["public", "docs", true, false, 1]])
          : res([], []),
    );
    render(<RlsView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Drop p1"));
    await waitFor(() => expect(runSql).toHaveBeenCalledWith('DROP POLICY "p1" ON "public"."docs"', "c1"));
    expect(confirm).toHaveBeenCalled();
  });
  it("disables edit/drop without DDL permission", async () => {
    runSql.mockResolvedValue(res(["schema", "table", "name", "permissive", "roles", "command", "using", "with_check", "rls_enabled", "rls_forced", "policies"], [["public", "docs", "p1", "PERMISSIVE", "", "ALL", "true", null, true, false, 1]]));
    render(<RlsView connection={conn("postgres", false)} />);
    expect(await screen.findByLabelText("Drop p1")).toBeDisabled();
    expect(screen.getByLabelText("Edit p1")).toBeDisabled();
  });
});

describe("TopQueriesView", () => {
  it("shows the not-installed state with an Enable action", async () => {
    runSql.mockImplementation(async (sql: string) =>
      sql.includes("pg_extension") ? res(["installed"], [[0]]) : res([], []),
    );
    render(<TopQueriesView connection={conn()} />);
    expect(await screen.findByText(/pg_stat_statements not installed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Enable/ }));
    await waitFor(() => expect(runSql).toHaveBeenCalledWith('CREATE EXTENSION IF NOT EXISTS "pg_stat_statements"', "c1"));
  });
  it("lists digests on MySQL", async () => {
    runSql.mockResolvedValue(res(["query", "calls"], [["SELECT ?", 5]]));
    render(<TopQueriesView connection={conn("mysql")} />);
    expect(await screen.findByText("SELECT ?")).toBeInTheDocument();
  });
});

describe("InnodbStatusView", () => {
  it("renders the Status text", async () => {
    runSql.mockResolvedValue(res(["Type", "Name", "Status"], [["InnoDB", "", "BACKGROUND THREAD\n..."]]));
    render(<InnodbStatusView connection={conn("mysql")} />);
    expect(await screen.findByText(/BACKGROUND THREAD/)).toBeInTheDocument();
  });
});
