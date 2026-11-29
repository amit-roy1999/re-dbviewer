import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/sshApi", async (orig) => ({
  ...(await orig<typeof import("@/lib/sshApi")>()),
  sshConfigHosts: vi.fn().mockResolvedValue(["bastion"]),
  sshResolveHost: vi.fn().mockResolvedValue({ hostname: "10.0.0.5", user: "ec2", port: 2222, identityFile: "/k", proxyJump: null }),
  sshHostFingerprint: vi.fn().mockResolvedValue(["SHA256:abc (ED25519)"]),
  sshTrustHost: vi.fn().mockResolvedValue(undefined),
}));

import { AuthMethodFields, usesPasswordAuth } from "@/components/connection/AuthMethodFields";
import { HostKeyDialog } from "@/components/connection/HostKeyDialog";
import { NetworkFields } from "@/components/connection/NetworkFields";
import { sshTrustHost } from "@/lib/sshApi";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NetworkFields", () => {
  it("never prefills secrets and shows stored hint", () => {
    render(<NetworkFields engine="postgres" config={{ sshHost: "h", sshAuth: "password", sshPasswordInVault: true }} onChange={() => {}} />);
    const pw = screen.getByTestId("ssh-password") as HTMLInputElement;
    expect(pw.value).toBe("");
    expect(pw.placeholder).toMatch(/Stored/);
  });

  it("jump hosts input emits patch", () => {
    const onChange = vi.fn();
    render(<NetworkFields engine="postgres" config={{ sshHost: "h" }} onChange={onChange} />);
    fireEvent.change(screen.getByTestId("ssh-jump-hosts"), { target: { value: "a@b:22" } });
    expect(onChange).toHaveBeenCalledWith({ sshJumpHosts: "a@b:22" });
  });

  it("auth switching shows the right fields", () => {
    const { rerender } = render(<NetworkFields engine="postgres" config={{ sshHost: "h", sshAuth: "key" }} onChange={() => {}} />);
    expect(screen.getByLabelText("SSH private key file")).toBeTruthy();
    expect(screen.getByLabelText("Key passphrase")).toBeTruthy();
    rerender(<NetworkFields engine="postgres" config={{ sshHost: "h", sshAuth: "agent" }} onChange={() => {}} />);
    expect(screen.queryByTestId("ssh-password")).toBeNull();
    expect(screen.queryByLabelText("SSH private key file")).toBeNull();
    rerender(<NetworkFields engine="postgres" config={{ sshHost: "h", sshAuth: "password" }} onChange={() => {}} />);
    expect(screen.getByLabelText("SSH password")).toBeTruthy();
  });

  it("legacy sshUseAgent maps to agent", () => {
    render(<NetworkFields engine="postgres" config={{ sshHost: "h", sshUseAgent: true }} onChange={() => {}} />);
    expect((screen.getByTestId("ssh-auth") as HTMLSelectElement).value).toBe("agent");
  });

  it("MySQL shows the .p12 hint and passphrase; postgres shows cert+key", () => {
    const { rerender } = render(<NetworkFields engine="mysql" config={{ sslMode: "require" }} onChange={() => {}} />);
    expect(screen.getByTestId("mysql-p12-hint")).toBeTruthy();
    expect(screen.getByTestId("ssl-key-password")).toBeTruthy();
    rerender(<NetworkFields engine="postgres" config={{ sslMode: "require" }} onChange={() => {}} />);
    expect(screen.queryByTestId("mysql-p12-hint")).toBeNull();
    expect(screen.getByLabelText("SSL client key (PEM)")).toBeTruthy();
  });

  it("warns when invalid certs are accepted", () => {
    render(<NetworkFields engine="mongodb" config={{ sslMode: "verify-ca", tlsAllowInvalid: true }} onChange={() => {}} />);
    expect(screen.getByTestId("tls-verify-warning")).toBeTruthy();
  });

  it("alias pick fills host/user/port", async () => {
    const onChange = vi.fn();
    render(<NetworkFields engine="postgres" config={{ sshHost: "x" }} onChange={onChange} />);
    const sel = await screen.findByTestId("ssh-alias");
    await userEvent.selectOptions(sel, "bastion");
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sshHost: "10.0.0.5", sshUser: "ec2", sshPort: 2222, sshKeyPath: "/k" })),
    );
  });
});

describe("AuthMethodFields", () => {
  it("renders nothing for sqlite/redis", () => {
    const { container } = render(<AuthMethodFields engine="sqlite" config={{}} onChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("AWS shows region/profile; mssql has no AWS option", () => {
    const onChange = vi.fn();
    const { rerender } = render(<AuthMethodFields engine="postgres" config={{ authMethod: "aws-iam" }} onChange={onChange} />);
    fireEvent.change(screen.getByTestId("aws-region"), { target: { value: "eu-west-1" } });
    expect(onChange).toHaveBeenCalledWith({ awsRegion: "eu-west-1" });
    expect(screen.getByText(/aws CLI/)).toBeTruthy();
    rerender(<AuthMethodFields engine="mssql" config={{}} onChange={onChange} />);
    expect(screen.queryByRole("option", { name: "AWS IAM" })).toBeNull();
    expect(screen.queryByTestId("aws-region")).toBeNull();
  });

  it("usesPasswordAuth", () => {
    expect(usesPasswordAuth({})).toBe(true);
    expect(usesPasswordAuth({ authMethod: "aws-iam" })).toBe(false);
  });
});

describe("HostKeyDialog", () => {
  it("shows fingerprint and trusts on confirm", async () => {
    const onOpenChange = vi.fn();
    render(<HostKeyDialog open host="bastion" port={22} onOpenChange={onOpenChange} />);
    expect(await screen.findByText("SHA256:abc (ED25519)")).toBeTruthy();
    await userEvent.click(screen.getByTestId("host-key-trust"));
    await waitFor(() => expect(sshTrustHost).toHaveBeenCalledWith("bastion", 22));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
