# Aesthetic+

**AI agents that redesign how a website looks and feels — from measurements of the site itself and a reference corpus of the category's best work.**

Runs at **http://localhost:4970**. Part of the fourdm app family; on the dashboard at :4700, health-checked by the watchdog, managed by launchd as `com.fourdm.aesthetic`.

---

## What it is for

The brief this was built from asks for one thing: an application whose agents improve the **look and feel** of a website across six aspects —

| # | Aspect | Agent | What it decides |
|---|--------|-------|-----------------|
| 1 | Font & typography | Type Director | family, weights, exact pixel sizes, the scale, tracking, case, the creative uses |
| 2 | Line spacing & content rhythm | Editorial Designer | leading per role, measure, the spacing scale, vertical rhythm, layout patterns |
| 3 | CTA design | Conversion Art Director | what the action is per page, how it looks, where it sits, every state |
| 4 | Section transitions | Motion Designer | how each section becomes the next, to the millisecond, with fallbacks |
| 5 | Buttons | Design-systems Engineer | every control on the site as one system — variants, sizes, states, per section |
| 6 | Other aesthetics | Digital Art Director | colour, imagery, depth, grid, icons, micro-interactions, dark mode, the signature detail |

Each of the six produces **five or six genuinely different, fully specified options** — every one of which you can **see**, rendered as a real page in your own site's headings, copy and button labels — and any one of them can be taken to a complete **implementation document with real code**.

Around them: a **Brand & Guideline Study** that reads the brand and turns the uploaded guideline document into hard constraints; a **Reference Corpus Assessment** that judges the 50–60 reference sites; an **Art Direction Lock** that combines the six aspects into coherent whole-site directions; and a **Design Critic** that attacks all of it.

---

## Form 1

| Field | Required | What it does |
|---|---|---|
| Brand name | yes | identity, and the saved-brand record |
| Brand category | yes | drives the entire reference corpus, and the Awwwards shelf it is drawn from |
| Brand URL | yes | the site the Selenium harness measures |
| Competitor URLs | up to 6 | measured lightly for comparison, and **excluded** from the reference corpus |
| Font family per the brand guidelines | optional | reconciled against what the site actually loads; a mismatch is a finding |
| Brand guideline document | optional | PDF / Word / text / image. Typefaces, colours and stated rules become HARD constraints |

A guideline PDF with no text layer (a design deck of images) is read by a vision model instead.

---

## Architecture

```
Form 1
  │
  ├─ 1 READ ─────────────────────────────────────────────────────────────
  │    probe/site_probe.py  — Selenium, real Chrome, 1440×900 and 390×844
  │      • probe/collect.js   typography · rhythm · sections · every control · aesthetics · stack
  │      • probe/states.js    __apTag / __apStyle / __apSample
  │      • real hover (ActionChains) + real keyboard focus, before/after diff
  │      • a 12-frame scroll timeline → which sections animate, and how
  │      • the page is SCROLLED before it is collected, so content that reveals
  │        at opacity 0 is measured rather than missed
  │      • prefers-reduced-motion re-measured, not assumed
  │      • screenshots: viewport, full page, per section, phone
  │    refs/sitecrawl.py    — Scrapy over the WHOLE site: every page, its
  │                           template, word count, headings, images, forms.
  │                           The rhythm agent designs for the content that is
  │                           actually there, not for the eight pages measured.
  │    refs/brandsearch.py  — what the web says about the brand: positioning,
  │                           reputation, press, and what the category expects
  │    probe/readdoc.py     — the brand guideline, parsed for its mandates
  │    competitors measured in light mode
  │
  ├─ 2 REFERENCE ────────────────────────────────────────────────────────
  │    refs/discover.py — Scrapy (robots.txt obeyed) + Selenium
  │      • award galleries: CSS Winner, Awwwards (category + SOTD), CSSDA, FWA, Webby
  │      • curated galleries: SiteInspire, Minimal Gallery, Httpster, Godly, Land-book
  │      • European: European Design Awards, Lovie, plus EU-TLD weighting
  │      • developer: GitHub topics, Codrops
  │      • market & global leaders: a real browser on a SERP, then the category
  │        round-ups it finds are OPENED and their brand links harvested
  │    → deduplicated by registrable domain, class-quota'd, scored
  │    → the measurement set is round-robined ACROSS the classes, not taken
  │      top-down by score (which measures nothing but award winners), then
  │      opened in Chrome and measured with the same collector
  │    → cached per category for 21 days, shared by every brand in that category
  │
  ├─ 3 BRIEF ────────────────────────────────────────────────────────────
  │    Brand & Guideline Study → brand DNA + HARD/SOFT constraints
  │    Reference Corpus Assessment → the patterns, and the wrong lessons
  │
  ├─ 4 DESIGN ───────────────────────────────────────────────────────────
  │    the six aspect agents, in parallel, each on its own model,
  │    each shown the measurements (E-ids), the corpus (R-ids) and the screenshots
  │
  └─ 5 LOCK ─────────────────────────────────────────────────────────────
       Art Direction Lock → whole-site directions · Design Critic → attacks them

  on demand:  Implementation Engineer → one option → complete files, tokens,
              migration, QA checklist, performance budget
```

