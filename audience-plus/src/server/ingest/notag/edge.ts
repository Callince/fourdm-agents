import "server-only";
import { installSnippet } from "@/sdk/snippet";

/**
 * Edge / reverse-proxy collection, for teams who control DNS or a CDN but not the page.
 *
 * Read this before shipping any of it to a brand: **a proxy on its own collects nothing.** It moves
 * where the collector answers from — which is what makes the identity cookie first-party and
 * survive Safari's ITP — but something on the page still has to call it. There are exactly two ways
 * to get that call: a tag (the snippet, or GTM), or an edge include that injects the snippet into
 * the HTML as it passes through. The second variant below does the injection; the first does not,
 * and says so.
 *
 * And the boring truth first: if you can add a DNS record at all, a plain CNAME from id.<domain> to
 * the Audience+ ingestion host is simpler, is verified in Settings → Brand & domain, and needs no
 * Worker. The proxy is for when that CNAME cannot exist — DNS locked behind a proxying CDN, a
 * corporate edge you must route through, or a policy that all traffic leaves via your own CDN.
 */

export type EdgeOptions = {
  /** the hostname the brand will serve the collector on, e.g. collect.brand.com */
  proxyHost: string;
  /** where the Worker forwards to (this app's public origin) */
  upstream: string;
  publicKey: string;
  /** the brand's site domain, for the cookie scope note */
  domain: string | null;
};

const q = (s: string) => JSON.stringify(s);

/**
 * Variant 1 — collector proxy only.
 * Forwards /c/**, /s/** and nothing else. Preserves cookies in both directions and passes the
 * forwarding headers Audience+ needs to scope the cookie to the brand's domain.
 */
export function collectorProxyWorker(o: EdgeOptions) {
  return `// Audience+ collector proxy — deploy on ${o.proxyHost}
// Routes: ${o.proxyHost}/c/*  and  ${o.proxyHost}/s/*   →   ${o.upstream}
// Everything else gets 404, so this hostname can never become an open proxy.
const UPSTREAM = ${q(o.upstream)};
const PROXY_HOST = ${q(o.proxyHost)};
const ALLOW = /^\\/(c|s)\\//;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (!ALLOW.test(url.pathname)) return new Response("Not found", { status: 404 });

    const target = new URL(url.pathname + url.search, UPSTREAM);
    const headers = new Headers(request.headers);
    // Audience+ reads these to resolve the brand by hostname, decide https, and scope the
    // first-party cookie to your domain. Without them the cookie comes back host-only.
    headers.set("x-forwarded-host", PROXY_HOST);
    headers.set("x-forwarded-proto", "https");
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("x-forwarded-for", ip);
    headers.delete("host");

    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });

    // Set-Cookie must survive intact — it is the whole reason for proxying.
    const out = new Headers(upstream.headers);
    out.delete("content-encoding");
    out.delete("content-length");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
`;
}

/**
 * Variant 2 — proxy *and* edge include.
 * This is the only shape that genuinely needs nothing from the site's own code, and it costs more:
 * the brand's HTML must pass through this Worker, so it sits in front of the website, not beside it.
 */
export function edgeInjectWorker(o: EdgeOptions, snippet: string) {
  return `// Audience+ edge include — deploy in front of the website itself (route: ${o.domain ?? "example.com"}/*)
// It does two jobs:
//   1. serves the collector on this origin under /c/* and /s/* (first-party cookies, no CNAME)
//   2. injects the Audience+ snippet into every HTML response, so no page template changes
// It must sit in FRONT of the site. If it only sits on ${o.proxyHost}, job 2 never happens and
// nothing is collected — see the note in Settings → Install.
const UPSTREAM = ${q(o.upstream)};
const SITE_HOST = ${q(o.domain ?? "")};
const SNIPPET = ${q(snippet)};
const COLLECTOR = /^\\/(c|s)\\//;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (COLLECTOR.test(url.pathname)) {
      const target = new URL(url.pathname + url.search, UPSTREAM);
      const headers = new Headers(request.headers);
      headers.set("x-forwarded-host", url.hostname);
      headers.set("x-forwarded-proto", "https");
      const ip = request.headers.get("cf-connecting-ip");
      if (ip) headers.set("x-forwarded-for", ip);
      headers.delete("host");
      const r = await fetch(target, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        redirect: "manual",
      });
      const out = new Headers(r.headers);
      out.delete("content-encoding");
      out.delete("content-length");
      return new Response(r.body, { status: r.status, headers: out });
    }

    const response = await fetch(request);
    const type = response.headers.get("content-type") || "";
    if (!type.includes("text/html")) return response;
    return new HTMLRewriter()
      .on("head", {
        element(el) {
          el.append(SNIPPET, { html: true });
        },
      })
      .transform(response);
  },
};
`;
}

