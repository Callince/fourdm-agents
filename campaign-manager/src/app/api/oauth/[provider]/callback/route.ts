import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/server/audit";
import { ConnectError } from "@/server/connect/google";
import { OAUTH_STATE_COOKIE, finishOAuth } from "@/server/connect/oauth";

/**
 * The provider sends the user back here. The state must exist, be unused, be under 15 minutes old,
 * belong to this provider and match the cookie set on /start; only then is the code exchanged and
 * the token sealed. The user always lands back on Connect accounts with a plain-language result.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const back = (q: Record<string, string>) => {
    const res = NextResponse.redirect(new URL(`/connect?${new URLSearchParams({ oauth: provider, ...q })}`, req.nextUrl.origin));
    res.cookies.set(OAUTH_STATE_COOKIE, "", { path: "/api/oauth", maxAge: 0 });
    return res;
  };
  if (provider !== "google" && provider !== "meta") return back({ error: "Unknown sign-in provider" });
  const sp = req.nextUrl.searchParams;
  try {
    if (sp.get("error")) {
      // The user pressed Cancel, or the provider refused. Still consume the state so it cannot be replayed.
      await finishOAuth(provider, sp.get("state") ?? "", "", req.cookies.get(OAUTH_STATE_COOKIE)?.value).catch(() => {});
      return back({ error: sp.get("error") === "access_denied" ? "The sign-in was cancelled — nothing was connected." : `The provider refused the sign-in (${String(sp.get("error")).slice(0, 80)}).` });
    }
    const r = await finishOAuth(provider, sp.get("state") ?? "", sp.get("code") ?? "", req.cookies.get(OAUTH_STATE_COOKIE)?.value);
    await audit(null, { userId: r.userId, email: "oauth" }, r.tenantId, `connect.oauth.${provider}`, r.email);
    return back({ ok: "1" });
  } catch (e) {
    if (!(e instanceof ConnectError)) console.error("[oauth] callback failed:", (e as Error).message);
    return back({ error: e instanceof ConnectError ? [e.message, e.hint].filter(Boolean).join(" — ").slice(0, 300) : "The sign-in could not be completed." });
  }
}
