// Test fixture: an agency, an admin user and a strategy brief — in whatever database SB_DATA_DIR points at.
// ALWAYS run tests against a scratch dir, never ./data:
//   SB_DATA_DIR=$(mktemp -d) SB_LLM=off SB_PROVIDERS=off SB_SCHEDULER=off node --conditions=react-server --import tsx scripts/<your>-test.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sys, sysOne } from "@/server/db";
import { saveBrief, BriefInput } from "@/server/brief";

// The one guard that cannot be skipped: a test never makes a model or paid-tool call unless asked to in so many words.
if (process.env.SB_LLM !== "off" && process.env.SB_ALLOW_LIVE_MODEL !== "1") throw new Error("Tests must run with SB_LLM=off (set SB_ALLOW_LIVE_MODEL=1 only when a live model run is intended and approved).");
if (process.env.SB_PROVIDERS !== "off" && process.env.SB_ALLOW_LIVE_TOOLS !== "1") throw new Error("Tests must run with SB_PROVIDERS=off (set SB_ALLOW_LIVE_TOOLS=1 only when paid-tool calls are intended and approved).");
if (!process.env.SB_DATA_DIR) throw new Error("Set SB_DATA_DIR to a scratch directory (e.g. $(mktemp -d)). Never test against ./data.");
{
  const dir = path.resolve(process.env.SB_DATA_DIR!);
  const tmp = fs.realpathSync(os.tmpdir());
  const real = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  if (real.startsWith(tmp + path.sep) && /^tmp\.[A-Za-z0-9]{6,}$/.test(path.basename(real)) && process.env.SB_KEEP_DATA !== "1")
    process.on("exit", () => { try { fs.rmSync(real, { recursive: true, force: true }); } catch {} });
}

export async function fixture(input: Record<string, unknown>) {
  let a = await sysOne<{ id: string }>(`select id from agencies limit 1`);
  if (!a) {
    a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test Agency') returning id`))!;
    await sys(`insert into users (agency_id, email, name, password_hash, role) values ($1,'test@example.com','Tester','x','agency_admin')`, [a.id]);
  }
  const r = await saveBrief(a.id, null, BriefInput.parse(input));
  return { agencyId: a.id, tenantId: r.tenantId, campaignId: r.campaign.id, campaign: r.campaign };
}
