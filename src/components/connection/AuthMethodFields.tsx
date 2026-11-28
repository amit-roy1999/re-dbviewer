import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { NetworkConfig } from "@/lib/sshApi";

type Method = NonNullable<NetworkConfig["authMethod"]>;

const OPTIONS: { id: Method; label: string; engines: string[]; hint?: string }[] = [
  { id: "password", label: "Password", engines: ["postgres", "mysql", "mariadb", "mssql"] },
  { id: "aws-iam", label: "AWS IAM", engines: ["postgres", "mysql", "mariadb"], hint: "Uses the aws CLI (v2) to create a 15-minute token. Run `aws sso login` first if you use SSO." },
  { id: "azure-ad", label: "Azure Entra", engines: ["postgres", "mysql", "mariadb", "mssql"], hint: "Uses the az CLI (`az login`). User is the Entra principal." },
  { id: "gcp-iam", label: "GCP IAM", engines: ["postgres", "mysql", "mariadb"], hint: "Uses the gcloud CLI (`gcloud auth login`). TLS is required." },
];

/** True when the DB password field applies (hide it for token-based methods). */
export const usesPasswordAuth = (c: Pick<NetworkConfig, "authMethod">) =>
  !c.authMethod || c.authMethod === "password";

type Props = {
  engine: string;
  config: NetworkConfig;
  onChange: (patch: Partial<NetworkConfig>) => void;
};

/** Authentication method row; renders nothing for engines without cloud auth. */
export function AuthMethodFields({ engine, config, onChange }: Props) {
  const id = useId();
  const options = OPTIONS.filter((o) => o.engines.includes(engine));
  if (options.length === 0) return null;
  const method = config.authMethod ?? "password";
  const hint = options.find((o) => o.id === method)?.hint;
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="auth-method-fields">
      <div className="grid gap-1.5 sm:col-span-2">
        <Label htmlFor={`${id}-m`}>Authentication</Label>
        <NativeSelect
          id={`${id}-m`}
          data-testid="auth-method"
          className="w-full"
          value={method}
          onChange={(e) => onChange({ authMethod: e.target.value as Method })}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {method === "aws-iam" ? (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-r`}>AWS region</Label>
            <Input
              id={`${id}-r`}
              data-testid="aws-region"
              className="font-mono text-xs"
              placeholder="eu-west-1"
              value={config.awsRegion ?? ""}
              onChange={(e) => onChange({ awsRegion: e.target.value || null })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-p`}>AWS profile</Label>
            <Input
              id={`${id}-p`}
              data-testid="aws-profile"
              className="font-mono text-xs"
              placeholder="default"
              value={config.awsProfile ?? ""}
              onChange={(e) => onChange({ awsProfile: e.target.value || null })}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
