import { NextRequest, NextResponse } from "next/server";
import { finishSignIn } from "@/server/oauth";

/**
 * Google / Facebook redirect here after the client signs in. The CSRF state (held in this
 * process) identifies the brand, so this works even in a private window with no Audience+ session.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const sp = req.nextUrl.searchParams;
  const back = (q: Record<string, string>) => {
    const u = new URL("/settings", process.env.AUDIENCE_PUBLIC_URL || req.nextUrl.origin);
    u.searchParams.set("tab", "ads");
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
    return NextResponse.redirect(u, 303);
  };
  if (provider !== "google" && provider !== "meta") return back({ oauth_error: "Unknown sign-in provider" });
  const err = sp.get("error_description") || sp.get("error_message") || sp.get("error");
  if (err) return back({ oauth_error: err === "access_denied" ? "Sign-in was cancelled." : err.slice(0, 200) });
  const code = sp.get("code"), state = sp.get("state");
  if (!code || !state) return back({ oauth_error: "The sign-in response was incomplete. Try again." });
  try {
    const r = await finishSignIn(provider, state, code);
    return back({ connected: provider, label: r.label });
  } catch (e) {
    return back({ oauth_error: (e as Error).message.slice(0, 300) });
  }
}
