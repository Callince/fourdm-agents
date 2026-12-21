// Plain-language reads of the brand connect score, shared by the page and the fact pack (client + server safe).
export const PILLAR_READ: Record<string, { weak: string; strong: string; fix: string }> = {
  reach: { weak: "The campaign has reached little of the audience it planned for.", strong: "The campaign has reached much of the audience it planned for.", fix: "Widen delivery in the segments that are barely touched before adding frequency elsewhere." },
  recall: { weak: "Few people look for the brand by name or come to it directly.", strong: "People look for the brand by name and come to it directly.", fix: "Keep the brand name and a distinctive asset in every piece of reach media, and watch branded search week by week." },
  engagement: { weak: "Visitors arrive but do not stay or look around.", strong: "Visitors stay, read and look around.", fix: "Match landing pages to the promise that brought the visit, and give every page a clear next step." },
  loyalty: { weak: "Few visitors come back.", strong: "A healthy share of visitors come back.", fix: "Give a reason to return: retarget engaged first-time visitors and follow up consented leads." },
  intent: { weak: "Few visitors take a step towards buying.", strong: "Visitors take steps towards buying.", fix: "Shorten the path to pricing, comparison and booking, and send the warmest segments there." },
  advocacy: { weak: "Few people interact with or follow the brand on social.", strong: "People interact with, save and share the brand's social content.", fix: "Post more of the formats that earn saves and shares, and less of what only earns impressions." },
};
export const score1 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : (Math.round(v * 10) / 10).toFixed(1));
export const points = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${(Math.round(v * 10) / 10).toFixed(1)} pts`);
