"""Where the reference corpus comes from.

The brief names eight grounds for a reference site. Each is a CLASS here, and
each class has real sources behind it:

  leader     the category's market leaders          → search engines, category terms
  global     the global top 7-10 in the category    → search engines, global terms
  award      award winners in the category          → Awwwards, CSSDA, FWA, Webby, CSS Winner
  creative   sites the design press calls out       → Godly, Land-book, Minimal Gallery, httpster,
                                                       One Page Love, SiteInspire, Muzli
  awardlist  sites that LIST award-winning work     → the galleries' own category indexes
  european   European brands, for a different taste → Lovie/European Design Awards, the .eu/.de/.fr/
                                                       .nl/.se/.ch winners in every gallery
  dev        GitHub and the development platforms   → GitHub topics, Codrops, CodePen, CSS-Tricks

Two kinds of source, because the web is two kinds of page:
  STATIC   plain HTML a Scrapy spider can parse (search results, most galleries,
           GitHub). Cheap, fast, polite, robots.txt obeyed.
  BROWSER  React galleries that render their grid in JavaScript (Awwwards, FWA,
           CSSDA). Selenium opens them, scrolls, and reads the rendered grid.

Nothing here is a hardcoded list of "good websites": these are the ROUTES to
current winners, so the corpus is whatever is actually winning this month.
"""

# Hosts that are the gallery/press/search infrastructure itself — never the
# reference. Without this list the corpus fills up with awwwards.com.
INFRA = {
    'awwwards.com', 'thefwa.com', 'cssdesignawards.com', 'csswinner.com', 'webbyawards.com',
    'winners.webbyawards.com', 'siteinspire.com', 'godly.website', 'land-book.com', 'onepagelove.com',
    'httpster.net', 'minimal.gallery', 'muz.li', 'medium.com', 'behance.net', 'dribbble.com',
    'github.com', 'codepen.io', 'tympanus.net', 'css-tricks.com', 'smashingmagazine.com',
    'duckduckgo.com', 'bing.com', 'google.com', 'search.marcia.com', 'lovieawards.com',
    'europeandesign.org', 'red-dot.org', 'ifdesign.com', 'reddit.com', 'x.com', 'twitter.com',
    'facebook.com', 'instagram.com', 'linkedin.com', 'youtube.com', 'pinterest.com', 'wikipedia.org',
    'w3.org', 'mozilla.org', 'webflow.com', 'wordpress.org', 'wix.com', 'squarespace.com',
    'shopify.com', 'figma.com', 'vercel.app', 'netlify.app', 'github.io', 'notion.so', 'gitbook.io',
    'amazon.com', 'forbes.com', 'clutch.co', 'g2.com', 'crunchbase.com', 'glassdoor.com',
    'indeed.com', 'tripadvisor.com', 'yelp.com', 'justdial.com', 'indiamart.com'
}

EU_TLDS = ('.eu', '.de', '.fr', '.nl', '.se', '.ch', '.dk', '.no', '.fi', '.es', '.it', '.be',
           '.at', '.pt', '.pl', '.ie', '.cz', '.uk', '.co.uk')

# ---------------------------------------------------------------- STATIC ----
# Each: name, class, url template ({q} = url-encoded query, {p} = page number),
# a CSS/XPath-ish extraction recipe, and how many pages to walk.
# `link` is a CSS selector; `external` means "take the href as the reference".
# NOTE ON SEARCH: there is no longer a search engine a plain HTTP crawler can
# read. Bing and Mojeek both `Disallow: /search` in robots.txt and this crawler
# obeys robots.txt; DuckDuckGo's html/ and lite/ endpoints now return a
# JavaScript-gated shell with no results to any non-browser client. The
# market-leader and global-leader classes therefore run in the BROWSER phase
# (SEARCH below), in a real Chrome, a handful of queries at human pace.
STATIC = [

    # -- galleries that render server-side ------------------------------------
    {'name': 'siteinspire', 'class': 'creative', 'url': 'https://www.siteinspire.com/websites?categories={q}',
     'link': 'a[href^="/websites/"]', 'detail': True, 'detail_link': 'a[rel="nofollow"], .site-link a, a.button',
     'pages': 1, 'slow': True, 'why': 'SiteInspire curated gallery'},
    {'name': 'godly', 'class': 'creative', 'url': 'https://godly.website/websites?search={q}',
     'link': 'a[href^="http"]', 'external': True, 'pages': 1, 'why': 'Godly — curated modern web design'},
    {'name': 'landbook', 'class': 'creative', 'url': 'https://land-book.com/?search={q}',
     'link': 'a[href^="https://land-book.com/websites/"]', 'detail': True,
     'detail_link': 'a[target="_blank"][href^="http"]', 'pages': 1, 'why': 'Land-book gallery'},
    {'name': 'onepagelove', 'class': 'creative', 'url': 'https://onepagelove.com/?s={q}',
     'link': 'a[href*="onepagelove.com/"]', 'detail': True, 'detail_link': 'a.button-visit, a[href][rel*="nofollow"]',
     'pages': 1, 'why': 'One Page Love'},
    {'name': 'httpster', 'class': 'creative', 'url': 'https://httpster.net/page/{p}/',
     'link': 'a[href^="http"]:not([href*="httpster"])', 'external': True, 'pages': 2, 'why': 'Httpster'},
    {'name': 'minimalgallery', 'class': 'creative', 'url': 'https://minimal.gallery/',
     'link': 'a[href^="http"]:not([href*="minimal.gallery"])', 'external': True, 'pages': 1, 'why': 'Minimal Gallery'},
    {'name': 'csswinner', 'class': 'award', 'url': 'https://www.csswinner.com/winners',
     'link': 'a[href*="/details/"]', 'detail': True, 'detail_link': 'a.visitsite, a[href][target="_blank"]',
     'pages': 2, 'why': 'CSS Winner — winners'},
    {'name': 'webby', 'class': 'award', 'url': 'https://winners.webbyawards.com/winners?search={q}',
     'link': 'a[href*="/winners/"]', 'detail': True, 'detail_link': 'a[href^="http"]:not([href*="webbyawards"])',
     'pages': 1, 'why': 'Webby Awards winner'},

    # -- European ------------------------------------------------------------
    {'name': 'europeandesign', 'class': 'european', 'url': 'https://www.europeandesign.org/?s={q}',
     'link': 'a[href*="europeandesign.org/submissions/"]', 'detail': True,
     'detail_link': 'a[href^="http"]:not([href*="europeandesign"])', 'pages': 1,
     'why': 'European Design Awards', 'region': 'Europe'},
    {'name': 'lovie', 'class': 'european', 'url': 'https://winners.lovieawards.com/winners?search={q}',
     'link': 'a[href*="/winners/"]', 'detail': True, 'detail_link': 'a[href^="http"]:not([href*="lovieawards"])',
     'pages': 1, 'why': 'Lovie Awards (Europe)', 'region': 'Europe'},

    # -- developer sources ----------------------------------------------------
    {'name': 'github-topics', 'class': 'dev', 'url': 'https://github.com/topics/{q}',
     'link': 'a.Link--primary[href^="/"]', 'pages': 1, 'keep_host': True,
     'why': 'GitHub topic — open-source implementations of the technique'},
    {'name': 'github-search', 'class': 'dev',
     'url': 'https://github.com/search?q={q}&type=repositories', 'link': 'a[href^="/"]', 'pages': 1,
     'keep_host': True, 'why': 'GitHub repositories'},
    {'name': 'codrops', 'class': 'dev', 'url': 'https://tympanus.net/codrops/?s={q}',
     'link': 'a[href*="tympanus.net/codrops/20"]', 'pages': 1, 'keep_host': True,
     'why': 'Codrops — the technique, with source'},
]