### The studio

Six aspects, six identities. Each has its own colour and mark, so a page of work can be scanned rather than read — and the scorecards at the top wear the same colours and jump you to the chapter behind them.

Under each aspect, before the options: **where the site is today**, **what the best in the category do**, and **the gap**, side by side.

Every option card carries four things:

1. **A picture** — the option rendered as a real page (see below).
2. **A descriptor** — why it fits *this* brand, in its own words.
3. **The numbers that decide it** — pulled straight out of the spec: `height 52px`, `radius 8px`, `target 48px`, `contrast 6.13:1`, `variants 3`, `hover 160ms`.
4. **Three ways in**, each opening the sheet straight to that tab:

| | |
|---|---|
| **Full details** | The case for it: preview with desktop/phone and light/dark toggles, mood, what it suits, build effort, why it fits the brand, what it learned from each reference *and what it deliberately leaves*, the minute detail as numbered rules, what it costs, the risks, and the evidence it cites. |
| **Design specs** | The handoff. Colour roles as swatches *and* a table of token / value / where used / on / ratio; every spec field rendered by its shape — placement tables (page type, position, repeat-after-px, sticky), state tables (duration, easing, what changes), anatomy, breakpoints, copy guidance; the alternatives for when a value does not apply; the acceptance criteria a tester checks; and the design tokens with CSS / DTCG / Figma exports. |
| **Code** | Written for the stack the harness **measured** — named at the top of the pane. The lines that carry the idea, with a copy button, and then the full implementation: every file complete, the migration from what the site has today, the QA checklist and the performance budget. If it has not been written yet, one button writes it. |

### The Design Visualiser

The six agents produce options. The Visualiser is where you **choose** one per
aspect, decide what the site should be made of, and turn both into something
real.

**1 — Your design system.** Every option card in the Studio now carries a
*Use this one* control. Choosing is exclusive within an aspect, because a site
ships one typography system, not three. The Visualiser shows the six choices
side by side with a live preview of each, and assembles them into one system:
the merged custom properties (each attributed to the aspect that **owns** it,
so the button designer's radius cannot quietly overwrite the typographer's
scale), the type ramp, the colour roles as swatches, and 100-odd design tokens.
Beside it, an audit computed **in code** — contrast, tap target, measure,
leading — not asked of a model.

An aspect you have not chosen for falls back to that agent's own recommendation
and says so on the card, so the document is always complete enough to build.

**2 — Pages and sections.** The **Site Architect** runs on **DeepSeek, through
OpenRouter** — the brief names it, and its million-token context is why it can
be shown the *entire* Scrapy crawl rather than a sample. It reads every page the
crawler found, its template, its length, its headings and its forms, plus the
section stacks the browser measured and the design system you just chose, and
plans:

* every page, what the visitor wants on it, the business goal, the primary action;
* the sections each page should carry — in order, with what goes in them, quoting
  the brand's own copy where it exists and marking where new copy has to be
  written — each one tagged essential, recommended or optional, and each marked
  as already on the page or new;
* the pages the site does **not** have and should, with the argument for each;
* the navigation and the visitor journeys.

Everything is tickable, per page and per section. What it called essential and
recommended starts ticked; optional starts unticked, because that is what
optional means.

Nothing it says about what exists is taken on trust: the crawl is the authority,
so a page it claims is "existing" is re-checked against the crawled paths, links
to pages that are not in the plan are dropped, and duplicate keys are made
unique — otherwise they would become broken links in the built design.

**3 — Art-direct it.** The design system says what things *look like*; the
architecture says what is *on the page*. Neither decides how a given section is
**composed** — and left to code that becomes a keyword match and a paragraph
split, which is how a generated page comes out looking generated. So two models
go through the ticked build, section by section, at the same time:

| | |
|---|---|
| **Visual Director** — Claude Opus 5.5 | Composition. For every section: the pattern it is actually rendered as, the ground it sits on (base / raised / ink / accent), how wide it runs (contained / wide / full), how dense it is, whether it carries imagery and at what ratio — and, per page, the **one section the page turns on**. It can see the brand's screenshots and the chosen option previews. |
| **Page Copy & Detail** — Kimi K3 | The words. Headline, sub-line, the items in a card set or stat row or FAQ, captions, button labels and alt text — the brand's own words where the evidence has them, flagged `WRITTEN` where they are not. |

