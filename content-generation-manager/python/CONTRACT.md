# Content Generation Manager — Python engine contract (read fully before writing code)

The app (`~/AIAgents/content-generation-manager`, a fork of SEO Campaign Manager) writes human-grade content with a
chain of 14 agents. TypeScript agents (`src/server/agents/*`) orchestrate and call models; **every measurement, crawl,
classification and score is Python** in `python/cgm`, reached as `cd python && echo '<json>' | ../.venv/bin/python -m cgm <command>`
(one JSON object on stdin → `{"ok":true,"data":…}` on stdout; `log()` lines on stderr are the live work log the user watches).

## Ground rules
- Python **3.9** (no `match`, no `X | Y` types, no `list[str]` at runtime in signatures that are evaluated). venv `../.venv` has:
  pandas 2.3, numpy 2, scikit-learn 1.6, scipy, Scrapy 2.13, Selenium 4.36, requests, bs4, lxml, parsel, w3lib, tldextract,
  openpyxl, xlsxwriter, python-docx, python-pptx, pypdf, reportlab, matplotlib, **pyspellchecker, textstat**. Never `pip install`.
- A package is `python/cgm/<pkg>/__init__.py` exposing `COMMANDS = {"command_name": fn}`; `fn(inp: dict) -> jsonable`.
  **Import heavy libraries (pandas, sklearn, scrapy, selenium, docx, openpyxl, spellchecker) inside functions**, never at module top.
  `from cgm.util import log, safe_div, to_jsonable`. Raise `ValueError("clear message")` on bad input.
- **Only create/edit files in the packages you own** (listed in your task). Read-only shared code you should use:
  - `cgm/textstats.py` — `md_parts, md_to_text, sentences, words, syllables, flesch, voice_vector, voice_distance, VOICE_KEYS, EMOJI`. Use these
    everywhere so "sentence", "word" and the voice vector mean one thing. Do not re-implement them.
  - `cgm/crawl/__init__.py` — `crawl_site(urls, max_pages, budget_s, label, selenium=True, apify_token=None)` → `{pages, method, notes, gaps, stats, seconds}`
    (Scrapy → Selenium → Apify, robots.txt obeyed), `read_peers(peers, extra_pages)`; `cgm/crawl/parse.py` — `parse_page(html, url, status, depth)`
    (returns `url, kind, title, meta_description, h1[], h2[], h3[], text, word_count, internal_links[{url,text}], ld_products, prices, schema_types, lang, …`),
    `page_kind`, `registered_domain`, `same_site`; `cgm/fastcrawl.py` — `fetch_many(urls, workers, timeout)` → `[{status, html, final_url, error}]`.
  - `cgm/content/__init__.py` — the older humanity scanner (`LEXICON`, `CONSTRUCTIONS`): a starting vocabulary you may import and extend.
- **Honesty rules:** every number is computed from the text/rows given; a ratio with a zero denominator is `None`, never 0; nothing is invented;
  when something could not be read or measured, say so in a `gaps`/`notes` list with the reason. No network except where the command says so.
- Tests: `python/tests/test_<pkg>.py`, `unittest`, **no network**, run with `cd python && ../.venv/bin/python -m unittest tests.test_<pkg> -v`.
  Tests must exercise every command with realistic inputs (write real paragraphs, not lorem ipsum) and assert the contract's keys.
- Commands must return in seconds on normal inputs (a 2,000-word text, 60 cached pages). Never print to stdout.
- Do not run the Next.js app, do not touch `./data`, do not make paid calls. Reading a public web page in a manual check is fine.

## The site cache (shared by `site`, `style`, `compmap`, `products`, `seoplan`, `score`)
`<cache_dir>/<key>.json` (UTF-8 JSON), written only by package `site`:
```json
{"key":"brand","label":"Levista","url":"https://…","read_at":"2026-12-10T10:00:00Z","method":"scrapy",
 "pages":[{"url":"…","kind":"article|product|category|home|about|contact|other|…(page_kind value)","title":"…","meta_description":"…",
           "h1":["…"],"h2":["…"],"h3":["…"],"text":"plain body text","word_count":812,
           "internal_links":[{"url":"…","text":"…"}],"ld_products":[…],"prices":[…],"schema_types":["Article"],"lang":"en"}]}
```
Keys: `brand`, `comp-<n>` (competitors, n from 0), `serp` (pages ranking for the primary keywords). Readers must tolerate a missing
file (treat as no pages, add a gap) and pages with empty text.

