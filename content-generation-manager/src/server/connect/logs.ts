import "server-only";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { tx } from "../db";
import { ConnectError } from "./google";

/**
 * Server access logs → crawler hits. The upload is reduced to how search and AI crawlers crawl the
 * site: one row per day × crawler × path × status. Visitor lines, IP addresses and query strings are
 * discarded and never stored.
 *
 * A crawler is recognised by its user-agent string only. That can be faked; reverse-DNS
 * verification is not done, and every row says so (`verified = false`).
 */

export const MAX_LOG_BYTES = 60 * 1024 * 1024;

const BOTS: [name: string, kind: "search" | "ai" | "other", re: RegExp][] = [
  ["googlebot", "search", /googlebot|google-inspectiontool|googleother|storebot-google/i],
  ["bingbot", "search", /bingbot|bingpreview|msnbot/i],
  ["yandexbot", "search", /yandex(?:bot|images|mobilebot)/i],
  ["baiduspider", "search", /baiduspider/i],
  ["duckduckbot", "search", /duckduckbot|duckassistbot/i],
  ["applebot", "search", /applebot/i],
  ["gptbot", "ai", /gptbot|oai-searchbot|chatgpt-user/i],
  ["claudebot", "ai", /claudebot|claude-user|claude-searchbot|anthropic-ai/i],
  ["perplexitybot", "ai", /perplexitybot|perplexity-user/i],
  ["google-extended", "ai", /google-extended|google-cloudvertexbot/i],
  ["bytespider", "ai", /bytespider/i],
  ["ccbot", "ai", /ccbot/i],
  ["meta-externalagent", "ai", /meta-externalagent|facebookbot/i],
  ["amazonbot", "ai", /amazonbot/i],
  ["ahrefsbot", "other", /ahrefsbot/i],
  ["semrushbot", "other", /semrushbot/i],
  ["dataforseobot", "other", /dataforseobot/i],
];
const MONTH: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
// Apache / Nginx "combined": host ident user [time] "METHOD path proto" status bytes "referer" "user-agent"
const LINE = /^\S+ \S+ \S+ \[(\d{2})\/([A-Za-z]{3})\/(\d{4})[^\]]*\] "(?:[A-Z]+) (\S+)[^"]*" (\d{3}) (\S+)(?: "[^"]*" "([^"]*)")?/;

export type LogLine = { date: string; path: string; status: number; bytes: number; bot: string; kind: "search" | "ai" | "other" } | null;

