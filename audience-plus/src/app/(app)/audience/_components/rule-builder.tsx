"use client";
import * as React from "react";
import { Plus, Trash2, FolderPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { cn, compact } from "@/lib/utils";
import { OPS_BY_TYPE, OP_LABELS, type Op, type RuleGroup } from "@/server/segments/rules";
import type { FieldDef } from "./types";

/** UI-side tree (ids for React keys). toDefinition() strips ids and drops incomplete rules. */
export type URule = { id: string; field: string; op: Op; value: unknown };
export type UGroup = { id: string; combinator: "and" | "or"; rules: (URule | UGroup)[] };

let seq = 0;
const nid = () => `n${++seq}`;
export const isUGroup = (x: URule | UGroup): x is UGroup => "rules" in x;

export function newRule(fields: FieldDef[], key = "funnel_stage"): URule {
  const f = fields.find((x) => x.key === key) ?? fields[0];
  const op = OPS_BY_TYPE[f?.type ?? "number"][0];
  return { id: nid(), field: f?.key ?? "sessions", op, value: f?.type === "enum" ? (f.values?.[0]?.value ?? "") : f?.type === "boolean" ? undefined : "" };
}
export const newGroup = (combinator: "and" | "or" = "and", rules: (URule | UGroup)[] = []): UGroup => ({ id: nid(), combinator, rules });

export function fromDefinition(def: RuleGroup): UGroup {
  return {
    id: nid(),
    combinator: def.combinator,
    rules: def.rules.map((r) => ("rules" in r ? fromDefinition(r as RuleGroup) : { id: nid(), field: r.field, op: r.op, value: r.value })),
  };
}

function complete(r: URule, fields: FieldDef[]): boolean {
  const key = r.field.startsWith("affinity.") ? "affinity" : r.field;
  const f = fields.find((x) => x.key === key);
  if (!f) return false;
  if (key === "affinity" && r.field.length <= "affinity.".length) return false;
  if (f.type === "boolean") return true;
  if (r.op === "in" || r.op === "not_in") return Array.isArray(r.value) ? r.value.length > 0 : String(r.value ?? "").trim() !== "";
  if (f.type === "number") return r.value !== "" && r.value != null && Number.isFinite(Number(r.value));
  return String(r.value ?? "").trim() !== "";
}

export function toDefinition(g: UGroup, fields: FieldDef[]): { def: RuleGroup; incomplete: number } {
  let incomplete = 0;
  const walk = (x: UGroup): RuleGroup => ({
    combinator: x.combinator,
    rules: x.rules
      .map((r) => {
        if (isUGroup(r)) {
          const sub = walk(r);
          return sub.rules.length ? sub : null;
        }
        if (!complete(r, fields)) {
          incomplete++;
          return null;
        }
        const key = r.field.startsWith("affinity.") ? "affinity" : r.field;
        const f = fields.find((x) => x.key === key)!;
        let value = r.value;
        if (f.type === "number") value = r.op === "in" || r.op === "not_in" ? String(value).split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n)) : Number(value);
        if (f.type === "boolean") value = undefined;
        return { field: r.field, op: r.op, ...(value !== undefined ? { value } : {}) };
      })
      .filter(Boolean) as RuleGroup["rules"],
  });
  return { def: walk(g), incomplete };
}

type Props = { root: UGroup; onChange: (g: UGroup) => void; fields: FieldDef[] };

export function RuleBuilder({ root, onChange, fields }: Props) {
  const update = (target: string, fn: (node: URule | UGroup) => URule | UGroup | null) => {
    const walk = (g: UGroup): UGroup => ({
      ...g,
      rules: g.rules
        .map((r) => (r.id === target ? fn(r) : isUGroup(r) ? walk(r) : r))
        .filter(Boolean) as (URule | UGroup)[],
    });
    onChange(root.id === target ? (fn(root) as UGroup) ?? newGroup() : walk(root));
  };
  return <GroupView g={root} depth={0} fields={fields} update={update} isRoot />;
}

