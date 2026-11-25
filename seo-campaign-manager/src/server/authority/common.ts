import "server-only";
import { tx } from "../db";
import { brandDomain, competitorDomains, type Campaign } from "../campaigns";
import { STYLE, asArr, asStr, briefBlock, clip, idGen, obj, strList } from "../agents/shared";
import type { Action, AgentCtx, Evidence } from "../agents/types";

/**
 * Shared by the six Authority + AI agents (algorithms, backlinks, ai, local, eeat, media).
 * The app only recommends: nothing here posts, replies to a review, edits a Business Profile or builds a link.
 */

export type Rec = Record<string, unknown>;
export type Entity = { name: string; domain: string; kind: "listed" | "discovered" };

/** Brand + competitors — exactly the competitors named in the brief. No site is ever added to that list. */
export function entities(ctx: AgentCtx, _maxDiscovered = 0): { brand: Entity; competitors: Entity[] } {
  const c = ctx.campaign;
  const listed: Entity[] = competitorDomains(c).filter((x) => x.domain).map((x) => ({ ...x, kind: "listed" as const }));
  return { brand: { name: c.brand, domain: brandDomain(c), kind: "listed" }, competitors: listed };
}

/** Coverage collector: what was read, what could not be — each gap once. */
export function coverage() {
  const sources = new Set<string>();
  const gaps: string[] = [];
  return {
    source: (s: string) => void sources.add(s),
    gap: (g: string) => {
      if (g && !gaps.includes(g)) gaps.push(g);
    },
    out: () => ({ sources: [...sources], gaps }),
  };
}

type Unavailable = { provider?: string; reason?: string; hint?: string; message?: string; name?: string };
const WHY: Record<string, string> = {
  off: "paid-tool calls are switched off",
  demo: "not called for the demo brand",
  no_key: "no key is saved",
  rejected: "the key was rejected",
  no_credit: "the account is out of credit",
  plan: "the plan does not include this endpoint",
  budget: "the DataForSEO spend limit for this run was reached",
  error: "the call failed",
};
const LABEL: Record<string, string> = { dataforseo: "DataForSEO", ahrefs: "Ahrefs", apify: "Apify", pagespeed: "PageSpeed Insights" };

/**
 * Wraps provider calls for one agent run. `call()` returns null when the provider cannot be used; the reason is
 * logged ONCE per provider, added to coverage.gaps, and that provider is not tried again in this run.
 */
export function providerGate(ctx: AgentCtx, cov: ReturnType<typeof coverage>) {
  const down = new Map<string, string>();   // provider → why (no key, off, demo, rejected, out of credit): nothing more is tried
  const muted = new Map<string, number>();  // provider + kind of call → failures (plan lacks it, or it keeps erroring): that kind stops
  return {
    down: (p: string) => down.has(p),
    reason: (p: string) => down.get(p) ?? null,
    /** `kind` groups calls of the same sort (e.g. "refdomains" for every domain) so a failing endpoint is not retried all run. */
    async call<T>(provider: "dataforseo" | "ahrefs" | "apify", what: string, fn: () => Promise<T>, kind: string = what): Promise<T | null> {
      const mk = `${provider}:${kind}`;
      if (down.has(provider) || (muted.get(mk) ?? 0) >= 2) return null;
      try {
        const r = await fn();
        cov.source(provider);
        muted.delete(mk);
        return r;
      } catch (e) {
        const u = e as Unavailable;
        const isGate = u?.name === "ProviderUnavailable" || (typeof u?.reason === "string" && typeof u?.provider === "string");
        const reason = isGate ? u.reason ?? "error" : "error";
        const why = isGate && provider === "ahrefs" && reason === "off" && process.env.SCM_PROVIDERS !== "off" ? "it is switched off in this app (DataForSEO is used instead)" : isGate ? WHY[reason] ?? reason : `the call failed (${String((e as Error)?.message ?? e).slice(0, 160)})`;
        const hint = u?.hint && reason !== "demo" && reason !== "off" ? ` ${u.hint}` : "";
        if (isGate && ["off", "demo", "no_key", "rejected", "no_credit", "budget"].includes(reason)) {
          down.set(provider, why);
          ctx.log(`${LABEL[provider]} could not be used: ${why}.${hint}`);
          cov.gap(`${LABEL[provider]}: ${why}.${hint}`);
        } else {
          const n = (muted.get(mk) ?? 0) + (reason === "plan" ? 2 : 1);
          muted.set(mk, n);
          const detail = reason === "error" && isGate && u.message ? ` (${u.message.slice(0, 160)})` : "";
          if (n >= 2) ctx.log(`${LABEL[provider]} — ${kind}: ${why}${detail}; not tried again in this run.${hint}`);
          cov.gap(`${LABEL[provider]} — ${kind}: ${why}${detail}.${hint}`);
        }
        return null;
      }
    },
  };
}

