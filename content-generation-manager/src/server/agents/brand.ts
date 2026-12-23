import "server-only";
import { usableApify } from "../apify";
import type { AgentCtx, AgentResult } from "./types";
import { absUrl, askJson, asStr, briefBlock, bullets, clip, mdTable, num, obj, objList, STYLE, strList, tryPy } from "./shared";

type SiteSummary = { key: string; label: string; url: string; pages: number; words: number; method: string; cached: boolean; by_kind: { kind: string; pages: number; words: number }[]; sample: { url: string; title: string; kind: string; word_count: number }[]; gaps: string[]; notes: string[] };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const gaps: string[] = [];
  let site: SiteSummary | null = null;
  if (c.brand_url) {
    const { token } = await usableApify(ctx.tenantId, ctx.log);
    ctx.log(`Reading ${c.brand_url} (up to ${c.depth === "deep" ? 80 : 40} pages)`);
    site = await tryPy<SiteSummary>(ctx, "site_read", { key: "brand", label: c.brand, urls: [absUrl(c.brand_url)], max_pages: c.depth === "deep" ? 80 : 40, budget_s: c.depth === "deep" ? 240 : 120, cache_dir: ctx.cacheDir, apify_token: token ?? undefined }, 420_000);
    if (!site) gaps.push("The brand's site could not be read, so the brand's voice is taken from the brief and the uploaded documents only.");
    else if (!site.pages) gaps.push(`No readable page came back from ${c.brand_url}${site.gaps?.length ? ` (${site.gaps[0]})` : ""}.`);
  } else gaps.push("The brief has no website, so no site was read. The brand's voice comes from the brief and the uploaded documents only.");

  const profile = site?.pages ? await tryPy<Record<string, unknown>>(ctx, "style_profile", { cache_dir: ctx.cacheDir, key: "brand", label: c.brand }, 180_000) : null;
  if (site?.pages && !profile) gaps.push("The site was read but its writing style could not be measured.");
  if (profile && profile.enough === false) gaps.push("Under 400 words of body text were found on the site, too few to measure a writing style from.");

  // The brand's own articles: the like-for-like reference for long-form voice, and what new content must not repeat.
  const articleKinds = ["blog", "cluster", "authority", "website", "landing", "utility"];
  let editorial: SiteSummary | null = null;
  let edProfile: Record<string, unknown> | null = null;
  if (c.brand_url && articleKinds.includes(c.content_kind)) {
    editorial = await tryPy<SiteSummary>(ctx, "site_editorial", { key: "brand-editorial", label: `${c.brand} articles`, urls: [absUrl(c.brand_url)], cache_dir: ctx.cacheDir, from_key: "brand", max_pages: c.depth === "deep" ? 40 : 24 }, 300_000);
    if (editorial?.pages && editorial.pages >= 4) {
      ctx.log(`${editorial.pages} of the brand's own articles read (${editorial.words} words): they set the voice reference for long-form content`);
      edProfile = await tryPy<Record<string, unknown>>(ctx, "style_profile", { cache_dir: ctx.cacheDir, key: "brand-editorial", label: `${c.brand} articles` }, 180_000);
    } else gaps.push("No articles (blog, guides) were found on the brand's site, so the voice reference is the site's pages as a whole. Product and shop pages are written differently from articles, so the voice match is less exact.");
  }
  const useArticles = !!edProfile && edProfile.enough !== false && ["blog", "cluster", "authority", "utility"].includes(c.content_kind);

  const docs = ctx.documents.filter((d) => d.kind === "brand" || d.kind === "brief").map((d) => ({ file: d.filename, kind: d.kind, analysis: d.analysis, excerpt: d.analysis ? undefined : (d.excerpt ?? "").slice(0, 3000) }));
  if (docs.length) ctx.log(`${docs.length} uploaded document${docs.length === 1 ? "" : "s"} read alongside the site`);

  const read = await askJson(ctx, {
    system: STYLE + "You are reading a brand so that writers can write as it. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 3500)}
Site read (pages by type, the longest pages): ${clip(site ? { pages: site.pages, words: site.words, by_kind: site.by_kind, sample: site.sample } : null, 3500)}
Measured writing style of the site (computed in code): ${clip(profile, edProfile ? 4000 : 7000, 12)}
${edProfile ? `Measured writing style of the brand's own ARTICLES (${editorial?.pages} read; this is the reference for ${useArticles ? "this content" : "long-form content"}): ${clip(edProfile, 5000, 12)}` : ""}
Uploaded brand documents: ${clip(docs, 6000, 8)}

Return JSON:
{"positioning": "two or three sentences: what the brand is, for whom, and what it claims that others do not — only from the material",
 "category_read": "what this category sells and how brands in it usually talk",
 "audience": "who the brand writes to, from the evidence",
 "voice_summary": "how the brand sounds, in plain words, citing the measured numbers (sentence length, person, contractions, readability, spelling variant)",
 "voice_rules": ["8-12 concrete rules a writer can follow to sound like this brand, each grounded in the measurements or the documents"],
 "vocabulary_use": ["words and phrases the brand itself uses, taken from its pages or documents"],
 "vocabulary_avoid": ["words or claims the documents rule out, or that would be off-brand"],
 "proof_points": ["facts, figures, certifications, origins the brand states about itself — verbatim figures only"],
 "content_today": "what the brand publishes today and how deep it goes",
 "watch_outs": ["anything in the material a writer must be careful with"]}`,
  });

  const siteP = obj(profile);
  const p = useArticles ? obj(edProfile) : siteP;
  const withOwn = (prof: Record<string, unknown>, basis: string) => prof.voice ? { ...obj(prof.voice), _own: prof.voice_own ?? null, _basis: basis } : null;
  const voiceSite = withOwn(siteP, `${num(siteP.pages)} pages of the brand's site`);
  const voiceArticles = edProfile && obj(edProfile).enough !== false ? withOwn(obj(edProfile), `${num(obj(edProfile).pages)} of the brand's own articles`) : null;
  const rd = obj(p.readability), person = obj(p.person);
  const ruleRead: Record<string, unknown> = {
    positioning: `${c.brand} — ${c.category}. ${c.objective.slice(0, 240)}`,
    voice_summary: profile && p.enough !== false
      ? `Measured on ${num(p.pages)} pages (${num(p.words)} words): sentences average ${num(p.sentence_len_mean, 1)} words, Flesch reading ease ${num(rd.flesch, 0)}, spelling ${asStr(p.spelling) || "unknown"}, “you / your” ${num(Number(person.second), 1)} times per 100 words.`
      : "No measured style is available.",
    voice_rules: [], vocabulary_use: strList(p.top_terms, 20), vocabulary_avoid: c.content_spec?.must_avoid ?? [], proof_points: [],
  };
  const out = read ?? ruleRead;
  if (!read) gaps.push("No model was available, so the brand read below is the measured figures only — no interpretation was written.");

  const md = [
    `## ${c.brand}: brand and category`,
    asStr(out.positioning, 1200),
    out.category_read ? `**Category.** ${asStr(out.category_read, 900)}` : "",
    out.audience ? `**Audience.** ${asStr(out.audience, 700)}` : "",
    `### How the brand writes`,
    asStr(out.voice_summary, 1200),
    strList(out.voice_rules, 14).length ? bullets(strList(out.voice_rules, 14)) : "",
    editorial?.pages ? `**Voice reference.** ${useArticles ? `This content is matched to the brand's own articles (${editorial.pages} read, ${num(editorial.words)} words), not to its shop pages.` : `${editorial.pages} of the brand's own articles were also read.`}${obj(p.voice_own).median != null ? ` The brand's own pages sit a median ${num(Number(obj(p.voice_own).median), 2)} from this profile; that is the scale a voice match is scored on.` : ""}` : "",
    site?.by_kind?.length ? `### What the site publishes\n${mdTable(["Page type", "Pages", "Words"], site.by_kind.map((k) => [k.kind, k.pages, k.words]))}` : "",
    strList(out.proof_points, 12).length ? `### Proof points the brand states\n${bullets(strList(out.proof_points, 12))}` : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return {
    mode: read ? "llm" : "rules",
    markdown: md,
    output: {
      site, profile: useArticles ? edProfile : profile, site_profile: profile, read: out, gaps,
      voice: (useArticles ? voiceArticles : voiceSite) ?? null, voice_site: voiceSite, voice_articles: voiceArticles,
      voice_basis: useArticles ? "articles" : "site",
      editorial: editorial ? { pages: editorial.pages, words: editorial.words, sample: editorial.sample, notes: editorial.notes } : null,
      own_keys: ["brand", ...(editorial?.pages ? ["brand-editorial"] : [])],
      samples: objList(p.samples, 4),
      evidence: [
        ...(site ? [{ id: "BR-001", kind: "crawl", ref: site.url, note: `${site.pages} pages, ${site.words} words read by ${site.method}${site.cached ? " (from today's cache)" : ""}` }] : []),
        ...(editorial?.pages ? [{ id: "BR-002", kind: "crawl", ref: site?.url ?? c.brand_url, note: `${editorial.pages} of the brand's own articles, ${editorial.words} words: the voice reference for long-form content` }] : []),
        ...docs.map((d, i) => ({ id: `BR-D${i + 1}`, kind: "doc", ref: d.file, note: `uploaded ${d.kind} document` })),
      ],
    },
  };
}
