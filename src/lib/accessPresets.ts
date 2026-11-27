import type { Permissions } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

export const ACCESS_PRESETS: { id: string; label: string; permissions: Permissions }[] = [
  { id: "full", label: "Full access", permissions: { ...FULL_PERMISSIONS } },
  {
    id: "no-ddl",
    label: "Read/write, no DDL",
    permissions: { ...FULL_PERMISSIONS, allowDdl: false },
  },
  {
    id: "read-only",
    label: "Read-only",
    permissions: {
      allowSelect: true,
      allowInsert: false,
      allowUpdate: false,
      allowDelete: false,
      allowDdl: false,
    },
  },
];

const KEYS: [keyof Permissions, string][] = [
  ["allowSelect", "SELECT"],
  ["allowInsert", "INSERT"],
  ["allowUpdate", "UPDATE"],
  ["allowDelete", "DELETE"],
  ["allowDdl", "DDL"],
];

export function describeAccess(p: Permissions): string {
  const preset = ACCESS_PRESETS.find((x) => KEYS.every(([k]) => x.permissions[k] === p[k]));
  if (preset) return preset.label;
  const on = KEYS.filter(([k]) => p[k]).map(([, l]) => l);
  return on.length ? `Custom: ${on.join(", ")}` : "No access";
}