Their two answers are merged into one plan and filtered against the build
before anything reads it: a pattern the renderer cannot draw, a ground that does
not exist, a section that was never ticked — each is dropped and reported, never
passed through. Both models are swappable on the Models panel.

**You never have to remember this step.** The plan is stamped with a fingerprint
of what it was made for — the option chosen for each aspect and the sections
ticked — so pressing **Build** checks first: no plan, or a plan for a build that
has since changed, and it art-directs and then builds, saying so in the log.
Skipping it is a deliberate tick-box, not an oversight. The renderers all keep
their own defaults underneath, so an undirected build is still a build — it is
just the floor rather than the ceiling.

**4 — Build it, a page at a time if you like.** There are two separate
decisions, and conflating them is what makes a tool feel heavy:

* **In the project or not** — a tick beside each page in step 2. A page that is
  out is out of everything downstream: the website, the PDF, the Figma file and
  the art direction.
* **What to build now** — a chooser in step 4. *All pages*, *just the first
  page*, or any subset. The pages you leave out stay in the project and can be
  built later; they are not un-ticked.

Narrowing a build narrows the art direction with it, so building one page
directs one page rather than seventeen — the difference between four minutes and
four seconds. The plan accumulates: directing the home page on Monday and the
contact page on Tuesday leaves you with both, not the second one only.

A partial build never contains a broken link. A destination that is in the
project but not in this build is still **shown** — leaving it out would
misrepresent the site — but drawn as what it is rather than as an href to a file
that does not exist. And the fingerprint that decides whether the art direction
is stale is taken from the **scope**, not from the subset, so building one page
does not invalidate the plan for the rest.

One design document (`lib/compose.js`) becomes all three, so
they cannot disagree:

| | |
|---|---|
| **The website** | A real, clickable, multi-page site in the study folder: your type ramp, your colour roles, your button variants, your motion language, fourteen section patterns laid out properly, and working `<a href>` between every page. No CDN, no tracker, no external image — the art-direction plates are generated from your measured palette and are labelled as placeholders. Served back by the app and downloadable as a `.zip`. |
| **The PDF** | The same site's own print document, printed by headless Chrome: a cover stating what was chosen, then every page in order. Nothing is redrawn for the PDF, so it cannot drift away from the website. |
| **Figma** | A build payload of auto-layout frames, text and colour styles, components and prototype links — plus the plugin in `figma-plugin/` that builds it natively. |

### The code it writes

The built site is handed to a developer, so it is written the way a developer
writes — not the way a generator emits. Two formatters (`lib/format.js`) sit on
the way out: CSS comes out one declaration to a line with a space after the
colon, selectors one to a line, a blank line between rules, banners over each
file; HTML comes out indented, with `<h2>Title</h2>` and
`<p>Some <a href="x">link</a> text.</p>` on one line the way a person types
them, and broken across lines only when an element contains other blocks.

The output is a folder, not a blob:

```
index.html  <page>.html  print.html
css/tokens.css      every value the design is made of
css/layout.css      the page frame
css/components.css  buttons, cards, fields, media
css/sections.css    one block per section pattern
css/motion.css      the motion language and its reduced-motion contract
js/site.js          the reveal fallback and the motion replay — that is all
img/                the photography, with CREDITS.txt beside it
```

No inline styles (the one exception is `--hero-chars`, a per-instance custom
property, which is how a person passes a value to CSS). No minified blob at the
bottom of every page. Comments above every section saying what it is and which
ground it sits on. The test suite asserts all of this, because the alternative
is believing it.

### The build specification — the pipeline input

Everything between the choices and the website used to be *interpretation*: the
renderer looked at the chosen options and decided how to express them.
Interpretation is where a design gets diluted — a radius becomes "about right",
a value nobody stated becomes a house style nobody chose.

`lib/buildspec.js` removes it. The selections compile into **one fully-resolved
specification** — every value final, every component with a complete rule set,
every section pattern with an exact markup contract, every behaviour with its
trigger, its fallback and its failure mode. The renderers execute it; they no
longer decide anything. It is served as `build-spec.json` (what the engine
takes) and `build-spec.html` (what a developer reads): eleven sections, thirty
tables, from the typefaces and the ramp bindings down to the acceptance
criteria.

Three properties make it worth trusting:

* **Nothing is defaulted silently.** Where the chosen options did not state a
  value, the spec records what was used *and why*, in `resolutions`. On the
  study used to build this, that list is now **empty — 43 of 43 values come from
  an option that was chosen.** It was not empty at first: the compiler was
  reading `composition.container` where the schema says `container_px`, and
  looking for line-heights only in the typography option when the rhythm option
  is the one that states them. Both were values the user had chosen, being
  thrown away and replaced by a default. That is exactly the dilution this
  exists to stop.
