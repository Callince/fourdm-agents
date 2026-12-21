import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { exportAchievements } from "@/server/measure/seo/export";

/** The achievements of the period as an .xlsx workbook (summary, daily series, bands, keywords, movers, pages, AI answers, work, milestones, method). */
export const GET = tenantRoute(async ({ auth, req }) => exportAchievements(await scopeOf(auth.tenantId, req)));
