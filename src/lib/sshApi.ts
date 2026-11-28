import { invoke } from "@tauri-apps/api/core";

/**
 * Plan 08 config fields not yet in `src/types.ts` (T8 moves them there).
 * Everything optional so it composes with `ConnectionConfig`.
 */
export type NetworkConfig = {
  sslMode?: string | null;
  sslCert?: string | null;
  sslKey?: string | null;
  sslCa?: string | null;
  socketPath?: string | null;
  tlsAllowInvalid?: boolean;
  sslKeyPassword?: string | null;
  sslKeyPasswordInKeyring?: boolean;
  sslKeyPasswordInVault?: boolean;
  sshHost?: string | null;
  sshPort?: number | null;
  sshUser?: string | null;
  sshKeyPath?: string | null;
  sshUseAgent?: boolean;
  sshAuth?: "key" | "agent" | "password" | null;
  sshPassword?: string | null;
  sshPasswordInKeyring?: boolean;
  sshPasswordInVault?: boolean;
  sshJumpHosts?: string | null;
  sshHostKeyPolicy?: "accept-new" | "strict" | null;
  authMethod?: "password" | "aws-iam" | "azure-ad" | "gcp-iam" | null;
  awsRegion?: string | null;
  awsProfile?: string | null;
};

export type SshResolved = {
  hostname: string;
  user: string | null;
  port: number | null;
  identityFile: string | null;
  proxyJump: string | null;
};

export const sshConfigHosts = () => invoke<string[]>("ssh_config_hosts");
export const sshResolveHost = (alias: string) =>
  invoke<SshResolved>("ssh_resolve_host", { alias });
/** Lines like `SHA256:… (ED25519)`. */
export const sshHostFingerprint = (host: string, port: number) =>
  invoke<string[]>("ssh_host_fingerprint", { host, port });
export const sshTrustHost = (host: string, port: number) =>
  invoke<void>("ssh_trust_host", { host, port });

/** Effective SSH auth, mirroring the Rust legacy rule. */
export const effectiveSshAuth = (c: NetworkConfig): "key" | "agent" | "password" =>
  c.sshAuth ?? (c.sshUseAgent ? "agent" : "key");
