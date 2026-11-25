"""Platform knowledge: what each CMS / framework limits for SEO, and where the fix for a failing check lives on it
(plugin, configuration or template). Static reference text — chosen by the detected platform and the failing checks."""

PLATFORMS = {
    "WordPress": {
        "limits": ["Themes and page builders often print their own title, canonical and schema, so two SEO sources can conflict.",
                   "Tag, author, date and attachment archives are created automatically and add thin, duplicate URLs.",
                   "Performance depends on the theme and the number of plugins; each plugin can add render-blocking CSS and JavaScript."],
        "fix": {"meta": "Set titles and descriptions in the SEO plugin (Yoast SEO or Rank Math → Search Appearance / Titles & Meta) with a template per post type; edit individual pages in the plugin's box under the editor.",
                "schema": "Use the SEO plugin's schema settings per post type, or add the JSON-LD in the theme through a `wp_head` hook in the child theme's functions.php (never edit the parent theme).",
                "sitemap": "Enable the SEO plugin's XML sitemap, exclude noindex types there, and add its URL to robots.txt.",
                "robots": "Edit robots.txt in the SEO plugin (Tools → File editor) or as a physical file in the web root.",
                "redirect": "Add 301s in the Redirection plugin or the SEO plugin's redirect manager; update menu items under Appearance → Menus.",
                "js": "Content is server-rendered by default; if a block or builder widget loads content by AJAX, switch it to a server-rendered block.",
                "perf": "Add page caching and a CDN (host-level or a caching plugin), defer non-critical scripts, serve WebP/AVIF and remove unused plugins.",
                "template": "Edit the template in a child theme (single.php / archive.php or the block template) so the change applies to every page of that type."}},
    "Shopify": {
        "limits": ["URL structure is fixed (/products/, /collections/, /pages/, /blogs/) and cannot be changed.",
                   "Products are reachable under /collections/<c>/products/<p> as well as /products/<p>; the theme must link to and canonicalise the /products/ URL.",
                   "robots.txt is generated; it can only be changed through the robots.txt.liquid template.",
                   "Apps inject scripts into every page and are the usual cause of slow pages."],
        "fix": {"meta": "Online Store → the product / collection / page → 'Search engine listing' for single pages; for a pattern, edit the <title> and description logic in theme.liquid.",
                "schema": "Add or correct JSON-LD in the theme's section file (main-product.liquid, main-article.liquid) using Liquid objects, so it is filled per product.",
                "sitemap": "The sitemap is automatic; remove unwanted pages by setting the `seo.hidden` metafield to 1.",
                "robots": "Online Store → Themes → Edit code → add templates/robots.txt.liquid and adjust rules there.",
                "redirect": "Online Store → Navigation → URL redirects; update menu links under Navigation.",
                "js": "Keep product copy in Liquid (server-rendered); do not load descriptions or reviews only through an app's JavaScript widget.",
                "perf": "Audit installed apps and remove unused ones, lazy-load below-the-fold images with `loading=\"lazy\"`, and use the `image_url` filter with width parameters.",
                "template": "Edit the theme section / template (Online Store → Themes → Edit code) on a duplicate theme, then publish."}},
    "Magento / Adobe Commerce": {
        "limits": ["Layered navigation and sorting create large numbers of parameter URLs.", "Full-page cache configuration decides server response time.", "Default templates ship thin category copy and duplicate product URLs by category path."],
        "fix": {"meta": "Stores → Configuration → Catalog → Search Engine Optimization for patterns; per product/category under its 'Search Engine Optimization' tab.",
                "schema": "Add JSON-LD in the theme's .phtml template for the page type, or with a structured-data extension.",
                "sitemap": "Marketing → SEO & Search → Site Map; schedule generation and exclude disabled items.",
                "robots": "Content → Design → Configuration → Search Engine Robots.",
                "redirect": "Marketing → SEO & Search → URL Rewrites.",
                "js": "Keep product data in the server-rendered template; avoid Knockout-only rendering for copy and links.",
                "perf": "Enable Varnish full-page cache, JS bundling/deferral and a CDN.",
                "template": "Change the layout XML / .phtml in the custom theme, not in vendor code."}},
    "Next.js": {
        "limits": ["A page is only as crawlable as its rendering mode: content fetched in the browser (client components, useEffect) is absent from the HTML that crawlers and AI bots read first.",
                   "Titles, canonicals and structured data must be written in code for every route — nothing is automatic.",
                   "robots.txt and the sitemap are code too (app/robots.ts, app/sitemap.ts) and go stale unless generated from the same data as the pages."],
        "fix": {"meta": "Export `generateMetadata()` (App Router) or use `<Head>` (Pages Router) in the route file so every page gets its own title, description and `alternates.canonical`.",
                "schema": "Render the JSON-LD inside the server component of the route: `<script type=\"application/ld+json\" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />`, built from the same data as the page.",
                "sitemap": "Generate it in app/sitemap.ts from the routes that are indexable (exclude redirects, noindex and canonicalised URLs) and add `sitemap` to app/robots.ts.",
                "robots": "Edit app/robots.ts (or public/robots.txt). Never disallow /_next/ — engines need those files to render the page.",
                "redirect": "Add permanent redirects in next.config (`redirects()` with `permanent: true`) and change the `<Link href>` in the navigation component to the final URL.",
                "js": "Fetch the data on the server: make the route a Server Component (or use getServerSideProps / getStaticProps with revalidate) so copy, internal links and images are in the first HTML; keep only interactivity in client components.",
                "perf": "Use static generation with revalidation for content pages, `next/image` with explicit sizes, `next/script` with `strategy=\"lazyOnload\"` for tags, and a cacheable `Cache-Control` for HTML that does not vary per user.",
                "template": "Change the shared layout / route component once; it applies to every page built from that route."}},
    "Nuxt": {
        "limits": ["With `ssr: false` or client-only components the HTML is an empty shell.", "Head tags and schema are written per page in code."],
        "fix": {"meta": "Use `useSeoMeta()` / `useHead()` in each page component.", "schema": "Add JSON-LD with `useHead({ script: [{ type: 'application/ld+json', innerHTML: … }] })` in the page.",
                "sitemap": "Use the @nuxtjs/sitemap module driven by the same content source.", "robots": "Use the @nuxtjs/robots module or public/robots.txt.",
                "redirect": "Add `routeRules` with `redirect` (301) in nuxt.config and fix the NuxtLink targets.", "js": "Keep `ssr: true` and fetch with `useAsyncData` / `useFetch` so content is server-rendered; avoid `<ClientOnly>` around copy and links.",
                "perf": "Prerender content routes (`routeRules: { prerender: true }`) and lazy-load heavy components.", "template": "Change the layout or page component once."}},
    "Wix": {
        "limits": ["Limited control of code, rendering and server response; structured data is added through the SEO panel only.", "URL structure for some page types is fixed."],
        "fix": {"meta": "Page → SEO basics, or SEO Settings for patterns by page type.", "schema": "Page → SEO → Advanced SEO → Structured data markup.", "sitemap": "Automatic; hide pages with 'Let search engines index this page' off.",
                "robots": "SEO Tools → Robots.txt Editor.", "redirect": "SEO Tools → URL Redirect Manager.", "js": "Avoid content inside custom embeds/iframes; use native elements.", "perf": "Reduce apps, animations and large media.", "template": "Edit the dynamic page / master page."}},
    "Squarespace": {
        "limits": ["Little control over templates, schema and code.", "Blog and product schema are automatic and cannot be edited directly."],
        "fix": {"meta": "Page settings → SEO.", "schema": "Settings → Advanced → Code Injection (header) for site-wide JSON-LD; page-level code injection for single pages.", "sitemap": "Automatic.", "robots": "Limited: Settings → Crawlers; pages can be hidden from search in page settings.",
                "redirect": "Settings → Advanced → URL Mappings.", "js": "Use native blocks rather than embedded scripts for content.", "perf": "Compress images and limit custom scripts.", "template": "Change the template section or use page-level code injection."}},
    "Webflow": {
        "limits": ["Schema must be added as custom code per template.", "CMS collection URL structure is fixed to /collection/slug."],
        "fix": {"meta": "Page settings → SEO Settings; for collections use field bindings in the Collection Template settings.", "schema": "Collection Template → Custom code (head) with JSON-LD bound to CMS fields.", "sitemap": "Site settings → SEO → auto-generate sitemap.",
                "robots": "Site settings → SEO → robots.txt.", "redirect": "Site settings → Publishing → 301 redirects.", "js": "Keep content in native elements, not custom-code embeds.", "perf": "Use responsive images and limit interactions and third-party scripts.", "template": "Edit the Collection Template or a Symbol/Component."}},
    "Drupal": {
        "limits": ["SEO features come from modules (Metatag, Pathauto, Simple XML Sitemap, Schema.org Metatag) that must be configured per content type."],
        "fix": {"meta": "Metatag module → defaults per content type; per node in its Meta tags tab.", "schema": "Schema.org Metatag module per content type, or JSON-LD in the theme's Twig template.", "sitemap": "Simple XML Sitemap module; include only indexable bundles.",
                "robots": "Edit robots.txt in the web root (or the RobotsTxt module).", "redirect": "Redirect module.", "js": "Server-rendered by default; avoid decoupled blocks for copy.", "perf": "Enable page cache, BigPipe, CSS/JS aggregation and a CDN.", "template": "Edit the Twig template of the content type in the custom theme."}},
}
ALIASES = {"Gatsby": "Next.js", "React (client-rendered)": "Next.js", "Angular": "Nuxt", "Vue": "Nuxt"}
GENERIC = {
    "limits": ["The platform could not be identified from the crawl, so platform-specific limits are not assessed."],
    "fix": {"meta": "Set a unique title and meta description per page in the template or CMS field that prints the <head>.", "schema": "Print the JSON-LD in the <head> or <body> of the template for that page type, filled from the page's own data.",
            "sitemap": "Generate the XML sitemap from the list of indexable pages and reference it in robots.txt.", "robots": "Edit /robots.txt at the web root.", "redirect": "Add a single 301 at the server or CMS level and update the links.",
            "js": "Render copy, links and head tags on the server so they are in the first HTML response.", "perf": "Cache HTML, compress and size images, defer non-critical scripts.", "template": "Change the shared template so every page of the type is fixed at once."},
}
JS_FRAMEWORKS = {"Next.js", "Nuxt", "Gatsby", "React (client-rendered)", "Angular", "Vue"}


