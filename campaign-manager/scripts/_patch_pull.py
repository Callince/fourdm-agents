"""One-off patch: automatic data pulls (on connect, before a build, daily) + pull history. Run from the project root."""


def patch(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a[:80], s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)


open("src/server/schema/connect.sql", "a").write('''
-- Every data pull, however it was started (manual | connect | builder | daily), with what came back.
create table if not exists pull_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  trigger text not null default 'manual',
  days int,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean not null default false,
  rows jsonb not null default '{}',
  messages jsonb not null default '[]',
  error text
);
create index if not exists pull_runs_tenant on pull_runs (tenant_id, started_at desc);
alter table pull_runs enable row level security; alter table pull_runs force row level security;
drop policy if exists tenant_isolation on pull_runs;
create policy tenant_isolation on pull_runs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on pull_runs to app_user;
''')

patch("src/app/api/connect/pull/route.ts", [
    ('import { pullJob, startPull } from "@/server/connect/api";', 'import { pullHistory, pullJob, startPull } from "@/server/connect/api";'),
    ('export const GET = tenantRoute(async ({ auth }) => ({ job: pullJob(auth.tenantId) }));',
     'export const GET = tenantRoute(async ({ auth }) => ({ job: pullJob(auth.tenantId), history: await pullHistory(auth.tenantId) }));'),
    ('  return { job: startPull(auth.tenantId, days) };', '  return { job: startPull(auth.tenantId, days, "manual") };'),
])

# An account that has just passed its check is pulled straight away.
patch("src/app/api/connect/[key]/route.ts", [
    ('import { verifyConnection } from "@/server/connect/verify";', '''import { verifyConnection } from "@/server/connect/verify";
import { startPull } from "@/server/connect/api";
import { isDemoTenant } from "@/server/connect/store";

/** Check the connection; the moment it is ready its history is fetched — nobody has to remember to press a button. */
async function verifyThenPull(tenantId: string, key: string) {
  const conn = await verifyConnection(tenantId, key);
  if (conn.status === "ready" && catalogItem(key)?.feeds !== "none" && !(await isDemoTenant(tenantId))) startPull(tenantId, undefined, "connect");
  return conn;
}'''),
    ('''  await audit(null, auth, auth.tenantId, "connect.save", i.key, { route: input.route, accounts: input.accounts.map((a) => a.id) });
  return guard(() => verifyConnection(auth.tenantId, i.key));''', '''  await audit(null, auth, auth.tenantId, "connect.save", i.key, { route: input.route, accounts: input.accounts.map((a) => a.id) });
  return guard(() => verifyThenPull(auth.tenantId, i.key));'''),
    ('''  if (!(await getConnection(auth.tenantId, i.key))) throw notFound("Connection");
  return guard(() => verifyConnection(auth.tenantId, i.key));''', '''  if (!(await getConnection(auth.tenantId, i.key))) throw notFound("Connection");
  return guard(() => verifyThenPull(auth.tenantId, i.key));'''),
])

# The builder never analyses data more than a day old.
patch("src/server/agents/pipeline.ts", [
    ('''  void (async () => {
    try {
      for (const a of list) {''', '''  void (async () => {
    try {
      // A full run starts from fresh account data: pull if the stored data is over a day old, and wait for it.
      if (!opts.only && process.env.PCM_AUTO_PULL !== "off") {
        try {
          const { pullIfStale, waitForPull } = await import("../connect/api");
          if (await pullIfStale(tenantId, 24, "builder")) await waitForPull(tenantId);
        } catch (e) {
          console.error("[builder] data pull before the run:", (e as Error).message);
        }
      }
      for (const a of list) {'''),
])

# Once a day, every brand.
patch("src/server/scheduler.ts", [
    ('''    runHourly(hour % 2 === 0)
      .catch((e) => record("tick", false, (e as Error).message))''', '''    runHourly(hour % 2 === 0)
      // Account data: any brand whose stored data is over a day old is topped up (new accounts get their full history).
      .then(async () => {
        const { dailyPulls } = await import("./connect/api");
        const r = await dailyPulls();
        if (r.started) record("data pull", true, `${r.started} of ${r.brands} brand(s) refreshed`);
      })
      .catch((e) => record("tick", false, (e as Error).message))'''),
])

