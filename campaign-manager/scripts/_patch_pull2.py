"""One-off patch: Meta chunks in parallel, pulls recorded from the start, interrupted pulls resumed after a restart."""


def patch(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a[:80], s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)


# ── pull.ts: run several periods of one source at once (Meta is 13 periods; in sequence that is the slowest part of a pull)
s = open("src/server/connect/pull.ts").read()
a = s.index("async function eachChunk(")
b = s.index("// ───────────── paid media ─────────────")
s = s[:a] + '''async function eachChunk(list: { from: string; to: string }[], label: string, log: PullLog, fn: (c: { from: string; to: string }) => Promise<number>, parallel = 1): Promise<{ rows: number; failures: string[] }> {
  let rows = 0, next = 0, done = 0, stop = false;
  const failures: string[] = [];
  // `parallel` periods are in flight at once; each still replaces only its own date window, in its own transaction.
  const worker = async () => {
    while (!stop && next < list.length) {
      const c = list[next++];
      try {
        const n = await fn(c);
        rows += n;
        log(`${label}: ${c.from} → ${c.to} · ${fmt(n)} rows (${++done}/${list.length})`);
      } catch (e) {
        done++;
        failures.push(`${c.from} → ${c.to}: ${why(e)}`);
        log(`${label}: ${c.from} → ${c.to} FAILED — ${why(e)}`);
        // A credential or permission failure will not fix itself on the next chunk.
        if (e instanceof ConnectError && (e.status === 401 || e.status === 403 || /rejected|isn't attached|no longer has/i.test(e.message))) stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, list.length)) }, worker));
  failures.sort().reverse();
  return { rows, failures };
}

''' + s[b:]
old = '''      await replaceAds(tenantId, conn.route, platform, c.from, c.to, n.rows);
      return n.rows.length;
    });
    if (custom) notes.add('''
assert s.count(old) == 1
s = s.replace(old, '''      await replaceAds(tenantId, conn.route, platform, c.from, c.to, n.rows);
      return n.rows.length;
    }, 3);
    if (custom) notes.add(''')
open("src/server/connect/pull.ts", "w").write(s)

patch("src/server/connect/api.ts", [
    ('''const record = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(
    `insert into pull_runs (tenant_id, trigger, days, started_at, finished_at, ok, rows, messages, error) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
    [tenantId, job.trigger, job.days, job.startedAt, job.finishedAt, !!job.result?.ok, JSON.stringify(job.result?.rows ?? {}), JSON.stringify(job.result?.messages ?? []), job.error])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));''',
     '''// A run is written the moment it starts and completed when it ends, so a pull cut short by a restart leaves a trace.
const recordStart = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(`insert into pull_runs (tenant_id, trigger, days, started_at) values ($1,$2,$3,$4)`, [tenantId, job.trigger, job.days, job.startedAt])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));
const record = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(
    `update pull_runs set finished_at = $3, ok = $4, rows = $5::jsonb, messages = $6::jsonb, error = $7 where tenant_id = $1 and started_at = $2`,
    [tenantId, job.startedAt, job.finishedAt, !!job.result?.ok, JSON.stringify(job.result?.rows ?? {}), JSON.stringify(job.result?.messages ?? []), job.error])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));

/** At boot: pulls that were running when the server stopped are closed as interrupted, and returned so they can be run again. */
export async function reapInterruptedPulls(): Promise<string[]> {
  const rows = await sys<{ tenant_id: string }>(
    `update pull_runs set finished_at = now(), ok = false, error = 'Interrupted by a server restart — started again automatically.' where finished_at is null returning tenant_id`).catch(() => []);
  return [...new Set(rows.map((r) => r.tenant_id))];
}'''),
    ('''  jobs.set(tenantId, job);
  const p = pullAll(tenantId, { days, onLog: (line) => { job.log.push(line); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); } })''',
     '''  jobs.set(tenantId, job);
  void recordStart(tenantId, job);
  console.log(`[pull ${trigger}] started for brand ${tenantId.slice(0, 8)}${days ? ` (last ${days} days)` : " (full period)"}`);
  const p = pullAll(tenantId, { days, onLog: (line) => { job.log.push(line); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); console.log(`[pull ${trigger}] ${line}`); } })'''),
    ('''    .then((r) => { job.result = r; job.state = "done"; })''',
     '''    .then((r) => { job.result = r; job.state = "done"; console.log(`[pull ${trigger}] finished ok=${r.ok} rows=${JSON.stringify(r.rows)}`); })'''),
])

# Scheduler: shortly after boot, resume interrupted pulls and pull any brand whose data is stale or was never pulled
# (reading the brand's own accounts is not paid model work, so a restart may trigger it).
patch("src/server/scheduler.ts", [
    ('''  // First run shortly after boot is skipped on purpose: a restart should not trigger paid work.
  state.last.hourly = Date.now();''', '''  // First run shortly after boot is skipped on purpose: a restart should not trigger paid work.
  state.last.hourly = Date.now();
  // Account data is different — reading the brand's own accounts costs nothing per call. Ninety seconds after boot:
  // close pulls the restart cut short, then pull every brand whose data is stale or was never pulled.
  setTimeout(() => {
    void (async () => {
      try {
        const { dailyPulls, reapInterruptedPulls } = await import("./connect/api");
        const cut = await reapInterruptedPulls();
        const r = await dailyPulls();
        if (cut.length || r.started) record("data pull at boot", true, `${cut.length} interrupted pull(s) closed, ${r.started} brand(s) refreshed`);
      } catch (e) {
        record("data pull at boot", false, (e as Error).message);
      }
    })();
  }, 90_000).unref?.();'''),
])
print("patched")