/** nginx, for brands whose edge is their own. Same contract as the Worker. */
export function nginxConfig(o: EdgeOptions) {
  const up = new URL(o.upstream);
  return `# Audience+ collector proxy — ${o.proxyHost}
server {
  listen 443 ssl http2;
  server_name ${o.proxyHost};

  # TLS for ${o.proxyHost} is yours to terminate (the certificate must cover this hostname).

  location ~ ^/(c|s)/ {
    proxy_pass              ${up.origin};
    proxy_http_version      1.1;

    # Audience+ resolves the brand from this header and scopes the cookie to your domain with it.
    proxy_set_header        Host              ${up.host};
    proxy_set_header        X-Forwarded-Host  ${o.proxyHost};
    proxy_set_header        X-Forwarded-Proto https;
    proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header        X-Real-IP         $remote_addr;

    proxy_pass_request_body on;
    proxy_buffering         off;
    # Do not touch Set-Cookie: the identity cookie's Domain attribute is deliberate.
    proxy_cookie_domain     off;
    proxy_cookie_path       off;
    proxy_read_timeout      20s;
  }

  location / { return 404; }
}
`;
}

export function cloudflareRules(o: EdgeOptions) {
  return [
    { step: "DNS", detail: `Add an A or CNAME record for ${o.proxyHost}, proxied (orange cloud). It can point anywhere — the Worker answers before the origin does.` },
    { step: "Workers & Pages → Create → Worker", detail: "Paste the script, deploy." },
    { step: "Worker → Settings → Domains & Routes → Add route", detail: `${o.proxyHost}/c/*  and  ${o.proxyHost}/s/*` },
    { step: "SSL/TLS", detail: `Full (strict). The certificate must cover ${o.proxyHost}; Cloudflare's universal certificate covers one subdomain level.` },
    { step: "Caching", detail: "Add a Cache Rule: bypass cache for /c/* (the collector must never be cached). /s/* may be cached — the SDK carries an ETag." },
  ];
}

export function edgePayload(o: EdgeOptions, appOrigin: string) {
  // The snippet for a proxied collector must point at the proxy host, which the normal Install
  // snippet will not do until a CNAME verifies — and a proxied record never will.
  const snippet = installSnippet({ publicKey: o.publicKey, cnameHost: o.proxyHost, cnameStatus: "verified", appOrigin });
  return {
    proxyHost: o.proxyHost,
    upstream: o.upstream,
    snippet,
    worker: collectorProxyWorker(o),
    workerWithInject: edgeInjectWorker(o, snippet),
    nginx: nginxConfig(o),
    cloudflare: cloudflareRules(o),
    /** The sentence that stops this being oversold. */
    warning:
      "A proxy moves where the collector answers from. It does not put anything on your pages. Unless you deploy the second variant — the Worker that sits in front of the website and injects the snippet into the HTML — someone still has to add the tag, through GTM or the page template. With the proxy alone you will see zero page views.",
    preferCname:
      "If you can add a plain DNS record, do that instead: a CNAME from id.<your domain> to the Audience+ ingestion host gives you the same first-party cookie, is verified in Settings → Brand & domain, and needs no Worker to maintain.",
    verificationNote:
      "A proxied hostname will not pass the CNAME check in Settings — it resolves to your CDN, not to us. That is expected. Keep the brand in test mode (or the “I can't touch the site” collection mode) so setup stops asking.",
  };
}