function GroupView({ g, depth, fields, update, isRoot }: { g: UGroup; depth: number; fields: FieldDef[]; update: (id: string, fn: (n: URule | UGroup) => URule | UGroup | null) => void; isRoot?: boolean }) {
  const add = (node: URule | UGroup) => update(g.id, (n) => ({ ...(n as UGroup), rules: [...(n as UGroup).rules, node] }));
  return (
    <div className={cn("rounded-2xl border p-3", depth === 0 ? "bg-card" : depth % 2 ? "bg-muted/40" : "bg-card")}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs font-bold">
          {(["and", "or"] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => update(g.id, (n) => ({ ...(n as UGroup), combinator: c }))}
              className={cn("rounded-md px-2.5 py-1 uppercase transition", g.combinator === c ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}
            >
              {c === "and" ? "All of" : "Any of"}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{g.rules.length ? `${g.rules.length} condition${g.rules.length > 1 ? "s" : ""}` : isRoot ? "Everyone — add a condition" : "empty group"}</span>
        {!isRoot && (
          <Button type="button" size="icon" variant="ghost" className="ml-auto size-7" aria-label="Remove group" onClick={() => update(g.id, () => null)}>
            <X />
          </Button>
        )}
      </div>
      <div className="space-y-2">
        {g.rules.map((r, i) => (
          <div key={r.id} className="flex gap-2">
            <span className="mt-2.5 w-8 shrink-0 text-right text-[10px] font-bold uppercase text-muted-foreground">{i === 0 ? "where" : g.combinator}</span>
            <div className="min-w-0 flex-1">{isUGroup(r) ? <GroupView g={r} depth={depth + 1} fields={fields} update={update} /> : <RuleRow r={r} fields={fields} update={update} />}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2 pl-10">
        <Button type="button" size="sm" variant="outline" onClick={() => add(newRule(fields))}>
          <Plus /> Condition
        </Button>
        {depth < 3 && (
          <Button type="button" size="sm" variant="ghost" onClick={() => add(newGroup(g.combinator === "and" ? "or" : "and", [newRule(fields, "geo_city")]))}>
            <FolderPlus /> Group
          </Button>
        )}
      </div>
    </div>
  );
}

const TYPE_TAG: Record<string, string> = { number: "123", enum: "list", text: "abc", boolean: "y/n" };

function RuleRow({ r, fields, update }: { r: URule; fields: FieldDef[]; update: (id: string, fn: (n: URule | UGroup) => URule | UGroup | null) => void }) {
  const isAff = r.field.startsWith("affinity.");
  const f = fields.find((x) => x.key === (isAff ? "affinity" : r.field));
  const ops = OPS_BY_TYPE[f?.type ?? "number"];
  const set = (patch: Partial<URule>) => update(r.id, (n) => ({ ...(n as URule), ...patch }));
  const groups = [...new Set(fields.map((x) => x.group))];
  const affKeys = fields.find((x) => x.key === "affinity")?.values ?? [];

  const pickField = (key: string) => {
    const nf = fields.find((x) => x.key === key)!;
    const field = nf.dynamicKey ? `affinity.${affKeys[0]?.value ?? ""}` : key;
    const op = OPS_BY_TYPE[nf.type][0];
    set({ field, op: nf.type === "number" && !nf.dynamicKey ? ">=" : nf.dynamicKey ? ">=" : op, value: nf.type === "enum" ? (nf.values?.[0]?.value ?? "") : nf.type === "boolean" ? undefined : nf.dynamicKey ? 1 : "" });
  };

  return (
    <div className="flex flex-wrap items-start gap-2 rounded-xl border bg-card p-2">
      <div className="w-full sm:w-52">
        <Select aria-label="Field" value={isAff ? "affinity" : r.field} onChange={(e) => pickField(e.target.value)} className="h-9">
          {groups.map((gname) => (
            <optgroup key={gname} label={gname}>
              {fields
                .filter((x) => x.group === gname)
                .map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label} · {TYPE_TAG[x.type]}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </div>
      {isAff && (
        <div className="w-full sm:w-40">
          <Select aria-label="Topic" value={r.field.slice(9)} onChange={(e) => set({ field: `affinity.${e.target.value}` })} className="h-9">
            {affKeys.map((k) => (
              <option key={k.value} value={k.value}>
                {k.value}
              </option>
            ))}
          </Select>
        </div>
      )}
      <div className="w-[calc(50%-4px)] sm:w-32">
        <Select
          aria-label="Operator"
          value={r.op}
          onChange={(e) => {
            const op = e.target.value as Op;
            const multi = op === "in" || op === "not_in";
            const wasMulti = r.op === "in" || r.op === "not_in";
            set({ op, value: multi === wasMulti ? r.value : multi ? (f?.type === "enum" ? (r.value ? [String(r.value)] : []) : String(r.value ?? "")) : Array.isArray(r.value) ? (r.value[0] ?? "") : r.value });
          }}
          className="h-9"
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {OP_LABELS[o]}
            </option>
          ))}
        </Select>
      </div>
      <div className="min-w-0 flex-1">
        <ValueInput r={r} f={f} onChange={(value) => set({ value })} />
      </div>
      <Button type="button" size="icon" variant="ghost" className="size-9" aria-label="Remove condition" onClick={() => update(r.id, () => null)}>
        <Trash2 />
      </Button>
      {f?.help && <p className="w-full pl-1 text-[11px] text-muted-foreground">{f.help}</p>}
    </div>
  );
}

function ValueInput({ r, f, onChange }: { r: URule; f?: FieldDef; onChange: (v: unknown) => void }) {
  if (!f || f.type === "boolean") return <p className="py-2 text-xs text-muted-foreground">No value needed</p>;
  const multi = r.op === "in" || r.op === "not_in";
  if (f.type === "enum" && multi) {
    const sel = new Set(Array.isArray(r.value) ? (r.value as string[]) : []);
    const opts = f.values ?? [];
    return (
      <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-xl border p-1.5 scrollbar-thin">
        {opts.length ? (
          opts.map((o) => {
            const on = sel.has(o.value);
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => {
                  const next = new Set(sel);
                  if (on) next.delete(o.value);
                  else next.add(o.value);
                  onChange([...next]);
                }}
                className={cn("rounded-full border px-2 py-0.5 text-xs font-medium transition", on ? "border-transparent bg-m-audience text-white" : "hover:bg-muted")}
              >
                {o.value}
                {o.count != null && <span className={cn("ml-1 tabular", on ? "text-white/80" : "text-muted-foreground")}>{compact(o.count)}</span>}
              </button>
            );
          })
        ) : (
          <span className="px-1 text-xs text-muted-foreground">No values seen yet</span>
        )}
      </div>
    );
  }
  if (f.type === "enum" && r.op !== "contains") {
    return (
      <Select aria-label="Value" value={String(r.value ?? "")} onChange={(e) => onChange(e.target.value)} className="h-9">
        {!f.values?.some((v) => v.value === r.value) && <option value={String(r.value ?? "")}>{String(r.value ?? "") || "Pick…"}</option>}
        {(f.values ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.value}
            {o.count != null ? ` (${compact(o.count)})` : ""}
          </option>
        ))}
      </Select>
    );
  }
  return (
    <Input
      aria-label="Value"
      className="h-9"
      type={f.type === "number" && !multi ? "number" : "text"}
      inputMode={f.type === "number" ? "decimal" : undefined}
      placeholder={multi ? "comma, separated, values" : f.unit ? `value (${f.unit})` : "value"}
      value={Array.isArray(r.value) ? (r.value as unknown[]).join(", ") : String(r.value ?? "")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
