import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { z } from "zod";
import { DATA_DIR, tx, type Q } from "@/server/db";
import { openBytesForTenant, sealBytesForTenant } from "@/server/vault";
import { hasExperienceConsent } from "@/server/ingest/collector";
import { isBot } from "@/server/ingest/ua";
import { scrubText } from "@/server/ingest/pii";
import type { IngestConfig, IngestTenant } from "@/server/ingest/tenant";
import { templatePath } from "./paths";

/**
 * Session-replay chunks (rrweb events), consented + sampled sessions only.
 * Stored outside the database: gzip → AES-256-GCM under the tenant's vault data key → one file per
 * chunk under DATA_DIR/replay/<tenant>/<session>/<seq>.bin, with key version and expiry in
 * bx_replay_chunks. Retention deletes the files; erasure deletes them for the subject.
 *
 * Defence in depth: the SDK masks every input and PII-looking text before it leaves the browser,
 * and the server re-scrubs every string value here (emails and phone numbers become placeholders).
 */

export const REPLAY_MAX_BYTES = 256 * 1024;
const MAX_CHUNKS_PER_SESSION = 400;
const ROOT = () => path.join(DATA_DIR, "replay");

export const ReplayBody = z.object({
  pv: z.string().regex(/^pv_[0-9a-f]{16}$/),
  path: z.string().max(2048),
  seq: z.number().int().min(0).max(100_000),
  events: z.array(z.unknown()).min(1).max(5000),
});

/**
 * Fields of an rrweb event tree that can carry human-readable text: text nodes, mutation text values,
 * input values (already masked in the browser), and text-bearing attributes. Geometry and styling
 * (SVG path data, points, viewBox, style, class, srcset, CSS text) are left untouched — digits there
 * are coordinates, not phone numbers.
 */
const TEXT_KEYS = new Set([
  "textContent", "value", "text", "placeholder", "title", "alt", "aria-label", "aria-description", "label", "href",
  "content", "data-label", "data-audience-label", "name", "summary", "tooltip",
]);
const NEVER_KEYS = new Set(["d", "points", "viewBox", "style", "class", "srcset", "src", "_cssText", "transform", "path", "fill", "stroke", "href:xlink"]);

/** Walk the rrweb event tree and redact emails and phone numbers in the fields that can hold them. */
export function scrubReplay(v: unknown, key = "", depth = 0): unknown {
  if (depth > 60) return null;
  if (typeof v === "string") return TEXT_KEYS.has(key) && !NEVER_KEYS.has(key) && v.length >= 6 ? scrubText(v, 1_000_000) : v;
  if (Array.isArray(v)) return v.map((x) => scrubReplay(x, key, depth + 1));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubReplay(x, k, depth + 1);
    return o;
  }
  return v;
}

function fileFor(tenantId: string, sessionId: string, seq: number) {
  const safe = sessionId.replace(/[^a-z0-9_]/gi, "");
  return path.join(ROOT(), tenantId, safe, `${seq}.bin`);
}

export type ReplayResult = { ok: true; stored: boolean } | { ok: false; reason: "disabled" | "no_consent" | "no_session" | "bot" | "not_sampled" | "session_cap" };

export async function storeReplayChunk(
  ctx: { tenant: IngestTenant; cfg: IngestConfig; anonId: string | null; session: { id: string } | null; ua: string },
  body: z.infer<typeof ReplayBody>,
): Promise<ReplayResult> {
  const { tenant, cfg } = ctx;
  if (!cfg.enabled.includes("experience")) return { ok: false, reason: "disabled" };
  if (tenant.experience.replaySample <= 0) return { ok: false, reason: "not_sampled" };
  if (isBot(ctx.ua)) return { ok: false, reason: "bot" };
  if (!ctx.anonId || !(await hasExperienceConsent(tenant.id, ctx.anonId))) return { ok: false, reason: "no_consent" };
  if (!ctx.session) return { ok: false, reason: "no_session" };
  const sid = ctx.session.id, anonId = ctx.anonId;

  const clean = JSON.stringify(scrubReplay(body.events));
  const gz = zlib.gzipSync(Buffer.from(clean));
  const pathT = scrubText(templatePath(new URL(body.path, "https://x.invalid").pathname, tenant.experience.pathRules), 200);
  const file = fileFor(tenant.id, sid, body.seq);

  return tx([tenant.id], async (q) => {
    const n = await q.one<{ n: number; dup: boolean }>(
      `select count(*)::int n, bool_or(seq = $3) dup from bx_replay_chunks where tenant_id = $1 and session_id = $2`,
      [tenant.id, sid, body.seq],
    );
    if (n?.dup) return { ok: true as const, stored: false };
    if ((n?.n ?? 0) >= MAX_CHUNKS_PER_SESSION) return { ok: false as const, reason: "session_cap" as const };
    const sealed = await sealBytesForTenant(q, tenant.id, gz);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, sealed.bytes, { mode: 0o600 });
    await q.q(
      `insert into bx_replay_chunks (tenant_id, session_id, seq, anon_id, pageview_id, path_t, file, key_version, bytes, events, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + ($11 || ' days')::interval)
       on conflict (tenant_id, session_id, seq) do nothing`,
      [tenant.id, sid, body.seq, anonId, body.pv, pathT, path.relative(ROOT(), file), sealed.keyVersion, sealed.bytes.length, body.events.length, String(tenant.experience.replayDays)],
    );
    await q.q(`update bx_sessions set has_replay = true where tenant_id = $1 and session_id = $2`, [tenant.id, sid]);
    return { ok: true as const, stored: true };
  });
}

