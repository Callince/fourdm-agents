import type { Campaign } from "./campaigns";

/**
 * Geography helpers shared by every agent. Country → DataForSEO location code, default language, and the
 * search engines that matter there. Engine weights are ASSUMED planning weights (search-share order of
 * magnitude), never presented as measured — the algorithms agent labels them so.
 */
const COUNTRIES: Record<string, { code: string; dfs: number; lang: string; aliases: string[]; engines: [string, number][] }> = {
  India: { code: "IN", dfs: 2356, lang: "en", aliases: ["india", "bharat"], engines: [["google", 0.95], ["bing", 0.04], ["yahoo", 0.01]] },
  "United States": { code: "US", dfs: 2840, lang: "en", aliases: ["united states", "usa", "u.s.", "america"], engines: [["google", 0.87], ["bing", 0.09], ["yahoo", 0.03]] },
  "United Kingdom": { code: "GB", dfs: 2826, lang: "en", aliases: ["united kingdom", "uk", "britain", "england"], engines: [["google", 0.92], ["bing", 0.06], ["yahoo", 0.02]] },
  "United Arab Emirates": { code: "AE", dfs: 2784, lang: "en", aliases: ["uae", "united arab emirates", "dubai", "abu dhabi"], engines: [["google", 0.95], ["bing", 0.04], ["yahoo", 0.01]] },
  Singapore: { code: "SG", dfs: 2702, lang: "en", aliases: ["singapore"], engines: [["google", 0.93], ["bing", 0.05], ["yahoo", 0.02]] },
  Australia: { code: "AU", dfs: 2036, lang: "en", aliases: ["australia"], engines: [["google", 0.93], ["bing", 0.05], ["yahoo", 0.01]] },
  Canada: { code: "CA", dfs: 2124, lang: "en", aliases: ["canada"], engines: [["google", 0.9], ["bing", 0.07], ["yahoo", 0.02]] },
  Germany: { code: "DE", dfs: 2276, lang: "de", aliases: ["germany", "deutschland"], engines: [["google", 0.9], ["bing", 0.07], ["yahoo", 0.01]] },
  France: { code: "FR", dfs: 2250, lang: "fr", aliases: ["france"], engines: [["google", 0.9], ["bing", 0.06], ["yahoo", 0.02]] },
  "Saudi Arabia": { code: "SA", dfs: 2682, lang: "ar", aliases: ["saudi", "ksa"], engines: [["google", 0.95], ["bing", 0.04], ["yahoo", 0.01]] },
  Russia: { code: "RU", dfs: 2643, lang: "ru", aliases: ["russia"], engines: [["yandex", 0.65], ["google", 0.33], ["bing", 0.01]] },
  China: { code: "CN", dfs: 2156, lang: "zh", aliases: ["china"], engines: [["baidu", 0.6], ["bing", 0.2], ["google", 0.03]] },
  Japan: { code: "JP", dfs: 2392, lang: "ja", aliases: ["japan"], engines: [["google", 0.78], ["yahoo", 0.13], ["bing", 0.08]] },
};
/** Search Console reports countries as lower-case ISO alpha-3 codes ("ind") — the value stored in gsc_rows.country. */
const GSC_COUNTRY: Record<string, string> = { IN: "ind", US: "usa", GB: "gbr", AE: "are", SG: "sgp", AU: "aus", CA: "can", DE: "deu", FR: "fra", SA: "sau", RU: "rus", CN: "chn", JP: "jpn" };

export type Geo = {
  countries: { name: string; code: string; dfs_location_code: number; language_code: string; gsc_country: string }[];
  /** First country — the one single-market API calls use. */
  primary: { name: string; code: string; dfs_location_code: number; language_code: string; gsc_country: string };
  cities: string[];
  /** "derived": the brief names no place, so the list comes from the brand's own "… in <place>" searches and location pages. */
  cities_basis?: "brief" | "derived";
  multi_market: boolean;
  engines: { engine: "google" | "bing" | "yahoo" | "yandex" | "baidu"; weight: number; basis: "assumed" }[];
};

export function geoOf(c: Pick<Campaign, "geography" | "languages">): Geo {
  const text = (c.geography || "").toLowerCase();
  const found = Object.entries(COUNTRIES).filter(([, v]) => v.aliases.some((a) => new RegExp(`(^|[^a-z])${a.replace(/\./g, "\\.")}([^a-z]|$)`).test(text)));
  const list = (found.length ? found : [["India", COUNTRIES.India] as const]).map(([name, v]) => ({ name, code: v.code, dfs_location_code: v.dfs, language_code: v.lang, gsc_country: GSC_COUNTRY[v.code] ?? "" }));
  // Cities: whatever follows a dash/colon, or the comma list when no country word is present.
  const tail = (c.geography || "").split(/[—–:-]/).slice(1).join(" ") || (found.length ? "" : c.geography || "");
  const aliasSet = new Set(Object.values(COUNTRIES).flatMap((v) => v.aliases));
  const cities = tail.split(/[,;/\n]| and /i).map((s) => s.trim()).filter((s) => s && s.length < 40 && !aliasSet.has(s.toLowerCase())).slice(0, 40);
  const w = new Map<string, number>();
  for (const [name] of found.length ? found : [["India", COUNTRIES.India] as const]) for (const [e, x] of COUNTRIES[name].engines) w.set(e, Math.max(w.get(e) ?? 0, x));
  const total = [...w.values()].reduce((s, x) => s + x, 0) || 1;
  return {
    countries: list, primary: list[0], cities, multi_market: list.length > 1 || /,|\band\b/.test(c.languages || ""),
    engines: [...w.entries()].sort((a, b) => b[1] - a[1]).map(([engine, x]) => ({ engine: engine as Geo["engines"][number]["engine"], weight: Math.round((x / total) * 1000) / 1000, basis: "assumed" as const })),
  };
}
