"use client";
import * as React from "react";
import { toast } from "sonner";
import { ChevronDown, FileCheck2, Plus, ShieldCheck, Trash2, Wand2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/form";
import { api, type ApiClientError } from "@/lib/api";
import { CATEGORIES, generateNotice, type CustomRule } from "@/lib/taxonomy";
import { cn, dateShort } from "@/lib/utils";
import type { SettingsData } from "./types";

function NoticePreview({ brand, enabled, rules, overrides, contact, accent }: { brand: string; enabled: string[]; rules: CustomRule[]; overrides: { intro?: string; rights?: string }; contact?: string; accent: string }) {
  const n = React.useMemo(() => generateNotice(brand, enabled, rules, { ...overrides, contact }), [brand, enabled, rules, overrides, contact]);
  return (
    <div className="rounded-2xl border bg-background p-4 text-sm shadow-inner">
      <div className="mb-3 flex items-center gap-2">
        <ShieldCheck className="size-4" style={{ color: accent }} />
        <p className="font-display font-semibold">Your privacy choices</p>
      </div>
      <p className="text-muted-foreground">{n.intro}</p>
      <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1 scrollbar-thin">
        {n.sections.map((s) => (
          <details key={s.key} className="rounded-lg border px-3 py-2">
            <summary className="cursor-pointer text-[13px] font-semibold">{s.title} <span className="font-normal text-muted-foreground">— {s.purpose}</span></summary>
            <ul className="mt-1.5 list-disc pl-5 text-xs text-muted-foreground">{s.items.map((i) => <li key={i}>{i}</li>)}</ul>
          </details>
        ))}
      </div>
      <div className="mt-3 space-y-1.5">
        {n.purposes.map((p) => (
          <div key={p.key} className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2">
            <span className="text-xs"><b>{p.name}</b><span className="block text-muted-foreground">{p.description}</span></span>
            <span className="h-5 w-9 shrink-0 rounded-full bg-input" />
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{n.rights}</p>
      <div className="mt-3 flex gap-2">
        <span className="flex-1 rounded-lg border py-2 text-center text-xs font-semibold">Reject all</span>
        <span className="flex-1 rounded-lg border py-2 text-center text-xs font-semibold">Save choices</span>
        <span className="flex-1 rounded-lg py-2 text-center text-xs font-semibold text-white" style={{ background: accent }}>Accept all</span>
      </div>
    </div>
  );
}

export function ConsentEventsPanel({ data, onSaved, mode = "all" }: { data: SettingsData; onSaved: () => void; mode?: "all" | "consent" | "events" }) {
  const [enabled, setEnabled] = React.useState<string[]>(data.events.enabled_categories);
  const [rules, setRules] = React.useState<CustomRule[]>(data.events.custom_rules);
  const [banner, setBanner] = React.useState({ position: data.events.banner.position ?? "bottom", accent: data.events.banner.accent ?? "#7c3aed", contact: data.events.banner.contact ?? "" });
  const [ov, setOv] = React.useState({ intro: data.events.notice_overrides.intro ?? "", rights: data.events.notice_overrides.rights ?? "" });
  const [open, setOpen] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<"events" | "banner" | null>(null);
  const [ruleErr, setRuleErr] = React.useState<Record<string, string>>({});
  const dirtyEvents = JSON.stringify([enabled.slice().sort(), rules]) !== JSON.stringify([data.events.enabled_categories.slice().sort(), data.events.custom_rules]);

  async function saveEvents() {
    setBusy("events");
    setRuleErr({});
    try {
      const r = await api.put<{ noticeVersion: number; noticeChanged: boolean }>("/api/settings/events", { enabled, customRules: rules });
      toast.success(r.noticeChanged ? `Saved · consent notice v${r.noticeVersion} published` : "Saved · notice unchanged");
      onSaved();
    } catch (e) {
      const x = e as ApiClientError;
      setRuleErr(x.fields ?? {});
      toast.error(x.message);
    } finally {
      setBusy(null);
    }
  }
  async function saveBanner() {
    setBusy("banner");
    try {
      const r = await api.put<{ noticeVersion: number; noticeChanged: boolean }>("/api/settings/consent", { banner, overrides: { intro: ov.intro || undefined, rights: ov.rights || undefined } });
      toast.success(r.noticeChanged ? `Saved · consent notice v${r.noticeVersion} published` : "Banner saved");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const toggle = (k: string, on: boolean) => setEnabled((cur) => (on ? [...new Set([...cur, k])] : cur.filter((x) => x !== k)));
  const addRule = () => setRules((r) => [...r, { id: Math.random().toString(36).slice(2, 10), name: "", trigger: "click", selector: "" }]);

  return (
    <div className={cn("grid gap-4", mode === "all" && "xl:grid-cols-[1.25fr_1fr]", mode === "events" && "xl:grid-cols-[1.25fr_1fr]")}>
      {mode !== "consent" && <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Event categories</CardTitle>
            <CardDescription>Opt in by category. Every toggle rewrites the itemized consent notice, so what you tell visitors and what the SDK tracks can never drift apart.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {CATEGORIES.map((c) => {
              const on = enabled.includes(c.key);
              const isOpen = open === c.key;
              return (
                <div key={c.key} className={cn("rounded-xl border transition", on && "border-primary/30 bg-secondary/30")}>
                  <div className="flex items-center gap-3 p-3">
                    <Switch checked={on} onCheckedChange={(v) => toggle(c.key, v)} aria-label={`Track ${c.name}`} />
                    <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(isOpen ? null : c.key)} aria-expanded={isOpen}>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">{c.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.events.length} events · {c.purpose}</span>
                      </span>
                      {c.defaultOn === "if_store" && <Badge variant="outline">if store</Badge>}
                      {c.defaultOn === false && <Badge variant="muted">off by default</Badge>}
                      <ChevronDown className={cn("size-4 text-muted-foreground transition", isOpen && "rotate-180")} />
                    </button>
                  </div>
                  {isOpen && (
                    <div className="flex flex-wrap gap-1.5 border-t px-3 py-2.5">
                      {c.events.map((e) => <span key={e.type} title={e.label} className="rounded-md bg-muted px-2 py-0.5 font-mono text-[11px]">{e.type}</span>)}
                    </div>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-start justify-between">
            <div>
              <CardTitle className="flex items-center gap-2"><Wand2 className="size-4" /> Custom events</CardTitle>
              <CardDescription>Track any button, section or page by CSS selector or URL pattern — no redeploy.</CardDescription>
            </div>
            <Button size="sm" variant="outline" onClick={addRule}><Plus /> Add rule</Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {!rules.length && <p className="text-sm text-muted-foreground">No custom rules. Example: name “Finance banner”, trigger view, selector <code>#finance-offer</code>.</p>}
            {rules.map((r, i) => (
              <div key={r.id} className="grid gap-2 rounded-xl border p-3 sm:grid-cols-[1fr_120px_1.2fr_auto]">
                <Field error={ruleErr[`customRules.${i}.name`]}><Input placeholder="Rule name" value={r.name} onChange={(e) => setRules(rules.map((x) => (x.id === r.id ? { ...x, name: e.target.value } : x)))} /></Field>
                <Select value={r.trigger} onChange={(e) => setRules(rules.map((x) => (x.id === r.id ? { ...x, trigger: e.target.value as CustomRule["trigger"] } : x)))}>
                  <option value="click">click</option><option value="view">view</option><option value="hover">hover</option><option value="form">form</option>
                </Select>
                <Field error={ruleErr[`customRules.${i}`]}>
                  <Input placeholder="CSS selector (#id, .class) or /url/pattern*" value={r.selector || r.urlPattern || ""}
                    onChange={(e) => { const v = e.target.value; setRules(rules.map((x) => (x.id === r.id ? { ...x, selector: v.startsWith("/") ? undefined : v, urlPattern: v.startsWith("/") ? v : undefined } : x))); }} />
                </Field>
                <Button variant="ghost" size="icon" onClick={() => setRules(rules.filter((x) => x.id !== r.id))} aria-label="Remove rule"><Trash2 /></Button>
                <Input className="sm:col-span-4" placeholder="How this appears in the consent notice (optional)" value={r.description ?? ""} onChange={(e) => setRules(rules.map((x) => (x.id === r.id ? { ...x, description: e.target.value } : x)))} />
              </div>
            ))}
          </CardContent>
          <CardFooter className="justify-between">
            <span className="text-xs text-muted-foreground">{enabled.length} of {CATEGORIES.length} categories on · {rules.length} custom rule{rules.length === 1 ? "" : "s"}</span>
            <Button onClick={saveEvents} loading={busy === "events"} disabled={!dirtyEvents && data.setup.steps.find((s) => s.key === "events")?.done}>Save & republish notice</Button>
          </CardFooter>
        </Card>
      </div>}
      {mode === "events" && (
        <Card className="h-fit xl:sticky xl:top-6">
          <CardHeader><CardTitle>Notice preview</CardTitle><CardDescription>Updates as you toggle — this is exactly what visitors will read.</CardDescription></CardHeader>
          <CardContent><NoticePreview brand={data.tenant.name} enabled={enabled} rules={rules} overrides={ov} contact={banner.contact} accent={banner.accent} /></CardContent>
        </Card>
      )}
      {mode !== "events" && <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2"><CardTitle>Consent notice</CardTitle><Badge variant="success"><FileCheck2 />v{data.events.notice_version} live</Badge></div>
            <CardDescription>Generated from your selection — the item list can&apos;t be edited by hand. You can reword the introduction and rights text.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <NoticePreview brand={data.tenant.name} enabled={enabled} rules={rules} overrides={ov} contact={banner.contact} accent={banner.accent} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Position"><Select value={banner.position} onChange={(e) => setBanner({ ...banner, position: e.target.value })}><option value="bottom">Bottom bar</option><option value="center">Centered</option><option value="bottom-left">Bottom-left card</option></Select></Field>
              <Field label="Accent"><div className="flex gap-2"><input type="color" value={banner.accent} onChange={(e) => setBanner({ ...banner, accent: e.target.value })} className="h-10 w-12 cursor-pointer rounded-lg border bg-card" aria-label="Accent colour" /><Input value={banner.accent} onChange={(e) => setBanner({ ...banner, accent: e.target.value })} /></div></Field>
              <Field label="Privacy contact"><Input value={banner.contact} onChange={(e) => setBanner({ ...banner, contact: e.target.value })} placeholder="privacy@brand.com" /></Field>
            </div>
            <Field label="Introduction (optional)"><Textarea value={ov.intro} onChange={(e) => setOv({ ...ov, intro: e.target.value })} placeholder="Leave blank for the default wording" /></Field>
            <Field label="Your rights (optional)"><Textarea value={ov.rights} onChange={(e) => setOv({ ...ov, rights: e.target.value })} placeholder="Leave blank for the default wording" /></Field>
            <Button onClick={saveBanner} loading={busy === "banner"}>Save banner & notice</Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Notice history</CardTitle><CardDescription>Every consent record stores the version the visitor saw.</CardDescription></CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {data.versions.map((v) => (
                <li key={v.version} className="flex items-center gap-3 py-2">
                  <Badge variant={v.version === data.events.notice_version ? "success" : "muted"}>v{v.version}</Badge>
                  <span className="truncate text-muted-foreground">{v.categories.length} categories</span>
                  <span className="ml-auto text-xs text-muted-foreground">{dateShort(v.created_at)}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>}
    </div>
  );
}
