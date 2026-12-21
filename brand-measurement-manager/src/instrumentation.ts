export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { recordError } = await import("./server/fixer/store");
    const g = globalThis as unknown as { __fixerHooks?: boolean };
    if (!g.__fixerHooks) {
      g.__fixerHooks = true;
      process.on("unhandledRejection", (r) => void recordError({ source: "server", where: "background task", message: (r as Error)?.message ?? String(r), stack: (r as Error)?.stack ?? null }));
      process.on("uncaughtExceptionMonitor", (e) => void recordError({ source: "server", where: "uncaught exception", message: e.message, stack: e.stack ?? null }));
    }
    const { startLagWatch } = await import("./server/lag");
    startLagWatch();
    const { reapStaleRuns } = await import("./server/agents/pipeline");
    await reapStaleRuns().catch(() => {});
    // A build the restart cut short carries on by itself a few seconds after boot.
    setTimeout(() => {
      void import("./server/agents/pipeline").then((m) => m.resumeInterruptedBuilds()).catch((e) => console.error("[builder] resume after restart:", (e as Error).message));
    }, 15_000).unref?.();
    // Statistics for the big tables, once per start (see refreshStats) — in the background, never holding the boot.
    setTimeout(() => { void import("./server/db").then((m) => m.refreshStats([...m.STAT_TABLES.raw, ...m.STAT_TABLES.canonical, ...m.STAT_TABLES.results])).catch(() => {}); }, 3_000).unref?.();
    const { startScheduler } = await import("./server/scheduler");
    startScheduler();
  }
}