* **Disagreements are surfaced, not resolved behind your back.** The CTA option
  owns the primary action's anatomy and the Button option owns the system it
  lives in, so the two can specify different radii — and both were chosen. The
  spec lists both values, which one renders, and why.
* **It is checkable.** Every value carries the selector and property it governs.

### Handed to Claude, not driven by an API

The generated folder is correct — the right values, the brand's own copy,
licensed photography, and a quality gate it passes. It is still *generated*: the
markup comes from a template and the CSS from a compiler, and both show it. The
last mile is development, and development is a conversation.

**Open in Claude** sits on the website card, next to Download .zip. It writes
the folder to `websites_devp/<brand>-<run>/` — the zip, already unzipped — and
opens Claude on it. Claude.app declares `public.folder` with the role *Editor*,
so the folder arrives as the session root. What lands there is a handover, not a
dump:

```
CLAUDE.md                  the brief: what is fixed, what is theirs
index.html  home.html …    every page that was built
css/  js/  img/            the system, the behaviour, the licensed photography
_docs/START-HERE.txt       the opening prompt, ready to paste
_docs/BUILD-SPECIFICATION.html   43 values, each with where it came from
_docs/QUALITY-REPORT.txt   what was checked, at which widths
_docs/PHOTOGRAPHY-CREDITS.txt    every image, its licence and its author
```

`CLAUDE.md` is the part that matters. It opens with the line that has to survive
— **do not redesign it** — then names each fixed decision in the client's own
words ("O1 Broadcast Grid", "O2 The Numeral System"), says what is open, and
says how the folder was checked so the reader knows what "done" means. The
folder describes *itself*: export a one-page build and it introduces a one-page
site, not a seventeen-page one.

#### Why this replaced an API-driven engineer

The first answer was to do the development in-app: hand the specification and
the folder to Claude Opus 5.5 over the API, five validated passes, a repair
loop, and a second quality gate. It was built, and it worked well enough to
measure — which is what settled the question:

```
                              Generated   Engineered (API)
Standards errors                      0           12
Divergences from the spec             0           25
Cost                                  —        $7.57
Wall clock                         0.2s         802s
```

Thirteen minutes, seven dollars and fifty-seven cents, and a result *worse* than
the compiler on both measures it was asked to beat — a header whose navigation
never collapsed, and leading it re-derived instead of transcribed. A repair
round could have closed some of that. None of it would have closed the real gap:
nobody could see it happening, nobody could answer a question halfway through,
and the one thing a senior engineer does with a handover — ask — was the one
thing the pipe could not carry.

So the pipe was removed from the interface. The route is still in the server
(`kind: 'engineered'`), unsurfaced, for anyone who wants the comparison; the
button is what the product offers. The work that came out of that attempt was
kept, because all of it was about the handover rather than the API: the
specification as a *briefing* rather than 60KB of raw JSON, the path guard that
judges a path **exactly as written** (tidying it first is how `/tmp/evil.css`
walks past the check meant to catch it), the refusal to accept a file that comes
back as a `TODO` or *"rest unchanged"*, and `img/` never being writable, because
the photography is licensed and credited — carried across, not regenerated.

### Measured back out of the browser

Every build now re-reads its own specification out of the rendered page
(`probe/fidelity.js`) at all three widths and compares computed styles to
specified values. *"It matches the design"* becomes a count.

The first run reported **seven divergences**. Every one was a real flaw in
either the spec or the check:

* the spec's padding read `2px` from *"0 26px 0 28px (2px optical left bias for
  the arrow)"* — the parenthetical note taken as part of the shorthand;
* the spec published the CTA option's `10px` radius while the page correctly
  rendered the button option's `0px`, because a variant that states its own
  radius wins;
* and four were the *check* being wrong rather than the page: measuring `.btn`
  found the small header button, and `.btn--quiet` found one sitting on an
  accent band where it is correctly a different colour. A specification
  describes a **class**, so the check now measures a purpose-built probe element
  on the page's own default ground.

After fixing all of them the 17-page site reports **0 standards errors, 0
warnings, 0 divergences — 100% faithful across 51 page-width checks.**

### The selection, compiled — not approximated

The six agents do not describe a design and leave the rest to taste. They
specify it: *"#b50839 fill, #ffffff label, radius 0, 1.5px stroke"*, *"hover:
fill #99062f, label translates −2px, 160ms"*. `lib/cssgen.js` **compiles** those
values into CSS. It used to read them for keywords — *does it say "outline"?* —
and then apply a house style, which is why a primary button specified at
`radius 0` came out at 10px and a destructive variant specified as a stroke came
out as a red rectangle. The design was being approximated.

