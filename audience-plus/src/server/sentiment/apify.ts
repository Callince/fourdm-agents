import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "@/server/db";
import { getCredential } from "@/server/vault";
import { lexiconScore, normalizeRegion } from "./lexicon";
import { aggregate } from "./importer";
import { scoreTexts } from "./scoring";
import { finishRun, insertSamples, startRun, upsertDaily, type SampleIn } from "./store";
import type { Label, SentimentConfig } from "./types";

/**
 * Optional Apify sources (off by default, toggled in Settings → Data inputs → Mentions):
 *   apify_news    — a Google News actor, queried with the brand terms
 *   apify_reviews — a Google Maps reviews actor (dealer/showroom reviews; star ratings map to sentiment)
 * Token: vault credential kind 'apify' { api_token } → ~/.config/fourdm/connectors.json apify_token → APIFY_TOKEN.
 * Actor inputs differ between actors, so the common field spellings are all sent; unknown ones are ignored.
 */

export class ApifyUnavailable extends Error {
  constructor(message: string, public hint: string) {
    super(message);
  }
}

export async function apifyToken(tenantId: string): Promise<string | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "apify")).catch(() => null);
  if (c?.secret?.api_token) return String(c.secret.api_token).trim();
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
    if (typeof s.apify_token === "string" && s.apify_token.trim()) return s.apify_token.trim();
  } catch {}
  return process.env.APIFY_TOKEN?.trim() || null;
}

type Item = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** Map an actor's dataset item to a mention (date, text, url, region, rating). Exported for tests. */
export function mapItem(it: Item): { date: string | null; text: string; title: string | null; url: string | null; region: string; stars: number | null } {
  const date = str(it.publishedAtDate ?? it.publishedAt ?? it.date ?? it.published ?? it.publishedDate ?? it.pubDate).slice(0, 10);
  const title = str(it.title ?? it.name).trim() || null;
  const text = str(it.text ?? it.description ?? it.snippet ?? it.reviewText ?? it.content ?? "").trim();
  const loc = str(it.city ?? it.state ?? it.address ?? it.location);
  const stars = Number(it.stars ?? it.rating ?? it.reviewRating);
  return { date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null, text: text || (title ?? ""), title, url: str(it.url ?? it.link ?? it.reviewUrl) || null, region: normalizeRegion(loc), stars: isFinite(stars) && stars > 0 ? stars : null };
}

async function runActor(token: string, actor: string, input: Record<string, unknown>): Promise<Item[]> {
  const id = actor.replace("/", "~");
  let res: Response;
  try {
    res = await fetch(`https://api.apify.com/v2/acts/${encodeURIComponent(id)}/run-sync-get-dataset-items?timeout=240&clean=true`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(270_000),
    });
  } catch (e) {
    throw new Error((e as Error).name === "TimeoutError" ? `Apify actor ${actor} timed out` : "Couldn't reach api.apify.com");
  }
  if (res.status === 401 || res.status === 403) throw new ApifyUnavailable("Apify rejected the API token", "Re-enter it in Settings → Credentials → Apify.");
  if (res.status === 404) throw new Error(`Apify actor "${actor}" not found — check the actor id in Settings → Data inputs → Mentions.`);
  const j = (await res.json().catch(() => null)) as Item[] | { error?: { message?: string } } | null;
  if (!res.ok || !Array.isArray(j)) throw new Error(`Apify ${actor}: ${(j as { error?: { message?: string } })?.error?.message ?? res.status}`);
  return j;
}

export async function fetchApify(tenantId: string, cfg: SentimentConfig, kind: "news" | "reviews") {
  const source = kind === "news" ? "apify_news" : "apify_reviews";
  const token = await apifyToken(tenantId);
  const runId = await tx([tenantId], (q) => startRun(q, tenantId, "fetch", source));
  if (!token) {
    await tx([tenantId], (q) => finishRun(q, runId, { status: "failed", error: "No Apify token configured" }));
    throw new ApifyUnavailable("No Apify token configured", "Add an Apify API token in Settings → Credentials.");
  }
  const actor = kind === "news" ? cfg.apify.newsActor : cfg.apify.reviewsActor;
  const query = cfg.brandTerms.join(" OR ");
  const input =
    kind === "news"
      ? { query, queries: cfg.brandTerms, keyword: cfg.brandTerms[0], language: "en", country: cfg.country, region: cfg.country, maxItems: cfg.apify.maxItems, maxArticles: cfg.apify.maxItems }
      : { searchStringsArray: [cfg.apify.reviewsQuery || `${cfg.brandTerms[0]} dealer`], maxReviews: cfg.apify.maxItems, reviewsSort: "newest", language: "en", countryCode: cfg.country.toLowerCase() };
  try {
    const raw = await runActor(token, actor, input);
    const ex = cfg.excludeTerms.map((t) => t.toLowerCase());
    const items = raw.map(mapItem).filter((m) => m.date && m.text && !ex.some((t) => `${m.title ?? ""} ${m.text}`.toLowerCase().includes(t)));
    // Stars decide review sentiment where present; everything else is labelled (model labels only, else lexicon).
    const labels: (Label | null)[] = items.map((m) => (m.stars == null ? null : m.stars >= 4 ? "positive" : m.stars <= 2 ? "negative" : "neutral"));
    const todo = items.map((m, i) => ({ m, i })).filter((x) => labels[x.i] == null);
    const score = todo.length ? await scoreTexts(tenantId, todo.map((x) => `${x.m.title ?? ""}. ${x.m.text}`)) : null;
    todo.forEach((x, k) => (labels[x.i] = score?.labels[k] ?? lexiconScore(x.m.text).label));
    const rows = aggregate(items.map((m, i) => ({ date: m.date as string, region: m.region, label: labels[i] })), source);
    const samples: SampleIn[] = items.map((m, i) => ({ date: m.date as string, source, region: m.region, sentiment: labels[i] ?? "neutral", text: m.text, title: m.title, url: m.url }));
    const dates = [...new Set(rows.map((r) => r.date))];
    return await tx([tenantId], async (q) => {
      // A fetch returns the latest items only: replace just the days it covers.
      await q.q(`delete from brand_mentions_daily where tenant_id = $1 and source = $2 and date = any($3::date[])`, [tenantId, source, dates]);
      const n = await upsertDaily(q, tenantId, rows);
      const s = await insertSamples(q, tenantId, samples, 3);
      await finishRun(q, runId, { status: score?.errors.length ? "partial" : "ok", costUsd: score?.llm?.costUsd ?? 0, rows: n, notes: { items: items.length, actor, scoredBy: score?.by ?? "stars", apifyCost: "billed by Apify — see the Apify console" }, error: score?.errors.join(" · ") || null });
      return { source, items: items.length, rows: n, samples: s, costUsd: score?.llm?.costUsd ?? 0 };
    });
  } catch (e) {
    await tx([tenantId], (q) => finishRun(q, runId, { status: "failed", error: (e as Error).message }));
    throw e;
  }
}
