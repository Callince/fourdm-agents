"""One-off patch: wire the Audience flow segment into models, navigation, scheduler, AIQ and the Python walker."""


def patch(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a[:80], s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)


patch("src/server/llm.ts", [
    ('  | "aiq_plan" | "aiq_answer" | "aiq_verify";', '  | "aiq_plan" | "aiq_answer" | "aiq_verify"\n  | "flow_design" | "flow_audit" | "flow_ideas" | "flow_live";'),
    ('  leads_explain: {', '''  flow_design: { label: "Audience flow · journey design", provider: "anthropic", model: "claude-opus-5-5", why: "Designs the on-site journey each audience segment needs — judgement about people, intent and friction", effort: "high", maxTokens: 12000 },
  flow_audit: { label: "Audience flow · page review", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Long-context reading of every walked page against what each segment needs", maxTokens: 6000 },
  flow_ideas: { label: "Audience flow · quick-build ideas", provider: "openrouter", model: "google/gemini-4-carbon", why: "Generates page-level builds from the measured deviations — breadth before the decision", maxTokens: 5000 },
  flow_live: { label: "Audience flow · live decisions", provider: "anthropic", model: "claude-opus-5-5", why: "Reads the deviations, weighs the candidate builds and decides what to do this week", effort: "medium", maxTokens: 7000 },
  leads_explain: {'''),
])

patch("src/components/shell/nav.ts", [
    ("BrainCircuit, Settings, Sparkles }", "BrainCircuit, Settings, Sparkles, Route }"),
    ('''  { href: "/funnel", label: "Live funnel",''', '''  { href: "/flow", label: "Audience flow", icon: Route, accent: "var(--m-flow)" },
  { href: "/funnel", label: "Live funnel",'''),
])
s = open("src/app/globals.css").read()
s = s.replace("  --m-aiq: #e11d48;", "  --m-aiq: #e11d48;\n  --m-flow: #0d9488;", 1).replace("  --m-aiq: #fb7185;", "  --m-aiq: #fb7185;\n  --m-flow: #2dd4bf;", 1).replace("  --color-m-aiq: var(--m-aiq);", "  --color-m-aiq: var(--m-aiq);\n  --color-m-flow: var(--m-flow);", 1)
open("src/app/globals.css", "w").write(s)

# Scheduler: refresh the live flow comparison with the two-hourly report (computed only — no model call).
patch("src/server/scheduler.ts", [
    ('''      if (report) await tick(t, "report");''', '''      if (report) await tick(t, "report");
      if (report) await (await import("./flow")).liveTick(t).catch((e) => record("audience flow", false, (e as Error).message));'''),
])

# Python: a map-only call must not start a browser.
patch("python/pcm/flow/__init__.py", [
    ('''    driver, err = _mobile_driver()
    out["browser"] = {"ok": driver is not None, "error": err}
    journeys = []
    if not driver:''', '''    if inp.get("map_only") or not entries:
        if srv:
            srv.shutdown()
        out["browser"], out["journeys"], out["seconds"] = {"ok": False, "error": "not requested"}, [], round(time.time() - t0, 1)
        return out
    driver, err = _mobile_driver()
    out["browser"] = {"ok": driver is not None, "error": err}
    journeys = []
    if not driver:'''),
])

# A scheduled (no-model) live refresh keeps the last model-written advice instead of replacing it with the rules.
patch("src/server/flow/index.ts", [
    ('''  let builds = rulesBuilds as Record<string, unknown>[], headline = "", readings: Record<string, unknown>[] = [], watch: string[] = [], mode: "llm" | "rules" = "rules";''',
     '''  let builds = rulesBuilds as Record<string, unknown>[], headline = "", readings: Record<string, unknown>[] = [], watch: string[] = [], mode: "llm" | "rules" = "rules";
  let adviceAsOf: string | null = null;
  if (!x.useModel) {
    const prev = await tx([x.tenantId], (q) => q.one<{ output: Record<string, unknown> | null; mode: string | null; finished_at: string | null }>(`select output, mode, finished_at from flow_docs where campaign_id = $1 and kind = 'live'`, [c.id]));
    if (prev?.mode === "llm" && prev.output && Array.isArray(prev.output.quick_builds)) {
      builds = prev.output.quick_builds as Record<string, unknown>[];
      readings = (prev.output.readings as Record<string, unknown>[]) ?? [];
      watch = (prev.output.watch_next as string[]) ?? [];
      adviceAsOf = (prev.output.advice_as_of as string) ?? prev.finished_at;
      mode = "llm";
      x.log("Numbers refreshed; the model-written readings and builds are kept from the last model run");
    }
  }'''),
    ('''  const output = { has_data: true, started, window: lv.window, headline,''', '''  const output = { has_data: true, started, advice_as_of: mode === "llm" ? adviceAsOf ?? new Date().toISOString() : null, window: lv.window, headline,'''),
])

# AIQ: the flow documents are part of the knowledge base.
patch("src/server/aiq/index.ts", [
    ('''       (select coalesce(max(created_at)::text, '') from lead_models where tenant_id = $2)) stamp`''', '''       (select coalesce(max(created_at)::text, '') from lead_models where tenant_id = $2),
       (select coalesce(max(finished_at)::text, '') from flow_docs where campaign_id = $1)) stamp`'''),
    ('''  const lm = await q.one<{ status: string; algo: string | null;''', '''  const flow = await q.q<{ kind: string; markdown: string | null; mode: string | null; finished_at: string | null }>(`select kind, markdown, mode, finished_at from flow_docs where campaign_id = $1 and output is not null`, [c.id]);
  const FLOW: Record<string, string> = { design: "Audience flow — designed website journey", audit: "Website audit against the audience flow", live: "Live audience flow intelligence" };
  for (const f of flow)
    for (const s of sections(f.markdown ?? "")) add(`flow:${f.kind}`, `${FLOW[f.kind] ?? f.kind} — ${s.heading}`, `${s.text}\\n(${f.mode === "llm" ? "model-written on measured facts" : "from measured facts and rules, no model"}${f.finished_at ? `, ${String(f.finished_at).slice(0, 10)}` : ""})`);

  const lm = await q.one<{ status: string; algo: string | null;'''),
])
print("patched")
