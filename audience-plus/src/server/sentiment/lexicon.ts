import crypto from "node:crypto";
import type { Label } from "./types";

/**
 * Deterministic sentiment fallback (no model key) + text hygiene for stored samples.
 * English + common Hinglish (romanised Hindi) terms used in Indian auto/EV reviews and news.
 * Negators within the two preceding tokens flip a term ("not good", "accha nahi").
 */

const POS = [
  "good", "great", "excellent", "awesome", "amazing", "love", "loved", "loving", "best", "superb", "fantastic", "impressive", "impressed",
  "smooth", "reliable", "recommend", "recommended", "happy", "satisfied", "worth", "value", "comfortable", "fast", "quick", "stylish",
  "premium", "solid", "brilliant", "perfect", "outstanding", "wonderful", "helpful", "efficient", "affordable", "trusted", "win", "wins",
  "award", "launch", "launches", "record", "growth", "surge", "strong", "praised", "top", "leading", "safe", "safest", "improved", "upgrade",
  // Hinglish
  "accha", "achha", "acha", "badhiya", "badiya", "mast", "zabardast", "jabardast", "shandaar", "shandar", "sahi", "bindaas", "kamaal",
  "kamal", "jhakaas", "sundar", "pasand", "khush", "dhansu", "ekdum", "paisa-vasool",
];
const NEG = [
  "bad", "worst", "poor", "terrible", "horrible", "awful", "hate", "fraud", "scam", "fire", "fires", "caught", "recall", "recalled",
  "complaint", "complaints", "complain", "issue", "issues", "problem", "problems", "defect", "defective", "faulty", "delay", "delayed",
  "broke", "broken", "useless", "disappointed", "disappointing", "refund", "cheated", "cheat", "rude", "slow", "overpriced", "expensive",
  "drop", "drops", "dropped", "failure", "failed", "fails", "breakdown", "stranded", "unsafe", "danger", "dangerous", "lawsuit", "probe",
  "penalty", "banned", "ban", "decline", "losses", "loss", "worse", "angry", "pathetic", "waste", "lag", "glitch", "noise", "leak",
  // Hinglish
  "bekar", "bekaar", "ghatiya", "bakwas", "bakwaas", "kharab", "kharaab", "dhoka", "dhokha", "faltu", "pareshan", "pareshani", "bura",
  "loot", "lootna", "jhooth", "jhoot", "gussa", "ganda",
];
const PHRASES_POS = ["value for money", "paisa vasool", "worth it", "highly recommend", "no complaints", "no issues", "no problem"];
const PHRASES_NEG = ["range anxiety", "range drop", "not worth", "waste of money", "customer care", "service centre issue", "never again", "stay away", "caught fire"];
const NEGATORS = new Set(["not", "no", "never", "dont", "don't", "isn't", "isnt", "wasn't", "wasnt", "hardly", "nahi", "nahin", "nai", "mat", "na", "without"]);
const posSet = new Set(POS), negSet = new Set(NEG);

export function lexiconScore(text: string): { label: Label; score: number } {
  let t = ` ${text.toLowerCase().replace(/[^a-z0-9'\s-]/g, " ").replace(/\s+/g, " ")} `;
  let score = 0;
  // Neutralising phrases first ("no complaints" is positive, not negative).
  for (const p of PHRASES_POS) if (t.includes(` ${p} `)) { score += 1.5; t = t.split(` ${p} `).join(" "); }
  for (const p of PHRASES_NEG) if (t.includes(` ${p} `)) { score -= 1.5; t = t.split(` ${p} `).join(" "); }
  const toks = t.trim().split(" ").filter(Boolean);
  toks.forEach((w, i) => {
    const v = posSet.has(w) ? 1 : negSet.has(w) ? -1 : 0;
    if (!v) return;
    const before = toks.slice(Math.max(0, i - 2), i);
    const after = toks.slice(i + 1, i + 2); // Hindi negation follows the word: "accha nahi"
    const negated = before.some((b) => NEGATORS.has(b)) || after.some((a) => a === "nahi" || a === "nahin" || a === "nai");
    score += negated ? -v : v;
  });
  return { label: score >= 1 ? "positive" : score <= -1 ? "negative" : "neutral", score };
}

