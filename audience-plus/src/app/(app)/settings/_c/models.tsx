"use client";
import * as React from "react";
import { toast } from "sonner";
import { Bot, Lock } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { Async } from "@/components/ui/states";
import { api, useApi } from "@/lib/api";

type Task = { key: string; label: string; why: string; provider: string; model: string; lockedProvider?: string; current: { provider: "openrouter" | "anthropic"; model: string } };
type Resp = { tasks: Task[]; anthropicModels: { id: string; label: string; inPerM: number; outPerM: number }[]; keys: { openrouter: boolean; anthropic: boolean } };
type Catalog = { models: { id: string; name: string; inPerM: number | null; outPerM: number | null; context: number | null }[] };

export function ModelsPanel() {
  const state = useApi<Resp>("/api/models");
  const catalog = useApi<Catalog>("/api/models/catalog");
  const [draft, setDraft] = React.useState<Record<string, { provider: "openrouter" | "anthropic"; model: string }>>({});
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (state.data) setDraft(Object.fromEntries(state.data.tasks.map((t) => [t.key, t.current])));
  }, [state.data]);
  async function save() {
    setBusy(true);
    try {
      await api.put("/api/models", { tasks: draft });
      toast.success("Model routing saved as this brand's house default");
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Async state={state}>
      {(d) => (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Bot className="size-4" /> Model routing</CardTitle>
            <CardDescription>
              Chosen per task, not per preference. Cheap OpenRouter models for high-volume description; direct Anthropic for decisions. Brand Uplift is locked to Anthropic so cost settings can never silently downgrade causal reasoning. Deep Research jobs can still override per run.
            </CardDescription>
            <div className="flex flex-wrap gap-2 pt-1">
              <Badge variant={d.keys.openrouter ? "success" : "warning"}>OpenRouter key {d.keys.openrouter ? "present" : "missing"}</Badge>
              <Badge variant={d.keys.anthropic ? "success" : "warning"}>Anthropic key {d.keys.anthropic ? "present" : "missing"}</Badge>
              {(!d.keys.openrouter || !d.keys.anthropic) && <span className="text-xs text-muted-foreground">Tasks without a key fall back to rule-based narration, clearly labelled.</span>}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <datalist id="or-models">{catalog.data?.models.map((m) => <option key={m.id} value={m.id}>{m.name}{m.inPerM != null ? ` · $${m.inPerM.toFixed(2)}/$${(m.outPerM ?? 0).toFixed(2)} per M` : ""}</option>)}</datalist>
            {d.tasks.map((t) => {
              const cur = draft[t.key] ?? t.current;
              const locked = !!t.lockedProvider;
              return (
                <div key={t.key} className="grid items-center gap-3 rounded-xl border p-3 md:grid-cols-[1.3fr_150px_1.4fr]">
                  <div>
                    <p className="flex items-center gap-1.5 text-sm font-semibold">{t.label}{locked && <Lock className="size-3.5 text-muted-foreground" />}</p>
                    <p className="text-xs text-muted-foreground">{t.why}</p>
                  </div>
                  <Select value={cur.provider} disabled={locked} onChange={(e) => {
                    const p = e.target.value as "openrouter" | "anthropic";
                    setDraft({ ...draft, [t.key]: { provider: p, model: p === "anthropic" ? d.anthropicModels[0].id : "meta-llama/llama-3.3-70b-instruct" } });
                  }} aria-label={`${t.label} provider`}>
                    <option value="openrouter">OpenRouter</option>
                    <option value="anthropic">Anthropic</option>
                  </Select>
                  {cur.provider === "anthropic" ? (
                    <Select value={cur.model} onChange={(e) => setDraft({ ...draft, [t.key]: { ...cur, model: e.target.value } })} aria-label={`${t.label} model`}>
                      {d.anthropicModels.map((m) => <option key={m.id} value={m.id}>{m.label} · ${m.inPerM}/${m.outPerM} per M tokens</option>)}
                    </Select>
                  ) : (
                    <Input list="or-models" value={cur.model} onChange={(e) => setDraft({ ...draft, [t.key]: { ...cur, model: e.target.value } })} placeholder={catalog.loading ? "Loading catalog…" : "Search the OpenRouter catalog"} aria-label={`${t.label} model`} />
                  )}
                </div>
              );
            })}
            {catalog.error && <p className="text-xs text-muted-foreground">OpenRouter catalog unavailable ({catalog.error.message}) — you can still type a model id.</p>}
          </CardContent>
          <CardFooter className="justify-end"><Button onClick={save} loading={busy}>Save routing</Button></CardFooter>
        </Card>
      )}
    </Async>
  );
}
