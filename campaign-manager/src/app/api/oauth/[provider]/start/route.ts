import { NextResponse } from "next/server";
import { tenantRoute, notFound } from "@/server/http";
import { ConnectError } from "@/server/connect/google";
import { OAUTH_STATE_COOKIE, startOAuth } from "@/server/connect/oauth";

/**
 * Begin "Sign in with Google" / "Continue with Facebook" for the active brand: mint a single-use
 * state, bind it to this browser with an httpOnly cookie, and send the user to the provider.
 */
export const GET = tenantRoute<{ provider: string }>(async ({ auth, req, params }) => {
  if (params.provider !== "google" && params.provider !== "meta") throw notFound("Sign-in provider");
  let url: string, state: string;
  try {
    ({ url, state } = await startOAuth(auth.tenantId, auth.userId, params.provider as "google" | "meta", req.nextUrl.origin));
  } catch (e) {
    if (!(e instanceof ConnectError)) throw e;
    // This is a page navigation, so land back on Connect accounts with the reason rather than a JSON error.
    return NextResponse.redirect(new URL(`/connect?${new URLSearchParams({ oauth: params.provider, error: [e.message, e.hint].filter(Boolean).join(" — ") })}`, req.nextUrl.origin));
  }
  const res = new NextResponse(null, { status: 302, headers: { location: url } });
  res.cookies.set(OAUTH_STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", secure: req.nextUrl.protocol === "https:", path: "/api/oauth", maxAge: 15 * 60 });
  return res;
}, { min: "admin" });