def detect(pages, cms_brief=""):
    """→ {cms, detected_by, confidence, all_signs, matches_brief}. Votes: generator tag and markup signatures per page, response header."""
    from collections import Counter
    votes, gens, servers = Counter(), Counter(), Counter()
    n = 0
    for p in pages:
        f = p.get("facts") or {}
        if p.get("status") != 200:
            continue
        n += 1
        for s in f.get("signs") or []:
            votes[s] += 1
        if f.get("generator"):
            gens[f["generator"]] += 1
        if f.get("server"):
            servers[f["server"]] += 1
    if not n:
        return {"cms": None, "detected_by": "no page could be read", "confidence": None, "all_signs": [], "matches_brief": None, "pages": 0}
    for name in list(votes):
        if any(name.lower() in s.lower() for s in servers):
            votes[name] += n  # a response header naming the framework is decisive
    # a CMS beats the JS framework it may be themed with
    order = sorted(votes.items(), key=lambda kv: (kv[0] in JS_FRAMEWORKS, -kv[1]))
    cms = order[0][0] if order and order[0][1] >= max(1, 0.2 * n) else None
    by = []
    if cms:
        if any(cms.lower() in g.lower() for g in gens):
            by.append("generator meta tag (%s)" % gens.most_common(1)[0][0])
        if any(cms.lower() in s.lower() for s in servers):
            by.append("response header (%s)" % next(s for s in servers if cms.lower() in s.lower()))
        by.append("markup signature on %d of %d pages" % (min(n, votes[cms] if votes[cms] <= n else n), n))
    brief = (cms_brief or "").lower()
    match = None
    if cms and brief and "not sure" not in brief:
        match = cms.lower().split(" ")[0].split(".")[0] in brief or (cms in JS_FRAMEWORKS and ("headless" in brief or "custom" in brief))
    return {"cms": cms, "detected_by": "; ".join(by) if by else "no known platform signature in the HTML or headers", "confidence": "observed" if cms else None,
            "all_signs": [{"sign": k, "pages": min(v, n)} for k, v in votes.most_common(6)], "matches_brief": match, "pages": n,
            "server": servers.most_common(1)[0][0] if servers else None}


def knowledge(cms):
    return PLATFORMS.get(ALIASES.get(cms, cms)) or GENERIC


def how(cms, kind):
    return knowledge(cms)["fix"].get(kind) or GENERIC["fix"][kind]
