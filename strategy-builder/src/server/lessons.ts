import "server-only";
import { sys } from "./db";

/**
 * What the pipelines learn from their own runs, kept in the database so the next run starts from it:
 * a model the account cannot use is not tried again, a model that rejected an input as too long is sent less next
 * time, a task whose reply was cut off gets more room, a platform crawler that keeps failing is rested, and a site
 * that asked for a slower pace is read slowly from the first request. Nothing here can fail a run: every read and
 * write is best-effort.
 */
export type Lesson = Record<string, unknown>;
const g = globalThis as unknown as { __sbLessons?: { at: number; map: Map<string, Lesson> } };
const TTL = 60_000;

async function load(): Promise<Map<string, Lesson>> {
  if (g.__sbLessons && Date.now() - g.__sbLessons.at < TTL) return g.__sbLessons.map;
  try {
    const rows = await sys<{ key: string; value: Lesson }>(`select key, value from lessons`);
    g.__sbLessons = { at: Date.now(), map: new Map(rows.map((r) => [r.key, r.value ?? {}])) };
  } catch {
    g.__sbLessons ??= { at: Date.now(), map: new Map() };
  }
  return g.__sbLessons.map;
}

export async function lesson(key: string): Promise<Lesson> {
  return (await load()).get(key) ?? {};
}

/** Merge `patch` into what is known under `key`. */
export async function learn(key: string, patch: Lesson, note = ""): Promise<void> {
  try {
    const map = await load();
    map.set(key, { ...(map.get(key) ?? {}), ...patch });
    await sys(`insert into lessons (key, value, note) values ($1, $2::jsonb, $3)
               on conflict (key) do update set value = lessons.value || excluded.value, hits = lessons.hits + 1, note = excluded.note, updated_at = now()`, [key, JSON.stringify(patch), note.slice(0, 300)]);
  } catch {
    /* a lesson that cannot be stored is simply learnt again next time */
  }
}

export async function allLessons() {
  return sys<{ key: string; value: Lesson; hits: number; note: string; updated_at: string }>(`select key, value, hits, note, updated_at from lessons order by updated_at desc limit 200`).catch(() => []);
}

export const num = (v: unknown, d = 0) => (typeof v === "number" && isFinite(v) ? v : d);
