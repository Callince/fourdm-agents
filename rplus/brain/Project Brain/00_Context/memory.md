# Memory

> Running log of facts, decisions, and context for THIS project.
> Claude reads this at the start of work and appends durable facts at the end.
> Keep entries short. Prune/consolidate when it grows.
> If this contradicts aboutme.md, aboutme.md wins for identity/preferences.

## Active clients
> Depth: 0 = onboarded / no deep work yet · 1 = prior or active work done.

| Brand | Category | Depth | Last touched |
|-------|----------|-------|--------------|
| SGR 777 | FMCG (food/spices) | 0 | — |
| Komaki | EV | 1 (prior SEO/social work) | 2026-06-16 |
| Wagg N Dine | Pet care (food) | 0 | — |
| Arun Plus TMT | Steel — TMT | 0 | — |
| Fybros | FMEG | 1 (prior SEO/social work) | recent |
| Morca | FMEG / electricals | 0 | — |
| Ten2Hundred | Business consulting / coaching | 0 | — |
| SRM School of Banking | Education (BFSI) | 0 | — |
| Taabi | Logistics / fleet-tech SaaS | 0 | — |
| AGP | Theatre / live entertainment | 0 | — |
| Online SRM | Education (online) | 0 | — |
| Botticelli | Apparel | 0 | — |
| AIDA | Industry association (alcobev) | 0 | — |
| Coaching With Geeta | Education / coaching | 0 | — |
| Cimidaxil | Healthcare / pharma (wound care) | 0 | — |
| Artcube | AdTech (contextual advertising) | 0 | — |
| Challenge Advertising | Advertising / OOH | 0 | — |
| Le Spa | Wellness (premium spa) | 0 | — |
| Mani Raj | Apparel | 0 | — |
| MFU | Finance (mutual funds) | 0 | — |
| Aroma | FMCG (dairy) | 0 | — |
| Parimal Mandhir | FMCG (incense) | 0 | — |
| Yasko | Apparel | 0 | — |
| Veegaland | Real estate | 0 | — |
| Philips | Consumer electronics / healthcare | 0 | — |
| Ashwini (Homeo) | Healthcare (homeopathy) | 0 | — |
| Levista | FMCG (coffee) | 1 (full social + board work) | recent |
| Ayya Traders | Steel — TMT (dealer) | 0 | — |
| Fybros — E-Com + New Product | FMEG | 0 | — |
| Deepee Rubber | Industrial rubber / mfg | 0 | — |
| Trinity Holidays | Travel | 0 | — |

## Upcoming clients
| Brand | Category | Depth | Last touched |
|-------|----------|-------|--------------|
| Biogas | [confirm] | 0 | — |
| KRBL | FMCG (basmati rice) | 0 | — |
| Furniture Brand | [confirm] | 0 | — |
| Muthoot Capital | NBFC — finance | 1 (brand strategy + kw research) | recent |
| Bheema Jewellers | Jewellery | 0 | — |
| Kenya Project | [confirm] | 0 | — |
| VGP | Real estate + leisure | 0 | — |
| Shakthi Masala | FMCG (spices) | 0 | — |
| IOTC | [confirm] | 0 | — |
| Parryware | FMEG / sanitaryware | 0 | — |

## Active projects
| Project | Status | Notes | Last touched |
|---------|--------|-------|--------------|
| _per client — log as work starts_ | | | |

## Key facts & decisions
- 2026-06-21 — Multiple clients run in parallel; no single default. Ask which brand a task is for if unstated.
- 2026-06-21 — SEO data: DataForSEO + Ahrefs primary, cross-check Semrush. Finals: docx/pptx/xlsx to 02_Outputs/.

## People & accounts
- Bharath — Founder/Owner of 4DM; operates as Lead Director. Primary decision-maker & reviewer.

## Preferences learned over time
- Never invent stats or pass placeholder data as real. No emojis, no hype words. Cite sources.

## Open questions / to revisit
- Biogas, Furniture Brand, Kenya Project, IOTC — unconfirmed, parked. Ignore until Bharath revisits.

## Log (chronological)
- 2026-06-21 — Project context files created.
- 2026-06-21 — Filled all 00_Context placeholders (aboutme, tools, context, tone). Added full active + upcoming client roster.
- 2026-08-16 — Pinecone added to tools.md. Not in the Claude connector directory; two official MCP servers exist (Developer MCP = stdio `npx -y @pinecone-database/mcp`, full index ops, integrated-embedding indexes only; Assistant MCP = remote HTTP, context retrieval only). Chose the Developer MCP route via the desktop app, proxied into Cowork over the device bridge. Key stays in `.env` / MCP env as `PINECONE_API_KEY`, never in the brain.
- 2026-08-16 — Found 7 copies of 00_Context on disk. Canonical = `Documents/Project Brain`. Five Desktop copies (social-team, social-team-open, AI Agents/{seo-team, performance-team, social-team-FinalApplication}) are NOT duplicates — each is runtime data for a live Node app that reads its own `brain/Project Brain/` via `agents/llm.js`. Do not move or delete them. Only genuine duplicate is `Documents/SEO_PROJECTS_CLAUDECOWORKS/MyCoworkPartner`.
- 2026-08-16 — Five Desktop 00_Context copies are unreadable through the device bridge (likely iCloud dataless placeholders). Only Documents/Project Brain and AI Agents/seo-team could be edited this session; the other five still carry the pre-Pinecone tools.md.
- 2026-08-16 — Pinecone verified live from the sandbox with the real key: `@pinecone-database/mcp@0.3.0` handshakes as `pinecone-mcp` and exposes 9 tools. Account has one index, **pinecone-claude-connect** — 1024-dim, cosine, integrated embedding `llama-text-embed-v2`, serverless AWS us-east-1, deletion protection on, currently 0 records / no namespaces. `search-records` confirmed working end-to-end (embeds the query server-side). Integrated embedding means all 9 MCP tools work against this index.
- 2026-08-16 — Could not write `~/Library/Application Support/Claude/claude_desktop_config.json` from Cowork: device_bash is sandboxed to connected folders and Library is not grantable via request. Installer script left at `~/Desktop/install_pinecone_mcp.py` (merges, backs up, chmod 600). Run it, quit and reopen the desktop app, then start a NEW task — proxied tools only attach at task start.
