# The Brain

A composite mind. Four LLMs wired as brain regions, with a memory system that
behaves like human memory rather than a chat log.

```
node server.js          # http://localhost:4790
```

Zero dependencies (Node 22.5+, built-in `node:sqlite`). Everything lives in
`data/brain.sqlite`.

---

## The regions

| Region | Model | Via | Job |
|---|---|---|---|
| **Prefrontal Cortex** | Claude Opus 4.8 | Anthropic direct | Executive: judgement, arbitration, synthesis, final say. Also runs memory consolidation. |
| **Analytical Cortex** | DeepSeek R1 | OpenRouter | Slow explicit reasoning — logic, causality, math, constraint-checking. |
| **Associative Cortex** | Qwen 2.5 72B | OpenRouter | Fast broad recall — context, precedent, connections, first drafts. |
| **Creative Cortex** | GPT-4o | OpenRouter | Divergence — reframes, alternatives, blind spots. |

Two keys total: Anthropic and OpenRouter. Set them in **Settings**, or via
`ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY`.

**The table above is only the default wiring.** Every region is repointable at any
of OpenRouter's 340+ models from **Settings → Region wiring** — each has vetted
presets, plus a picker over the live catalogue. Transport is inferred from the id:
`vendor/model` goes via OpenRouter, a bare `claude-opus-4-8` goes direct to
Anthropic, so you can run Claude through either key.

Always hit **Test** after a swap. A model id that doesn't resolve takes the whole
region offline, and the failure only shows up mid-thought otherwise.

The split matters: each region is asked for what it is genuinely good at, and the
prefrontal region is instructed to *judge* the others, not average them. When they
disagree, the disagreement is surfaced and resolved rather than blended away.

---

## Settings — regions, models and credit

**The four regions** each get a card: what that part of the Brain is for, the five
best-suited models with why, a dropdown over the full catalogue (4 Anthropic-direct
ids + 344 OpenRouter), **Save**, and **Test**. A saved choice is written to
`data/brain.sqlite` and applies to every call until you change it — verified across
a server restart.

**Account credit.** OpenRouter's balance is read live and warns below **$3**.

**Anthropic spend** is metered locally instead. Anthropic publishes no balance
endpoint, so the Brain prices the token usage returned by every Anthropic call and
accumulates it per calendar month — warning at **$40** against a **$50** cap, both
editable. Rates used (per million tokens):

| Model | Input | Output |
|---|---|---|
| Claude Fable 5 | $10.00 | $50.00 |
| Claude Opus 4.8 / 4.7 / 4.6 | $5.00 | $25.00 |
| Claude Sonnet 5 / 4.6 | $3.00 | $15.00 |
| Claude Haiku 4.5 | $1.00 | $5.00 |

Cache reads bill at 0.1× input, cache writes at 1.25×.

**This counts only what the Brain spends.** Anything else billing the same key —
Claude Code, another app, a script — is invisible to it, so the real account total
is this number *or higher*, never lower. The meter is an early-warning signal, not
an authoritative balance.

**The console spend limit is the only hard stop, and only you can set it:**
console.anthropic.com → Settings → Limits. The Brain cannot change your account
settings. When a cap is hit, Anthropic returns an error the Brain reports in the
trace and works around by promoting a stand-in executive.

---

## Prompt Master — the main way to use this

Three fields, filled once, then **Execute**.

- **Persona** — who the Brain becomes for this work. Name the actual practitioner:
  *"the most respected performance marketing strategist in India, fifteen years
  running acquisition for large consumer brands."*
- **Directive** — the standard they hold themselves to.
- **What you must do** — the brief itself.

Execute runs the full expert workflow, in the order a senior practitioner actually
works:

| Stage | What happens |
|---|---|
| **1 Recall** | Everything in memory bearing on this is pulled first |
| **2 Orient** | What is the *real* question; what would a master consider; what would make this fail |
| **3 Deliberate** | All three specialist regions work the problem in parallel |
| **4 Draft** | The executive produces the actual deliverable |
| **5 Critique** | Judged as the most demanding practitioner in the field would |
| **6 Finalise** | Revised to publishable standard |
| **7 Encode** | Episodic memory laid down |

Seven model calls, **2–5 minutes**. It is slow because it does not shortcut to an
answer — that is the entire point.

### The craft standard

Every region, on every call, is held to a fixed standard: lead with the judgement,
be concrete, take a position, no assistant register (a banned-phrase list is
enforced), impose the structure the material needs rather than mirroring the prompt.

One clause in it is not optional and should not be removed:

> You may not invent facts, figures, dates, benchmarks, sources, citations, or case
> studies. If a specific would strengthen the work and you do not have it, say what
> you would need and where it comes from.

