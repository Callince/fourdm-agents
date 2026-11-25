import { authed, query } from "@/server/http";
import { diff, guard } from "@/server/fixer";

/** The exact lines changed since the restore point — for one file (?file=) or all of them. */
export const GET = authed<{ id: string }>(async ({ auth, req, params }) => {
  guard(auth, req);
  return diff(params.id, query(req).file || undefined);
});
