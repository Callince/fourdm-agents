import "server-only";

/**
 * Coarse request context for session_start: device class and browser from the User-Agent, and
 * city/region from CDN geo headers only. The IP address is never read for geo and never stored.
 */

export type Device = "mobile" | "tablet" | "desktop";

export function parseUA(ua: string): { device: Device; browser: string; os: string } {
  const s = ua || "";
  const tablet = /iPad|Tablet|PlayBook|Silk|Kindle|(Android(?!.*Mobile))/i.test(s) || (/Macintosh/.test(s) && /Mobile\//.test(s));
  const mobile = !tablet && /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|Opera Mini|IEMobile/i.test(s);
  const browser =
    /SamsungBrowser\//.test(s) ? "Samsung Internet"
    : /Edg(A|iOS)?\//.test(s) ? "Edge"
    : /OPR\/|Opera/.test(s) ? "Opera"
    : /Firefox\/|FxiOS\//.test(s) ? "Firefox"
    : /UCBrowser\//.test(s) ? "UC Browser"
    : /Chrome\/|CriOS\//.test(s) ? "Chrome"
    : /Safari\//.test(s) && /Version\//.test(s) ? "Safari"
    : "Other";
  const os =
    /Windows NT/.test(s) ? "Windows"
    : /iPhone|iPad|iPod/.test(s) ? "iOS"
    : /Android/.test(s) ? "Android"
    : /Mac OS X|Macintosh/.test(s) ? "macOS"
    : /CrOS/.test(s) ? "ChromeOS"
    : /Linux/.test(s) ? "Linux"
    : "Other";
  return { device: tablet ? "tablet" : mobile ? "mobile" : "desktop", browser, os };
}

const BOT = /\bbot\b|bot\/|crawler|spider|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|whatsapp\/|telegrambot|pingdom|uptimerobot|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch|headless(?!chrome)/i;
export const isBot = (ua: string) => !ua || BOT.test(ua);

/** ISO 3166-2:IN subdivision codes → state names (CDNs send the code). */
const IN_REGIONS: Record<string, string> = {
  AN: "Andaman and Nicobar Islands", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CH: "Chandigarh",
  CT: "Chhattisgarh", CG: "Chhattisgarh", DH: "Dadra and Nagar Haveli and Daman and Diu", DN: "Dadra and Nagar Haveli and Daman and Diu",
  DL: "Delhi", GA: "Goa", GJ: "Gujarat", HR: "Haryana", HP: "Himachal Pradesh", JK: "Jammu and Kashmir", JH: "Jharkhand",
  KA: "Karnataka", KL: "Kerala", LA: "Ladakh", LD: "Lakshadweep", MP: "Madhya Pradesh", MH: "Maharashtra", MN: "Manipur",
  ML: "Meghalaya", MZ: "Mizoram", NL: "Nagaland", OR: "Odisha", OD: "Odisha", PY: "Puducherry", PB: "Punjab", RJ: "Rajasthan",
  SK: "Sikkim", TN: "Tamil Nadu", TG: "Telangana", TS: "Telangana", TR: "Tripura", UP: "Uttar Pradesh", UT: "Uttarakhand",
  UK: "Uttarakhand", WB: "West Bengal",
};

function clean(v: string | null) {
  if (!v) return null;
  let s = v;
  try {
    s = decodeURIComponent(v);
  } catch {
    /* keep raw */
  }
  s = s.trim();
  return s && s.length <= 80 && s !== "XX" ? s : null;
}

export type Geo = { geo_city: string | null; geo_region: string | null; geo_country: string | null };

export function geoFromHeaders(h: Headers): Geo {
  const country = clean(h.get("cf-ipcountry") || h.get("x-vercel-ip-country") || h.get("cloudfront-viewer-country"));
  const city = clean(h.get("cf-ipcity") || h.get("x-vercel-ip-city") || h.get("cloudfront-viewer-city"));
  let region = clean(
    h.get("cf-region") || h.get("x-vercel-ip-country-region") || h.get("cloudfront-viewer-country-region-name") || h.get("cloudfront-viewer-country-region"),
  );
  if (region && /^[A-Z]{2,3}$/.test(region) && (country === "IN" || !country)) region = IN_REGIONS[region] ?? region;
  return { geo_city: city, geo_region: region, geo_country: country };
}
