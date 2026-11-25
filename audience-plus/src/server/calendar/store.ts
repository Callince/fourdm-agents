import "server-only";
import type { Q } from "@/server/db";
import { REFERENCE_EVENTS } from "@/lib/calendar-reference";
import { INDIAN_REGIONS, CAL_KINDS, type CalendarEvent, type CalKind, type CalSource } from "./types";
import { isValidDate } from "./dates";
import type { EventInputT, EventPatchT } from "./schemas";

/**
 * Calendar data input: per-brand copy of the reference festival / wedding calendar plus the brand's
 * own events (sales, launches, subsidy changes), CSV and Calendarific imports.
 * All functions take a tenant-scoped Q (RLS) — callers wrap them in tx([tenantId]).
 */

const COLS = `id, key, name, start_date::text as start, end_date::text as "end", regions, kind, purchase, source, verified, enabled, note, updated_at::text as "updatedAt"`;

const bump = new Map<string, number>();
/** Monotonic per-process change counter — the analysis cache keys on it. */
export const calendarVersion = (tenantId: string) => bump.get(tenantId) ?? 0;
const touched = (tenantId: string) => bump.set(tenantId, (bump.get(tenantId) ?? 0) + 1);

const REGION_BY_LOWER = new Map<string, string>(INDIAN_REGIONS.map((r) => [r.toLowerCase(), r]));
const REGION_ALIASES: Record<string, string> = {
  "all": "ALL", "national": "ALL", "india": "ALL", "all india": "ALL", "pan india": "ALL", "nct of delhi": "Delhi", "new delhi": "Delhi",
  "national capital territory of delhi": "Delhi", "orissa": "Odisha", "pondicherry": "Puducherry", "tamilnadu": "Tamil Nadu", "j&k": "Jammu and Kashmir",
};
/** Canonical region spelling (so "tamil nadu" and "Tamil Nadu" match leads.region); unknown names pass through trimmed. */
export function normRegion(r: string) {
  const t = r.trim().replace(/\s+/g, " ");
  const l = t.toLowerCase();
  return REGION_ALIASES[l] ?? REGION_BY_LOWER.get(l) ?? t;
}
export function normRegions(rs: string[]) {
  const out = [...new Set(rs.map(normRegion).filter(Boolean))];
  return out.includes("ALL") ? ["ALL"] : out;
}

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "event";

/** Copy the reference calendar into this brand the first time the calendar is used. */
export async function ensureCalendar(q: Q, tenantId: string) {
  const st = await q.one<{ tenant_id: string }>(`select tenant_id from calendar_state where tenant_id = $1`, [tenantId]);
  if (st) return false;
  await insertReference(q, tenantId, "missing");
  await q.q(`insert into calendar_state (tenant_id, reference_count) values ($1,$2) on conflict (tenant_id) do nothing`, [tenantId, REFERENCE_EVENTS.length]);
  touched(tenantId);
  return true;
}

async function insertReference(q: Q, tenantId: string, mode: "missing" | "restore") {
  const rows = REFERENCE_EVENTS.map((e) => ({
    key: e.key, name: e.name, start_date: e.start, end_date: e.end, regions: normRegions(e.regions), kind: e.kind, purchase: e.purchase, note: e.note ?? null,
  }));
  const conflict = mode === "restore"
    ? `do update set name = excluded.name, start_date = excluded.start_date, end_date = excluded.end_date, regions = excluded.regions, kind = excluded.kind,
         purchase = excluded.purchase, note = excluded.note, source = 'reference', verified = false, enabled = true, updated_at = now()`
    : `do nothing`;
  const r = await q.q<{ id: string }>(
    `insert into calendar_events (tenant_id, key, name, start_date, end_date, regions, kind, purchase, source, verified, enabled, note)
     select $1, x.key, x.name, x.start_date, x.end_date, array(select jsonb_array_elements_text(x.regions)), x.kind, x.purchase, 'reference', false, true, x.note
       from jsonb_to_recordset($2::jsonb) as x(key text, name text, start_date date, end_date date, regions jsonb, kind text, purchase boolean, note text)
     on conflict (tenant_id, key) ${conflict}
     returning id`,
    [tenantId, JSON.stringify(rows)],
  );
  return r.length;
}

