import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...a),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

import Home from "@/pages/Home";

const vaultUnlocked = {
  exists: true,
  unlocked: true,
  keyringAvailable: true,
};

describe("Home", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_connections") return [];
      if (cmd === "vault_status") return vaultUnlocked;
      return null;
    });
  });

  it("opens new connection dialog", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("home-root")).toBeInTheDocument();
    });

    await user.click(screen.getByTestId("btn-new-connection"));
    expect(screen.getByText("New connection")).toBeInTheDocument();
    expect(screen.getByLabelText(/name/i)).toBeInTheDocument();
  });

  it("shows Store in Vault for MySQL and sends storePassword on save", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());

    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "mysql");
    const store = within(dialog).getByTestId("store-password-checkbox");
    expect(store).toBeChecked();

    await user.type(within(dialog).getByLabelText(/^name$/i), "Vaulted");
    await user.type(within(dialog).getByPlaceholderText("127.0.0.1"), "127.0.0.1");
    await user.click(store);
    expect(store).not.toBeChecked();

    invoke.mockImplementation(async (cmd: string, args?: { config?: { storePassword?: boolean } }) => {
      if (cmd === "list_connections") return [];
      if (cmd === "vault_status") return vaultUnlocked;
      if (cmd === "save_connection") {
        expect(args?.config?.storePassword).toBe(false);
        return {
          id: "c1",
          name: "Vaulted",
          engine: "mysql",
          isFavorite: false,
          accentColor: "#2563eb",
          config: args?.config ?? {},
          permissions: {
            allowSelect: true,
            allowInsert: true,
            allowUpdate: true,
            allowDelete: true,
            allowDdl: true,
          },
        };
      }
      return null;
    });

    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "save_connection",
        expect.objectContaining({
          config: expect.objectContaining({ storePassword: false }),
        }),
      );
    });
  });

  it("opens unlock dialog when save needs vault", async () => {
    const user = userEvent.setup();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_connections") return [];
      if (cmd === "vault_status") {
        return { exists: false, unlocked: false, keyringAvailable: false };
      }
      if (cmd === "save_connection") {
        throw new Error(
          "OS keyring unavailable and vault is locked. Unlock the vault to store the password securely.",
        );
      }
      return null;
    });

    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "mysql");
    await user.type(within(dialog).getByLabelText(/^name$/i), "Needs vault");
    await user.type(within(dialog).getByPlaceholderText("127.0.0.1"), "127.0.0.1");
    await user.type(within(dialog).getByLabelText(/^password$/i), "secret");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getByTestId("vault-unlock-dialog")).toBeInTheDocument();
    });
    expect(screen.getByText(/create password vault/i)).toBeInTheDocument();
  });

  it("shows MongoDB save and test failures inside the connection dialog", async () => {
    const user = userEvent.setup();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_connections") return [];
      if (cmd === "vault_status") return vaultUnlocked;
      if (cmd === "save_connection" || cmd === "test_connection") {
        throw new Error("unsupported engine: mongodb");
      }
      return null;
    });

    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "mongodb");
    await user.type(within(dialog).getByLabelText(/^name$/i), "Local Mongo");
    await user.type(within(dialog).getByPlaceholderText("127.0.0.1"), "127.0.0.1");

    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("unsupported engine: mongodb");

    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("unsupported engine: mongodb");
  });

  it("offers Redis from the connection dropdown with a database index", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "redis");
    expect(within(dialog).getByLabelText("DB index")).toHaveValue(0);
    expect(within(dialog).getByText("ACL user")).toBeInTheDocument();
    expect(within(dialog).queryByText("Database")).not.toBeInTheDocument();
  });

  it("clear stored password invokes clear_connection_password", async () => {
    const user = userEvent.setup();
    const stored = {
      id: "c-stored",
      name: "Stored",
      engine: "mysql",
      isFavorite: false,
      accentColor: "#2563eb",
      config: {
        host: "127.0.0.1",
        port: 3306,
        user: "root",
        database: "demo",
        passwordInKeyring: true,
        storePassword: true,
      },
      permissions: {
        allowSelect: true,
        allowInsert: true,
        allowUpdate: true,
        allowDelete: true,
        allowDdl: true,
      },
    };
    invoke.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === "list_connections") return [stored];
      if (cmd === "vault_status") return vaultUnlocked;
      if (cmd === "clear_connection_password") {
        expect(args?.id).toBe("c-stored");
        return null;
      }
      return null;
    });

    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("Stored")).toBeInTheDocument());
    await waitFor(() => {
      expect(screen.getByTestId("btn-conn-menu-c-stored")).not.toBeDisabled();
    });
    await user.click(screen.getByTestId("btn-conn-menu-c-stored"));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/password stored securely/i)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId("clear-stored-password"));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("clear_connection_password", { id: "c-stored" });
    });
  });

  it("filters the library by name/engine once there are more than 4 connections", async () => {
    const user = userEvent.setup();
    const mk = (i: number, name: string, engine: string) => ({
      id: `c${i}`,
      name,
      engine,
      isFavorite: false,
      accentColor: "#2563eb",
      config: { host: "127.0.0.1", database: "d" },
      permissions: {
        allowSelect: true,
        allowInsert: true,
        allowUpdate: true,
        allowDelete: true,
        allowDdl: true,
      },
    });
    const conns = [
      mk(1, "Alpha", "sqlite"),
      mk(2, "Bravo", "sqlite"),
      mk(3, "Charlie", "mysql"),
      mk(4, "Delta", "sqlite"),
      mk(5, "Echo", "sqlite"),
    ];
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_connections") return conns;
      if (cmd === "vault_status") return vaultUnlocked;
      return null;
    });
    render(<Home onOpen={vi.fn()} />);
    const filter = await screen.findByLabelText("Filter connections");
    await user.type(filter, "bravo");
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    await user.clear(filter);
    await user.type(filter, "mysql");
    expect(screen.getByText("Charlie")).toBeInTheDocument();
    expect(screen.queryByText("Bravo")).not.toBeInTheDocument();
    await user.clear(filter);
    await user.type(filter, "zzz");
    expect(screen.getByText(/No connections match/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("Alpha")).toBeInTheDocument();
  });

  async function fillMysql(user: ReturnType<typeof userEvent.setup>) {
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "mysql");
    await user.type(within(dialog).getByLabelText(/^name$/i), "Access");
    await user.type(within(dialog).getByPlaceholderText("127.0.0.1"), "127.0.0.1");
    return dialog;
  }

  function savedArgs() {
    const call = invoke.mock.calls.find((c) => c[0] === "save_connection");
    return call?.[1] as {
      permissions: Record<string, boolean>;
      config: { safeMode?: boolean };
    };
  }

  it("custom access is collapsed by default and presets drive the saved permissions", async () => {
    const user = userEvent.setup();
    const dialog = await fillMysql(user);
    const access = within(dialog).getByTestId("custom-access");
    expect(within(dialog).getByTestId("access-summary")).toHaveTextContent("Full access");
    expect(within(dialog).queryByTestId("perm-allowSelect")).not.toBeInTheDocument();
    await user.click(within(access).getByRole("button", { name: /Custom access/ }));
    await user.click(within(dialog).getByRole("button", { name: "Read-only" }));
    expect(within(dialog).getByTestId("access-summary")).toHaveTextContent("Read-only");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedArgs()).toBeDefined());
    expect(savedArgs().permissions).toEqual({
      allowSelect: true,
      allowInsert: false,
      allowUpdate: false,
      allowDelete: false,
      allowDdl: false,
    });
  });

  it("safe mode switch sets config.safeMode", async () => {
    const user = userEvent.setup();
    const dialog = await fillMysql(user);
    const sw = within(dialog).getByTestId("safe-mode-checkbox");
    expect(sw).not.toBeChecked();
    await user.click(sw);
    expect(sw).toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedArgs()).toBeDefined());
    expect(savedArgs().config.safeMode).toBe(true);
  });
  it("renders TLS and SSH network fields for PostgreSQL", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "postgres");
    expect(within(dialog).getByText("TLS")).toBeInTheDocument();
    expect(within(dialog).getByText("SSH tunnel")).toBeInTheDocument();
    expect(within(dialog).queryByTestId("ssh-use-agent")).not.toBeInTheDocument();
  });

  it("AWS IAM auth hides the password block", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-new-connection"));
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(within(dialog).getByTestId("conn-engine"), "postgres");
    expect(within(dialog).getByLabelText("Password")).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByTestId("auth-method"), "aws-iam");
    expect(within(dialog).queryByLabelText("Password")).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId("store-password-checkbox")).not.toBeInTheDocument();
  });

  it("offers Import and Export connections in the header menu", async () => {
    const user = userEvent.setup();
    render(<Home onOpen={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("home-root")).toBeInTheDocument());
    await user.click(screen.getByTestId("btn-connections-io"));
    expect(await screen.findByText("Import connections…")).toBeInTheDocument();
    expect(screen.getByText("Export connections…")).toBeInTheDocument();
  });
});