Now every variant, every size and every state is built from its own values; the
spacing, radius and elevation scales are emitted as tokens (they were specified
and then not emitted at all); and the type ramp is bound to the elements that
wear it. Where a change genuinely cannot be expressed in CSS — *"the label swaps
to a spinner"* — it is emitted as a comment saying so, never silently dropped.

### Checked before it is handed over

Every build opens its own pages in a real Chrome at **390, 768 and 1440** and
audits them in the page (`probe/audit.js`):

| | |
|---|---|
| layout | horizontal overflow, naming the widest offenders and how far past the edge each reaches |
| contrast | computed from the rendered colours against the real backdrop, at the WCAG threshold for the actual size and weight |
| targets | every control against the 24px minimum and the 44px comfortable size |
| images | alt text, intrinsic dimensions, and whether the file actually loaded |
| structure | one h1, no skipped heading levels, no duplicate ids, the landmarks, `lang`, `title` |
| forms | every control labelled |
| links | every link with an accessible name |
| type | the 12px floor and the 35–85 character reading measure |

It runs **before the build reports success**, and what it finds is attached to
the build and shown on the card — a check whose result lives in a log is a check
nobody reads. Nothing is auto-repaired: a generator that silently patches its own
output hides the bug that produced it.

The first time it ran on this study it found nine errors, including text at
**1.00:1** — invisible — and 84px of horizontal overflow. All of them were real:

* a `.btn` with no modifier had no appearance at all, so it inherited the page's
  text colour on the page's background;
* the `rest` state was emitted *after* the variants as a bare `.btn { }` rule, at
  equal specificity, silently repainting the secondary, quiet and destructive
  variants in the primary's fill;
* captions, form labels and credits kept their own colour on inverted grounds —
  ink on crimson, which is text you cannot see;
* and the statistics row was bound to the **260px hero numeral** instead of the
  96px stat numeral, because both tokens are called `numeral-…` and the matcher
  took the first one. A four-glyph figure at 260px overflowed its grid cell by
  270px.

The 17-page site now passes **51 page-width checks with zero errors and zero
warnings.**

### The photography

A concept with grey boxes where the pictures go cannot be judged. Every section
that has somewhere to put an image gets a real one, found through
**Openverse** — the Creative Commons index over Flickr, Wikimedia, NASA, the
Smithsonian and the rest — because it is the only free source that returns the
**licence and a ready-made attribution string** with every result.

* Filtered at the API to works licensed for **commercial use and modification**,
  then ranked so the least encumbered licence wins: CC0 and Public Domain Mark
  first, then CC BY, then CC BY-SA last and labelled, because share-alike is
  something a client has to know about.
* **Searched the way a person searches a picture library.** Openverse AND-matches
  every term, so one long query returns nothing — "Hero digital marketing agency"
  has no results at all. Queries are built from the subject the art direction
  described (the alt text first, because that is the field that says what the
  picture *shows*), stripped of layout words and of instructions to a designer,
  and then walked down a ladder from four words to one until something comes
  back. A result containing none of the words searched for is only accepted at
  the last rung, and then it is labelled a generic stand-in in its own caption.
* **Nothing is hotlinked.** Every picture is downloaded, sniffed to confirm it is
  actually a JPEG/PNG/WebP, and written into `img/`, so the folder is
  self-contained and the source server is hit once.
* **Every picture is credited** in the page, in the footer, and in
  `img/CREDITS.txt` — for CC BY and CC BY-SA that is the condition of use, not a
  courtesy.
* It never searches for people, logos or brands, and never for the client's own
  name. A photograph of a recognisable person or mark carries rights beyond its
  licence that no API can tell you about.

### Seeing the motion

The transitions the client chose are applied **to the pictures**, not just
described: clip reveal, parallax, scale-in or cross-fade, mapped from whatever
the motion option actually specified. A **Show the motion** control in the header
replays every transition on the page at once and labels which effect is on which
image — so a reviewer can see what was specified without scrolling back to the
top or reading the spec. All of it degrades to no movement under
`prefers-reduced-motion`.

### Figma, honestly

**Figma's REST API cannot create nodes.** There is no endpoint for it. Anything
that claims to "export to Figma" without a plugin is writing SVG — which imports
as flat artwork with no components, no styles and no prototype — or posting a
comment. So this app ships the two routes that actually work:

* **The plugin** (`figma-plugin/`, downloadable as a zip from the app). Import it
  once via *Plugins → Development → Import plugin from manifest*, run it, paste
  the payload link. It creates a page per website page with a 1440 desktop frame
  and a 390 phone frame, every section as an auto-layout frame, your text styles
  and colour variables as real styles, the button as a component set with its
  variants, a drawn design-system sheet, a cover page, and **ON_CLICK reactions
  on every nav item, button and section link** so the pages are genuinely
  clickable in presentation mode. It only ever adds pages; nothing in the file is
  touched. A typeface that is not installed falls back to Inter and says which.
