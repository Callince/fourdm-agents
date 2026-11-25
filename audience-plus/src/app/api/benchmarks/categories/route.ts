import { authed } from "@/server/http";
import { CATEGORIES } from "@/server/benchmarks/catalog";

/** The controlled category taxonomy (free text would fragment pools below k). */
export const GET = authed(async () => ({ items: CATEGORIES }));