/** Bulk insert through jsonb_to_recordset in chunks (short transactions; PGlite serialises them). */
export async function bulkInsert(tenantId: string, table: "backlinks" | "ai_probes" | "local_rows", cols: [string, string][], rows: Rec[], fixed: Rec = {}) {
  const fk = Object.keys(fixed);
  const names = cols.map(([n]) => n);
  for (let i = 0; i < rows.length; i += 1500) {
    const chunk = rows.slice(i, i + 1500);
    await tx([tenantId], (q) =>
      q.q(
        `insert into ${table} (tenant_id, ${fk.join(", ")}${fk.length ? ", " : ""}${names.join(", ")})
         select $1::uuid, ${fk.map((_, k) => `$${k + 3}`).join(", ")}${fk.length ? ", " : ""}${names.map((n) => `x.${n}`).join(", ")}
         from jsonb_to_recordset($2::jsonb) as x(${cols.map(([n, t]) => `${n} ${t}`).join(", ")})`,
        [tenantId, JSON.stringify(chunk), ...fk.map((k) => fixed[k])]));
  }
  if (rows.length) await tx([tenantId], (q) => q.q(`analyze ${table}`)).catch(() => {});
}

export const BACKLINK_COLS: [string, string][] = [["domain", "text"], ["is_brand", "boolean"], ["ref_domain", "text"], ["dr", "float8"], ["links", "int"], ["dofollow", "boolean"], ["first_seen", "date"], ["last_seen", "date"],
  ["lost", "boolean"], ["anchor", "text"], ["target_url", "text"], ["spam_score", "float8"], ["source", "text"]];
export const PROBE_COLS: [string, string][] = [["engine", "text"], ["prompt", "text"], ["cluster", "text"], ["run", "int"], ["mentioned", "boolean"], ["cited", "boolean"], ["cited_url", "text"], ["sentiment", "text"],
  ["competitors", "jsonb"], ["sources", "jsonb"], ["answer_excerpt", "text"], ["source", "text"]];
export const LOCAL_COLS: [string, string][] = [["location", "text"], ["keyword", "text"], ["kind", "text"], ["business", "text"], ["domain", "text"], ["is_brand", "boolean"], ["rank", "int"], ["rating", "float8"], ["reviews", "int"], ["source", "text"]];

