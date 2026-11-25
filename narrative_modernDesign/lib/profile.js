// Small helpers over the subject profile (plan.profile, built in lib/pipeline.js), shared by collectors and readers.

// A news channel, paper or publisher: most talk near it is about the stories it reports, so talk about the outlet
// itself is collected on purpose (lib/social.js) and readers are told reactions to its stories are not about it.
export const isMediaProfile = (P) => !!P && /\b(news|broadcast|television|tv|channel|newspaper|media|publish|radio|magazine|portal)/i.test(P.sector || '');

// The terms that find talk about the subject itself: its short names (English and native script) for comments that
// name it, and the profile's about_terms for searches.
export function aboutSearch(plan) {
  const P = plan?.profile; if (!P) return null;
  const names = [...new Set([...(plan.anchors || []).filter((a) => !/[^\x00-\x7f]/.test(a)).sort((a, b) => a.length - b.length).slice(0, 2), ...(P.native_names || []).map((n) => n.name)])];
  return { names, terms: P.about_terms || [] };
}
