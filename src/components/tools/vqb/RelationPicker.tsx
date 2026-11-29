import { NativeSelect } from "@/components/ui/native-select";
import type { RelationOption } from "@/lib/vqb/relations";
import { refKey } from "@/lib/vqb/model";

const NEW = "__new__";

export type RelationPickerProps = {
  options: RelationOption[];
  value: string | null;
  onChange(o: RelationOption | "new"): void;
  testId?: string;
};

export const optionLabel = (o: RelationOption) =>
  `${o.label} → ${o.target ? refKey(o.target) : `${o.morphTargets?.length ?? 0} targets`} · ${o.kind} (${o.hint})`;

export function RelationPicker({ options, value, onChange, testId = "vqb-relation-picker" }: RelationPickerProps) {
  const fk = options.filter((o) => o.badge === "FK");
  const custom = options.filter((o) => o.badge !== "FK");
  return (
    <NativeSelect
      aria-label="Relation"
      data-testid={testId}
      value={value ?? ""}
      onChange={(e) => {
        const v = e.target.value;
        if (v === NEW) return onChange("new");
        const o = options.find((x) => x.key === v);
        if (o) onChange(o);
      }}
    >
      <option value="" disabled>Select relation…</option>
      {fk.length > 0 && (
        <optgroup label="Foreign keys">
          {fk.map((o) => <option key={o.key} value={o.key}>{optionLabel(o)}</option>)}
        </optgroup>
      )}
      {custom.length > 0 && (
        <optgroup label="Custom">
          {custom.map((o) => <option key={o.key} value={o.key}>{optionLabel(o)}</option>)}
        </optgroup>
      )}
      <option value={NEW}>Add relation…</option>
    </NativeSelect>
  );
}