/** Restore the reference events: "restore" resets edited reference rows and re-adds deleted ones; "missing" only re-adds deleted ones. */
export async function resetReference(q: Q, tenantId: string, mode: "restore" | "missing") {
  await q.q(`insert into calendar_state (tenant_id, reference_count) values ($1,$2) on conflict (tenant_id) do nothing`, [tenantId, REFERENCE_EVENTS.length]);
  const n = await insertReference(q, tenantId, mode);
  touched(tenantId);
  return { restored: n, total: REFERENCE_EVENTS.length };
}

export async function listEvents(q: Q, tenantId: string, opts: { from?: string; to?: string; enabledOnly?: boolean } = {}) {
  await ensureCalendar(q, tenantId);
  const where = ["tenant_id = $1"];
  const args: unknown[] = [tenantId];
  if (opts.from) { args.push(opts.from); where.push(`end_date >= $${args.length}::date`); }
  if (opts.to) { args.push(opts.to); where.push(`start_date <= $${args.length}::date`); }
  if (opts.enabledOnly) where.push("enabled");
  return q.q<CalendarEvent>(`select ${COLS} from calendar_events where ${where.join(" and ")} order by start_date, name`, args);
}

export async function getEvent(q: Q, tenantId: string, id: string) {
  return q.one<CalendarEvent>(`select ${COLS} from calendar_events where tenant_id = $1 and id = $2`, [tenantId, id]);
}

