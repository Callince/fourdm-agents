import "server-only";
import { hostOf } from "../campaigns";
import { learn, lesson, num } from "../lessons";

type Learnt = { host?: string; throttled?: boolean; needed_browser?: boolean; read?: boolean };

/** Seconds between requests each of these sites should start at, from what earlier runs learnt ({} when nothing is known). */
export async function slowHosts(urls: (string | undefined | null)[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const h of new Set(urls.map((u) => hostOf(u)).filter(Boolean))) {
    const l = await lesson(`host:${h}`);
    if (num(l.slow) > 0) out[h] = num(l.slow);
  }
  return out;
}

/** Remember what a site scan found out about a site: it asked for a slower pace, or it only shows its copy in a browser. */
export async function rememberHost(l: Learnt | undefined | null): Promise<void> {
  if (!l?.host) return;
  const prev = await lesson(`host:${l.host}`);
  if (l.throttled) await learn(`host:${l.host}`, { slow: Math.min(6, Math.max(1.5, num(prev.slow) * 1.5 || 1.5)) }, "the site answered 429/503 — it is read more slowly from now on");
  // three clean reads in a row at the slow pace: ease back towards the normal pace
  else if (num(prev.slow) > 0 && l.read) {
    const clean = num(prev.clean) + 1;
    await learn(`host:${l.host}`, clean >= 3 ? { slow: num(prev.slow) > 1.6 ? Math.round((num(prev.slow) / 1.5) * 10) / 10 : 0, clean: 0 } : { clean }, "read cleanly at the slower pace");
  }
  if (l.needed_browser && !prev.render) await learn(`host:${l.host}`, { render: true }, "the site shows its copy only in a browser");
}
