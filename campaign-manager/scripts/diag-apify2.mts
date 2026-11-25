// Read-only diagnostic of the SAVED Apify token's shape and how Apify answers it. Run only while the service
// is stopped. Prints shape facts and HTTP statuses — never the token.
import { sys, tx } from "@/server/db";
import { getCredential } from "@/server/vault";

const rows = await sys<{ tenant_id: string; kind: string }>(`select tenant_id, kind from credentials where kind in ('apify','openrouter')`);
for (const r of rows) {
  const c = await tx([r.tenant_id], (q) => getCredential(q, r.tenant_id, r.kind));
  const v = c?.secret?.api_token ?? c?.secret?.api_key ?? "";
  const shape = v.replace(/[A-Z]/g, "A").replace(/[a-z]/g, "a").replace(/[0-9]/g, "9");
  console.log(`\n${r.kind}: length ${v.length}`);
  console.log("  shape (A=upper a=lower 9=digit, other chars literal):", shape.length > 80 ? shape.slice(0, 30) + " … " + shape.slice(-30) : shape);
  console.log("  whitespace inside:", /\s/.test(v), "| non-ASCII:", /[^\x20-\x7e]/.test(v), "| words:", v.split(/\s+/).length);
  if (r.kind !== "apify") continue;
  const probe = async (label: string, url: string, headers?: Record<string, string>) => {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      const t = await res.text();
      let type = "";
      try { type = JSON.parse(t)?.error?.type + ": " + JSON.parse(t)?.error?.message; } catch { type = t.slice(0, 120).replace(/\s+/g, " "); }
      console.log(`  ${label}: HTTP ${res.status}${res.ok ? "" : " — " + type}`);
    } catch (e) {
      console.log(`  ${label}: threw ${(e as Error).name}: ${(e as Error).message.slice(0, 120)}`);
    }
  };
  await probe("Bearer, as saved          ", "https://api.apify.com/v2/users/me", { authorization: `Bearer ${v}` });
  await probe("?token=, as saved         ", `https://api.apify.com/v2/users/me?token=${encodeURIComponent(v)}`);
  const m = v.match(/apify_api_[A-Za-z0-9]+/);
  if (m && m[0] !== v) {
    console.log("  a clean apify_api_… token is embedded inside the saved text (length", m[0].length + ")");
    await probe("Bearer, extracted token   ", "https://api.apify.com/v2/users/me", { authorization: `Bearer ${m[0]}` });
  }
}
process.exit(0);