/** Normalise a sentiment value from a listening-tool export (label or score). */
export function normalizeSentiment(v: unknown): Label | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v > 0.05 ? "positive" : v < -0.05 ? "negative" : "neutral";
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (/^(pos|positive|\+|good|favou?rable)/.test(s)) return "positive";
  if (/^(neg|negative|-|bad|unfavou?rable|critical)/.test(s)) return "negative";
  if (/^(neu|neutral|mixed|0|none|n\/a)/.test(s)) return "neutral";
  const n = Number(s);
  if (isFinite(n)) return normalizeSentiment(n);
  return null;
}

/** Remove e-mail addresses, phone numbers and @handles; collapse whitespace; truncate. */
export function scrub(text: string, max = 280) {
  const t = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, "[phone]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[phone]")
    .replace(/(^|\s)@\w{2,}/g, "$1@user")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export const contentHash = (s: string) => crypto.createHash("sha256").update(s.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);

export const INDIAN_STATES = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand",
  "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan",
  "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal", "Delhi", "Jammu and Kashmir", "Ladakh",
  "Chandigarh", "Puducherry",
];
const CITY_STATE: Record<string, string> = {
  bengaluru: "Karnataka", bangalore: "Karnataka", mysuru: "Karnataka", mysore: "Karnataka", mumbai: "Maharashtra", pune: "Maharashtra",
  nagpur: "Maharashtra", chennai: "Tamil Nadu", coimbatore: "Tamil Nadu", madurai: "Tamil Nadu", hyderabad: "Telangana", delhi: "Delhi",
  "new delhi": "Delhi", noida: "Uttar Pradesh", gurugram: "Haryana", gurgaon: "Haryana", jaipur: "Rajasthan", ahmedabad: "Gujarat",
  surat: "Gujarat", kochi: "Kerala", cochin: "Kerala", thiruvananthapuram: "Kerala", lucknow: "Uttar Pradesh", kolkata: "West Bengal",
  indore: "Madhya Pradesh", bhopal: "Madhya Pradesh", chandigarh: "Chandigarh", bhubaneswar: "Odisha", patna: "Bihar", visakhapatnam: "Andhra Pradesh",
};
const STATE_BY_LOWER = new Map(INDIAN_STATES.map((s) => [s.toLowerCase(), s]));

/** Map a free-text location to an Indian state name (as used in geo_region), else 'IN'. */
export function normalizeRegion(v: unknown): string {
  if (v == null) return "IN";
  const s = String(v).trim().toLowerCase().replace(/\s+/g, " ");
  if (!s || s === "in" || s === "india" || s === "national" || s === "all") return "IN";
  if (STATE_BY_LOWER.has(s)) return STATE_BY_LOWER.get(s)!;
  if (s === "tn") return "Tamil Nadu";
  if (s === "ka") return "Karnataka";
  if (s === "mh") return "Maharashtra";
  if (s === "ts" || s === "tg") return "Telangana";
  if (s === "up") return "Uttar Pradesh";
  if (CITY_STATE[s]) return CITY_STATE[s];
  for (const part of s.split(/[,/|-]/).map((p) => p.trim())) {
    if (STATE_BY_LOWER.has(part)) return STATE_BY_LOWER.get(part)!;
    if (CITY_STATE[part]) return CITY_STATE[part];
  }
  return "IN";
}

/** Net sentiment on the −100..100 scale. */
export const netOf = (pos: number, neg: number, total: number) => (total > 0 ? Math.max(-100, Math.min(100, (100 * (pos - neg)) / total)) : 0);
