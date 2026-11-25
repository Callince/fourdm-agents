"""One-off patch: audience-flow report — model route, cached narrative table, page list in the audit, download buttons."""


def patch(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a[:80], s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)


patch("src/server/llm.ts", [
    ('| "flow_design" | "flow_audit" | "flow_ideas" | "flow_live";', '| "flow_design" | "flow_audit" | "flow_ideas" | "flow_live" | "flow_report";'),
    ('  leads_explain: {', '''  flow_report: { label: "Audience flow · report writing", provider: "anthropic", model: "claude-opus-5-5", why: "Turns the findings into a summary and an ordered action plan a client team can act on — accuracy over speed", effort: "medium", maxTokens: 8000 },
  leads_explain: {'''),
])

open("src/server/schema/flow.sql", "a").write('''
-- The words of the downloadable report (summary, per-segment reading, ordered action plan), cached until
-- the design or the audit changes.
create table if not exists flow_reports (
  campaign_id uuid primary key references campaigns(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  stamp text not null,
  narrative jsonb not null,
  updated_at timestamptz not null default now()
);
alter table flow_reports enable row level security; alter table flow_reports force row level security;
drop policy if exists tenant_isolation on flow_reports;
create policy tenant_isolation on flow_reports using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on flow_reports to app_user;
''')

# The audit keeps the page list, so the report can draw the site map.
patch("src/server/flow/index.ts", [
    ('"flow_site", { brand_url: c.brand_url, landing_url: c.landing_url, demo: c.is_demo, entries: [...entries.values()], budget_s: 300 }',
     '"flow_site", { brand_url: c.brand_url, landing_url: c.landing_url, demo: c.is_demo, entries: [...entries.values()], budget_s: 300 }'),
    ('site: { pages: site.site.pages.length, method: site.site.method, has_thank_you_page: site.site.has_thank_you_page },',
     'site: { pages: site.site.pages.length, method: site.site.method, has_thank_you_page: site.site.has_thank_you_page, page_list: (site.site.pages as Record<string, unknown>[]).slice(0, 60) },'),
])

patch("src/app/(app)/flow/page.tsx", [
    ("import { Activity, ArrowRight,", "import { Activity, ArrowRight, FileSpreadsheet, FileText,"),
    ('''        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />''',
     '''        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          <Button variant="outline" disabled={!state.data?.design?.output || !!downloading} onClick={() => download("xlsx")} title="Desired flow and website audit as a workbook: architecture lanes, every step, every finding, action plan">{downloading === "xlsx" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} .xlsx</Button>
          <Button variant="brand" disabled={!state.data?.design?.output || !!downloading} onClick={() => download("pdf")} title="Desired flow and website audit as a report: architecture map, a flow page per segment, action plan">{downloading === "pdf" ? <Loader2 className="animate-spin" /> : <FileText />} Report .pdf</Button>
        </>} />'''),
    ('''  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Route}''', '''  const [downloading, setDownloading] = React.useState<"xlsx" | "pdf" | null>(null);
  // The first download after the design or audit changes writes the report's summary and action plan (a model call), so it can take a minute.
  async function download(format: "xlsx" | "pdf") {
    setDownloading(format);
    const t = toast.loading(format === "pdf" ? "Writing the report…" : "Building the workbook…", { description: "The first download after a change writes the summary and action plan; later ones are instant." });
    try {
      const r = await fetch(`/api/flow/export?c=${campaignId}&format=${format}`);
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `Download failed (${r.status})`);
      const name = decodeURIComponent((r.headers.get("content-disposition") ?? "").match(/filename\\*=UTF-8''([^;]+)/)?.[1] ?? `audience-flow.${format}`);
      const url = URL.createObjectURL(await r.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`${name} downloaded`, { id: t });
    } catch (e) {
      toast.error((e as Error).message, { id: t });
    } finally {
      setDownloading(null);
    }
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Route}'''),
])
print("patched")