# Search, in a real browser, because nothing else can read a SERP any more.
# Deliberately small: a few queries per run, paced, and only for the classes
# that cannot come from a gallery — who the market leaders actually are.
SEARCH = [
    {'name': 'ddg', 'url': 'https://duckduckgo.com/?q={q}&ia=web',
     'results': '[data-testid="result-title-a"], article h2 a[href^="http"], h2 a[href^="http"]',
     'limit': 12},
]

# --------------------------------------------------------------- BROWSER ----
# Galleries whose grid is rendered by JavaScript. Selenium opens, scrolls and
# reads the rendered anchors; `detail` pages are opened to find the real site.
BROWSER = [
    {'name': 'awwwards', 'class': 'award', 'url': 'https://www.awwwards.com/websites/{cat}/',
     'grid': 'a[href^="/sites/"]', 'detail_link': 'a.website-link, a[href][target="_blank"][rel*="nofollow"]',
     'scrolls': 3, 'limit': 24, 'why': 'Awwwards — Site of the Day / nominee'},
    {'name': 'awwwards-sotd', 'class': 'award', 'url': 'https://www.awwwards.com/websites/sites_of_the_day/',
     'grid': 'a[href^="/sites/"]', 'detail_link': 'a.website-link, a[href][target="_blank"][rel*="nofollow"]',
     'scrolls': 2, 'limit': 16, 'why': 'Awwwards Site of the Day'},
    {'name': 'cssda', 'class': 'award', 'url': 'https://www.cssdesignawards.com/website-gallery?q={q}',
     'grid': 'a[href*="/sites/"]', 'detail_link': 'a.visit-site, a[href][target="_blank"]',
     'scrolls': 2, 'limit': 16, 'why': 'CSS Design Awards winner'},
    {'name': 'fwa', 'class': 'award', 'url': 'https://thefwa.com/awards/',
     'grid': 'a[href^="/cases/"]', 'detail_link': 'a[href^="http"]:not([href*="thefwa"])',
     'scrolls': 2, 'limit': 12, 'why': 'FWA award'},
]

# Awwwards' own category slugs, so the corpus is drawn from the RIGHT shelf.
AWWWARDS_CATEGORIES = [
    'agency', 'architecture', 'art-design-illustration', 'automotive-transportation', 'beauty',
    'blog-magazine', 'books-reference', 'business-corporate', 'clothing-fashion', 'crypto-web3',
    'education', 'events', 'fashion', 'finance', 'food-drink', 'games', 'health-fitness', 'hotels',
    'interior-design', 'jewellery', 'music', 'news-media', 'non-profit', 'photography', 'portfolio',
    'programming', 'real-estate', 'restaurants', 'shop', 'software', 'sports', 'startup',
    'technology', 'travel', 'wine',
]

# Query templates per class. {brand} {category} are filled per run.
QUERIES = {
    'leader': ['best {category} companies', 'top {category} brands', 'leading {category} company website',
               '{category} market leaders'],
    'global': ['top {category} companies in the world', 'best global {category} brands',
               'world best {category} website design'],
    'award': ['award winning {category} website', '{category} website awwwards',
              'best {category} website design award'],
    'creative': ['most creative {category} website design', 'beautiful {category} website',
                 '{category} web design inspiration'],
    'european': ['best {category} company europe', 'european {category} brand website',
                 '{category} website germany OR france OR netherlands design'],
    'dev': ['scroll animation {category} website github', 'css section transition examples',
            'award winning website source code'],
}

DEV_TOPICS = ['web-design', 'css-animation', 'scroll-animation', 'design-system', 'design-tokens',
              'typography', 'gsap', 'webgl', 'micro-interactions']
