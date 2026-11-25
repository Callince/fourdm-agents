import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { ImportSchema, importMentions } from "@/server/sentiment/importer";

/** CSV rows as JSON ({ rows, mode, preview }). preview=true parses and lexicon-labels without writing or calling a model. */
export const POST = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, ImportSchema);
    let out;
    try {
      out = await importMentions(auth.tenantId, input);
    } catch (e) {
      if (/No valid rows/.test((e as Error).message)) throw bad((e as Error).message, "Check the date column (YYYY-MM-DD or DD/MM/YYYY) and the sentiment values.");
      throw e;
    }
    if (!input.preview) await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sentiment.import", "brand_mentions_daily", { rows: input.rows.length, mode: input.mode, source: input.source }));
    return out;
  },
  { min: "analyst" },
);
