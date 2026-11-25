/**
 * Install snippet for a brand's site (pure — safe to import from client components such as Settings).
 * The loader stub queues calls made before the SDK arrives, so `audience.track(...)` works immediately.
 */

export type SnippetTenant = {
  publicKey: string;
  cnameHost?: string | null;
  cnameStatus?: string | null;
  /** this app's public origin, used until the CNAME is verified */
  appOrigin: string;
  /**
   * A path on the brand's OWN site that proxies to this app (e.g. "/ap"), configured as a rewrite in
   * their front end. Preferred over the CNAME when set: the identity cookie is then first-party in
   * the strict sense, which is the only arrangement Safari does not cap at 7 days.
   */
  sameOriginPath?: string | null;
  /** the brand's site origin, required to render a same-origin snippet */
  siteOrigin?: string | null;
};

/** "/ap" → "/ap"; "ap/" → "/ap"; anything unusable → null. */
export function normaliseSameOriginPath(p: string | null | undefined): string | null {
  if (!p) return null;
  const clean = `/${String(p).trim().replace(/^\/+|\/+$/g, "")}`;
  return /^\/[a-z0-9][a-z0-9/_-]{0,38}$/i.test(clean) ? clean : null;
}

/** Where the SDK and collector are served for this tenant: the verified CNAME, else the app origin. */
export function collectorBase(t: SnippetTenant): string {
  const same = normaliseSameOriginPath(t.sameOriginPath);
  if (same && t.siteOrigin) return `${t.siteOrigin.replace(/\/$/, "")}${same}`;
  return t.cnameHost && t.cnameStatus === "verified" ? `https://${t.cnameHost}` : t.appOrigin.replace(/\/$/, "");
}

/**
 * The rewrite the brand adds to their own front end. Printed in Settings so it can be copied
 * verbatim; the destination is this app, and the `:path*` wildcard covers the SDK, the recorder,
 * the beacon endpoint and the consent endpoint in one rule.
 */
export function sameOriginRewrite(t: SnippetTenant): { source: string; destination: string } | null {
  const same = normaliseSameOriginPath(t.sameOriginPath);
  if (!same) return null;
  return { source: `${same}/:path*`, destination: `${t.appOrigin.replace(/\/$/, "")}/:path*` };
}

export function sdkUrl(t: SnippetTenant): string {
  return `${collectorBase(t)}/s/${t.publicKey}/sdk.js`;
}

export function installSnippet(t: SnippetTenant): string {
  const src = sdkUrl(t);
  return [
    `<!-- Audience+ (first-party, consent-gated) -->`,
    `<script>`,
    `!function(w,d,u){if(w.audience)return;var q=[],a=w.audience={q:q};["track","identify","page","search","submitForm","openPreferences","onConsent","flush"].forEach(function(m){a[m]=function(){q.push([m,[].slice.call(arguments)])}});`,
    `var s=d.createElement("script");s.async=1;s.src=u;(d.head||d.documentElement).appendChild(s)}(window,document,${JSON.stringify(src)});`,
    `</script>`,
  ].join("\n");
}

/** Minimal markup hints shown next to the snippet in Settings. */
export const MARKUP_HINTS = [
  { attr: "data-audience-lead-form", on: "<form>", does: "Marks a lead form: its submission creates a lead (sent even if analytics is refused — it's the visitor's own enquiry)." },
  { attr: 'data-audience-event="dealer_locator_used"', on: "any element", does: "Sends that event on click; other data-audience-* attributes become its fields." },
  { attr: 'data-audience-view="event_type"', on: "any element", does: "Sends the event once when the element is half visible." },
  { attr: "data-audience-cta", on: "buttons / links", does: "Tracks impressions, hovers and clicks by label." },
  { attr: "data-audience-search", on: "<form>", does: "Sends search_query with the term on submit (or call audience.search(term, resultCount))." },
  { attr: "data-audience-page data-audience-product=… data-audience-topic=…", on: "page wrapper", does: "Tags page views with product/topic." },
  { attr: "data-audience-preferences", on: "a link", does: "Opens the privacy choices panel (or call audience.openPreferences())." },
  { attr: "data-audience-ignore", on: "any element", does: "Nothing inside is tracked." },
] as const;
