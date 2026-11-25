"use client";
import * as React from "react";
import { Loader2, RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, type ApiClientError } from "@/lib/api";
import { RuleBuilder, newGroup, newRule, toDefinition, type UGroup } from "./rule-builder";
import { Composition, ConsentNotice, MembersTable, ProfileStats } from "./composition";
import { InsightPanel } from "./insight-panel";
import type { FieldDef, RulePreview } from "./types";

export function BuilderTab({ fields, onSaved }: { fields: FieldDef[]; onSaved: () => void }) {
  const [root, setRoot] = React.useState<UGroup>(() => newGroup("and", [{ ...newRule(fields, "funnel_stage"), op: "in", value: ["intent", "considering"] }]));
  const [preview, setPreview] = React.useState<RulePreview | null>(null);
  const [error, setError] = React.useState<ApiClientError | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [name, setName] = React.useState("");
  const [schedule, setSchedule] = React.useState("nightly");
  const [saving, setSaving] = React.useState(false);

  const { def, incomplete } = React.useMemo(() => toDefinition(root, fields), [root, fields]);
  const defKey = JSON.stringify(def);

  // live preview, debounced
  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .post<RulePreview>("/api/segments/preview", { kind: "rule", definition: def })
        .then((r) => {
          if (cancelled) return;
          setPreview(r);
          setError(null);
        })
        .catch((e) => !cancelled && setError(e as ApiClientError))
        .finally(() => !cancelled && setLoading(false));
    }, 450);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defKey]);

  const save = async () => {
    if (!name.trim()) return toast.error("Give the segment a name first");
    setSaving(true);
    try {
      const r = await api.post<{ saved: { id: string; name: string; size: number; consented: number }[] }>("/api/segments", { kind: "rule", name: name.trim(), definition: def, refresh_schedule: schedule });
      const s = r.saved[0];
      toast.success(`Saved "${s.name}"`, { description: `${s.size.toLocaleString("en-IN")} members · ${s.consented.toLocaleString("en-IN")} consented for sync` });
      setName("");
      onSaved();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setSaving(false);
    }
  };

  const p = preview?.profile ?? null;
  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <div className="space-y-4 lg:col-span-3">
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <SlidersHorizontal className="size-4 text-m-audience" /> Segment rules
              </CardTitle>
              <CardDescription>Combine conditions and nested groups. The preview updates as you type.</CardDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setRoot(newGroup("and", [newRule(fields)]))}>
              <RotateCcw /> Reset
            </Button>
          </CardHeader>
          <CardContent>
            <RuleBuilder root={root} onChange={setRoot} fields={fields} />
            {incomplete > 0 && <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">{incomplete} incomplete condition{incomplete > 1 ? "s" : ""} ignored in the preview.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Live preview</CardTitle>
              <CardDescription className="line-clamp-2">{preview?.ruleText ?? "…"}</CardDescription>
            </div>
            {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
          </CardHeader>
          <CardContent className="space-y-3">
            {error && !loading ? (
              <ErrorState error={error} />
            ) : !p ? (
              <LoadingBlock rows={3} />
            ) : (
              <>
                <ProfileStats p={p} />
                <ConsentNotice size={p.size} consented={p.consented} />
                {p.size === 0 ? (
                  <EmptyState title="No visitors match" body="Loosen a condition or switch a group from “All of” to “Any of”." />
                ) : (
                  <div>
                    <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Most engaged members (sample)</h4>
                    <MembersTable items={preview!.sample} />
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="grid gap-3 pt-5 sm:grid-cols-[1fr_160px_auto] sm:items-end">
            <Field label="Segment name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bengaluru range researchers" maxLength={120} />
            </Field>
            <Field label="Refresh">
              <Select value={schedule} onChange={(e) => setSchedule(e.target.value)}>
                <option value="hourly">Hourly</option>
                <option value="nightly">Nightly</option>
                <option value="manual">Manual only</option>
              </Select>
            </Field>
            <Button onClick={save} loading={saving} disabled={!p || !p.size}>
              <Save /> Save segment
            </Button>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4 lg:col-span-2">
        <div className="lg:sticky lg:top-4 space-y-4">
          <InsightPanel title={name.trim() || "Rule-based segment"} context={preview?.ruleText ?? ""} profile={p} fallback={preview?.summary ?? null} />
          <Card>
            <CardHeader>
              <CardTitle>Composition</CardTitle>
              <CardDescription>Share of this segment vs everyone; “×” is lift over the average.</CardDescription>
            </CardHeader>
            <CardContent>{p && p.size ? <Composition p={p} compact /> : <p className="text-sm text-muted-foreground">Charts appear once the preview has members.</p>}</CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
