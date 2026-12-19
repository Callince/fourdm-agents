import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";
import { steadyFetch } from "./steady";

/**
 * Like-for-like stand-ins for an OpenRouter model. Identical in every application that carries it.
 *
 * When a task's model cannot be used — delisted, timing out, overloaded, refusing the format — the call moves to
 * the models that sit closest to it in OpenRouter's own catalogue, instead of jumping straight to a much dearer
 * (or much weaker) one:
 *   - same class by price: output price between 0.4× and 2.5× of the original, input between 0.3× and 3×
 *     (price is the best public signal of a model's tier);
 *   - enough room: at least half the original's context window;
 *   - a text model from an established lab, generally available (no previews, free tiers or special-purpose
 *     variants), released in the last 18 months when its date is known;
 *   - one per lab, a different lab from the original first — so one lab's outage cannot take the stand-in too;
 *   - able to return JSON when the task needs JSON.
 * Closest price first. Nothing is hard-coded: the list follows the catalogue as models come and go.
 *
 * The catalogue is read at most every 6 hours and a copy is kept on disk — entries are never removed from the copy —
 * so a model that has just been delisted can still be matched by what it used to cost.
 *
 * health: a model that keeps failing is rested for a while, so the calls after the first go straight to its
 * stand-in instead of each waiting out the same timeout. An empty or unreadable reply counts as a failure (a model
 * that answers HTTP 200 with nothing is as unusable as one that times out), and rests are kept on disk
 * (DATA_DIR/model-health.json) so a restart does not send every agent back to a banned model.
 * (SCM copy: the health part differs from the other applications' copies.)
 */

export type Peer = { id: string; name: string; context: number | null; inPerM: number | null; outPerM: number | null; created: number | null; json: boolean; text: boolean; gone?: boolean };

const LABS = ["google", "openai", "anthropic", "deepseek", "qwen", "x-ai", "mistralai", "meta-llama", "moonshotai", "z-ai", "minimax", "cohere", "amazon", "microsoft", "nvidia"];
const NOT_GENERAL = /:free|:extended|:beta|:thinking|preview|-exp\b|experimental|search|guard|embed|audio|image|tts|whisper|vision-only|realtime|moderation|-instruct\b|deep-research|computer-use|codex/i;
const SIX_H = 6 * 3600e3;

type Disk = { at: number; models: Record<string, Peer> };
const g = globalThis as unknown as { __llmPeers?: { book: Disk | null; loading: Promise<Disk> | null; sick: Map<string, { fails: number; until: number }> } };
const st = (g.__llmPeers ??= { book: null, loading: null, sick: new Map() });
const FILE = () => path.join(DATA_DIR, "model-catalog.json");

function fromDisk(): Disk {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), "utf8")) as Disk;
    if (j && typeof j.at === "number" && j.models) return j;
  } catch {}
  return { at: 0, models: {} };
}

type Raw = { id: string; name?: string; created?: number; context_length?: number; pricing?: { prompt?: string; completion?: string }; architecture?: { output_modalities?: string[]; modality?: string }; supported_parameters?: string[] };
export function toPeer(m: Raw): Peer {
  const n = (v: string | undefined) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) * 1e6 : null);
  const out = m.architecture?.output_modalities ?? (m.architecture?.modality ? m.architecture.modality.split("->").pop()!.split("+") : ["text"]);
  return {
    id: m.id, name: m.name ?? m.id, context: m.context_length ?? null, inPerM: n(m.pricing?.prompt), outPerM: n(m.pricing?.completion), created: m.created ?? null,
    json: !m.supported_parameters || m.supported_parameters.includes("response_format") || m.supported_parameters.includes("structured_outputs"),
    text: out.includes("text") && out.length === 1,
  };
}

/** The catalogue, at most 6 hours old when OpenRouter answers; the last copy otherwise. Never throws. */
export async function catalogBook(): Promise<Disk> {
  st.book ??= fromDisk();
  if (Date.now() - st.book.at < SIX_H) return st.book;
  return (st.loading ??= (async () => {
    const book = st.book!;
    try {
      const res = await steadyFetch("OpenRouter", "https://openrouter.ai/api/v1/models", {}, { timeoutMs: 15_000, tries: 2, urgent: true });
      if (!res.ok) throw new Error(`catalogue ${res.status}`);
      const j = (await res.json()) as { data?: Raw[] };
      const live = new Set<string>();
      for (const m of j.data ?? []) {
        book.models[m.id] = toPeer(m);
        live.add(m.id);
      }
      // Kept for matching, but marked so a delisted model is never offered as a stand-in.
      for (const id of Object.keys(book.models)) book.models[id].gone = !live.has(id);
      book.at = Date.now();
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(`${FILE()}.tmp`, JSON.stringify(book));
        fs.renameSync(`${FILE()}.tmp`, FILE());
      } catch {}
    } catch {
      book.at = Date.now() - SIX_H + 10 * 60e3; // could not be read: use the copy, look again in ten minutes
    }
    st.loading = null;
    return book;
  })());
}

const lab = (id: string) => id.split("/")[0];
const ratio = (a: number, b: number) => Math.abs(Math.log(a / b));

