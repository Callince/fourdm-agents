import "server-only";
import { tx } from "./db";
import { getCampaign, type Competitor } from "./campaigns";
import { geoOf } from "./geo";
import { LLMUnavailable, runLLM } from "./llm";
import { runPy } from "./py";

/**
 * A brand name is enough. For every competitor the brief names without a website — and for the brand itself when
 * its URL was left empty — find the official site and store it on the brief.
 *
 * Nothing is assumed: the Python resolver OPENS every candidate and accepts one only when the page itself shows
 * the brand's name. A model may suggest candidates (it knows many brands' domains), but its suggestion is only
 * ever a candidate to be opened and checked — never the answer. A name that cannot be verified stays without a
 * website and is reported as such; a URL the user typed is never replaced.
 */
export type Resolved = { name: string; url: string | null; domain: string | null; confidence: "high" | "medium" | "low" | null; why: string };
type Site = Resolved & { tried: string[]; searched: boolean };

const hasUrl = (c: Competitor) => !!c.url && /\./.test(c.url);

async function modelHints(tenantId: string, campaignId: string, names: string[], category: string, country: string): Promise<Record<string, string[]>> {
  try {
    const r = await runLLM({
      tenantId, campaignId, task: "lookup", json: true,
      system:
        "You know the official websites of brands. For each brand name given, in the category and country given, list up to three domains that could be that brand's OWN official website " +
        "(the brand's site or its parent company's page for it — never a marketplace, a retailer, a directory, a social profile, Wikipedia or a news site). " +
        'If you are not reasonably sure, return an empty list for that name — do not guess. Return JSON: {"sites":[{"name":string,"domains":[string]}]}',
      prompt: JSON.stringify({ category, country, brands: names }),
    });
    const out: Record<string, string[]> = {};
    for (const s of (Array.isArray((r.json as { sites?: unknown })?.sites) ? (r.json as { sites: unknown[] }).sites : []) as { name?: unknown; domains?: unknown }[]) {
      const name = String(s?.name ?? "").trim().toLowerCase();
      const domains = (Array.isArray(s?.domains) ? s.domains : []).map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 3);
      if (name && domains.length) out[name] = domains;
    }
    return out;
  } catch (e) {
    if (!(e instanceof LLMUnavailable)) console.error("[resolve] model hints:", (e as Error).message);
    return {};
  }
}

/** Find and store the missing websites. Safe to call any time; does nothing when every name already has one. */
export async function resolveSites(tenantId: string, campaignId: string, onLog?: (m: string) => void): Promise<{ resolved: Resolved[]; not_found: Resolved[] }> {
  const c = await getCampaign(tenantId, campaignId);
  const empty = { resolved: [], not_found: [] };
  const needC = c.competitors.filter((x) => x.name?.trim() && !hasUrl(x) && x.url_basis !== "not_found");
  const needB = c.brands.filter((b) => b.name?.trim() && !(b.url && /\./.test(b.url)));
  if (!needC.length && !needB.length) return empty;
  const names = [...new Set([...needB.map((b) => b.name), ...needC.map((x) => x.name)])];
  const geo = geoOf(c);
  onLog?.(`Finding the official website for ${names.length} name${names.length === 1 ? "" : "s"} given without one: ${names.join(", ")}`);
  const hints = await modelHints(tenantId, campaignId, names, c.category, geo.primary.name);
  let sites: Site[] = [];
  try {
    sites = (await runPy<{ sites: Site[] }>("resolve_sites", { items: names.map((n) => ({ name: n, hints: hints[n.trim().toLowerCase()] ?? [] })), category: c.category, country_code: geo.primary.code }, { timeoutMs: 240_000, onLog })).sites;
  } catch (e) {
    onLog?.(`The website look-up could not be completed (${(e as Error).message}) — names without a website stay as they are.`);
    return empty;
  }
  const by = new Map(sites.map((s) => [s.name.trim().toLowerCase(), s]));
  const slim = (s: Site): Resolved => ({ name: s.name, url: s.url, domain: s.domain, confidence: s.confidence, why: s.why });
  const competitors = c.competitors.map((x) => {
    const s = by.get(x.name?.trim().toLowerCase() ?? "");
    if (hasUrl(x) || !s) return x;
    return s.url ? { ...x, url: s.url, url_basis: "found" as const, url_confidence: s.confidence, url_why: s.why } : { ...x, url_basis: "not_found" as const, url_why: s.why };
  });
  const brands = c.brands.map((b) => {
    const s = by.get(b.name.trim().toLowerCase());
    if ((b.url && /\./.test(b.url)) || !s) return b;
    return s.url ? { ...b, url: s.url, url_basis: "found" as const, url_why: s.why } : { ...b, url_basis: "not_found" as const, url_why: s.why };
  });
  await tx([tenantId], (q) => q.q(`update campaigns set competitors = $2::jsonb, brands = $3::jsonb, brand_url = $4, updated_at = now() where id = $1`,
    [campaignId, JSON.stringify(competitors), JSON.stringify(brands), brands[0]?.url ?? ""]));
  return { resolved: sites.filter((s) => s.url).map(slim), not_found: sites.filter((s) => !s.url).map(slim) };
}