export const countRows = async (tenantId: string, table: "backlinks" | "ai_probes" | "local_rows" | "crawl_pages" | "gsc_rows" | "serp_rows", where: string, params: unknown[]) =>
  (await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ${table} where ${where}`, params)))?.n ?? 0;

/** Demo brand only: make sure this slice's demo rows exist (the seeder may not have run in a single-agent test). */
export async function ensureDemoRows(ctx: AgentCtx, table: "backlinks" | "ai_probes" | "local_rows") {
  if (!ctx.campaign.is_demo) return;
  if ((await countRows(ctx.tenantId, table, `campaign_id = $1`, [ctx.campaign.id])) > 0) {
    ctx.log(`Demo brand: using the stored demo rows in ${table} (derived from the demo world — synthetic, not a real measurement).`);
    return;
  }
  ctx.log(`Demo brand: ${table} is empty — seeding it from the demo world (synthetic).`);
  const { seedDemo } = await import("./demo");
  await seedDemo(ctx.tenantId, ctx.campaign.id);
}

/** Own-site crawl summary (the Technical agent fills crawl_pages; it may be empty). */
export async function ownCrawl(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => ({
    pages: (await q.one<{ n: number }>(`select count(*)::int n from crawl_pages where campaign_id = $1 and is_own`, [campaignId]))?.n ?? 0,
    ok: await q.q<{ url: string; page_type: string }>(`select url, page_type from crawl_pages where campaign_id = $1 and is_own and coalesce(status, 200) = 200 limit 5000`, [campaignId]),
  }));
}
export const pathOf = (url: string) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return url.replace(/^https?:\/\/[^/]+/, "").split("?")[0].replace(/\/+$/, "") || "/";
  }
};

/** Action + evidence builders with the agent's id prefix. */
export function builders(prefix: string) {
  const aid = idGen(prefix);
  const eid = idGen(`${prefix}E`);
  const actions: Action[] = [];
  const evidence: Evidence[] = [];
  return {
    actions,
    evidence,
    ev(kind: Evidence["kind"], ref: string, note: string) {
      const id = eid();
      evidence.push({ id, kind, ref: ref.slice(0, 400), note: note.slice(0, 500) });
      return id;
    },
    act(a: Omit<Action, "id" | "how_to"> & { how_to: string | string[] }) {
      const id = aid();
      actions.push({ ...a, id, how_to: Array.isArray(a.how_to) ? a.how_to.map((s, i) => `${i + 1}. ${s}`).join("\n") : a.how_to });
      return id;
    },
  };
}

/** `plan[]` in each output mirrors the actions in the order they should be done. */
export const planOf = (actions: Action[], months: string[]) => {
  const sorted = [...actions].sort((a, b) => a.priority - b.priority);
  return sorted.map((a) => ({
    action_id: a.id, title: a.title, workstream: a.workstream, owner: a.owner, priority: a.priority, effort_hours: a.effort_hours,
    month: months.length ? months[Math.min(months.length - 1, a.priority === 1 ? 0 : a.priority === 2 ? Math.min(1, months.length - 1) : a.priority === 3 ? Math.floor(months.length / 2) : months.length - 1)] : null,
  }));
};

export const pctS = (v: unknown, d = 0) => (typeof v === "number" && isFinite(v) ? `${(v * 100).toFixed(d)}%` : "—");
export const numS = (v: unknown, d = 0) => (typeof v === "number" && isFinite(v) ? new Intl.NumberFormat("en-IN", { maximumFractionDigits: d }).format(v) : "—");
export const words = (md: string) => md.split(/\s+/).filter(Boolean).length;
export const brandTerms = (c: Campaign) => (c.brand_terms?.length ? c.brand_terms : [c.brand]).filter(Boolean);

/** Directives the algorithms agent wrote for one agent (strings), or [] when it has not run. */
export const directivesFor = (ctx: AgentCtx, key: string): string[] => asArr(obj(obj(ctx.prior.algorithms?.output).directives)[key]).map((x) => asStr(x, 500)).filter(Boolean).slice(0, 8);

/** Read validated strings out of a model's JSON reply; null when the reply is unusable. */
export function llmJson(raw: string | null | undefined): Rec | null {
  if (!raw) return null;
  try {
    const s = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
  } catch {
    return null;
  }
}


export type Narrative = { summary: string; insights: string[]; risks: string[]; next: string[] };

/**
 * The model writes the reading (meaning, reasons, order of work) — never a number. Returns null when no model is
 * available or the reply is unusable; the caller then uses its code-written narrative and mode "rules".
 */
export async function narrate(ctx: AgentCtx, role: string, data: Rec): Promise<Narrative | null> {
  const r = await ctx.llm({
    json: true,
    system: `${STYLE}\n${role}\nYou are given tables computed in code. Explain what they mean for this brand and what to do first. Quote figures exactly as supplied and never add a figure of your own. ` +
      `Return JSON only: {"summary": string (3-5 sentences), "insights": string[] (4-7, each tied to a supplied figure), "risks": string[] (0-4), "next": string[] (3-6 concrete next steps for a person; the app only recommends)}`,
    prompt: clip({ brief: briefBlock(ctx.campaign), ...data }, 22000, 30),
  });
  const j = r?.json && typeof r.json === "object" && !Array.isArray(r.json) ? (r.json as Rec) : llmJson(r?.text);
  if (!j) return null;
  // Bounded so the document stays inside its word contract whatever the model returns.
  const summary = short(j.summary, 900);
  const insights = strList(j.insights, 6, 2000).map((x) => short(x, 300));
  if (!summary || insights.length < 2) return null;
  return { summary, insights, risks: strList(j.risks, 3, 2000).map((x) => short(x, 240)), next: strList(j.next, 6, 2000).map((x) => short(x, 200)) };
}

export const narrativeMd = (n: Narrative) =>
  [n.summary, n.insights.length ? `\n**What the numbers say**\n\n${n.insights.map((s) => `- ${s}`).join("\n")}` : "", n.risks.length ? `\n**Risks**\n\n${n.risks.map((s) => `- ${s}`).join("\n")}` : ""].filter(Boolean).join("\n");

/** Cut a sentence for a table cell or a bullet, at a word boundary. */
export const short = (s: unknown, n = 140) => {
  const t = asStr(s, 4000).replace(/\s+/g, " ");
  return t.length <= n ? t : `${t.slice(0, t.lastIndexOf(" ", n) > n * 0.6 ? t.lastIndexOf(" ", n) : n)}…`;
};
/** "What to do" section: one line per action (the steps live in the plan and the change document). */
export const actionsMd = (actions: Action[], n = 150) => [...actions].sort((a, b) => a.priority - b.priority).map((a) => `- **${a.title}** (${a.owner}, priority ${a.priority})${n > 0 ? ` — ${short(a.detail, n)}` : ""}`).join("\n");

/** A section that may be left out of the document (highest `drop` goes first) when the document would exceed the word cap. */
export type Part = string | { md: string; drop: number } | null | undefined | false;
export const opt = (md: string | null | undefined | false, drop = 1): Part => (md ? { md, drop } : null);
/**
 * Assemble the agent's document inside the 600–1500 word contract: optional tables are dropped, least important first,
 * until it fits. Nothing is cut mid-sentence; every figure remains in the structured output shown above the document.
 */
export function fitDoc(parts: Part[], max = 1450): string {
  const items = parts.filter((p): p is string | { md: string; drop: number } => !!p && (typeof p === "string" ? !!p.trim() : !!p.md.trim()));
  const keep = items.map(() => true);
  const build = () => items.filter((_, i) => keep[i]).map((p) => (typeof p === "string" ? p : p.md).trim()).join("\n\n");
  let dropped = 0;
  while (words(build()) > max) {
    let k = -1;
    items.forEach((p, i) => {
      if (keep[i] && typeof p !== "string" && (k < 0 || p.drop >= (items[k] as { drop: number }).drop)) k = i;
    });
    if (k < 0) break;
    keep[k] = false;
    dropped++;
  }
  return build() + (dropped ? "\n\n*Some supporting tables are left out of this document to keep it readable; every figure is in the visual summary above and in the exports.*" : "");
}
