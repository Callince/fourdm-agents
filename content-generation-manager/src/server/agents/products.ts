import "server-only";
import type { AgentCtx, AgentResult } from "./types";
import { askJson, asStr, briefBlock, bullets, clip, mdTable, num, objList, STYLE, strList, tryPy } from "./shared";
import { itemsOf, matchItem } from "./items";

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const gaps: string[] = [];
  const items = itemsOf(ctx);
  const catalog = await tryPy<Record<string, unknown>>(ctx, "products_catalog", { cache_dir: ctx.cacheDir, brand_key: "brand" }, 120_000);
  const products = objList(catalog?.products, 400);
  gaps.push(...strList(catalog?.gaps, 6, 300));
  ctx.log(`${products.length} product${products.length === 1 ? "" : "s"} found on the brand's site`);
  if (!products.length) {
    gaps.push("No product page was found on the brand's site (or the site was not read), so no product link is planned. The call to action in the brief is used on its own.");
    return {
      mode: "rules",
      markdown: `## Products connect\n\nNo product was found on the brand's site, so the outputs carry no product link.\n\n### Not available\n${bullets(gaps)}`,
      output: { catalog: catalog ?? null, matches: [], picks: [], gaps },
    };
  }
  const match = await tryPy<Record<string, unknown>>(ctx, "products_match", { cache_dir: ctx.cacheDir, brand_key: "brand", items: items.map(matchItem), top: 3 }, 120_000);
  const matches = objList(match?.matches, 60);
  gaps.push(...strList(match?.gaps, 6, 300));

  const read = await askJson(ctx, {
    maxTokens: 6000,
    system: STYLE + "You decide which of the brand's products belongs with each piece of content and how the piece leads to it in one click — as a helpful pointer, never a push. Use only products in the supplied list, with their exact names and URLs. Reply with JSON only.",
    prompt: `Brief: ${clip(briefBlock(c), 2200)}
Outputs: ${clip(items.map((i) => ({ idx: i.idx, label: i.label, topic: i.topic, angle: i.angle })), 5000, 60)}
Closest products per output (TF-IDF relevance): ${clip(matches, 8000, 60)}
Catalogue (first 60): ${clip(products.slice(0, 60).map((p) => ({ name: p.name, url: p.url, price: p.price, category: p.category })), 6000, 60)}

Return JSON: {"picks": [{"idx": 1, "product": "exact name or '' when none fits", "url": "exact url or ''", "why": "why this product for this piece", "where": "where in the piece the link sits (after which point)", "how": "the kind of sentence that leads to it — described, not written"}], "note": "one paragraph on keeping the product one click away without turning content into an advert"}
Pick '' when no product is honestly relevant — a forced product is worse than none.`,
  });
  if (!read) gaps.push("No model was available: each output takes its closest product by relevance, without a placement note.");

  const valid = new Map(products.map((p) => [asStr(p.url, 600), p]));
  const picks = items.map((it) => {
    const m = objList(read?.picks, 60).find((x) => Number(x.idx) === it.idx);
    const top = objList(matches.find((x) => Number(x.idx) === it.idx)?.products, 1)[0];
    const url = asStr(m?.url, 600);
    if (m && valid.has(url)) return { idx: it.idx, product: asStr(valid.get(url)!.name, 200), url, price: valid.get(url)!.price ?? null, why: asStr(m.why, 300), where: asStr(m.where, 200), how: asStr(m.how, 300) };
    if (m && !asStr(m.product)) return { idx: it.idx, product: "", url: "", price: null, why: asStr(m.why, 300) || "no product is relevant to this piece", where: "", how: "" };
    if (top) return { idx: it.idx, product: asStr(top.name, 200), url: asStr(top.url, 600), price: top.price ?? null, why: `closest by relevance (${num(Number(top.relevance), 2)})`, where: "", how: "" };
    return { idx: it.idx, product: "", url: "", price: null, why: "no product on the site is related to this piece", where: "", how: "" };
  });

  const md = [
    `## Products connect`,
    `${products.length} products read from the brand's site (${asStr(catalog?.method, 80) || "site crawl"}).`,
    mdTable(["#", "Output", "Product", "Why", "Where the link sits"], picks.map((p) => [p.idx, items.find((i) => i.idx === p.idx)?.label ?? "", p.product || "none", p.why, p.where || "—"])),
    read ? asStr(read.note, 900) : "",
    gaps.length ? `### Not available\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");
  return { mode: read ? "llm" : "rules", markdown: md, output: { catalog: { count: products.length, method: catalog?.method ?? null, products: products.slice(0, 80) }, matches, picks, note: read ? asStr(read.note, 900) : "", gaps } };
}
