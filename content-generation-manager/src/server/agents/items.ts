import { kindOf, SOCIAL_PLATFORMS, WEBSITE_PAGES, type ContentKind } from "@/lib/content";
import type { Campaign } from "../campaigns";
import type { AgentCtx } from "./types";
import { asStr, obj, objList, prior, strList } from "./shared";

/** One output the run must deliver, before anything is written. */
export type Item = {
  idx: number; label: string; topic: string; angle?: string; reader_question?: string;
  platform?: string; format?: string; page?: string; scheduled_date?: string;
  primary?: string | null; secondary?: string[]; long_tail?: string[];
};

const platformLabel = (k: string) => SOCIAL_PLATFORMS.find((p) => p.key === k)?.label ?? k;
const fmtDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Posting days for a calendar: `perWeek` slots a week, spread over the week, starting on/after `start`. */
export function calendarDates(start: string | null | undefined, perWeek: number, n: number): string[] {
  const slots: Record<number, number[]> = { 1: [2], 2: [1, 4], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] };
  const days = slots[Math.max(1, Math.min(7, Math.round(perWeek) || 3))];
  const s = start && /^\d{4}-\d{2}-\d{2}$/.test(start) ? new Date(`${start}T00:00:00Z`) : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  const monday = new Date(s);
  monday.setUTCDate(s.getUTCDate() - ((s.getUTCDay() + 6) % 7));
  const out: string[] = [];
  for (let w = 0; out.length < n && w < 520; w++)
    for (const d of days) {
      const x = new Date(monday);
      x.setUTCDate(monday.getUTCDate() + w * 7 + d);
      if (x >= s && out.length < n) out.push(x.toISOString().slice(0, 10));
    }
  return out;
}

/** The outputs the brief asks for — decided from the brief alone, so every planning agent works on the same list. */
export function baseItems(c: Campaign): Item[] {
  const kind = kindOf(c.content_kind).key as ContentKind;
  const s = c.content_spec ?? {};
  const n = Math.max(1, Math.min(60, c.outputs_count || 1));
  const topic = (s.topic || "").trim() || c.objective.slice(0, 160) || `${c.brand} — ${c.category}`;
  const cyc = <T,>(list: T[], i: number) => list[i % list.length];
  const round = (list: unknown[], i: number) => (list.length && i >= list.length ? ` · version ${Math.floor(i / list.length) + 1}` : "");
  const items: Item[] = [];
  for (let i = 0; i < n; i++) {
    const idx = i + 1;
    if (kind === "website") {
      const pages = [...(s.pages ?? []).map((p) => WEBSITE_PAGES.find((w) => w.key === p)?.label ?? p), ...(s.custom_pages ?? [])];
      const list = pages.length ? pages : ["Home page"];
      const page = cyc(list, i);
      items.push({ idx, label: `${page}${round(list, i)}`, topic: `${page} for ${c.brand}${s.topic ? ` — ${s.topic}` : ""}`, page });
    } else if (kind === "meta") {
      const list = (s.meta_pages ?? []).length ? s.meta_pages! : ["Home page"];
      const page = cyc(list, i);
      items.push({ idx, label: `Metadata · ${page}${round(list, i)}`.slice(0, 90), topic: `Metadata for ${page}${s.topic ? ` — ${s.topic}` : ""}`, page });
    } else if (kind === "cluster") {
      const pillar = (s.pillar || "").trim() || topic;
      items.push(idx === 1 ? { idx, label: "Pillar article", topic: pillar, format: "pillar" } : { idx, label: `Supporting article ${idx - 1}`, topic: `${pillar} — supporting article ${idx - 1}`, format: "supporting" });
    } else if (kind === "social" || kind === "calendar" || kind === "linkedin") {
      const plats = kind === "linkedin" ? ["linkedin"] : (s.platforms ?? []).length ? s.platforms! : ["instagram"];
      const platform = cyc(plats, i);
      if (kind === "calendar") {
        const dates = calendarDates(s.calendar_start, s.posts_per_week ?? 3, n);
        const date = dates[i] ?? dates[dates.length - 1];
        items.push({ idx, label: `${platformLabel(platform)} · ${fmtDate(new Date(`${date}T00:00:00Z`))}`, topic, platform, scheduled_date: date });
      } else items.push({ idx, label: `${platformLabel(platform)} post ${Math.floor(i / plats.length) + 1}`, topic, platform });
    } else if (kind === "copywriting" || kind === "utility" || kind === "authority") {
      const formats = (s.formats ?? []).length ? s.formats! : kind === "copywriting" ? ["Headlines"] : kind === "utility" ? ["FAQs"] : ["Thought-leadership article"];
      const format = cyc(formats, i);
      items.push({ idx, label: `${format}${round(formats, i)}`, topic, format });
    } else {
      const unit = kind === "blog" ? "Article" : kind === "landing" ? "Landing page" : "Piece";
      items.push({ idx, label: `${unit} ${idx}`, topic });
    }
  }
  return items;
}

/** The items as the later agents see them: the objective agent's angles and the keyword plan's allocation folded in. */
export function itemsOf(ctx: AgentCtx): Item[] {
  const base = baseItems(ctx.campaign);
  const angles = new Map(objList(prior(ctx, "objective").items).map((x) => [Number(x.idx), x]));
  const alloc = new Map(objList(obj(prior(ctx, "keywords").plan).allocation).map((x) => [Number(x.idx), x]));
  return base.map((it) => {
    const a = angles.get(it.idx), k = alloc.get(it.idx);
    return {
      ...it,
      topic: asStr(a?.topic, 300) || it.topic,
      angle: asStr(a?.angle, 500) || undefined,
      reader_question: asStr(a?.reader_question, 300) || undefined,
      primary: asStr(k?.primary, 200) || null,
      secondary: strList(k?.secondary, 12, 200),
      long_tail: strList(k?.long_tail, 12, 200),
    };
  });
}