/** One log line → a crawler hit, or null (not a crawler, or not a combined-format line). Pure — exported for the tests. */
export function parseLogLine(line: string): LogLine {
  const m = LINE.exec(line);
  if (!m || !m[7]) return null;
  const bot = BOTS.find(([, , re]) => re.test(m[7]));
  if (!bot || !MONTH[m[2]]) return null;
  return { date: `${m[3]}-${MONTH[m[2]]}-${m[1]}`, path: (m[4].split(/[?#]/)[0] || "/").slice(0, 300), status: Number(m[5]), bytes: Number(m[6]) || 0, bot: bot[0], kind: bot[1] };
}

export type LogSummary = { filename: string; lines: number; parsed: number; crawlerHits: number; rows: number; from: string | null; to: string | null; bots: { bot: string; kind: string; hits: number }[]; note: string };

/** Pure aggregation — exported for the tests. */
export function aggregateLog(text: string, maxRows = 50_000) {
  const by = new Map<string, { date: string; bot: string; bot_kind: string; path: string; status: number; hits: number; bytes: number }>();
  let lines = 0, parsed = 0, hits = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    lines++;
    if (LINE.test(line)) parsed++;
    const h = parseLogLine(line);
    if (!h) continue;
    hits++;
    const k = `${h.date}|${h.bot}|${h.path}|${h.status}`;
    const a = by.get(k);
    if (a) {
      a.hits++;
      a.bytes += h.bytes;
    } else by.set(k, { date: h.date, bot: h.bot, bot_kind: h.kind, path: h.path, status: h.status, hits: 1, bytes: h.bytes });
  }
  let rows = [...by.values()];
  let folded = false;
  if (rows.length > maxRows) {
    // Keep the most-crawled paths; the rest become "(other)" per day, crawler and status. Hit totals are unchanged.
    const vol = new Map<string, number>();
    for (const r of rows) vol.set(r.path, (vol.get(r.path) ?? 0) + r.hits);
    const keep = new Set([...vol].sort((a, b) => b[1] - a[1]).slice(0, 5000).map((x) => x[0]));
    const again = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const p = keep.has(r.path) ? r.path : "(other)";
      const k = `${r.date}|${r.bot}|${p}|${r.status}`;
      const a = again.get(k);
      if (a) {
        a.hits += r.hits;
        a.bytes += r.bytes;
      } else again.set(k, { ...r, path: p });
    }
    rows = [...again.values()];
    folded = true;
  }
  return { rows, lines, parsed, hits, folded };
}

export async function ingestAccessLog(tenantId: string, filename: string, data: Buffer): Promise<LogSummary> {
  if (data.length > MAX_LOG_BYTES) throw new ConnectError("That log file is larger than 60 MB", "Upload one day or one week at a time, or a file filtered to crawler user-agents.");
  let text: string;
  try {
    text = (data[0] === 0x1f && data[1] === 0x8b ? zlib.gunzipSync(data, { maxOutputLength: 400 * 1024 * 1024 }) : data).toString("utf8");
  } catch {
    throw new ConnectError("That file could not be read", "Upload a plain-text access log or a .gz of one.");
  }
  const a = aggregateLog(text);
  if (!a.parsed) throw new ConnectError("No line in that file is in the Apache / Nginx “combined” log format", "The format needed is: host - - [date] \"GET /path HTTP/1.1\" 200 1234 \"referer\" \"user-agent\". Ask the host for the raw access log, not an error log or a CDN summary.");
  if (!a.hits) throw new ConnectError(`The file was read (${a.parsed.toLocaleString("en-IN")} request lines) but none is from a search or AI crawler`, "Check that the log includes the user-agent column and covers a period when crawlers visited.");
  const uploadId = crypto.randomUUID();
  const name = filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "access.log";
  await tx([tenantId], async (q) => {
    // The same file uploaded again replaces its earlier rows instead of doubling the counts.
    await q.q(`delete from crawler_hits where tenant_id = $1 and filename = $2`, [tenantId, name]);
    for (let i = 0; i < a.rows.length; i += 2000)
      await q.q(
        `insert into crawler_hits (tenant_id, upload_id, filename, date, bot, bot_kind, verified, path, status, hits, bytes)
         select $1::uuid, $2::uuid, $3, date, bot, bot_kind, false, path, status, hits, bytes
           from jsonb_to_recordset($4::jsonb) as x(date date, bot text, bot_kind text, path text, status int, hits float8, bytes float8)`,
        [tenantId, uploadId, name, JSON.stringify(a.rows.slice(i, i + 2000))]);
  });
  const bots = new Map<string, { bot: string; kind: string; hits: number }>();
  for (const r of a.rows) bots.set(r.bot, { bot: r.bot, kind: r.bot_kind, hits: (bots.get(r.bot)?.hits ?? 0) + r.hits });
  const dates = a.rows.map((r) => r.date).sort();
  return {
    filename: name, lines: a.lines, parsed: a.parsed, crawlerHits: a.hits, rows: a.rows.length, from: dates[0] ?? null, to: dates[dates.length - 1] ?? null,
    bots: [...bots.values()].sort((x, y) => y.hits - x.hits),
    note: `Crawlers are recognised by user-agent only (not verified by reverse DNS).${a.folded ? " Rarely crawled paths are grouped as “(other)”; hit totals are unchanged." : ""}`,
  };
}

export async function crawlerSummary(tenantId: string) {
  return tx([tenantId], async (q) => ({
    totals: await q.one<{ hits: number; rows: number; from: string | null; to: string | null; files: number }>(
      `select coalesce(sum(hits),0)::float8 hits, count(*)::int rows, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to", count(distinct filename)::int files from crawler_hits where tenant_id = $1`, [tenantId]),
    bots: await q.q<{ bot: string; kind: string; hits: number; pages: number; errors: number }>(
      `select bot, max(bot_kind) kind, sum(hits)::float8 hits, count(distinct path)::int pages, coalesce(sum(hits) filter (where status >= 400),0)::float8 errors from crawler_hits where tenant_id = $1 group by bot order by sum(hits) desc`, [tenantId]),
    files: await q.q<{ filename: string; uploaded_at: string; hits: number }>(`select filename, max(uploaded_at) uploaded_at, sum(hits)::float8 hits from crawler_hits where tenant_id = $1 group by filename order by max(uploaded_at) desc limit 10`, [tenantId]),
  }));
}
export const removeCrawlerLog = (tenantId: string, filename: string) => tx([tenantId], (q) => q.q(`delete from crawler_hits where tenant_id = $1 and filename = $2`, [tenantId, filename]));
