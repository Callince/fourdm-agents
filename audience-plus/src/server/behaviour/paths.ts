import type { PathRule } from "@/lib/experience";

/**
 * Page templating: heatmaps, scores and studies group by page *template* (/models/[slug]-style),
 * never by full URL. Query strings and fragments never reach here (the collector strips them).
 *
 * Order: the tenant's own rules (glob → template), then automatic templating of segments that look
 * like identifiers (numbers, UUIDs, long hex or mixed tokens) so one page per record doesn't explode
 * the page list or leak identifiers into the dashboard.
 */

const ID_SEG = [
  /^\d+$/, // 1234
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // uuid
  /^[0-9a-f]{12,}$/i, // long hex
  /^(?=.*\d)(?=.*[a-z])[a-z0-9_-]{16,}$/i, // long mixed token
];

function globToRe(pattern: string) {
  return new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]+") + "/?$");
}

export function templatePath(rawPath: string, rules: PathRule[] = []): string {
  let p = (rawPath || "/").split(/[?#]/)[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep raw */
  }
  p = p.replace(/\/{2,}/g, "/");
  if (!p.startsWith("/")) p = "/" + p;
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  for (const r of rules) {
    try {
      if (globToRe(r.pattern).test(p)) return r.template.slice(0, 200);
    } catch {
      /* bad rule: skip */
    }
  }
  const segs = p.split("/").map((s, i) => (i === 0 ? s : ID_SEG.some((re) => re.test(s)) ? ":id" : s.slice(0, 80)));
  return (segs.join("/") || "/").slice(0, 200);
}
