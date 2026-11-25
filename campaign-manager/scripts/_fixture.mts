// Test fixture: an agency, an admin user, the demo brand and its campaign brief — in whatever
// database PCM_DATA_DIR points at. ALWAYS run tests against a scratch dir, never ./data:
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/<your>-test.mts
import { sys, sysOne } from "@/server/db";
import { createDemoCampaign } from "@/server/demo";

if (!process.env.PCM_DATA_DIR) throw new Error("Set PCM_DATA_DIR to a scratch directory (e.g. $(mktemp -d)). Never test against ./data.");

export async function fixture() {
  let a = await sysOne<{ id: string }>(`select id from agencies limit 1`);
  if (!a) {
    a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test Agency') returning id`))!;
    await sys(`insert into users (agency_id, email, name, password_hash, role) values ($1,'test@example.com','Tester','x','agency_admin')`, [a.id]);
  }
  const { tenantId, campaignId } = await createDemoCampaign(a.id);
  return { agencyId: a.id, tenantId, campaignId };
}