* **An MCP server that offers a write tool.** Nothing is hardcoded: the server is
  asked what it offers, the best match is chosen, and its own `inputSchema`
  decides which argument the brief goes in. A required field whose meaning cannot
  be guessed — a file key, a node id — is *not* filled with the brief; the app
  says the tool needs it instead.

### Seeing the options

An option described only in values is a specification, not a presentation. Every option is rendered as a **real, standalone page** (`lib/preview.js`):

* its **structured spec** — colour roles, scale steps, leading, button anatomy, spacing, radii — is read into one normalised set of `--ap-*` variables that a shared harness consumes, so previews differ because the *options* differ, not because the CSS happened to match a selector;
* the harness is built from the **brand's own measured content** — real headings, real body copy, real nav and CTA labels — so a preview reads as their site rather than a template;
* the typeface the option names is actually loaded, so a typography option is seen in its own type;
* toggles for **desktop / phone** and **light / dark** — and an option with no dark register is told so rather than shown an identical page;
* the same pages are rendered to JPEG (`lib/shots.js` → `probe/shoot.py`, cached per option) and **embedded in the HTML report, the PDF and the .docx**.

The CSS and markup come from a language model, so nothing executes: scripts, event handlers and `javascript:` URLs are stripped, the page carries a restrictive CSP, and the UI frames it sandboxed.

### The rule that makes it useful

