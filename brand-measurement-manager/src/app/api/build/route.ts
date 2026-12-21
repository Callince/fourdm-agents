import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The id of the build this server is running. An open tab compares it with the one it loaded to know a new version went live. */
export function GET() {
  let id = "";
  try { id = fs.readFileSync(path.join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim(); } catch { /* dev server: no build id */ }
  return NextResponse.json({ id }, { headers: { "cache-control": "no-store" } });
}