Instructing a model to sound authoritative *without* this produces confident
invention. Real experts are decisive about judgement and careful about fact — the
guard is what keeps "authoritative" from meaning "makes things up".

**Note on "research":** the Brain has no web access. Its depth comes from reasoning
and its own memory, not live sources. It will tell you what data it needs rather
than inventing it — but if you want genuine research, that needs the connector work
discussed separately.

---

## Connectors (MCP)

The Brain speaks the Model Context Protocol directly, over two transports:

- **HTTP** — remote MCP servers. Auth via a header you supply.
- **stdio** — locally installed servers, spawned as a child process. Auth via env vars.

The Connectors page lists each vendor with one button. Every endpoint below was
probed live, and every OAuth claim was confirmed by actually completing dynamic
client registration against that vendor:

| Vendor | Endpoint | Connect |
|---|---|---|
| Apify | `mcp.apify.com` | **One click** — OAuth via console.apify.com |
| DataForSEO | `mcp.dataforseo.com/mcp` | **One click** — OAuth via data.dataforseo.com |
| Semrush | `mcp.semrush.com/v1/mcp` | **One click** — OAuth via api.semrush.com |
| Windsor.ai | `mcp.windsor.ai/` | **One click** — OAuth via mcp.windsor.ai |
| Figma | `127.0.0.1:3845/mcp` | **One click** — local, no key |
| Ahrefs | `api.ahrefs.com/mcp/mcp` | **One click** — OAuth via app.ahrefs.com |
| WordPress | `{site}/wp-json/royal-mcp/v1/mcp` | **One click per site** — OAuth on the site itself |

### WordPress

The sites run the **Royal MCP** plugin, which exposes an MCP endpoint per site at
`/wp-json/royal-mcp/v1/mcp` with OAuth and dynamic client registration — the same
mechanism Claude uses. Add a site by domain and each becomes its own connector,
so per-site permissions stay separate. Tools cover posts, pages, media, ACF fields,
Elementor widgets, WooCommerce products and SEO meta.

Sites behind Cloudflare bot protection will fail the handshake — the challenge page
is returned instead of the MCP response.

Click **Connect** → the vendor's consent page opens → approve → press **Finish**
to load their tools. No key to fetch for the first five.

Anything else goes under **Add a custom MCP server** at the bottom, which still
exposes transports, headers, args and env for full control.

### Connect with sign-in (OAuth)

For HTTP connectors whose vendor supports OAuth, **Connect with sign-in** replaces
key-pasting. It implements the MCP authorization spec end to end:

1. Calls the server unauthenticated and reads the `WWW-Authenticate` challenge.
2. Fetches protected-resource metadata (RFC 9728) to find the authorization server.
3. Fetches authorization-server metadata (RFC 8414).
4. Registers this app dynamically (RFC 7591) — no pre-agreed client_id needed.
5. Opens the vendor's consent page with PKCE (S256).
6. Exchanges the code for tokens at `http://localhost:4790/oauth/callback`.
7. Refreshes automatically when the access token expires.

**On Gmail specifically.** Google cannot authorise Apify, Semrush, DataForSEO or
Ahrefs — each of those runs its own authorization server, and only that vendor can
issue a token for its own API. What *does* happen: if the vendor offers "Sign in
with Google" on their consent page, your Gmail signs you in **to that vendor**, and
the vendor then issues the token. Google authenticates you; the vendor authorises
you. The button gives you the sign-in experience you wanted; the mechanism is the
only one that can actually work.

Servers requiring a pre-registered client (no dynamic registration) will say so —
those need a client_id from the vendor, or use an API key header instead.

### Why you need your own keys

The connectors on your claude.ai account are authenticated by OAuth tied to that
account, and those tokens live on Anthropic's servers. This app cannot borrow
them — and replaying session tokens would break the moment you re-authenticate,
which is no foundation for something you rely on. The Brain connects to the *same
services* using credentials you supply here.

### How tools change the work

With connectors attached, `execute` gains a **Gather** stage between Orient and
Deliberate. The prefrontal region sees every available tool, picks up to four
worth calling, and the results are injected as evidence before any reasoning
happens — so the analysis is built on retrieved data rather than assumption.

Choosing *no* tools is a valid outcome and the prompt says so; an unnecessary call
costs money and adds noise. Failed calls are passed through explicitly with an
instruction never to invent what they would have returned.

Every call appears in the trace: which connector, which tool, why it was chosen,
how long it took, and how much came back.

---

## Traits

Fifteen sliders setting the temperament every region inherits. They split into two
kinds, and the distinction is the whole point of the page.

**Wired traits** change real machinery. Move them and the models genuinely behave
differently:

| Trait | What it actually changes |
|---|---|
| Reasoning depth | Token budget per region (2,200 → 7,600) |
| Memory recall | Memories retrieved per thought (4 → 24) |
| Creativity | Sampling temperature (0.30 → 1.15) |
| Analytical ↔ Intuitive | Weight given to the analytical vs associative region |

**Voice traits** — directness, empathy, humour, sarcasm, expressiveness, visual
thinking, formality, brevity, contrarianism, risk appetite, conviction — change the
temperament block injected into every prompt. They shift register and stance, not
capability. Only traits meaningfully off-neutral are mentioned, so the prompt stays
lean rather than carrying fifteen "medium" statements.

The panel at the top shows what the wired traits currently buy, recomputed live as
you drag.

### Two dials that are deliberately absent

**"IQ".** You cannot raise a model's intelligence from a prompt. Telling it that it
has an IQ of 180 makes it more verbose and more confident — not more correct, and
confident-and-wrong is the worst possible output. What that dial is really reaching
for is depth of reasoning, so **Reasoning depth** provides it and is wired to things
that genuinely help: bigger budgets, deeper recall, harder decomposition.

**"Honesty".** A slider that reduces honesty is a control that instructs deception,
in an app used for client work. What people mean by it is bluntness, which is
**Directness** (diplomatic ↔ blunt) — that changes how hard things land, never
whether they are said. Truthfulness sits below the traits as a locked **integrity
floor**, injected on every call regardless of settings.

**Values** is a text field, not a slider. Values are specific and a number cannot
express them; whatever you write there outranks every style setting.

---

## Advanced — per-region prompts

Under **Advanced** on the same page. Every region is sent, in order:

```
=== WHO YOU SERVE ===   operator persona — global, injected into every region
=== WHO YOU ARE ===     persona   — the region's identity
=== WHAT YOU MUST DO === directive — the region's task
```

**Operator persona** is the highest-leverage field in the whole app. It tells every
region who it works for — your role, your industry, your clients, what a good answer
looks like to you. Without it each region reasons as a generic assistant.

**Persona vs directive** is a real distinction, not cosmetic. Persona shapes *how* a
region thinks and what it values; directive constrains *what it produces*. Changing
the creative region's directive to "reply in exactly one sentence, no lists" makes it
do precisely that — the split is what lets you tune output format without destroying
the region's character.

Each region card also carries its **model picker** (vetted presets + the live
340-model catalogue), a **Test region** button, **Reset prompts**, and **View full
prompt** which shows the exact assembled text sent to the model.

Leave any box empty to fall back to the built-in default. The `default` /
`customised` chip on each field tells you which you're on.

---

## Think — the chat

Type a question. It runs the same cortex as Execute but shaped for conversation:

1. **Read** — working memory (this session) always applies.
2. **Gate memory** — long-term memory opens *only* if the question names a brand,
   client or site already known. Ask something general and it is not consulted at
   all, because silently pulling client notes into an unrelated answer is how you
   get "…for a jewellery brand" when nobody mentioned jewellery.
3. **Gather** — if the question turns on live facts, the executive picks tools from
   your connectors and fetches real data first. A keyword-level pre-check skips
   this entirely on judgement questions, so casual messages stay fast.
4. **Deliberate** — the regions work it in parallel.
5. **Answer** — the executive commits, in conversational register: answer first, no
   headings, no bullet lists where a sentence will do, no closing summary.

### Market

Set in **Settings → Market**, default **India / English**. It is injected into
every tool-selection prompt as a hard instruction.

This matters more than it looks. SEO and ads APIs silently default to the United
States when no location is passed, so an unqualified call returns US rankings and
US search volumes for an Indian site — data that looks authoritative and is about
the wrong country entirely. Change the field if you work another market.

### What opens the memory gate

Names drawn from durable memory, identity, and your connected sites — so
`cimidaxil.com` counts the moment you connect it. Generic terms (india, google,
seo, instagram…) are excluded, or half of all questions would trip the gate.

Every reply shows which side it took: **`◈ cimidaxil.com`** when memory opened,
**`⚡ 3 sources`** when live data was fetched, and *"memory not consulted"* in the
trace when the gate stayed shut.

---

## The four thinking modes

Mode is chosen automatically from the shape of the request; you can force it.

| Mode | What fires | Use when |
|---|---|---|
| **Reflex** | Associative only | Trivial lookups. System 1. |
| **Focused** | Analytical + prefrontal | One thing to get right. |
| **Deliberate** | All three + prefrontal synthesis | Real analysis. The default for most work. |
| **Deep** | Deliberate, then creative critiques the draft, then prefrontal revises | Strategy, pitches, anything you'll defend in a room. |

Deep mode is the one that behaves most like a person: form a view, attack your own
view, revise. It costs ~5 model calls per prompt.

