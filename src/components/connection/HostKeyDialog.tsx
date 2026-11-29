import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { notify } from "@/lib/notify";
import { sshHostFingerprint, sshTrustHost } from "@/lib/sshApi";

type Props = {
  open: boolean;
  host: string;
  port: number;
  onOpenChange: (open: boolean) => void;
  /** Called after the key was written to known_hosts. */
  onTrusted?: () => void;
};

/** Shows the server's host-key fingerprints; known_hosts is only written on Trust. */
export function HostKeyDialog({ open, host, port, onOpenChange, onTrusted }: Props) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLines(null);
    setError("");
    sshHostFingerprint(host, port).then(
      (l) => live && setLines(l),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [open, host, port]);

  async function trust() {
    setBusy(true);
    try {
      await sshTrustHost(host, port);
      notify.success(`Trusted host key for ${host}`);
      onTrusted?.();
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="host-key-dialog">
        <DialogHeader>
          <DialogTitle>Host key for {host}</DialogTitle>
          <DialogDescription>
            Compare this fingerprint with one you got from the server admin before trusting it. Trusting adds it to
            ~/.ssh/known_hosts.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="host-key-error">
            {error}
          </p>
        ) : lines === null ? (
          <p className="text-sm text-muted-foreground">Fetching host key…</p>
        ) : (
          <ul className="grid gap-1 font-mono text-xs break-all" data-testid="host-key-fingerprints">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            data-testid="host-key-trust"
            disabled={busy || !lines?.length}
            onClick={() => void trust()}
          >
            Trust host key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