/** Pure: the closest stand-ins for `model` in `models`, best first. Exported for the tests. */
export function pickPeers(model: string, models: Peer[], o: { n?: number; json?: boolean; now?: number } = {}): string[] {
  const base = model.replace(/:[a-z]+$/i, "");
  const me = models.find((m) => m.id === model) ?? models.find((m) => m.id === base);
  if (!me || !me.outPerM || !me.inPerM) return [];
  const now = o.now ?? Date.now();
  const scored = models
    .filter((m) => m.id !== me.id && !m.gone && m.text && LABS.includes(lab(m.id)) && !m.id.includes(":") && !NOT_GENERAL.test(m.id) && !m.id.startsWith("openrouter/"))
    .filter((m) => m.outPerM && m.inPerM && m.outPerM / me.outPerM! >= 0.4 && m.outPerM / me.outPerM! <= 2.5 && m.inPerM / me.inPerM! >= 0.3 && m.inPerM / me.inPerM! <= 3)
    .filter((m) => !me.context || !m.context || m.context >= Math.min(me.context, 200_000) * 0.5)
    .filter((m) => !o.json || m.json)
    .filter((m) => !m.created || now / 1000 - m.created < 548 * 86400)
    .map((m) => ({
      m,
      // Distance in price, a little for age, and a nudge towards another lab.
      score: ratio(m.outPerM!, me.outPerM!) + 0.5 * ratio(m.inPerM!, me.inPerM!) + (m.created ? Math.max(0, (now / 1000 - m.created) / (365 * 86400)) * 0.35 : 0.2) + (lab(m.id) === lab(me.id) ? 0.25 : 0),
    }))
    .sort((a, b) => a.score - b.score || a.m.id.localeCompare(b.m.id));
  const out: string[] = [];
  const labs = new Set<string>();
  for (const { m } of scored) {
    if (labs.has(lab(m.id))) continue;
    labs.add(lab(m.id));
    out.push(m.id);
    if (out.length >= (o.n ?? 2)) break;
  }
  return out;
}

/** The stand-ins to try, in order, when `model` cannot be used. Empty when the catalogue has never been read. */
export async function peersOf(model: string, o: { n?: number; json?: boolean } = {}): Promise<string[]> {
  const book = await catalogBook().catch(() => null);
  if (!book) return [];
  return pickPeers(model, Object.values(book.models), o).filter((id) => !isResting("openrouter", id));
}

// ───────────── health ─────────────

const key = (provider: string, model: string) => `${provider}|${model}`;
const DAY = 24 * 3600e3;
const HEALTH_FILE = () => path.join(DATA_DIR, "model-health.json");
/** Rests survive a restart: a model the account cannot use is not tried again by every agent after each restart. */
let healthLoaded = false;
function loadHealth() {
  if (healthLoaded) return;
  healthLoaded = true;
  try {
    const j = JSON.parse(fs.readFileSync(HEALTH_FILE(), "utf8")) as Record<string, { fails: number; until: number }>;
    for (const [k, v] of Object.entries(j)) if (v && v.until > Date.now() && !st.sick.has(k)) st.sick.set(k, { fails: v.fails, until: v.until });
  } catch {}
}
function saveHealth() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const keep = Object.fromEntries([...st.sick.entries()].filter(([, v]) => v.until > Date.now()));
    fs.writeFileSync(`${HEALTH_FILE()}.tmp`, JSON.stringify(keep));
    fs.renameSync(`${HEALTH_FILE()}.tmp`, HEALTH_FILE());
  } catch {}
}
/**
 * A failure of the model itself. `gone` (banned, not found, not available to this account) rests it for 24 hours at
 * once. Anything else — timed out, overloaded, an empty or unreadable reply — rests it after two in a row, for
 * 10 minutes, doubling up to 2 hours. Only a usable reply (modelWorked) clears the count.
 */
export function modelFailed(provider: string, model: string, gone = false) {
  loadHealth();
  const k = key(provider, model);
  const cur = st.sick.get(k) ?? { fails: 0, until: 0 };
  cur.fails++;
  if (gone) cur.until = Date.now() + DAY;
  else if (cur.fails >= 2) cur.until = Date.now() + Math.min(10 * 2 ** (cur.fails - 2), 120) * 60e3;
  st.sick.set(k, cur);
  if (cur.until > Date.now()) saveHealth();
  if (cur.until > Date.now() && (gone || cur.fails === 2)) console.log(`[llm] ${model} is rested until ${new Date(cur.until).toISOString().slice(0, 16).replace("T", " ")} UTC — calls go to its stand-in meanwhile`);
}
export const modelWorked = (provider: string, model: string) => {
  loadHealth();
  const had = st.sick.get(key(provider, model));
  st.sick.delete(key(provider, model));
  if (had && had.until > 0) saveHealth();
};
/** True when OpenRouter's catalogue (as last read) no longer lists the model. Never fetches; unknown → false. */
export function delisted(model: string): boolean {
  const b = (st.book ??= fromDisk());
  return !!b.models[model]?.gone;
}
export const isResting = (provider: string, model: string) => (loadHealth(), (st.sick.get(key(provider, model))?.until ?? 0) > Date.now());
export const restingModels = () => [...st.sick.entries()].filter(([, v]) => v.until > Date.now()).map(([k, v]) => ({ model: k.split("|")[1], provider: k.split("|")[0], until: new Date(v.until).toISOString() }));

/** Drop the steps whose model is resting — unless that would leave nothing to try. Keeps the order. */
export function withoutResting<T extends { route: { provider: string; model: string } }>(steps: T[]): T[] {
  const ok = steps.filter((s) => !isResting(s.route.provider, s.route.model));
  return ok.length ? ok : steps;
}