async function uniqueKey(q: Q, tenantId: string, base: string) {
  const taken = new Set((await q.q<{ key: string }>(`select key from calendar_events where tenant_id = $1 and key like $2`, [tenantId, `${base}%`])).map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now().toString(36)}`;
}
/** Keys end in the year so the same festival in different years pools into one family (familyOf). */
export const keyFor = (name: string, start: string) => `${slug(name)}-${start.slice(0, 4)}`;

export async function createEvent(q: Q, tenantId: string, input: EventInputT, source: CalSource = "custom") {
  await ensureCalendar(q, tenantId);
  const key = input.key ? input.key : await uniqueKey(q, tenantId, keyFor(input.name, input.start));
  const row = await q.one<CalendarEvent>(
    `insert into calendar_events (tenant_id, key, name, start_date, end_date, regions, kind, purchase, source, verified, enabled, note)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (tenant_id, key) do nothing
     returning ${COLS}`,
    [tenantId, key, input.name, input.start, input.end, normRegions(input.regions), input.kind, input.purchase, source, input.verified, input.enabled, input.note ?? null],
  );
  touched(tenantId);
  return row;
}

export async function updateEvent(q: Q, tenantId: string, id: string, patch: EventPatchT) {
  const cur = await getEvent(q, tenantId, id);
  if (!cur) return null;
  const next = { ...cur, ...patch, regions: patch.regions ? normRegions(patch.regions) : cur.regions };
  if (next.end < next.start) throw new RangeError("End date must be on or after the start date");
  // Editing the dates of a reference event is the brand verifying/correcting it.
  const verified = patch.verified ?? (patch.start || patch.end ? true : cur.verified);
  const row = await q.one<CalendarEvent>(
    `update calendar_events set name = $3, start_date = $4, end_date = $5, regions = $6, kind = $7, purchase = $8, verified = $9, enabled = $10,
            note = $11, updated_at = now()
      where tenant_id = $1 and id = $2 returning ${COLS}`,
    [tenantId, id, next.name, next.start, next.end, next.regions, next.kind, next.purchase, verified, next.enabled, patch.note === undefined ? cur.note : patch.note],
  );
  touched(tenantId);
  return row;
}

export async function deleteEvent(q: Q, tenantId: string, id: string) {
  const r = await q.one<{ key: string; name: string }>(`delete from calendar_events where tenant_id = $1 and id = $2 returning key, name`, [tenantId, id]);
  touched(tenantId);
  return r;
}

export async function bulkEnable(q: Q, tenantId: string, ids: string[], enabled: boolean) {
  const r = await q.q<{ id: string }>(`update calendar_events set enabled = $3, updated_at = now() where tenant_id = $1 and id = any($2::uuid[]) returning id`, [tenantId, ids, enabled]);
  touched(tenantId);
  return r.length;
}

export async function recordImport(q: Q, tenantId: string, summary: Record<string, unknown>) {
  await q.q(
    `insert into calendar_state (tenant_id, last_import) values ($1,$2) on conflict (tenant_id) do update set last_import = excluded.last_import`,
    [tenantId, JSON.stringify({ ...summary, at: new Date().toISOString() })],
  );
}

export async function calendarMeta(q: Q, tenantId: string) {
  return q.one<{ seeded_at: string; reference_count: number; last_import: Record<string, unknown> }>(
    `select seeded_at::text, reference_count, last_import from calendar_state where tenant_id = $1`,
    [tenantId],
  );
}

// ── CSV import ─────────────────────────────────────────────────────────
/** Minimal RFC-4180 parser: quoted fields, doubled quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f); f = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

function csvDate(s: string) {
  const t = s.trim();
  if (isValidDate(t)) return t;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t); // DD/MM/YYYY (Indian convention)
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    if (isValidDate(iso)) return iso;
  }
  return null;
}
const bool = (s: string | undefined, dflt: boolean) => {
  if (s == null || s.trim() === "") return dflt;
  return /^(1|y|yes|true|t)$/i.test(s.trim());
};

export const CSV_COLUMNS = ["name", "start", "end", "regions", "kind", "purchase", "key", "note", "enabled", "verified"] as const;

export type ImportSummary = { imported: number; updated: number; skipped: number; confirmed?: number; conflicts?: { name: string; ours: string; theirs: string }[]; errors: { line: number; message: string }[] };

/** Columns: name, start, end, regions (separated by ; or |), kind, purchase, and optional key, note, enabled, verified. Upserts by key. */
export async function importCsv(q: Q, tenantId: string, csv: string): Promise<ImportSummary> {
  await ensureCalendar(q, tenantId);
  const rows = parseCsv(csv.replace(/^﻿/, ""));
  const out: ImportSummary = { imported: 0, updated: 0, skipped: 0, errors: [] };
  if (rows.length < 2) {
    out.errors.push({ line: 1, message: "Need a header row and at least one event" });
    return out;
  }
  if (rows.length > 2001) {
    out.errors.push({ line: 1, message: "At most 2,000 events per file" });
    return out;
  }
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (name: string) => head.indexOf(name === "start" ? (head.includes("start") ? "start" : "start_date") : name === "end" ? (head.includes("end") ? "end" : "end_date") : name);
  for (const req of ["name", "start", "regions", "kind"]) {
    if (col(req) < 0) {
      out.errors.push({ line: 1, message: `Missing column "${req}". Expected: ${CSV_COLUMNS.join(", ")}` });
      return out;
    }
  }
  const valid: { key: string; name: string; start_date: string; end_date: string; regions: string[]; kind: CalKind; purchase: boolean; enabled: boolean; verified: boolean; note: string | null }[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const get = (c: string) => (col(c) >= 0 ? (r[col(c)] ?? "").trim() : "");
    const line = i + 1;
    const name = get("name");
    const start = csvDate(get("start"));
    const end = get("end") ? csvDate(get("end")) : start;
    const kind = get("kind").toLowerCase().replace(/[\s-]+/g, "_") as CalKind;
    const regions = normRegions(get("regions").split(/[;|]/).map((x) => x.trim()).filter(Boolean));
    if (name.length < 2 || name.length > 120) { out.errors.push({ line, message: "Name must be 2–120 characters" }); continue; }
    if (!start) { out.errors.push({ line, message: `Start date "${get("start")}" is not YYYY-MM-DD or DD/MM/YYYY` }); continue; }
    if (!end || end < start) { out.errors.push({ line, message: "End date is invalid or before the start date" }); continue; }
    if (!CAL_KINDS.includes(kind)) { out.errors.push({ line, message: `Kind must be one of ${CAL_KINDS.join(", ")}` }); continue; }
    if (!regions.length) { out.errors.push({ line, message: "Regions is empty (use ALL for national)" }); continue; }
    const rawKey = get("key").toLowerCase();
    if (rawKey && !/^[a-z0-9][a-z0-9-]{1,79}$/.test(rawKey)) { out.errors.push({ line, message: "Key: lowercase letters, digits and dashes only" }); continue; }
    const key = rawKey || keyFor(name, start);
    if (seen.has(key)) { out.skipped++; out.errors.push({ line, message: `Duplicate key "${key}" in this file — row skipped` }); continue; }
    seen.add(key);
    valid.push({ key, name, start_date: start, end_date: end, regions, kind, purchase: bool(get("purchase"), kind === "wedding_season" || kind === "sale"), enabled: bool(get("enabled"), true), verified: bool(get("verified"), true), note: get("note").slice(0, 300) || null });
  }
  if (valid.length) {
    const res = await q.q<{ inserted: boolean }>(
      `insert into calendar_events (tenant_id, key, name, start_date, end_date, regions, kind, purchase, source, verified, enabled, note)
       select $1, x.key, x.name, x.start_date, x.end_date, array(select jsonb_array_elements_text(x.regions)), x.kind, x.purchase, 'csv', x.verified, x.enabled, x.note
         from jsonb_to_recordset($2::jsonb) as x(key text, name text, start_date date, end_date date, regions jsonb, kind text, purchase boolean, verified boolean, enabled boolean, note text)
       on conflict (tenant_id, key) do update set name = excluded.name, start_date = excluded.start_date, end_date = excluded.end_date, regions = excluded.regions,
          kind = excluded.kind, purchase = excluded.purchase, source = 'csv', verified = excluded.verified, enabled = excluded.enabled, note = excluded.note, updated_at = now()
       returning (xmax = 0) as inserted`,
      [tenantId, JSON.stringify(valid)],
    );
    out.imported = res.filter((r) => r.inserted).length;
    out.updated = res.length - out.imported;
  }
  await recordImport(q, tenantId, { source: "csv", imported: out.imported, updated: out.updated, errors: out.errors.length });
  touched(tenantId);
  return out;
}

/** Used by the Calendarific importer after the network call (outside it). */
export async function upsertImported(
  q: Q,
  tenantId: string,
  items: { key: string; name: string; start: string; end: string; regions: string[]; kind: CalKind; purchase: boolean; enabled: boolean; note: string | null }[],
  source: CalSource,
): Promise<ImportSummary> {
  await ensureCalendar(q, tenantId);
  const existing = await q.q<CalendarEvent>(`select ${COLS} from calendar_events where tenant_id = $1`, [tenantId]);
  const out: ImportSummary = { imported: 0, updated: 0, skipped: 0, confirmed: 0, conflicts: [], errors: [] };
  const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4));
  const fresh: typeof items = [];
  for (const it of items) {
    const w = words(it.name);
    const match = existing.find((e) => e.kind !== "wedding_season" && [...words(e.name)].some((x) => w.has(x)) && Math.abs(Date.parse(e.start) - Date.parse(it.start)) <= 3 * 864e5);
    if (match) {
      if (match.start === it.start) {
        // An external calendar agrees with our date: mark it verified.
        if (!match.verified) {
          await q.q(`update calendar_events set verified = true, updated_at = now() where id = $1 and tenant_id = $2`, [match.id, tenantId]);
          match.verified = true;
          out.confirmed = (out.confirmed ?? 0) + 1;
        } else out.skipped++;
      } else {
        out.conflicts!.push({ name: match.name, ours: match.start, theirs: it.start });
      }
      continue;
    }
    fresh.push(it);
  }
  if (fresh.length) {
    const res = await q.q<{ inserted: boolean }>(
      `insert into calendar_events (tenant_id, key, name, start_date, end_date, regions, kind, purchase, source, verified, enabled, note)
       select $1, x.key, x.name, x.start_date, x.end_date, array(select jsonb_array_elements_text(x.regions)), x.kind, x.purchase, $3, true, x.enabled, x.note
         from jsonb_to_recordset($2::jsonb) as x(key text, name text, start_date date, end_date date, regions jsonb, kind text, purchase boolean, enabled boolean, note text)
       on conflict (tenant_id, key) do update set name = excluded.name, start_date = excluded.start_date, end_date = excluded.end_date, regions = excluded.regions, updated_at = now()
       returning (xmax = 0) as inserted`,
      [tenantId, JSON.stringify(fresh.map((f) => ({ key: f.key, name: f.name, start_date: f.start, end_date: f.end, regions: normRegions(f.regions), kind: f.kind, purchase: f.purchase, enabled: f.enabled, note: f.note }))), source],
    );
    out.imported = res.filter((r) => r.inserted).length;
    out.updated = res.length - out.imported;
  }
  touched(tenantId);
  return out;
}
