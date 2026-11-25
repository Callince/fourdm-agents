// Move brands that belong to no real agency into the agency of the signed-up owner.
//
// WHY THIS IS NEEDED ONCE: the local dev database was rebuilt on 2026-11-22, and Komaki Electric was
// recreated (with its Windsor selection and 95k rows of GA4/Search Console data) before anyone had
// signed up. First-run setup creates a NEW agency, so without this the brand would be invisible.
//
// Safe and idempotent: it only moves brands whose current agency has no users at all, and it never
// touches a brand already attached to an agency someone can sign in to.
//
// PGlite allows ONE process. Stop the service first, and stop the watchdog so it cannot restart it
// underneath you:
//   launchctl bootout gui/$(id -u)/com.fourdm.watchdog
//   ./service.sh stop
//   AUDIENCE_DATA_DIR=./data AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/attach-brands.mts
//   ./service.sh start && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.fourdm.watchdog.plist
import { sys, sysTx } from "../src/server/db";

const owner = (await sys<{ id: string; email: string; agency_id: string; name: string }>(
  `select u.id, u.email, u.agency_id, u.name from users u order by u.created_at limit 1`,
))[0];
if (!owner) {
  console.log("No user exists yet. Create the workspace at http://localhost:4960 first, then run this again.");
  process.exit(0);
}
console.log(`Owner: ${owner.name} <${owner.email}>  agency ${owner.agency_id}`);

const orphans = await sys<{ id: string; name: string; slug: string; agency_id: string }>(
  `select t.id, t.name, t.slug, t.agency_id from tenants t
    where not exists (select 1 from users u where u.agency_id = t.agency_id)
    order by t.name`,
);
if (!orphans.length) {
  console.log("Every brand already belongs to an agency with a user. Nothing to do.");
  process.exit(0);
}
console.log(`\nBrands to move into ${owner.email}'s agency:`);
for (const o of orphans) console.log(`   ${o.name} (${o.slug})`);

const moved = await sysTx(async (q) => {
  const ids = orphans.map((o) => o.id);
  await q.q(`update tenants set agency_id = $1 where id = any($2::uuid[])`, [owner.agency_id, ids]);
  // Give the owner access to each one, matching what tenant creation would have done.
  for (const id of ids)
    await q.q(
      `insert into user_tenants (user_id, tenant_id, role) values ($1, $2, 'admin')
       on conflict (user_id, tenant_id) do nothing`,
      [owner.id, id],
    );
  // Agencies left with neither users nor brands are the placeholders this script exists to clean up.
  const gone = await q.q<{ id: string }>(
    `delete from agencies a where not exists (select 1 from users u where u.agency_id = a.id)
       and not exists (select 1 from tenants t where t.agency_id = a.id) returning a.id`,
  );
  return { brands: ids.length, agenciesRemoved: gone.length };
});
console.log(`\nMoved ${moved.brands} brand(s); removed ${moved.agenciesRemoved} empty placeholder agency(ies).`);
console.log("Sign in and the brand picker will show them.");
process.exit(0);