Every option must cite **at least one E-id** (a measurement of the brand's own site) **and at least one R-id** (a reference site), and must carry a specification. `lib/runner.js` enforces this after the model answers: anything that fails is moved to `unverified` and never presented as a recommendation. A recommendation pointing at a dropped option is repaired.

### Scores are computed in code

`lib/design.js` holds the mathematics — contrast and WCAG bands, modular-scale detection, spacing-grid detection, the readable-measure band, leading bands per size, button-variant clustering, target-size and label audits. `lib/evidence.js` turns measurements into a weighted 0–100 score per aspect **and states the formula**. Models explain the score; they never set it.

---

## Models

Every agent carries a **provider** and a **model**.

* **OpenRouter** — the **top seven** open-weight models for that agent's profile, ranked live from `/api/v1/models` against the Artificial Analysis indices, context, output ceiling, vision and price. At most two models per lab, so the shortlist is seven real options.
* **Anthropic** — switch any agent over in the Models panel; its roster is read live from Anthropic's own `/v1/models`.

Defaults are load-balanced across labs so one bad hour at one provider cannot stop a study. Profiles: `design`, `synthesis`, `code`, `research`, `vision`.

Vision matters here: an agent judging typography is shown the screenshots alongside the numbers.

---

## Figma

Two routes, both in `lib/figma.js`:

* **MCP** — a streamable-HTTP JSON-RPC client written directly (no SDK). Tries the Figma desktop app's Dev Mode server on `http://127.0.0.1:3845/mcp`, then `https://mcp.figma.com/mcp`, then any URL set in Settings. `initialize` → `tools/list` → `tools/call`.
* **REST** — a personal access token reads a file's text styles, published styles and local colour variables (they become a constraint the agents design within), and posts a chosen direction onto the file as a comment.

Tokens are emitted as CSS custom properties, **W3C DTCG JSON** (importable into Figma, Tokens Studio, Style Dictionary) and a Figma-variables payload.

---

## Running it

```bash
./service.sh install     # launchd, always on, auto-starts at login
./service.sh restart     # after editing the code
./service.sh status      # loaded? healthy?
./service.sh logs
npm test                 # 78 tests (unit, server, and the harness against a fixture whose design values are known)
```

Python lives in the app's own `.venv` — **native arm64**, from python.org's universal2 build. This is not optional: an Intel Python runs under Rosetta on Apple Silicon, and every Chrome it launches is translated, which makes heavy pages 20–100× slower and looks exactly like a site that freezes. `lib/probe.js` prefers the venv and warns if it ever ends up on a translated interpreter.

### Keys

Settings → paste, or **Import from your other fourdm apps** (reads the sibling SQLite settings read-only). Every key is checked for shape, for being a duplicate of another box, and live against its provider before anything is saved.

* `openrouter_key` — required
* `anthropic_key` — optional, enables the Anthropic rosters
* `figma_token`, `figma_mcp_url` — optional

---

## When the network goes away

Nothing in this application treats a missing connection as a failure. It is a **pause**: the work waits, says so, and carries on from where it stopped.

`lib/online.js` and `probe/netwait.py` answer one question cheaply — a bare TCP connect to a literal IP (is there a route at all?) and to a hostname (does DNS work?) — so the app can tell three situations apart that look identical from the inside:

| What happened | What it does |
|---|---|
| The other end answered 404 / 500 / "bad key" | Reports it. That is a real answer. |
| The site under test is genuinely unreachable | Records it. That is a real finding. |
| **This machine cannot reach anything** | **Waits**, and retries when it can. |

* **Model calls** — an outage costs no retry attempt, and the waiting is not billed against the agent's time budget. The same request goes out again the moment the connection returns.
* **The browser harness** — the most important one. A page that fails while *we* are offline is never written down as a fault in the client's site: the harness checks, waits, and loads the page again. Only once the connection is demonstrably ours to make is a load failure recorded.
* **Scrapy crawlers** — wait at the start rather than returning an empty corpus that reads like "this category has no award winners".
* **Phase boundaries** — a study pauses between phases rather than starting a dozen calls that will each wait separately.
* **The catalogue** — keeps its cached roster and re-fetches on the next heartbeat after the connection returns.
* **Key pre-flight** — a provider that cannot be *reached* is a warning, never a refusal to start.
* **The interface** — `api()` retries rather than showing an error, the live log stream reopens itself, and a calm banner says how long it has been waiting. A GET retries indefinitely; anything that changes something is bounded, so "did my study start?" never becomes ambiguous.
* **Stop and Restart** are on every study, always. **Stop** ends a running study and keeps everything measured so far. **Restart** runs it again from the beginning — the site is measured afresh, the guideline re-read, every agent re-run, and the previous attempt's results and options cleared first (it stops a running study before it starts). If a restart is stopped before it finishes measuring, the previous generation's measurements are still on disk, and a later Resume **says so** rather than quietly using them.
* **Resume** — a study that stopped short for any reason shows a **Resume** button that re-runs only the agents that did not finish, against the measurements already on disk. Nothing is re-crawled and nothing is paid for twice.

Stop is the only thing that ends a wait.

**What this costs you:** a connectivity check is four TCP connects (two to `1.1.1.1`/`8.8.8.8`, two to the model providers) with nothing sent on them. They happen on a 30-second heartbeat and whenever something fails in a way that could be the connection, and the answer is cached for 2.5 seconds so a burst of callers shares one check. No DNS lookups beyond the two hostnames, no HTTP, no credentials.

### Proving it

```bash
AP_ALLOW_SIMULATE=1 node server.js          # then:
curl -X POST localhost:4970/api/network/simulate -d '{"seconds":45}'
```

The simulated outage reaches every child process (the env carries an absolute end time), so one command exercises the whole chain. It is refused unless `AP_ALLOW_SIMULATE=1` — an application that can disconnect itself on request is not something to leave switched on.

## What it will not do

* It does not change the site it measures. Every pass is read-only.
* It does not post to Figma without an explicit button press naming the file and the text.
* It obeys `robots.txt` during reference discovery and reports what was refused rather than working around it.
* It refuses private and link-local addresses unless "Allow private addresses" is deliberately turned on.

---

## Lessons worth keeping

* **`return` + a newline is `return undefined`.** `collect.js` opens with a block comment; injecting it as `return\n/* … */(function(){…})()` triggers automatic semicolon insertion and the collector silently returns nothing. The opening parenthesis must be on the `return` line.
* **`:focus-visible` needs keyboard modality.** A programmatic `.focus()` after a mouse move does not match it, so every focus ring measured as "no change". One real `Tab` press before the state capture fixes it.
* **Scroll before you collect.** Most sites reveal content at `opacity: 0`. Collecting first measures only the fold and reports a rich page as a thin one.
* **Measure line length from line boxes.** `Range.getClientRects()` gives one rect per painted line; dividing element width by a mean glyph advance is wrong by 30–50%, and the error moves with the typeface.
* **A small scale ratio fits anything.** 1.067 has a step every 6.7%, so six unrelated sizes all land "on the scale" across seventeen steps. Penalise the span.
* **8 and 4 tie on every 8px system.** Name the largest base that explains the values.
* **`Number(process.env.PORT) || 4970` swallows `PORT=0`**, which is how the tests ask for a free port.
* **Scrapy 2.13+ replaced `start_requests()` with `async start()`.** A spider defining only the old one yields nothing and "finishes" in two seconds.
* **There is no SERP a plain HTTP crawler can read any more.** Bing and Mojeek `Disallow: /search`; DuckDuckGo's html/ and lite/ endpoints are JavaScript-gated, and even a real browser on a datacenter IP gets its bot check (HTTP 202 + an image challenge) instead of results. Brand research and market-leader discovery therefore search through OpenRouter's web plugin (`refs/websearch.py`, Exa engine, ~$0.007 a query, about 11 per study, counted in the study's cost).
* **The ground behind a control is what its PARENT paints.** Starting the walk at the control returns its own fill and reports "white on white" next to a correct contrast figure.
* **Measuring the top N references by score measures only award winners** — they score highest by construction. The corpus then has no measured market leader and no measured European brand, and the agents can only say what award sites do. Round-robin the classes.
* **An output ceiling loses the last options, silently.** Five fully specified options run past 22k tokens; the reply is repaired and looks fine with three. Size the ask to the job, state a length budget in the prompt, and on a bad reply ask again for fewer options rather than failing a four-minute call.
* **`recommendation` sits after `options` in the schema**, so it is the first thing a truncated reply loses. Infer it from the best-first ordering and say that is what happened.
* **Verify that a patch applied.** A silent `str.replace` no-op left the old snippet selector in place through two "fixed" runs.
* **`render_pdf.py` takes its arguments positionally**, and `report.js` was passing `--in/--out`. Chrome was asked for `file://--in`, produced nothing, and *every PDF this app made was the plain-text fallback* — which carries no images at all. It now parses both forms, and a test asserts the caller.
* **`loading="lazy"` hides pictures from `printToPDF`.** A printed report cannot lazy-load; the report signals `window.__reportReady` once its images have decoded instead.
* **Spec fields carry prose where a value belongs** (`"none — a 1px hairline instead"`, `"#14050c (near-black maroon)"`). Anything going into CSS is cut at the first em dash or bracket, and a value that is only a sentence is dropped.
* **`spec.states` arrived as an object, not an array.** Nothing that reads a model-written spec may assume a shape.
* **An outage and a broken site look identical from inside Chrome.** `net::ERR_NAME_NOT_RESOLVED` means "that host does not exist" *or* "our DNS is gone", and guessing wrong writes a fault into someone else's audit. Check whether *you* are online before you blame them.
* **Waiting must not be billed.** An outage that eats an agent's time budget cuts its work short for a reason that has nothing to do with it.
* **A job that dies silently looks exactly like a job that is still thinking.** `jobs.start` swallowed errors from anything that did not report its own; the interface would have spun on it for ever.
* **Stop during a resume must leave the study resumable**, not stuck reading "designing".
* **A simulated outage has to break connections, not just make the check lie** — otherwise the sockets keep working, nothing fails, and the test proves only that the app can ask whether it is online.
* **A model writes for a designer, and a page is not a designer.** The
  architect's section content is half copy and half build note — *"Existing band.
  Keep the heading; add the 2012 partnership as a dated proof card"* — and
  printing that on the page is the single most obvious way a generated concept
  gives itself away. Sentences that open with a design imperative are dropped,
  and a heading with nothing under it is accepted as the honest outcome.
* **A long query returns nothing.** Openverse AND-matches, so searching the whole
  art-direction note found zero images for every section; searching the subject,
  in three words, found one for 71 of 75.
* **A `const` in one `switch` case shadows that name for every case** — again, in
  the statistics branch this time.
* **A model may mention the same section twice.** Writing `undefined` for the
  fields the second mention omitted wiped what the first one said — so the plan
  normaliser assigns a field only when the value is valid.
* **The architect writes for a designer, not for the page.** Its section copy
  reads *"Headline 'We Make Brands Unmissable' (existing, E2)"* — so the
  builders read it rather than printing it: the quoted words become the
  headline, the provenance notes and E-ids are stripped, and an explicit list
  ("Five cards: A, B, C") becomes the cards. The website and the Figma file use
  the **same** extractor, because a design document whose two halves disagree is
  worse than one half.
* **A `const` in one `switch` case shadows that name for every case.** The stats
  branch declared `items` and the cards branch — evaluated first — died with
  *"Cannot access 'items' before initialization"*.
* **A filtered SVG rect is rasterised at print resolution.** Seventeen pages of
  0.07-opacity grain made a 108 MB PDF. Hiding it in `@media print` brought the
  same document to 1.37 MB.
* **A chosen display step is a ceiling, not a command.** The type agent set the
  display face at `clamp(7.5rem, 4rem + 14vw, 16.25rem)`; at 1280px that is
  243px, and the word "Unmissable" painted straight out of the page. Both
  builders now fit the hero line to its container from the longest word in it,
  with the chosen size as the maximum — which is what a type director does.
* **`previewVars()` returns `{css, vars}`, not a flat map.** Reading it as one left the whole assembled design system empty, and the built website fell silently back to its CSS defaults — it still *looked* fine, which is what made it dangerous.
* **Classify a section from its `pattern` field first, not from everything at once.** A hero whose purpose began "State what the agency does" matched `/stat/` and was rendered as a statistics row.
* **Stripping every non-digit is not parsing a number.** A button font of `"16px/600"` became a 16600px type style in the Figma payload.
* **`overflow: hidden` on an ancestor silently kills `position: sticky`.** The option sheet reused the `.aspect` class for its colour variables and inherited its clipping, so the tab bar — and the Close button in it — scrolled away after a page of specification.