---

## The memory system

This is the part that makes it a brain instead of a router.

**Four stores, mirroring human memory:**

- **Working memory** — the last ~8 turns of the current session. Bounded on purpose.
- **Episodic** — "what happened": every exchange, timestamped. Fades in ~7 days.
- **Semantic** — "what is true": standalone facts. Fades in ~120 days.
- **Procedural** — "how I work": reusable *when X, do Y* rules. Fades in ~400 days.
- **Identity** — standing directives. Always injected, never decays. The self-concept.

**Four behaviours that make it human-like:**

1. **Decay.** Every trace loses strength on a forgetting curve. Nothing is kept
   forever by default.
2. **Reinforcement.** Recalling a memory strengthens it. Things you keep coming
   back to become load-bearing; things you never touch fade out. This is the
   testing effect, and it means the Brain's memory is shaped by your actual work.
3. **Associative recall.** Retrieval is competitive — relevance × recency ×
   strength, with procedural and semantic outranking raw episodes. You get the
   top ~12 memories, not a document dump.
4. **Consolidation ("sleep").** Hit **Consolidate memory** and the prefrontal
   region replays recent episodes and distils them into durable semantic facts and
   procedural rules — then lets the raw episodes fade. This is what turns a
   transcript into something that has *learned*.

Run consolidation at the end of a working session. That is when the Brain actually
gets smarter.

### When the prefrontal region is down

If Anthropic is unavailable (spend limit, outage), the Brain does not throw away
the specialist work that succeeded. GPT-4o is promoted to *acting executive* using
the prefrontal system prompt, and the answer is flagged **⚠ degraded** with the
reason shown above it. Judgement quality drops — treat those answers as drafts.
Reflex mode is unaffected (it never uses the prefrontal region).

**Every answer shows its trace** — which memories were recalled and at what score,
and what each region said before the prefrontal cortex decided. Open the trace when
an answer surprises you; it usually shows a memory that shouldn't have been recalled,
or a region that was overruled.

---

## Making this the basis of your workflow

The Brain is only as good as its identity and procedural memory. Seed those first.

### 1. Seed Identity (do this once, ~15 minutes)

Standing directives injected into every single thought. Be specific:

- *Role*: "I run digital strategy at a marketing agency in India. Clients are mid-to-large Indian brands."
- *Constraint*: "Every recommendation must be executable this quarter with an existing team. No 'hire a data scientist' answers."
- *Output*: "Default to decks and structured docs. Lead with the recommendation, then the reasoning."
- *Standard*: "Never give me three balanced options without a pick. Choose one and defend it."

That last one is the highest-leverage directive you can write.

### 2. Seed procedural memory with how you actually work

Write your real method down as *when X, do Y* rules. Examples:

- "When planning a client SEO strategy, start from competitor keyword gaps before on-page fixes."
- "When building a pitch deck, open with the client's commercial problem, never with our credentials."
- "When a client asks for more content, first check whether existing pages are underperforming."

These are the highest-value memories in the system — they make the Brain reason
*like you* rather than like a generic assistant.

### 3. Let episodic memory accumulate, then consolidate

Work normally. At the end of a session, hit **Consolidate memory**. The prefrontal
region extracts what will still matter in a month and discards the rest. Over
weeks this compounds into a genuine model of your clients, constraints and taste.

### 4. Match the mode to the stakes

- Quick fact → **Reflex**
- Draft or rewrite → **Focused**
- Analysis, diagnosis, comparison → **Deliberate**
- Strategy, pitch, budget, anything with a decision attached → **Deep**

Auto handles this well, but override it upward when the output is going to a client.

### 5. Read the trace when it matters

Before you send a Deep-mode answer to a client, open the trace. Look for:
- A region that was overruled — sometimes it was right.
- A recalled memory that's stale or wrong — delete it in the Memory tab.
- Regions that all agreed — that usually means the question was too easy, or
  you underspecified it.

### 6. Correct it out loud

When it gets something wrong, tell it in the next prompt ("that's wrong, we don't
do X because Y"). Consolidation will turn the correction into a procedural rule.
Correcting the Brain is how you train it — don't just fix the output silently.

### 7. Prune deliberately

Run **Run decay** every few weeks. Fully-faded, already-consolidated episodes are
dropped. Delete any semantic memory that's gone stale — a wrong fact recalled
confidently is worse than no memory at all.

---

## A note on cost

Deep mode is ~5 model calls; Deliberate is ~4. Consolidation is one Opus call per
batch of 60 episodes. Reflex is one cheap call. If cost matters, keep Auto on —
it routes most traffic to the cheap paths and reserves the full cortex for
questions that actually warrant it.
