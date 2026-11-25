"use client";
import * as React from "react";
import { CloudDownload, Loader2, RefreshCw, Route, Settings2, Target } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ACCENT, type S2SResponse, type Scope } from "./_components/shared";
import { Hero, HeroSkeleton } from "./_components/hero";
import { Chain } from "./_components/chain";
import { Explore } from "./_components/explore";
import { CellHeatmap, RegionGrid, TopicTable } from "./_components/geo";
import { Maturity, Method, Sources } from "./_components/panels";
import { CollectDialog, ConfigDialog } from "./_components/dialogs";

function defaultScope(k: string | undefined): Scope {
  if (!k || k === "all") return { topic: "", region: "" };
  if (k.startsWith("c:")) {
    const [topic, region] = k.slice(2).split("|");
    return { topic, region };
  }
  if (k.startsWith("t:")) return { topic: k.slice(2), region: "" };
  if (k.startsWith("r:")) return { topic: "", region: k.slice(2) };
  return { topic: "", region: "" };
}

/**
 * Search-to-Sale — the flagship. Does rising search visibility on a topic precede ACTUAL closed deals in a
 * region, by how many weeks, and how strongly? Everything on this page comes from GET /api/s2s (numbers
 * computed in src/server/s2s/engine.ts); the page only lays it out.
 */
export default function SearchToSalePage() {
  const [poll, setPoll] = React.useState<number | undefined>(undefined);
  const st = useApi<S2SResponse>("/api/s2s", { poll });
  const [picked, setScope] = React.useState<Scope | null>(null);
  const [collectOpen, setCollectOpen] = React.useState(false);
  const [configOpen, setConfigOpen] = React.useState(false);
  const [recomputing, setRecomputing] = React.useState(false);

  // Poll while a collection runs (adjusted during render when the server's flag flips — no effect needed).
  const collecting = !!st.data?.collecting;
  const [seenCollecting, setSeenCollecting] = React.useState(false);
  if (collecting !== seenCollecting) {
    setSeenCollecting(collecting);
    setPoll(collecting ? 4000 : undefined);
  }
  const wasCollecting = React.useRef(false);
  React.useEffect(() => {
    if (wasCollecting.current && !collecting && st.data) {
      const lc = st.data.lastCollection;
      if (lc?.status === "ok") toast.success("Market visibility collected", { description: `Billed $${lc.costUsd.toFixed(3)} · index recomputed.` });
      else if (lc) toast.warning(`Collection finished: ${lc.status}`, { description: Array.isArray(lc.notes?.errors) ? String((lc.notes.errors as string[])[0] ?? "") : undefined });
    }
    wasCollecting.current = collecting;
  }, [collecting, st.data]);

  // The explorer opens on the headline's strongest scope until the user picks one.
  const scope: Scope = picked ?? defaultScope(st.data?.headline.scopeKey);

  const role = st.data?.role ?? "viewer";
  const canRun = role === "analyst" || role === "admin";
  const isAdmin = role === "admin";

  const recompute = async () => {
    setRecomputing(true);
    try {
      const r = await api.post<{ ms: number; index: number | null; payload: S2SResponse }>("/api/s2s/recompute");
      toast.success("Index recomputed", { description: `S2S Index ${r.index ?? "withheld"} · ${(r.ms / 1000).toFixed(1)}s of statistics.` });
      st.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setRecomputing(false);
    }
  };

  const pick = (s: Scope) => {
    setScope(s);
    document.getElementById("s2s-explore")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div>
      <PageHeader
        title="Search-to-Sale"
        description="Does rising search visibility on a topic precede actual closed deals — in which states, and how many weeks later? Market search × first-party behaviour × dealer close-outs."
        icon={Route}
        accent={ACCENT}
        actions={
          <>
            {canRun && (
              <Button variant="outline" size="sm" onClick={recompute} loading={recomputing} disabled={!st.data}>
                {!recomputing && <RefreshCw />} Recompute
              </Button>
            )}
            {canRun && (
              <Button size="sm" onClick={() => setCollectOpen(true)} disabled={!st.data || collecting} style={{ background: ACCENT }} className="text-white">
                {collecting ? <Loader2 className="animate-spin" /> : <CloudDownload />} {collecting ? "Collecting…" : "Collect now"}
              </Button>
            )}
            {isAdmin && (
              <Button variant="ghost" size="sm" onClick={() => setConfigOpen(true)} disabled={!st.data}>
                <Settings2 /> Settings
              </Button>
            )}
          </>
        }
      />

      <Async
        state={st}
        loading={
          <div className="space-y-4">
            <HeroSkeleton />
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Running lagged correlations and permutation tests…</p>
          </div>
        }
        isEmpty={(d) => !Object.keys(d.config.topics).length || !d.config.regions.length}
        empty={
          <EmptyState
            icon={Target}
            title="Nothing to track yet"
            body="Search-to-Sale needs at least one topic and one region. Topics come from what visitors research on your site; regions from where your leads are. Once events and leads flow in, defaults appear automatically — or set them now."
            action={isAdmin ? <Button onClick={() => setConfigOpen(true)}><Settings2 /> Set topics & regions</Button> : undefined}
          />
        }
      >
        {(d) => (
          <div className="space-y-5">
            <Hero d={d} />
            {collecting && (
              <div className="flex items-center gap-3 rounded-2xl border p-3 text-sm" style={{ borderColor: `color-mix(in oklab, ${ACCENT} 40%, transparent)` }}>
                <Loader2 className="size-4 animate-spin" style={{ color: ACCENT }} />
                Collecting market visibility (started {new Date(d.collecting!.startedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}). This page refreshes when it finishes.
              </div>
            )}
            <Chain d={d} />
            <Explore d={d} scope={scope} setScope={setScope} />
            <RegionGrid d={d} scope={scope} pick={pick} />
            <div className="grid gap-5 xl:grid-cols-2">
              <TopicTable d={d} scope={scope} pick={pick} />
              <CellHeatmap d={d} pick={pick} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Maturity d={d} />
              <Sources d={d} />
            </div>
            <Method d={d} />
          </div>
        )}
      </Async>

      {canRun && collectOpen && <CollectDialog open onOpenChange={setCollectOpen} onStarted={st.reload} />}
      {isAdmin && configOpen && <ConfigDialog open onOpenChange={setConfigOpen} onSaved={() => setTimeout(st.reload, 1500)} />}
    </div>
  );
}
