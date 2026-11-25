import { z } from "zod";
import { tenantRoute, query } from "@/server/http";
import { tx } from "@/server/db";

const Q = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sentiment: z.enum(["positive", "neutral", "negative"]).optional(),
});

/** Example snippets for a day (or a date range with &to=). */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = Q.parse(query(req));
  const items = await tx([auth.tenantId], (q) =>
    q.q(
      `select to_char(date,'YYYY-MM-DD') date, source, region, sentiment, text, title, url, domain from brand_mention_samples
        where tenant_id = $1 and date between $2::date and $3::date and ($4::text is null or sentiment = $4::text)
        order by date, sentiment, fetched_at limit 50`,
      [auth.tenantId, p.date, p.to ?? p.date, p.sentiment ?? null],
    ),
  );
  return { items };
});