/** What Python's matching commands take for one item. */
export const matchItem = (it: Item) => ({ idx: it.idx, topic: [it.topic, it.angle].filter(Boolean).join(" — "), keywords: [it.primary, ...(it.secondary ?? []), ...(it.long_tail ?? [])].filter((x): x is string => !!x) });

// ───────────── Construction: what makes each output unlike the others ─────────────
const LONG = {
  opening: [
    "Open on one specific scene or moment a reader would recognise — a place, a time, a small detail — then turn to the subject.",
    "Open with the plain answer to the reader's question in the first two sentences; the rest earns it.",
    "Open with a number or fact taken from the supplied material, stated flatly, then say why it is odd or interesting.",
    "Open by naming a common belief about the subject and saying, without drama, where it goes wrong.",
    "Open with a short first-person or brand-voice observation from doing the work — something only someone in the trade would say.",
    "Open in the middle of a practical problem: what the reader is trying to do and what gets in the way.",
    "Open with a direct question the reader has actually typed or asked, then start answering it straight away.",
    "Open with a comparison between two concrete things the reader already knows.",
  ],
  structure: [
    "Problem → what causes it → what to do, in that order. Sections of clearly different lengths.",
    "A walk through in the order things actually happen (first this, later that), like explaining a process to a colleague.",
    "Question-led: each section heading is a real question a reader asks; answers start with the answer.",
    "One argument carried from start to finish; headings are short plain labels, few of them.",
    "Compare the options side by side, with one small table, then say which suits whom.",
    "Start narrow (one case or example), then widen to the general point, then return to the case.",
    "Myth and fact: take three or four wrong ideas in turn; give each a different amount of space.",
    "A checklist-led piece: the list comes early, the explanation of each point follows in prose.",
  ],
  closing: [
    "End on the last practical point. No summary, no sign-off paragraph.",
    "End with a single concrete next step the reader can take today.",
    "End by returning to the detail or scene the piece opened with.",
    "End with an honest limit: who this is not for, or when it does not apply.",
    "End with one short sentence of opinion.",
    "End with the product link line, stated as plainly as a shopkeeper would say it.",
  ],
  rhythm: [
    "Mostly medium sentences with a very short one every paragraph or two. A few long ones that carry a list or an aside.",
    "Short paragraphs up top, longer ones in the middle where the explaining happens. One single-sentence paragraph only.",
    "Conversational: contractions, the odd sentence starting with And or But, questions used sparingly.",
    "Measured and exact: longer sentences with clear clauses, broken by blunt short statements of fact.",
    "Brisk: plenty of sentences under ten words, but never three of the same length in a row.",
  ],
  pov: ["Second person (you), spoken directly.", "First person plural (we), as the brand.", "Third person, reported like a feature writer.", "Mixed: we for the brand's experience, you for the reader's situation."],
};
const SOCIAL = {
  opening: [
    "First line is a specific observation, not a claim — something seen, heard or counted.",
    "First line is a short blunt statement the audience might disagree with.",
    "First line is a question asked the way a friend would ask it.",
    "First line drops the reader into a small moment (a time, a place, a thing).",
    "First line is a number from the supplied material with no adjective attached.",
    "First line is a confession or small mistake, plainly told.",
    "First line names who the post is for, in their own words.",
  ],
  structure: [
    "One thought, told straight through in a short paragraph or two.",
    "A tiny story: situation, what happened, what it showed.",
    "A before and after, without the words before and after.",
    "A short list of three to five plain lines, each a different length, then one line of comment.",
    "A how-to in steps the reader could do today.",
    "An opinion, the reason for it, and one example.",
    "A behind-the-scenes note about how something is made or done.",
  ],
  closing: [
    "End on the point. No call to action.",
    "End with one soft, specific invitation in the brand's own words.",
    "End with a real question the brand would actually want answered.",
    "End with a dry or light closing line.",
    "End with where to find the product, said once and simply.",
  ],
  rhythm: ["Short lines, but paragraphs not single-sentence stacks.", "Loose and chatty, like a voice note typed out.", "Tight and exact; every sentence a fact or a picture.", "One long flowing sentence among short ones."],
  pov: ["First person singular, a person at the brand speaking.", "First person plural (we).", "Second person (you).", "Observational third person."],
};

/** A deterministic construction for output `idx` of `n`: every axis steps at its own pace, so no two outputs share the set. */
export function construction(idx: number, social: boolean) {
  const bank = social ? SOCIAL : LONG;
  const i = idx - 1;
  const pick = (list: string[], step: number, off = 0) => list[(i * step + off) % list.length];
  return {
    opening: pick(bank.opening, 1),
    structure: pick(bank.structure, 3, 1),
    closing: pick(bank.closing, 1, 2),
    rhythm: pick(bank.rhythm, 2, 1),
    pov: pick(bank.pov, 1, i >> 2),
    signature: `${i % bank.opening.length}-${(i * 3 + 1) % bank.structure.length}-${(i + 2) % bank.closing.length}-${(i * 2 + 1) % bank.rhythm.length}`,
  };
}