/** Read every chunk of a session, decrypted, in order (dashboard player). */
export async function readReplay(q: Q, tenantId: string, sessionId: string): Promise<unknown[]> {
  const chunks = await q.q<{ seq: number; file: string; key_version: number }>(
    `select seq, file, key_version from bx_replay_chunks where tenant_id = $1 and session_id = $2 and expires_at > now() order by seq`,
    [tenantId, sessionId],
  );
  const out: unknown[] = [];
  for (const c of chunks) {
    const full = path.join(ROOT(), c.file);
    if (!full.startsWith(ROOT() + path.sep) || !fs.existsSync(full)) continue;
    const plain = await openBytesForTenant(q, tenantId, fs.readFileSync(full), c.key_version);
    const evs = JSON.parse(zlib.gunzipSync(plain).toString("utf8"));
    if (Array.isArray(evs)) out.push(...evs);
  }
  return out;
}

export function deleteReplayFiles(files: string[]) {
  let n = 0;
  for (const f of files) {
    const full = path.join(ROOT(), f);
    if (!full.startsWith(ROOT() + path.sep)) continue;
    try {
      fs.rmSync(full, { force: true });
      n++;
    } catch {
      /* already gone */
    }
  }
  return n;
}

// ───────────── viewer tickets (short-lived, signed, per user + session) ─────────────

const TICKET_TTL_MS = 5 * 60_000;
function ticketKey() {
  const g = globalThis as unknown as { __apReplayKey?: Buffer };
  return (g.__apReplayKey ??= crypto.randomBytes(32));
}
export function issueTicket(tenantId: string, sessionId: string, userId: string, now = Date.now()) {
  const exp = now + TICKET_TTL_MS;
  const msg = `${tenantId}.${sessionId}.${userId}.${exp}`;
  const sig = crypto.createHmac("sha256", ticketKey()).update(msg).digest("base64url");
  return { ticket: `${exp}.${sig}`, expiresAt: new Date(exp).toISOString() };
}
export function checkTicket(ticket: string, tenantId: string, sessionId: string, userId: string, now = Date.now()) {
  const m = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(ticket || "");
  if (!m || Number(m[1]) < now) return false;
  const want = crypto.createHmac("sha256", ticketKey()).update(`${tenantId}.${sessionId}.${userId}.${m[1]}`).digest();
  const got = Buffer.from(m[2], "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * The most recent recorded page structure (rrweb Meta + FullSnapshot) for a page template and
 * breakpoint — the backdrop the heatmap is drawn on for sites the dashboard cannot frame directly.
 * Text was masked in the browser and re-scrubbed on arrival, exactly as in the recording itself.
 */
export async function latestSnapshot(q: Q, tenantId: string, pathT: string, bp: string): Promise<{ sessionId: string; events: unknown[] } | null> {
  const cands = await q.q<{ session_id: string; pageview_id: string }>(
    `select c.session_id, c.pageview_id from bx_replay_chunks c join bx_pageviews p on p.tenant_id = c.tenant_id and p.pageview_id = c.pageview_id
      where c.tenant_id = $1 and c.path_t = $2 and p.bp = $3 and c.expires_at > now()
      group by 1, 2 order by max(c.created_at) desc limit 5`,
    [tenantId, pathT, bp],
  );
  for (const c of cands) {
    const evs = (await readReplay(q, tenantId, c.session_id)) as { type?: number }[];
    for (let i = 0; i < evs.length; i++) {
      if (evs[i]?.type !== 2) continue;
      let meta: { type?: number } | null = null;
      for (let j = i - 1; j >= 0; j--) if (evs[j]?.type === 4) { meta = evs[j]; break; }
      if (meta) return { sessionId: c.session_id, events: [meta, evs[i]] };
    }
  }
  return null;
}
