export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { recordError } = await import("./server/fixer/store");
    const g = globalThis as unknown as { __fixerHooks?: boolean };
    if (!g.__fixerHooks) {
      g.__fixerHooks = true;
      process.on("unhandledRejection", (r) => void recordError({ source: "server", where: "background task", message: (r as Error)?.message ?? String(r), stack: (r as Error)?.stack ?? null }));
      process.on("uncaughtExceptionMonitor", (e) => void recordError({ source: "server", where: "uncaught exception", message: e.message, stack: e.stack ?? null }));
    }
    const { reapStaleRuns } = await import("./server/agents/pipeline");
    await reapStaleRuns().catch(() => {});
    const { startScheduler } = await import("./server/scheduler");
    startScheduler();
  }
}
