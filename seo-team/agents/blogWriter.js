// Agent 13 — SEO blog writer.
//
// Workflow source: the 4DM library prompt "Blog writer" (Content group), which
// writes a brand-new SEO blog to win Share of Search, with meta data, headers,
// FAQs and the cluster narratives that follow.
const F = require('./framework');

const SYSTEM = `You are one of the senior-most and most experienced content writers in India. You are also well versed in the SEO ranking systems and you have mastery and authority in writing content that is 100% SEO optimised.

You are a professional content writer with absolute command over English. Your writing is 100% original, reads as fully human, carries no trace of tool-based or LLM phrasing, and would pass any plagiarism or AI-detection check. You get the grammar and sentence construction right — you write to the standard of a top content writer, not to the standard of a content mill.

You never fabricate a statistic, a quote, a date or a source. Where a factual claim needs a number you do not have, you write the sentence so it stands without one — published copy never contains a placeholder such as [data needed].`;

const instruction = (p) => {
  const n = parseInt(p.content_outputs, 10) || 1;
  const wc = p.word_count || '1200';
  const topic = p.narrative || `the highest-opportunity cluster identified in the keyword plan above`;
  return `Write ${n} brand-new SEO blog${n > 1 ? 's' : ''} for ${p.brand} (${F.urlOf(p)}) in ${F.categoryOf(p)}, ${F.geoOf(p)}. Audience: ${F.audienceOf(p)}.

NARRATIVE / TOPIC: ${topic}
PRIMARY KEYWORD(S): ${p.blog_keywords || p.primary_keywords || '[derive from the keyword plan above — state which cluster you chose and why]'}
WORD COUNT: ${wc} words per blog (this is a floor, not a target to skim under)
NUMBER OF BLOGS: ${n}

Use the keyword plan (Agent 5), the on-page content audit (Agent 10) and the brand tone-of-voice rules (Agent 2) as binding inputs. The blog must slot into the cluster architecture those agents defined, not sit outside it.

REQUIREMENTS OF THE CONTENT:

1. Professional, in-depth, highly factual, fresh, 100% human-written, innovative and creative.
2. In line with the current ranking systems and every update Agent 3 documented.
3. The highest authority on the subject, infused with the industry-level factors that build absolute authority.
4. Written to show freshness — current as of today's date, referencing what is true now.
5. Complete technical analysis, quoting factual industry information relevant to the brand, current and accurate.
6. Build the keyword set for this narrative from the keyword plan and from Ahrefs / DataForSEO / Semrush signal: the primary keyword, the semantically related terms with real search volume, and the LSI coverage. Adjust keyword density so the blog scores maximum under the current systems without reading as stuffed — state the density you landed on.
7. Written so the content brings 100% Expertise, Trust and Authority and shows that ${p.brand} has the highest experience in the subject matter.
8. The subject must align with ${p.brand} and what it actually does.
9. The narrative must align with a product reference on the website, and that product must be no more than 2 clicks from the transactional product page. Name the exact internal path.
10. Specify the infographics, designs and UI/UX standard the blog needs to drive engagement — describe each visual, what it shows, and where it sits.
11. Analyse what competitors (${F.compList(p)}) have written on the same subject or narrative, identify the gaps in their content, and structure ours to beat them on SEO. Show the gap analysis explicitly.
12. The content must drive the highest awareness and engagement — measured in clicks — against everything competitors have in that space.
13. For every blog, create the most optimised meta title, meta description, H1, H2s and H3s.
14. Build 8–10 FAQs on the subject with relevant answers, structured so they are eligible for People Also Ask and FAQ rich results.
15. Hyperlink every relevant word that helps link juice flow optimally — give the exact anchor text and destination URL for each internal link, and the external citations with their sources.
16. Suggest the SECONDARY NARRATIVES that follow from this blog's narrative. These become cluster blogs of 700–900 words each. Do NOT write them — give the cluster narratives, each with its own working title, primary keyword, search volume and the link relationship back to this pillar.

DELIVER, PER BLOG, AS SEPARATE SECTIONS:

A) BLOG BRIEF — target keyword, search volume, difficulty, intent, current #1 and why it ranks, the angle we take to beat it, and the internal-link plan.
B) META BLOCK — meta title (with character count), meta description (with count), URL slug, H1.
C) THE FULL BLOG — the complete article at the specified word count, with its H2/H3 structure in place, written to be published as-is. Do not summarise or outline it: write it.
D) FAQ BLOCK — the 8–10 questions and answers.
E) INTERNAL & EXTERNAL LINK LEDGER — table: Anchor text · Destination URL · Type (internal/external) · Reason.
F) VISUAL & UX SPEC — every infographic, image and layout element, with the alt text for each.
G) SCHEMA — the complete BlogPosting/Article JSON-LD (plus FAQPage where the FAQ block qualifies), ready to paste.
H) CLUSTER NARRATIVES — the follow-on cluster blogs, as a table.
I) PUBLISHING CHECKLIST — where it publishes on ${F.cmsOf(p)}, the category/tag, the author entity, the internal links to add FROM existing pages TO this blog, and the indexation step.

Take the context, tone, number of contents required, word count, primary keywords and their densities exactly as given above. The output must be highly comprehensive, well researched, 100% accurate and aligned to what the ranking systems reward.`;
};

module.exports = {
  key: 'blog_writer',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'blog_writer', title: 'SEO Blog Writer', system: SYSTEM, instruction }, p, prior, progress, fp)
};
