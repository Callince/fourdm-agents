import { z } from "zod";
import { authed, body } from "@/server/http";
import { guard, overview } from "@/server/fixer";
import { MODELS, saveSettings } from "@/server/fixer/store";

/** Everything the Code Fixer page needs: the agent's state, the error inbox, past work, settings. */
export const GET = authed(async ({ auth, req }) => {
  guard(auth, req);
  return { ...(await overview(auth.tenantId)), models: MODELS };
});

const Settings = z.object({ model: z.string().optional(), effort: z.enum(["medium", "high", "xhigh", "max"]).optional(), budgetUsd: z.number().optional(), auth: z.enum(["api_key", "claude_login"]).optional(), popups: z.boolean().optional() });
export const PUT = authed(async ({ auth, req }) => {
  guard(auth, req);
  return { settings: saveSettings(await body(req, Settings)) };
});
