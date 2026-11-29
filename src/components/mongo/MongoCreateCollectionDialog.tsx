import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CreateCollectionOptions, MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { notify } from "@/lib/notify";
import type { Permissions } from "@/types";

type Kind = "standard" | "capped" | "timeseries";
const num = (s: string) => (s.trim() === "" ? undefined : Number(s));

export function MongoCreateCollectionDialog({
  open,
  db,
  api,
  permissions,
  safeMode,
  onClose,
  onCreated,
}: {
  open: boolean;
  db: string;
  api: MongoApi;
  permissions: Permissions;
  safeMode: boolean;
  onClose: () => void;
  onCreated?: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("standard");
  const [size, setSize] = useState("");
  const [maxDocs, setMaxDocs] = useState("");
  const [timeField, setTimeField] = useState("");
  const [metaField, setMetaField] = useState("");
  const [gran, setGran] = useState("");
  const [expire, setExpire] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setKind("standard");
      setSize("");
      setMaxDocs("");
      setTimeField("");
      setMetaField("");
      setGran("");
      setExpire("");
    }
  }, [open]);

  let error = "";
  let options: CreateCollectionOptions | undefined;
  if (kind === "capped") {
    const s = num(size);
    const m = num(maxDocs);
    if (s === undefined || !Number.isFinite(s) || s < 4096) error = "Size must be at least 4096 bytes";
    else if (m !== undefined && !(Number.isInteger(m) && m > 0)) error = "Max documents must be a positive integer";
    else options = { kind: "capped", sizeBytes: s, maxDocs: m };
  } else if (kind === "timeseries") {
    const e = num(expire);
    if (!timeField.trim() || timeField.includes("$")) error = "Time field is required and cannot contain $";
    else if (metaField.includes("$")) error = "Meta field cannot contain $";
    else if (e !== undefined && !(Number.isInteger(e) && e >= 0)) error = "Expire after must be a non-negative integer";
    else
      options = {
        kind: "timeseries",
        timeField: timeField.trim(),
        metaField: metaField.trim() || undefined,
        granularity: (gran || undefined) as "seconds" | "minutes" | "hours" | undefined,
        expireAfterSeconds: e,
      };
  }
  const invalid = !name.trim() || !!error;

  async function create() {
    if (!(await confirmMongo("write", `Create collection ${db}.${name.trim()}?`, safeMode))) return;
    setBusy(true);
    try {
      await api.createCollection(db, name.trim(), options);
      notify.success(`Created ${db}.${name.trim()}`);
      onCreated?.(name.trim());
      onClose();
    } catch (e) {
      notify.error(String(e));
    } finally {
      setBusy(false);
    }
  }

  const field = "grid gap-1";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="mongo-create-coll">
        <DialogHeader>
          <DialogTitle>New collection · {db}</DialogTitle>
          <DialogDescription>Standard, capped (fixed size) or time-series collection.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-xs">
          <label className={field}>
            Name
            <Input className="h-8 text-xs" data-testid="cc-name" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className={field}>
            Type
            <NativeSelect data-testid="cc-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              <option value="standard">Standard</option>
              <option value="capped">Capped</option>
              <option value="timeseries">Time-series</option>
            </NativeSelect>
          </label>
          {kind === "capped" ? (
            <>
              <label className={field}>
                Size (bytes, min 4096)
                <Input className="h-8 text-xs" inputMode="numeric" data-testid="cc-size" value={size} onChange={(e) => setSize(e.target.value)} />
              </label>
              <label className={field}>
                Max documents (optional)
                <Input className="h-8 text-xs" inputMode="numeric" data-testid="cc-max" value={maxDocs} onChange={(e) => setMaxDocs(e.target.value)} />
              </label>
            </>
          ) : null}
          {kind === "timeseries" ? (
            <>
              <label className={field}>
                Time field
                <Input className="h-8 text-xs" data-testid="cc-time" value={timeField} onChange={(e) => setTimeField(e.target.value)} />
              </label>
              <label className={field}>
                Meta field (optional)
                <Input className="h-8 text-xs" data-testid="cc-meta" value={metaField} onChange={(e) => setMetaField(e.target.value)} />
              </label>
              <label className={field}>
                Granularity
                <NativeSelect data-testid="cc-gran" value={gran} onChange={(e) => setGran(e.target.value)}>
                  <option value="">Default</option>
                  <option value="seconds">seconds</option>
                  <option value="minutes">minutes</option>
                  <option value="hours">hours</option>
                </NativeSelect>
              </label>
              <label className={field}>
                Expire after (seconds, optional)
                <Input className="h-8 text-xs" inputMode="numeric" data-testid="cc-expire" value={expire} onChange={(e) => setExpire(e.target.value)} />
              </label>
            </>
          ) : null}
          {error ? (
            <p role="alert" className="text-destructive" data-testid="cc-error">
              {error}
            </p>
          ) : null}
          {!permissions.allowDdl ? <p className="text-muted-foreground">DDL is not permitted on this connection.</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button data-testid="cc-create" disabled={invalid || busy || !permissions.allowDdl} onClick={() => void create()}>
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