patch("src/components/connect/pull-panel.tsx", [
    ('type Job = { state: "running" | "done" | "error"; startedAt: string;', 'type Run = { id: string; trigger: string; days: number | null; started_at: string; finished_at: string | null; ok: boolean; rows: { ads?: number; ga4?: number; gsc?: number }; messages: string[]; error: string | null };\nconst WHY: Record<string, string> = { manual: "Pull data button", connect: "account connected", builder: "campaign builder started", daily: "daily refresh" };\ntype Job = { state: "running" | "done" | "error"; trigger?: string; startedAt: string;'),
    ('const state = useApi<{ job: Job | null }>("/api/connect/pull");', 'const state = useApi<{ job: Job | null; history: Run[] }>("/api/connect/pull");\n  const history = state.data?.history ?? [];'),
    ('<CardTitle>Pull data now</CardTitle>', '<CardTitle id="pull-data">Pull data</CardTitle>'),
    ("Fetches history from every account marked ready and replaces that period in this brand&apos;s data. The builder also pulls when it starts; pull here to see exactly what comes back first.",
     "Fetches everything from every connected account and stores it under this brand, where every agent, the media plan and AIQ read it. It also runs by itself: the moment an account passes its check, before the campaign builder runs if the data is over a day old, and once a day. Press the button whenever you want it now."),
    ('<option value="365">Everything: last 365 days</option>', '<option value="365">Everything: last 365 days</option>\n              <option value="730">Everything: last 2 years (the maximum)</option>'),
    ('{running ? "Pulling…" : "Pull data now"}', '{running ? "Pulling…" : "Pull data"}'),
    ('<p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">{running ? <span className="inline-flex items-center gap-1.5"><span className="pulse-dot size-2 rounded-full bg-sky-500" /> Working — started {ago(job.startedAt)}</span> : "Work log"}</p>',
     '<p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">{running ? <span className="inline-flex items-center gap-1.5"><span className="pulse-dot size-2 rounded-full bg-sky-500" /> Working — started {ago(job.startedAt)}{job.trigger && job.trigger !== "manual" ? ` (${WHY[job.trigger] ?? job.trigger})` : ""}</span> : "Work log"}</p>'),
    ('''      </CardContent>
    </Card>
  );
}''', '''        {history.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Pull history</p>
            <ul className="divide-y rounded-xl border text-sm">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  {h.ok ? <CircleCheck className="size-4 shrink-0 text-emerald-600" /> : <CircleAlert className="size-4 shrink-0 text-amber-600" />}
                  <span className="font-medium">{ago(h.started_at)}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">{WHY[h.trigger] ?? h.trigger}</span>
                  <span className="tabular text-muted-foreground">{fmtInt(h.rows.ads ?? 0)} ad · {fmtInt(h.rows.ga4 ?? 0)} GA4 · {fmtInt(h.rows.gsc ?? 0)} Search Console rows{h.days ? ` · last ${h.days} days` : " · full period"}</span>
                  {!h.ok && <span className="w-full text-xs text-amber-700 dark:text-amber-300">{h.error ?? h.messages.find((m) => /fail/i.test(m)) ?? "Finished with gaps."}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}'''),
])

patch("src/app/(app)/connect/page.tsx", [
    ('      actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />}',
     '''      actions={<>
        <CampaignPicker campaigns={campaigns} campaign={campaign} />
        {state.data?.readiness.anyReady && !state.data.demo && <Button variant="brand" onClick={pullNow}><CloudDownload /> Pull data</Button>}
      </>}'''),
    ('  const header = (', '''  // The header button: start the pull and bring its panel (progress, results, history) into view.
  const [pullKey, setPullKey] = React.useState(0);
  const pullNow = async () => {
    try {
      await api.post("/api/connect/pull", {});
      setPullKey((k) => k + 1);
      toast.success("Pulling data from every connected account");
      setTimeout(() => document.getElementById("pull-data")?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const header = ('''),
    ('<PullPanel overview={o} onChange={state.reload} />', '<PullPanel key={pullKey} overview={o} onChange={state.reload} />'),
])
print("patched")
