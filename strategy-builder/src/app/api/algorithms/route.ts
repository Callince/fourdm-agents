import { authed, query } from "@/server/http";
import { algoState, ensureSeed, listPlatforms, listPointers, listUpdates, refreshAlgoUpdates } from "@/server/algo";

/** The algorithm knowledge base: state, platforms, the pointers of one platform (?platform=key) and the change log. */
export const GET = authed(async ({ req }) => {
  await ensureSeed().catch(() => null);
  const { platform } = query(req);
  const [state, platforms, updates] = await Promise.all([algoState(), listPlatforms(), listUpdates(60)]);
  const key = platform && platforms.some((p) => p.key === platform) ? platform : platforms[0]?.key;
  return { state, platforms, platform: key ?? null, pointers: key ? await listPointers(key) : [], updates };
});

/** Read the official change feeds now (free; public pages). New changes are turned into pointers on the next builder run. */
export const POST = authed(async () => refreshAlgoUpdates({ maxAgeHours: 0 }));
