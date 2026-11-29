import { useEffect, useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ChevronDown } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { HostKeyDialog } from "@/components/connection/HostKeyDialog";
import { notify } from "@/lib/notify";
import {
  effectiveSshAuth,
  sshConfigHosts,
  sshResolveHost,
  type NetworkConfig,
} from "@/lib/sshApi";

export type { NetworkConfig };

type Props = {
  engine: string;
  config: NetworkConfig;
  onChange: (patch: Partial<NetworkConfig>) => void;
};

const MONO = "font-mono text-xs";

function Section({ title, defaultOpen, testId, children }: { title: string; defaultOpen: boolean; testId: string; children: React.ReactNode }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="rounded-md border border-border p-2.5" data-testid={testId}>
      <CollapsibleTrigger className="group flex w-full items-center justify-between text-sm font-medium focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm">
        {title}
        <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2 sm:grid-cols-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function Field({ label, wide, children, htmlFor }: { label: string; wide?: boolean; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className={`grid gap-1.5 ${wide ? "sm:col-span-2" : ""}`}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** Text input + optional Browse (Tauri file dialog). */
function TextField(p: {
  label: string;
  value: string | number | null | undefined;
  placeholder?: string;
  type?: "text" | "number";
  browse?: boolean;
  wide?: boolean;
  testId?: string;
  onValue: (v: string) => void;
}) {
  const id = useId();
  return (
    <Field label={p.label} wide={p.wide} htmlFor={id}>
      <div className={p.browse ? "flex gap-2" : undefined}>
        <Input
          id={id}
          data-testid={p.testId}
          type={p.type ?? "text"}
          className={MONO}
          placeholder={p.placeholder}
          value={p.value ?? ""}
          onChange={(e) => p.onValue(e.target.value)}
        />
        {p.browse ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Browse ${p.label}`}
            onClick={async () => {
              const f = await open({ multiple: false });
              if (typeof f === "string") p.onValue(f);
            }}
          >
            Browse
          </Button>
        ) : null}
      </div>
    </Field>
  );
}

/** Write-only secret: empty unless the user types; hint when one is already stored. */
function SecretField(p: {
  label: string;
  value: string | null | undefined;
  stored: boolean;
  testId: string;
  wide?: boolean;
  onValue: (v: string) => void;
}) {
  const id = useId();
  return (
    <Field label={p.label} wide={p.wide} htmlFor={id}>
      <Input
        id={id}
        data-testid={p.testId}
        type="password"
        autoComplete="new-password"
        className={MONO}
        placeholder={p.stored ? "Stored — leave blank to keep" : ""}
        value={p.value ?? ""}
        onChange={(e) => p.onValue(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        {p.stored ? "Stored securely in the OS keyring / Vault." : "Saved to the OS keyring / Vault, never in plain text."}
      </p>
    </Field>
  );
}

export function NetworkFields({ engine, config: c, onChange }: Props) {
  const mysqlLike = engine === "mysql" || engine === "mariadb";
  const hasSsh = !!c.sshHost?.trim();
  const auth = effectiveSshAuth(c);
  const [aliases, setAliases] = useState<string[]>([]);
  const [hostKeyOpen, setHostKeyOpen] = useState(false);
  const aliasId = useId();
  const sslId = useId();

  useEffect(() => {
    let live = true;
    sshConfigHosts().then(
      (h) => live && setAliases(Array.isArray(h) ? h : []),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  async function pickAlias(alias: string) {
    if (!alias) return;
    try {
      const r = await sshResolveHost(alias);
      onChange({
        sshHost: r.hostname || alias,
        sshUser: r.user ?? null,
        sshPort: r.port ?? 22,
        ...(r.identityFile ? { sshKeyPath: r.identityFile, sshAuth: "key" as const, sshUseAgent: false } : {}),
        ...(r.proxyJump ? { sshJumpHosts: r.proxyJump } : {}),
      });
    } catch (e) {
      notify.error(String(e));
    }
  }

  return (
    <div className="grid gap-2" data-testid="network-fields">
      <Section title="TLS" defaultOpen={!!(c.sslMode || c.sslCa)} testId="tls-section">
        <Field label="SSL mode" wide htmlFor={sslId}>
          <NativeSelect
            id={sslId}
            data-testid="ssl-mode"
            className="w-full"
            value={c.sslMode ?? ""}
            onChange={(e) => onChange({ sslMode: e.target.value || null })}
          >
            <option value="">Off</option>
            <option value="require">require (no verify)</option>
            <option value="verify-ca">verify-ca</option>
            <option value="verify-full">verify-full</option>
          </NativeSelect>
        </Field>
        {c.sslMode === "require" || c.tlsAllowInvalid ? (
          <Alert className="sm:col-span-2" data-testid="tls-verify-warning">
            <AlertDescription>
              {c.tlsAllowInvalid
                ? "Invalid certificates are accepted: the server identity is not verified."
                : "require encrypts the connection but does not verify the server certificate or host name. Use verify-ca / verify-full for production."}
            </AlertDescription>
          </Alert>
        ) : null}
        <TextField label="SSL CA file (PEM)" browse value={c.sslCa} placeholder="/path/ca.pem" onValue={(v) => onChange({ sslCa: v || null })} />
        {mysqlLike ? (
          <>
            <TextField
              label="SSL client identity (.p12 / .pfx)"
              browse
              value={c.sslCert}
              placeholder="/path/client.p12"
              onValue={(v) => onChange({ sslCert: v || null })}
            />
            <SecretField
              label="Client identity passphrase"
              testId="ssl-key-password"
              value={c.sslKeyPassword}
              stored={!!c.sslKeyPasswordInKeyring || !!c.sslKeyPasswordInVault}
              onValue={(v) => onChange({ sslKeyPassword: v || null })}
            />
            <p className="text-xs text-muted-foreground sm:col-span-2" data-testid="mysql-p12-hint">
              MySQL/MariaDB client certificates must be a PKCS#12 (.p12/.pfx) file. Convert with: openssl pkcs12 -export
              -in client.pem -inkey client.key -out client.p12
            </p>
          </>
        ) : (
          <>
            <TextField label="SSL client cert (PEM)" browse value={c.sslCert} placeholder="/path/client.pem" onValue={(v) => onChange({ sslCert: v || null })} />
            <TextField label="SSL client key (PEM)" browse value={c.sslKey} placeholder="/path/client.key" onValue={(v) => onChange({ sslKey: v || null })} />
          </>
        )}
        {engine === "postgres" || mysqlLike ? (
          <TextField
            wide
            label={mysqlLike ? "Unix socket file" : "Unix socket directory"}
            value={c.socketPath}
            placeholder={mysqlLike ? "/var/run/mysqld/mysqld.sock" : "/var/run/postgresql"}
            onValue={(v) => onChange({ socketPath: v || null })}
          />
        ) : null}
        {engine === "mssql" ? (
          <p className="text-xs text-muted-foreground sm:col-span-2">
            SQL Server: verify-ca also checks the host name. Azure SQL requires TLS.
          </p>
        ) : null}
      </Section>

      <Section title="SSH tunnel" defaultOpen={hasSsh} testId="ssh-section">
        {aliases.length ? (
          <Field label="Import from ~/.ssh/config" wide htmlFor={aliasId}>
            <NativeSelect
              id={aliasId}
              data-testid="ssh-alias"
              className="w-full"
              value=""
              onChange={(e) => void pickAlias(e.target.value)}
            >
              <option value="">Choose host alias…</option>
              {aliases.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        <TextField wide label="SSH host" value={c.sshHost} placeholder="bastion.example.com" onValue={(v) => onChange({ sshHost: v || null })} />
        <TextField label="SSH user" value={c.sshUser} onValue={(v) => onChange({ sshUser: v || null })} />
        <TextField label="SSH port" type="number" value={c.sshPort} placeholder="22" onValue={(v) => onChange({ sshPort: v ? Number(v) : null })} />
        <Field label="SSH authentication" wide htmlFor={`${aliasId}-auth`}>
          <NativeSelect
            id={`${aliasId}-auth`}
            data-testid="ssh-auth"
            className="w-full"
            value={auth}
            onChange={(e) => {
              const a = e.target.value as "key" | "agent" | "password";
              onChange({ sshAuth: a, sshUseAgent: a === "agent" });
            }}
          >
            <option value="key">Key file</option>
            <option value="agent">ssh-agent (key must be loaded)</option>
            <option value="password">Password</option>
          </NativeSelect>
        </Field>
        {auth === "key" ? (
          <TextField wide label="SSH private key file" browse value={c.sshKeyPath} placeholder="~/.ssh/id_ed25519" onValue={(v) => onChange({ sshKeyPath: v || null })} />
        ) : null}
        {auth !== "agent" ? (
          <SecretField
            wide
            label={auth === "key" ? "Key passphrase" : "SSH password"}
            testId="ssh-password"
            value={c.sshPassword}
            stored={!!c.sshPasswordInKeyring || !!c.sshPasswordInVault}
            onValue={(v) => onChange({ sshPassword: v || null })}
          />
        ) : null}
        <TextField
          wide
          label="Jump hosts"
          testId="ssh-jump-hosts"
          value={c.sshJumpHosts}
          placeholder="user@jump1:22,jump2"
          onValue={(v) => onChange({ sshJumpHosts: v || null })}
        />
        <Field label="Host key" wide htmlFor={`${aliasId}-hk`}>
          <div className="flex gap-2">
            <NativeSelect
              id={`${aliasId}-hk`}
              data-testid="ssh-host-key-policy"
              className="flex-1"
              value={c.sshHostKeyPolicy ?? "accept-new"}
              onChange={(e) => onChange({ sshHostKeyPolicy: e.target.value as "accept-new" | "strict" })}
            >
              <option value="accept-new">Trust on first use</option>
              <option value="strict">Strict: must be in known_hosts</option>
            </NativeSelect>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="ssh-test-host-key"
              disabled={!hasSsh}
              onClick={() => setHostKeyOpen(true)}
            >
              Test host key
            </Button>
          </div>
        </Field>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {hasSsh
            ? "Uses the system ssh with keepalive. Passwords and passphrases are stored like database passwords."
            : "Optional. Leave SSH host empty for a direct connection."}
        </p>
        {hasSsh ? (
          <HostKeyDialog open={hostKeyOpen} host={c.sshHost!.trim()} port={c.sshPort ?? 22} onOpenChange={setHostKeyOpen} />
        ) : null}
      </Section>
    </div>
  );
}
