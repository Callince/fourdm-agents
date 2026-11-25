// Bounded-concurrency map.
//
// Almost every network call in this app sat in a `for … of … await` loop, which
// makes independent requests wait in a queue for no reason. The 45 SERP probes
// that feed the AI-discoverable class ran one at a time at ~8s each: six minutes
// of latency for work that has no ordering constraint at all. The same shape
// repeated across the competitor loops, the crawl plan and Lighthouse.
//
// This runs the same calls, against the same endpoints, returning the same data
// — only concurrently. There is NO quality trade here: nothing is skipped,
// sampled or shortened. It is purely the difference between waiting in series
// and waiting in parallel.
//
// Concurrency is bounded rather than unlimited because the providers rate-limit,
// and a 429 storm would be slower than the serial version. Results keep INPUT
// ORDER regardless of completion order, so downstream code that assumed a stable
// sequence still works.
'use strict';

async function mapLimit(items, limit, fn) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  if (!list.length) return out;

  const width = Math.max(1, Math.min(limit | 0 || 1, list.length));
  let next = 0;

  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      try { out[i] = await fn(list[i], i); }
      // A failure is that item's result, never the whole batch's. The callers
      // here already treat null as "this source gave nothing" and carry on.
      catch { out[i] = null; }
    }
  };

  await Promise.all(Array.from({ length: width }, worker));
  return out;
}

/* Sensible per-provider ceilings.

   DataForSEO and Ahrefs are ordinary REST APIs and tolerate a handful of
   parallel requests comfortably. Apify actor runs are far heavier — each spins
   up a container — so those stay low. These are deliberately conservative: the
   gain from 1→6 is enormous, the gain from 6→20 is small and the risk of being
   rate-limited is not. */
const LIMITS = {
  serp: 6,        // DataForSEO live SERP reads
  keywords: 4,    // keyword ideas / suggestions / ranked-keywords
  domains: 4,     // per-competitor metric pulls
  crawl: 3,       // Apify actor runs
  light: 2        // Lighthouse (mobile + desktop for one URL)
};

module.exports = { mapLimit, LIMITS };
