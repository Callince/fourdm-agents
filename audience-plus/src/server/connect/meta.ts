import "server-only";

/**
 * Meta setup — the public surface.
 *
 * The whole Meta connection is one paste and one tick: paste the system-user token, we ask Meta
 * what it is and which ad accounts it can actually see, you tick one, we check that account's
 * Custom Audience terms before the first sync, and it saves through the existing credential API.
 *
 * The implementation lives next door so each piece can be read (and tested) on its own:
 *   meta/graph.ts   — the only place Meta is called; token in, data out, never logged
 *   meta/inspect.ts — what a pasted token is, what it can see, and why it can't
 *   meta/steps.ts   — every word the setup says (pure, so the card and the test share it)
 *   meta/types.ts   — the shapes both sides use
 *
 * The token is used for those calls and thrown away: never stored here, never logged, never
 * echoed back — only a last-4 mask leaves the server.
 */

export { inspectMetaToken, checkMetaCustomAudienceTerms } from "./meta/inspect";
export { metaTosUrl, metaSystemUsersUrl, describeToken, expiryWords, whatsappReuse, META_NO_APP_REVIEW, META_ROUTE_HONESTY, META_TOS_EXPLAINER, META_WALKTHROUGH, META_ZERO_CAUSES } from "./meta/steps";
export type { MetaInspect, MetaAdAccount, MetaTermsCheck, MetaTokenType, MetaZeroCause, MetaStep, MetaRightsProblem } from "./meta/types";
