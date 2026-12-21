import { z } from "zod";
import { createHash } from "node:crypto";
import { body, tenantRoute, unprocessable } from "@/server/http";
import { COUNCIL_SECTIONS, type CouncilSection } from "@/lib/measure";
import { scopeOf } from "@/server/measure/period";
import { jobKey, latestJob, startJob } from "@/server/measure/cache";
import { factsFor } from "@/server/measure/registry";
import { bench, latestRun, listRuns, runCouncil, saveCouncilSettings } from "@/server/council";

const SECTIONS = [...COUNCIL_SECTIONS.map((s) => s.key as CouncilSection), "custom"] as unknown as [CouncilSection, ...CouncilSection[]];
const sectionOf = (v: string | null): CouncilSection => (SECTIONS.includes(v as CouncilSection) ? (v as CouncilSection) : "overview");
const variant = (section: string, question: string) => `${section}|${question ? createHash("sha1").update(question).digest("hex").slice(0, 12) : ""}`;

/** The bench that would sit, the newest read of this section for this period, the job in flight and the history. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const sp = req.nextUrl.searchParams;
  const section = sectionOf(sp.get("section"));
  const question = (sp.get("q") ?? "").trim().slice(0, 600);
  const [b, run, job, history] = await Promise.all([
    bench(auth.tenantId), latestRun(auth.tenantId, s.campaignId, section, s.period, question),
    latestJob<{ run_id: string }>(s, "council", jobKey(s, variant(section, question))), listRuns(auth.tenantId, s.campaignId, 30),
  ]);
  return {
    campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo },
    period: s.period, section, sections: COUNCIL_SECTIONS,
    bench: { mode: b.mode, keys: b.keys, seats: b.seats.map((x) => ({ seat: x.seat, provider: x.provider, model: x.model })) },
    can_run: auth.tenantRole !== "viewer", can_configure: auth.tenantRole === "admin",
    run, job, history,
  };
});

const Start = z.object({ section: z.enum(SECTIONS).default("overview"), question: z.string().max(600).optional() });

/** Convene the council on a section for this period. Runs in the background; poll GET for the job log and the result. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Start);
  const s = await scopeOf(auth.tenantId, req);
  const question = (input.question ?? "").trim();
  const section: CouncilSection = question && input.section === "overview" ? "custom" : input.section;
  if (section === "custom" && !question) throw unprocessable("Type the question you want answered");
  const job = await startJob(s, "council", jobKey(s, variant(section, question)), async (log) => {
    log("Measuring the facts for this period");
    const pack = await factsFor(s, section, log);
    if (!pack.facts.length) throw new Error(pack.gaps[0] ?? "There is no measured data for this period yet. Refresh the data, or pick another period.");
    log(`${pack.facts.length} facts go to the council`);
    const run = await runCouncil({ tenantId: auth.tenantId, campaign: s.campaign, section, period: s.period, question, facts: pack.facts, rules: pack.rules, allow: pack.allow, userId: auth.userId, log });
    return { run_id: run.id, gaps: pack.gaps, areas: pack.areas };
  });
  return { job, section, question };
}, { min: "analyst" });

const Settings = z.object({ mode: z.enum(["all_labs", "anthropic_only"]) });

/** Which labs may read this brand's facts. */
export const PATCH = tenantRoute(async ({ auth, req }) => {
  const { mode } = await body(req, Settings);
  await saveCouncilSettings(auth.tenantId, mode);
  return { ok: true, mode };
}, { min: "admin" });