## Voice vector
`voice_vector(text)` from `cgm.textstats` → dict over `VOICE_KEYS`; `voice_distance(a, b)` → 0..1 or None.

---
## Package `site` (owner A)
- `site_read {key, label, urls[], max_pages=40, budget_s=120, cache_dir, apify_token?, selenium=true, max_age_h=24, force=false}` →
  crawl with `crawl_site`, keep pages with status 200, write the cache file, return
  `{key, label, url, pages, words, method, cached:bool, by_kind:[{kind,pages,words}], sample:[{url,title,kind,word_count}] (≤25, longest first), gaps[], notes[]}`.
  A fresh cache file (younger than `max_age_h`, not `force`) is reused (`cached:true`, no crawl).
- `site_read_many {sites:[{key,label,url}], pages_each=8, cache_dir, max_age_h=24}` → competitors, read side by side with `fetch_many`: the home
  page, then the `pages_each-1` most content-like internal pages (prefer article/blog/guide/product URLs and link texts; skip login/cart/legal).
  → `{sites:[<same summary as site_read>]}`. One unreachable site is a gap on that site, never an exception.
- `site_fetch_urls {key, label, urls[], cache_dir}` → fetch exactly these URLs (search-result pages), cache them, same summary.

## Package `style` (owner A)
- `style_profile {cache_dir?, key?, label?, texts?:[{text, source?}], kinds?:[page kinds to keep]}` → `Profile` of a cached site or of raw texts.
- `style_compare {cache_dir, brand_key="brand", competitor_keys[], top_terms=30}` →
  `{brand: Profile|null, competitors:[{key,label,profile}], category:{<numeric Profile metrics>: median over competitors, pages, sites},
    deltas:[{metric, label, brand, category, gap, direction:"higher"|"lower"|"same", note}],
    topics:{brand_clusters:[{label, terms[], pages, share}], brand_only_terms[], competitor_only_terms:[{term, sites}], shared_terms[]},
    depth:{brand_avg_words, brand_median_words, category_avg_words, category_median_words, deepest:{label,url,words}|null},
    freshness:{brand_dated_pages, note}, takeaways:[str] (code-written, each quoting its numbers), gaps[]}`.
`Profile = {label, pages, words, voice: <voice vector>, sentence_len_mean, sentence_len_cv, paragraph_len_mean, word_len_mean,
  readability:{flesch, grade (textstat flesch_kincaid_grade)}, person:{first_plural, second, first_singular}, question_rate, exclamation_rate,
  contraction_rate, passive_rate (share of sentences with a be-verb + past participle), emdash_per_1k, emoji_per_1k, ttr,
  top_openers:[{opener (first two words of a sentence), share}], top_bigrams[], top_terms[] (TF-IDF, stop words removed),
  heading_style:{count, avg_words, question_share, title_case_share, numbered_share, colon_share},
  cta_phrases:[{text,count}], spelling:"en-GB"|"en-US"|"mixed"|"unknown" (colour/color, -ise/-ize, centre/center … counted),
  formality (0-100: contractions, second person, questions and exclamations lower it; long words and passives raise it),
  ai_likeness:{score, sampled_words, top_tells:[{term,count}]} (run `cgm.aigate.scan` over a sample of the longest pages; if the import fails, null),
  content_types:[{kind,pages,share}], clusters:[{label, terms[], pages, share}] (TF-IDF + KMeans, k chosen by silhouette from 2..6, skipped under 6 pages),
  samples:[{url,title,excerpt (first ~350 chars of body)}] (≤4, representative), enough:bool (≥400 words measured)}`.
Numeric metrics are `None` when `enough` is false.

