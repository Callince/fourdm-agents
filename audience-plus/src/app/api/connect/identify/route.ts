import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { identify } from "@/server/connect/identify";
import { savedFields } from "@/server/connect/state";
import { CONN_BY_KEY, type ConnKey } from "@/server/connect/catalog";

const Input = z.object({
  /** Whatever the user was given: a token, a key, an id, a JSON blob, a whole email. */
  text: z.string().max(40_000),
  /** The connection being set up, so anything belonging elsewhere can be flagged. */
  focus: z.string().max(40).optional(),
});

/**
 * Smart paste. Recognises every value by shape and says where it belongs and what's still
 * missing — then stops. Nothing is stored, nothing is tested, and no secret value is returned
 * or logged: each finding carries a last-4 mask plus its offsets in the text the browser
 * already holds, so the browser slices the value itself if the user chooses to save.
 *
 * Any role on the brand may paste (it only reads shapes); saving is a separate admin-only
 * request to the existing credential API.
 */
export const POST = tenantRoute(async ({ req, auth }) => {
  const { text, focus } = await body(req, Input);
  const saved = await savedFields(auth.tenantId);
  const key = focus && focus in CONN_BY_KEY ? (focus as ConnKey) : null;
  return identify(text, { savedFields: saved, focus: key });
});
