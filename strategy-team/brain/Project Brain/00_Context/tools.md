# Tools & Capabilities

> Which connectors, skills, and tools to use for which jobs — so Claude picks
> the right one instead of guessing or doing it manually.
> Last updated: 2026-08-16

## Connectors available (MCPs)
| Tool | Use it for | Notes |
|------|-----------|-------|
| DataForSEO | SERP, keyword, backlink data | **Primary** SEO data source |
| Ahrefs | keywords, backlinks, rankings, site audit, brand radar | **Primary** alongside DataForSEO |
| Semrush | SEO + competitive data | Use to **cross-check** DataForSEO/Ahrefs |
| Windsor.ai | GA4, Search Console, ad platforms (Meta, Google, LinkedIn, TikTok), CRM | Live traffic, ranking & paid data; can also action ad changes |
| WordPress / WooCommerce | publishing, page/product edits, SEO meta | Multiple sites connected; confirm which site per task |
| Notion | docs, briefs, project notes | |
| Box / Google Drive | files, assets, deliverables | |
| Cloudinary | image/video asset management | |
| Apify | web scraping / data extraction | for social, SERP, competitor scraping |
| Slack | team updates | confirm channel per task |
| Canva / Gamma | design, decks, social creatives | |
| Figma | UI/design, design-to-code | |
| AirOps | brand kits, AEO (AI search) analytics, content | |

## Skills to use
| Skill | Use it for |
|-------|-----------|
| seo-blog-writer | ranking blog / long-form SEO content |
| seo-brand-audit | full SEO audits & roadmaps |
| web-content-writer | product/category/landing page content |
| social-media-creative-director | monthly social content calendars & concepts |
| fb-ig-strategy / social-media-audit | FB/IG strategy & audits |
| performance-marketing-strategist | paid-media / performance plans |
| annual-digital-strategy | full-year, multi-channel brand strategy |
| brand-strategy-director | brand positioning, competitor strategy, brand decks |
| influencer-intelligence | influencer discovery, vetting, pricing |
| docx / pptx / xlsx | final formatted deliverables |

## Pinecone (vector database)

> Not in the Claude connector directory. Two official MCP servers exist — pick by
> need. Verified 2026-08-16.

| Route | What it gives | How it connects |
|-------|---------------|-----------------|
| Pinecone Developer MCP | `list-indexes`, `describe-index`, `describe-index-stats`, `create-index-for-model`, `upsert-records`, `search-records`, `cascading-search`, `rerank-documents`, `search-docs` | stdio: `npx -y @pinecone-database/mcp` with env `PINECONE_API_KEY`. Add to the Claude desktop app's local MCP config; cloud Cowork sessions then see it proxied as `mcp__remote-devices__pinecone__*` (same route Apify already uses). Supports only indexes with **integrated embedding**. |
| Pinecone Assistant MCP | context retrieval over files uploaded to a Pinecone Assistant | Remote streamable HTTP: `https://<ASSISTANT_HOST>/mcp/assistants/<ASSISTANT_NAME>`, header `Authorization: Bearer <PINECONE_API_KEY>`. Candidate for a claude.ai custom connector. Context retrieval only — no index management. |
| Direct API | anything the MCPs don't cover, including external embedding models | Python `pinecone` SDK or REST from a script in `01_Projects/<task>/`. |

- Key lives in `.env` as `PINECONE_API_KEY` — never in this file or any brain file.
- Confirm index name and namespace per client before writing.
- Typical jobs: semantic search across client content, clustering/deduping keywords and briefs, retrieval for internal chatbots and knowledge bases.

## Rules of thumb
- For live data (rankings, traffic, prices), always pull from the connector — don't answer from memory.
- SEO data: lead with DataForSEO + Ahrefs, cross-check anomalies against Semrush.
- For final deliverables, use the matching format skill (docx/pptx/xlsx) rather than raw text.
- If a task needs a tool that isn't connected, tell me before improvising.
- Pinecone has no Claude connector by default — see the Pinecone section for the two MCP routes and the direct-API fallback.

## Defaults
- Save reports as: **.docx**
- Save decks as: **.pptx**
- Save data / models as: **.xlsx**
- Default SEO data source: **DataForSEO + Ahrefs** (cross-check Semrush)
- Default analytics window: last 90 days (unless I specify)
- All finals saved to: `02_Outputs/`