## Package `compmap` (owner A)
- `comp_map {cache_dir, brand_key="brand", competitor_keys[], serp_key?, items:[{idx, topic, keywords[]}], kind}` →
  `{coverage:[{idx, topic, brand_best:{url,title,similarity,words}|null, competitors:[{label,url,title,similarity,words,h2[]}] (best page per site, similarity ≥ 0.05, ≤6),
     depth_target_words (int: 1.2 × the median words of the competing pages found, clamped 300..4000, or null), common_themes:[{term, pages}], untouched_terms[] (terms in the item's
     topic/keywords that no competing page's headings use)}],
    category:{pages, avg_words, median_words, title_patterns:{avg_len, with_number_share, question_share, with_year_share, with_brand_share}, heading_patterns:[{pattern, share}]},
    saturation:[{term, sites}] (terms most sites' titles/H2s share — the "everybody says this" list), gaps[]}`.
  Similarity = TF-IDF cosine (word 1–2-grams, sublinear tf) between `topic + keywords` and `title + h1 + h2 + first 1,500 chars`.

## Package `products` (owner A)
- `products_catalog {cache_dir, brand_key="brand"}` → `{products:[{name,url,price,currency,description,category,source:"schema"|"page"}], count, method, gaps[]}`
  from `ld_products`, product-kind pages (title/h1/price/first sentences) — de-duplicated by URL then by name.
- `products_match {cache_dir, brand_key="brand", items:[{idx, topic, keywords[]}], top=3, min_relevance=0.06}` →
  `{matches:[{idx, products:[{name,url,price,currency,relevance,shared_terms[]}]}], catalog_size, gaps[]}`.

---
## Package `aigate` (owner B) — the AI check gate. This is the heart of the product: be thorough.
Purpose: detect, in code, everything that makes text read as machine-written, explain why models produce it (it is the statistically safest
next phrase, so it recurs across millions of outputs), and tell the rewriter exactly what to change. Signals to implement (all with examples in tests):
1. **Lexical** — a lexicon of ≥ 220 words/phrases with severity 1–3 and a one-line `why` and a `fix` (delve, tapestry, testament to, landscape (figurative),
   realm, embark, unlock, unleash, elevate, seamless, robust, leverage, foster, harness, pivotal, crucial, vital, vibrant, bustling, nestled, boasts,
   game-changer, cutting-edge, ever-evolving, fast-paced, in today's, it's worth noting, moreover/furthermore/additionally as sentence openers,
   in conclusion, ultimately, navigate the complexities, a myriad of, plethora, look no further, whether you're … or …, say goodbye to, take X to the next level,
   "stands out", "plays a crucial role", "rich history", "treasure trove", "at its core", "let's dive in", "buckle up", "here's the thing", "the best part?",
   "supercharge", "revolutionize", "transformative", "journey" (figurative), "curated", "elevate your", "unparalleled", "meticulously", "commitment to excellence", …).
   Start from `cgm.content.LEXICON` and extend. Word-boundary, case-insensitive matching; brand terms and the brief's own keywords passed in `allow[]` are never flagged.
2. **Constructions** (regex/sentence-level) — "not just X, but Y" / "not only … but also"; "it's not about X, it's about Y"; "X isn't just Y — it's Z";
   rule-of-three lists of adjectives or noun phrases ("fast, reliable, and affordable") counted per 1k words; rhetorical question immediately answered
   ("The result? …", "Why does this matter? Because …"); colon-led reveals ("Here's the truth:"); "Whether you're A or B, …"; "From X to Y, …" openers;
   "In a world where …"; "Imagine …" openers; sentences starting with "By" + gerund; "This means that"; hedging stacks ("can often help to potentially");
   over-signposting ("First, … Second, … Finally, …" / "Let's break it down"); mirrored sentence pairs; summary closers ("In short,", "The bottom line").
3. **Rhythm** — sentence-length coefficient of variation (human ≈ 0.55–0.9), share of sentences within ±3 words of the mean, absence of very short (≤5 words)
   and long (≥30 words) sentences, runs of 3+ consecutive sentences of near-equal length, runs of sentences starting with the same word.
4. **Structure** — paragraph uniformity (most paragraphs the same sentence count), every section the same size, heading parallelism (all gerunds / all "How to" /
   all questions / all Title Case with a colon), bullet lists where every bullet is "**Bold lead:** explanation", intro-that-restates-the-title, a closing
   section titled Conclusion/Final Thoughts/Wrapping Up, an FAQ where each answer starts by repeating the question.
