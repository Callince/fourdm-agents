import "server-only";
import { tx } from "@/server/db";
import { getCredential } from "@/server/vault";
import { ApiError } from "@/server/http";
import { normRegion, recordImport, slug, upsertImported, type ImportSummary } from "./store";
import { isValidDate } from "./dates";

/**
 * Calendarific importer (https://calendarific.com/api/v2/holidays?api_key=&country=IN&year=).
 * Key: vault credential kind "calendarific" { api_key }.
 * Flow per the DB contract: read the key in one tx → call the API with no tx open → write in another tx.
 * State-level holidays keep their states (the API's `states` list); "All" becomes ALL.
 * Holidays matching the purchase-festival list are imported enabled; everything else is imported
 * disabled (the brand can switch them on) so hundreds of observances don't swamp the baseline.
 */

const ISO_STATE: Record<string, string> = {
  AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CT: "Chhattisgarh", CG: "Chhattisgarh", GA: "Goa", GJ: "Gujarat",
  HR: "Haryana", HP: "Himachal Pradesh", JH: "Jharkhand", KA: "Karnataka", KL: "Kerala", MP: "Madhya Pradesh", MH: "Maharashtra",
  MN: "Manipur", ML: "Meghalaya", MZ: "Mizoram", NL: "Nagaland", OR: "Odisha", OD: "Odisha", PB: "Punjab", RJ: "Rajasthan", SK: "Sikkim",
  TN: "Tamil Nadu", TG: "Telangana", TS: "Telangana", TR: "Tripura", UP: "Uttar Pradesh", UT: "Uttarakhand", UK: "Uttarakhand",
  WB: "West Bengal", AN: "Andaman and Nicobar Islands", CH: "Chandigarh", DN: "Dadra and Nagar Haveli and Daman and Diu",
  DD: "Dadra and Nagar Haveli and Daman and Diu", DH: "Dadra and Nagar Haveli and Daman and Diu", DL: "Delhi", JK: "Jammu and Kashmir",
  LA: "Ladakh", LD: "Lakshadweep", PY: "Puducherry",
};

const PURCHASE = /\b(diwali|deepavali|dhanteras|dussehra|dasara|vijaya\s*dashami|navratri|durga|onam|thiruvonam|ganesh|vinayaka|pongal|sankranti|sankranthi|ugadi|gudi\s*padwa|akshaya|vishu|bihu|baisakhi|vaisakhi|puthandu|lohri|bhai\s*dooj|govardhan)\b/i;
const SKIP_TYPES = /^(season|observance)$/i;

type CalHoliday = {
  name?: string;
  description?: string;
  date?: { iso?: string };
  type?: string[];
  primary_type?: string;
  locations?: string;
  states?: "All" | string | { abbrev?: string; name?: string; iso?: string }[];
  urlid?: string;
};

export function mapHolidays(holidays: CalHoliday[]) {
  const byKey = new Map<string, { key: string; name: string; start: string; end: string; regions: string[]; kind: "festival"; purchase: boolean; enabled: boolean; note: string | null }>();
  let skipped = 0;
  for (const h of holidays) {
    const name = (h.name ?? "").trim();
    const iso = (h.date?.iso ?? "").slice(0, 10);
    if (!name || !isValidDate(iso)) { skipped++; continue; }
    const types = h.type ?? (h.primary_type ? [h.primary_type] : []);
    const purchase = PURCHASE.test(name);
    if (!purchase && types.length && types.every((t) => SKIP_TYPES.test(t.trim()))) { skipped++; continue; }
    let regions: string[];
    if (!h.states || h.states === "All" || (typeof h.states === "string" && /^all$/i.test(h.states))) regions = ["ALL"];
    else if (Array.isArray(h.states)) {
      regions = h.states.map((s) => {
        const code = (s.iso ?? "").replace(/^IN-/i, "").toUpperCase() || (s.abbrev ?? "").toUpperCase();
        return ISO_STATE[code] ?? normRegion(s.name ?? code);
      }).filter(Boolean);
      if (!regions.length) regions = ["ALL"];
    } else regions = String(h.states).split(",").map((s) => ISO_STATE[s.trim().toUpperCase()] ?? normRegion(s)).filter(Boolean);
    const key = `${slug(name)}-${iso}`.slice(0, 80);
    const prev = byKey.get(key);
    if (prev) {
      prev.regions = prev.regions.includes("ALL") || regions.includes("ALL") ? ["ALL"] : [...new Set([...prev.regions, ...regions])];
      continue;
    }
    byKey.set(key, { key, name, start: iso, end: iso, regions, kind: "festival", purchase, enabled: purchase, note: types.length ? `Calendarific: ${types.join(", ")}`.slice(0, 300) : "Calendarific" });
  }
  return { items: [...byKey.values()], skipped };
}

export async function importCalendarific(tenantId: string, year: number, fetchImpl: typeof fetch = fetch): Promise<ImportSummary & { fetched: number }> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "calendarific"));
  const apiKey = cred?.secret?.api_key;
  if (!apiKey) throw new ApiError(400, "missing_credential", "Calendarific isn't connected for this brand", "Add an API key in Settings → Credentials → Calendarific, then import again.");

  const url = `https://calendarific.com/api/v2/holidays?api_key=${encodeURIComponent(apiKey)}&country=IN&year=${year}`;
  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
  } catch (e) {
    throw new ApiError(502, "upstream_failed", `Couldn't reach Calendarific: ${(e as Error).message}`, "Check the network and try again.");
  }
  const text = await res.text();
  let body: { meta?: { code?: number; error_detail?: string; error_type?: string }; response?: { holidays?: CalHoliday[] } | unknown[] } = {};
  try { body = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
  const code = body.meta?.code ?? res.status;
  if (!res.ok || code !== 200) {
    const detail = body.meta?.error_detail ?? `HTTP ${res.status}`;
    throw new ApiError(502, "upstream_failed", `Calendarific rejected the request: ${detail}`,
      code === 401 || res.status === 401 ? "The API key looks invalid — update it in Settings → Credentials." : code === 429 || res.status === 429 ? "Calendarific's request quota is used up — try again later or upgrade the plan." : "Try again later.");
  }
  const holidays = (!Array.isArray(body.response) && body.response?.holidays) || [];
  const { items, skipped } = mapHolidays(holidays);
  const out = await tx([tenantId], async (q) => {
    const r = await upsertImported(q, tenantId, items, "calendarific");
    await recordImport(q, tenantId, { source: "calendarific", year, fetched: holidays.length, imported: r.imported, confirmed: r.confirmed, conflicts: r.conflicts?.length ?? 0 });
    return r;
  });
  return { ...out, skipped: out.skipped + skipped, fetched: holidays.length };
}