5. **Punctuation & typography** — em-dash density (> 3 per 1k words flags; > 7 blocks), curly/straight quote mixing is NOT flagged, semicolon overuse, bolded phrases mid-paragraph,
   exclamation density, ellipsis for drama.
6. **Emoji & CTA tells** — emoji as bullet markers (✅🚀✨👉💡🔥), emoji at the start of lines, pointing-finger CTAs, "Ready to …?" closers, "Don't miss out", "Click the link in bio"
   boilerplate, "Let me know in the comments 👇", hashtag walls (> 8, or generic #success #motivation #growth), "Here's what I learned:" LinkedIn bait, one-sentence-per-line "broetry".
   Emoji use on social kinds is judged against `platform` norms (allowed, but marker/bullet use and > 1 per 40 words flag); on non-social kinds any emoji flags.
7. **Voice distance** — when `voice` (the brand's voice vector) is given: `voice_distance(voice_vector(text), voice)`; > 0.45 adds a note and a small penalty.
Commands:
- `gate_scan {text (markdown), kind, platform?, allow?[], banned_terms?[], voice?, threshold=95}` →
  `{score (0-100 int), pass (score ≥ threshold and no blocking hit), threshold, words, categories:{lexical, construction, rhythm, structure, punctuation, emoji_cta, voice: penalty points},
    blocking:[hit] (severity-3 hits and banned terms), hits:[{kind:"lexical"|"construction"|"rhythm"|"structure"|"punctuation"|"emoji_cta", term, count, severity, why, fix, example (the sentence, ≤220 chars)}]
    (sorted by severity×count), flagged_sentences:[{sentence, reasons[]}] (≤40 — the exact sentences a rewriter must change), rhythm:{n, mean, cv, short, long, uniform_share, same_start_runs},
    paragraphs:{n, mode, mode_share, uniform}, headings:{n, parallel, pattern}, voice_distance (or null), notes[] (plain sentences), verdict (one sentence)}`.
  Scoring: start at 100; penalties scale per 1,000 words so a long text is not punished for length; short social text (< 80 words) skips rhythm/paragraph checks.
  A clean, varied, specific human paragraph must score ≥ 95; a typical raw LLM blog intro must score < 70. Put both in the tests.
- `gate_scan_many {items:[{id, text, kind, platform?}], allow?, banned_terms?, voice?, threshold?}` → `{results:{<id>: <gate_scan result>}, average, passed, failed}`.
- `gate_rules {kind, platform?}` → `{why_ai_is_predictable:[{pattern, why, instead}] (≥ 12 entries, written as teaching: what the pattern is, why a language model produces it,
   what a person writes instead), never_use[] (the severity-3 terms), avoid[] (severity 2), constructions[] (described), rhythm_rules[], structure_rules[], platform_rules[] }` —
  this is handed to the writing models as the standing brief, and shown to the user as "how the AI check gate works".
Also export plain functions `scan(inp) -> dict` (= gate_scan) and `rules(inp)` for other packages to import.

## Package `grammar` (owner B)
- `grammar_check {text (markdown), language="en-GB" (en-GB|en-US|en-IN→en-GB rules + Indian vocabulary allowed|en-AU), known_words?[] (brand names, product names, keywords — never flagged), online=true}` →
  `{language, issues:[{offset, length, context (±40 chars), text (the flagged span), message, rule, category:"spelling"|"grammar"|"punctuation"|"style"|"typography"|"consistency",
    replacements[] (≤5), source:"languagetool"|"spellchecker"|"rules"|"dictionary", confidence:"high"|"medium"|"low"}], counts:{spelling, grammar, punctuation, style, typography, consistency, total},
    tools:[{tool, ok, checked_chars, note}], auto_fixable (count of issues with confidence high and exactly one replacement)}`.
  Tools, each optional and reported in `tools` with the reason when it could not run:
  1. **LanguageTool** public HTTP API `https://api.languagetool.org/v2/check` (POST form `text`, `language`; ≤ 20k chars and ≤ 20 requests/min: chunk on paragraph borders, keep offsets right,
     10 s timeout, back off on 429). Only when `online` is true. Check the plain text with markdown markers mapped back to original offsets (or check markdown with care: do not flag `**`, `#`, link syntax).
  2. **pyspellchecker** offline for words LanguageTool did not cover / when offline. Skip words in `known_words`, capitalised mid-sentence proper nouns, URLs, hashtags, @handles, numbers, words with digits.
  3. **Online dictionary** `https://api.dictionaryapi.dev/api/v2/entries/en/<word>` (free, no key) to confirm a word pyspellchecker does not know before calling it a misspelling
     (≤ 25 look-ups per call, 4 s timeout, cache in-process); a word the dictionary knows is dropped from the issues. Only when `online`.
  4. **Rules in code**: doubled words ("the the"), double spaces, space before punctuation, missing space after punctuation, a/an before vowel sounds, sentence not starting with a capital,
     unbalanced brackets/quotes, mixed spelling variants in one text (colour + color → `consistency`), its/it's and your/you're are left to LanguageTool, tense mixing is reported only as
     `style` with low confidence (paragraph mixes simple past and present narrative verbs heavily).
- `grammar_apply {text, fixes:[{offset, length, replacement}]}` → `{text, applied, skipped}` — applies non-overlapping fixes right-to-left; a fix whose span no longer matches is skipped.
- `grammar_auto {text, language, known_words?, online=true}` → runs check, applies every high-confidence single-replacement fix, re-checks offline rules → `{text, applied:[{from,to,rule}], remaining:[issue], tools}`.
Tests run with `online=false` (and one test that monkeypatches `requests.post` to return a canned LanguageTool reply to prove offsets map correctly).

## Package `export` (owner B)
`Output = {idx, label, title, text_md, meta:{meta_title?, meta_description?, slug?, h1?, faqs?:[{q,a}], alt_texts?:[{image,alt}], hashtags?[], platform?, format?, scheduled_date?, hook?, cta?, visual_direction?, …}, scores?:{overall, parts{}}, words}`
- `export_docx {path, title, brand, subtitle?, outputs:[Output], include_meta=true, include_scores=false}` → a clean Word file: cover block, then each output on a new page — label, title,
  metadata table (when present), body rendered from markdown (headings, paragraphs, bold/italic, bullet and numbered lists, links as hyperlinks, tables), FAQs, alt texts. → `{path, bytes, outputs}`.
- `export_md_docx {path, title, brand, sections:[{heading, markdown}]}` → a report document from markdown sections (same renderer). → `{path, bytes}`.
- `export_xlsx {path, kind, brand, outputs:[Output]}` → sheet "Content" (one row per output: #, label, title, words, platform, format, scheduled date, hook, body (plain), hashtags, CTA,
  meta title, meta description, slug, overall score, human score); for `kind=="calendar"` a second sheet "Calendar" ordered by date; for `kind=="meta"` a sheet "Metadata" with
  page, meta title (+ length), meta description (+ length), H1, alt texts. Header styled, columns sized, wrap text, frozen header. → `{path, bytes, rows}`.
- `export_html {text_md, title?}` → `{html}` (a complete, minimal, well-formed HTML document: semantic tags, no inline styles beyond a small readable stylesheet).
- `export_zip {path, files:[{name, text?|path?}]}` → `{path, bytes, files}`.
Markdown → docx rendering is your own small renderer on python-docx (no pandoc). Tests open the produced files again (python-docx / openpyxl / zipfile) and assert content.

---
## Package `kw` (owner C) — the keyword analyser
- `kw_extract {docs:[{filename, text, tables?:[[[cell,…] rows] per table]}], seeds:[{keyword, volume?, type?}], brand_terms?[]}` →
  first understand each uploaded file (is it a keyword list, a keyword table with volumes/difficulty/intent columns, or prose that only mentions keywords?), then extract.
  `{keywords:[{keyword (lower-case, trimmed, de-duplicated), volume|null, difficulty|null, intent|null, declared_type|null ("primary"|"secondary"|"long_tail" when the file/brief says so), source (filename|"brief")}],
    documents:[{filename, understood_as:"keyword table"|"keyword list"|"prose"|"empty", columns:{keyword?, volume?, difficulty?, intent?, type?}, keywords_found, note}], rejected:[{text, why}] (≤40), gaps[]}`.
  Header detection for tables/CSV-like text (keyword|query|search term|term; volume|search volume|avg monthly searches|sv; kd|difficulty; intent; type|priority|category|group).
  Prose: keep only explicit lists/quoted phrases/lines after "keywords:"; never mine every noun phrase.
- `kw_plan {keywords:[…from kw_extract], word_count, outputs_count, kind, topic?, brand_terms?[], gsc?:[{query, clicks, impressions, position}]}` →
  `{groups:{primary:[K], secondary:[K], long_tail:[K]} where K = {keyword, volume, words, cluster, basis (why it is in this group — "declared in the file", "highest volume in its cluster", "4+ words", …), gsc:{clicks,impressions,position}|null},
    clusters:[{cluster, head, keywords[], volume}] (char-n-gram + word TF-IDF agglomerative clustering; cluster named by its head term),
    density:{primary:{pct_min, pct_max, uses_min, uses_max}, secondary:{…per keyword}, long_tail:{…per keyword}, all_keywords_pct_max, basis} for ONE output of `word_count` words
      (primary ≈ 0.6–1.2 % of words but never under 2 or over 12 uses; each secondary 1–3 uses scaled by length; each long-tail exactly 1, at most 2; total keyword share ≤ 3 %; for texts under 150 words: primary once or twice, others at most once),
    placements:[{place:"meta_title"|"meta_description"|"url_slug"|"h1"|"opening"|"h2"|"body"|"alt_text"|"faq"|"infographic"|"closing"|"hashtags"|"hook", groups[], rule}] filtered to what `kind` has,
    allocation:[{idx (1..outputs_count), primary, secondary[], long_tail[], uses:{<keyword>:{min,max}}}] — spread so each output leads with a different primary/cluster where the list allows; when there are fewer
      primaries than outputs, primaries repeat but the secondary/long-tail sets differ; when there are no keywords at all → allocation items with primary null and empty lists,
    risks:[{keyword, issue:"ungrammatical"|"near_duplicate"|"double_wording"|"brand_conflict"|"too_long", note, natural_forms[] (e.g. "tea powder best india" → "the best tea powder in India")}],
    counts:{total, primary, secondary, long_tail}, basis (how the grouping was decided: declared / volume / length), gaps[]}`.
  Grouping: declared types win; else with volumes — the top keyword(s) per cluster by volume are primary (≈ 1 per output, max 12 %% of list), 4+ words or bottom-third volume are long-tail, rest secondary;
  without volumes — 1–2 word head terms that other keywords contain are primary, 4+ words long-tail, rest secondary.
- `kw_check {text (markdown), meta:{meta_title?, meta_description?, slug?, h1?, faqs?, alt_texts?, hashtags?, hook?}, item:<allocation item>, density, kind}` →
  `{score (0-100), keywords:[{keyword, group, count, exact, variants (inflected/stop-word-separated forms counted), min, max, status:"ok"|"missing"|"under"|"over", density_pct}],
    placements:[{place, expected:bool, hit:bool, keyword}], stuffing:[{keyword, note}] (same keyword twice in one sentence, in 3+ consecutive sentences, total keyword share over the max),
    double_wording:[{text, sentence}] (a keyword pasted so words repeat: "tea powder powder", "best best"), forced:[{keyword, sentence, why}] (keyword inside a sentence that is not grammatical around it —
      heuristics: keyword sits between commas with no verb link, starts a sentence in lower-case, wrong article/preposition pattern like "for buy tea online"), total_keyword_pct, notes[]}`.
  With no keywords allocated → `{score: null, keywords: [], …, notes:["No keywords were planned for this output."]}`.
Export plain functions `plan(inp)`, `check(inp)`.

## Package `seoplan` (owner C)
- `seo_plan {cache_dir, brand_key="brand", competitor_keys?[], kind, word_count, items:[{idx, topic, primary, secondary[], long_tail[]}], brand?, max_links=5}` →
  `{requirements:{meta_title:{min:45,max:60}, meta_description:{min:130,max:158}, slug:{max_words:6}, h1:{count:1, has_primary:true}, h2:{min,max (from word_count)}, opening:{primary_within_words:100},
      faq:{min,max}, internal_links:{min,max}, external_references:{min}, alt_texts:{min}, readability:{flesch_min:50}, paragraphs:{max_words:120}, schema:[types suited to kind]} (keys absent for kinds that have no such element, e.g. social),
    interlinks:[{idx, links:[{url, title, anchor (a natural phrase from the target page's title/h1, 2–6 words, not "click here"), relevance}]}] (TF-IDF match of each item to the brand's cached pages; never the home page twice; ≤ max_links),
    faq_candidates:[{idx, questions[]}] (question-form long-tails, question headings found on competing pages, and who/what/how/why/which patterns built from the primary — each a real grammatical question),
    eeat:[{signal, how, applies:bool}] (first-hand experience markers, named author + credentials, cited sources and dates, original data/photos, about/contact/policy pages present on the site — checked against the cache),
    score_targets:{overall, human, seo, keywords}, gaps[]}`.
- `seo_check {text (markdown), title, meta:{…}, requirements, item, kind, brand_domain?}` → `{score (0-100|null when kind has no SEO elements), checks:[{check, status:"pass"|"warn"|"fail"|"n/a", value, target, note}]}`
  (title length, description length, slug, single H1, H1/primary, H2 count, primary in the first 100 words, FAQ count, internal links (links whose host is brand_domain or relative), external references, alt texts, Flesch, longest paragraph, heading order never skipping a level).
Export plain functions `plan(inp)`, `check(inp)`.

## Package `score` (owner C) — the final gate and content score (no model anywhere)
- `similarity {texts:[{idx, text (markdown)}]}` → `{pairs:[{a, b, text_similarity (TF-IDF word 1–2-gram cosine), structure_similarity (compare the sequence of block types — heading levels, paragraph/list/table —
   opening sentence type, heading count and section sizes), opening_similarity (first 40 words), combined (0.6 text + 0.25 structure + 0.15 opening)}], max:{a,b,combined}|null, nearest:{<idx>:{idx, combined}}}`.
- `content_score {outputs:[{idx, title, text (markdown), meta, kind, platform?, item (allocation item|null), word_target, grammar_remaining (int|null)}], density, requirements, voice?, allow?[], banned_terms?[],
    must_include?[], call_to_action?, brand_domain?, cache_dir?, competitor_keys?[], threshold=95, similarity_limit=0.42, weights?:{human,seo,keywords,brief,voice,originality,grammar}}` →
  `{outputs:[{idx, overall (weighted mean of the parts that are not null, weights renormalised), pass (human part ≥ threshold, no blocking gate hit, nearest combined similarity ≤ similarity_limit, overall ≥ 80),
      fail_reasons[], words, parts:{human, seo, keywords, brief, voice, originality, grammar} (each 0-100 or null when not applicable),
      detail:{gate:<gate_scan result trimmed to score, blocking, top 8 hits, notes, verdict>, seo:<seo_check>, keywords:<kw_check>, brief:{word_target, words, word_gap_pct, must_include:[{text, found}], banned_found[], cta_found},
        voice_distance, nearest:{idx, combined}|null, competitor_overlap:{max_similarity, url}|null, grammar_remaining}}],
    similarity:<similarity result>, summary:{outputs, average, passed, failed, human_average, lowest:{idx, overall}}}`.
  Parts: human = gate score; seo = seo_check score; keywords = kw_check score; brief = 100 − penalties (word count gap beyond ±10 %: 2 points per further 1 %, max 40; each missing must-include 12; each banned term 20; CTA asked but absent 10);
  voice = round(100 × (1 − min(1, distance/0.6))) or null; originality = round(100 × (1 − max(nearest combined, competitor max similarity))) scaled so ≤ 0.2 → 100 and ≥ 0.7 → 0; grammar = max(0, 100 − 4 × remaining per 500 words) or null.
  Imports `cgm.aigate.scan`, `cgm.kw.check`, `cgm.seoplan.check` (wrap each import so a missing package gives that part null and a note, never a crash).

## Final report (what you send back)
≤ 200 words: what works (test command + its real output tail), what is unverified and why, anything you could not do. Report failures plainly.
