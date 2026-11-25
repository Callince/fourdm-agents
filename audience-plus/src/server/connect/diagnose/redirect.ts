/**
 * Redirect-URI comparison — the single most common OAuth failure.
 *
 * Google and Meta both compare the redirect URI as a string, with two forgiving exceptions:
 * the scheme and host are case-insensitive, and an explicitly written default port (:443 on
 * https, :80 on http) is the same host. Everything else — a trailing slash, http vs https, a
 * different port, a different path (case included), www, a query string or a fragment — is a
 * different registration and produces redirect_uri_mismatch / "URL blocked".
 */

import type { DiagnosePlatform, DiffOp, RedirectDiff, RedirectIssue } from "./types";

export const ACCEPTED_VARIANTS = [
  "Upper/lower case in the scheme (HTTPS:// = https://)",
  "Upper/lower case in the host (Brand.Example.COM = brand.example.com)",
  "The default port written out (https://host:443/… = https://host/…, http://host:80/… = http://host/…)",
  "Spaces or a newline accidentally copied around the value",
];

export const GENUINE_DIFFERENCES = [
  "A trailing slash (…/callback/ is NOT …/callback)",
  "http vs https",
  "A different port (:3000 vs :4960) — including a missing port on localhost",
  "Any difference in the path, upper/lower case included (…/Callback is not …/callback)",
  "A different host, including www. and localhost vs 127.0.0.1",
  "Anything extra: a query string (?x=1) or a #fragment",
];

const WHERE: Record<DiagnosePlatform, string> = {
  google: "Google Cloud Console → APIs & Services → Credentials → your Web application OAuth client → Authorised redirect URIs",
  meta: "developers.facebook.com → your app → Facebook Login → Settings → Valid OAuth Redirect URIs",
};

/** Character-level diff (LCS). Both strings are short, so the quadratic table is fine. */
export function charDiff(a: string, b: string): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: DiffOp[] = [];
  const push = (op: DiffOp["op"], ch: string) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += ch;
    else ops.push({ op, text: ch });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push("del", a[i++]);
    } else {
      push("add", b[j++]);
    }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("add", b[j++]);
  return ops;
}

type Parts = { scheme: string; host: string; port: string; path: string; query: string; hash: string } | null;

function parts(raw: string): Parts {
  try {
    const u = new URL(raw);
    return {
      scheme: u.protocol.replace(":", "").toLowerCase(),
      host: u.hostname.toLowerCase(),
      port: u.port,
      path: u.pathname,
      query: u.search,
      hash: u.hash,
    };
  } catch {
    return null;
  }
}

/** WHATWG URL normalises case and drops default ports, so read those from the raw string. */
function raw(value: string) {
  const m = /^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^/?#]*)/.exec(value.trim());
  const authority = (m?.[2] ?? "").split("@").pop() ?? "";
  const port = /:(\d+)$/.exec(authority)?.[1] ?? "";
  return { scheme: m?.[1] ?? "", host: authority.replace(/:(\d+)$/, ""), port };
}

const impliedPort = (scheme: string) => (scheme === "https" ? "443" : scheme === "http" ? "80" : "");

/**
 * Compare what Audience+ will send with what the user registered, and say exactly what to change.
 * `expected` is always the value to paste — we never suggest changing the app's own URI.
 */
export function diffRedirectUri(platform: DiagnosePlatform, expected: string, registeredRaw: string): RedirectDiff {
  const registered = registeredRaw ?? "";
  const trimmed = registered.trim();
  const issues: RedirectIssue[] = [];
  const base: Omit<RedirectDiff, "match" | "issues" | "diff" | "note"> = {
    platform,
    expected,
    registered,
    corrected: expected,
    where: WHERE[platform],
    acceptedVariants: ACCEPTED_VARIANTS,
    genuineDifferences: GENUINE_DIFFERENCES,
  };

  if (!trimmed) {
    return {
      ...base,
      match: "different",
      issues: [{ code: "empty", label: "Nothing registered", detail: "No value to compare — paste what the console shows under the redirect URI list.", equivalent: false }],
      diff: charDiff(expected, ""),
      note: `Nothing to compare yet. Add ${expected} in ${WHERE[platform]}.`,
    };
  }

  if (trimmed !== registered) {
    issues.push({
      code: "whitespace",
      label: "Extra spaces around the value",
      detail: "There's a space or newline around what you pasted. The consoles trim it, so this alone is harmless — but check you didn't paste it into the console with the space.",
      equivalent: true,
    });
  }

  if (trimmed === expected) {
    return { ...base, match: "exact", issues, diff: charDiff(expected, trimmed), note: "These are identical — the redirect URI is not your problem." };
  }

  const e = parts(expected);
  const r = parts(trimmed);
  if (!r || !e) {
    return {
      ...base,
      match: "different",
      issues: [
        ...issues,
        {
          code: "unparseable",
          label: "Not a full URL",
          detail: "The registered value isn't a complete URL. It has to start with https:// (or http:// for localhost) and include the whole path.",
          equivalent: false,
        },
      ],
      diff: charDiff(expected, trimmed),
      note: `Replace it with ${expected}.`,
    };
  }

  if (e.scheme !== r.scheme) {
    issues.push({
      code: "scheme",
      label: `${r.scheme} should be ${e.scheme}`,
      detail: `Registered as ${r.scheme}:// but Audience+ sends ${e.scheme}://. The platforms treat these as two different URIs.`,
      equivalent: false,
    });
  }
  if (e.host !== r.host) {
    issues.push({
      code: "host",
      label: `Different host: ${r.host}`,
      detail: `Registered for ${r.host}, but Audience+ sends ${e.host}. www and the bare domain are different, and so are localhost and 127.0.0.1.`,
      equivalent: false,
    });
  }
  const rawE = raw(expected);
  const rawR = raw(trimmed);
  if (e.host === r.host && rawR.host !== rawR.host.toLowerCase()) {
    issues.push({
      code: "host_case",
      label: "Host is in capitals",
      detail: "Host names are case-insensitive, so this is accepted as the same registration. Paste it in lower case anyway to keep the values readable.",
      equivalent: true,
    });
  }
  const eEffPort = rawE.port || impliedPort(e.scheme);
  const rEffPort = rawR.port || impliedPort(r.scheme);
  if (eEffPort !== rEffPort) {
    issues.push({
      code: "port",
      label: rawR.port ? `Wrong port: ${rawR.port}` : "Port missing",
      detail: rawR.port
        ? `Registered on port ${rawR.port}, but Audience+ runs on ${eEffPort || "the default port"}.`
        : `No port registered, but Audience+ sends port ${eEffPort}. Add it.`,
      equivalent: false,
    });
  } else if (rawE.port !== rawR.port) {
    issues.push({
      code: "default_port",
      label: "Default port written out",
      detail: `:${rawR.port || rawE.port} is the default for ${r.scheme}, so this is the same registration. Paste the shorter form anyway, to avoid confusion.`,
      equivalent: true,
    });
  }
  if (e.path !== r.path) {
    const slashOnly = r.path.replace(/\/+$/, "") === e.path.replace(/\/+$/, "");
    issues.push(
      slashOnly
        ? {
            code: "trailing_slash",
            label: r.path.endsWith("/") ? "Extra trailing slash" : "Missing trailing slash",
            detail: `The path differs only by a slash (${r.path} vs ${e.path}). Both Google and Meta treat that as a different URI — this is the number one cause of redirect_uri_mismatch.`,
            equivalent: false,
          }
        : {
            code: "path",
            label: `Wrong path: ${r.path}`,
            detail: `The callback path must be exactly ${e.path} (upper/lower case included). ${r.path} points somewhere else.`,
            equivalent: false,
          },
    );
  }
  if (r.query) {
    issues.push({ code: "query", label: "Query string not allowed", detail: `Remove ${r.query} — the redirect URI must have no query string.`, equivalent: false });
  }
  if (r.hash) {
    issues.push({ code: "fragment", label: "Fragment not allowed", detail: `Remove ${r.hash} — the redirect URI must have no #fragment.`, equivalent: false });
  }

  const real = issues.filter((i) => !i.equivalent);
  const match: RedirectDiff["match"] = real.length ? "different" : "equivalent";
  return {
    ...base,
    match,
    issues,
    diff: charDiff(expected, trimmed),
    note: real.length
      ? `${real.length} real difference${real.length > 1 ? "s" : ""}. Copy ${expected} and replace the registered value in ${WHERE[platform]}.`
      : "The platforms treat these two as the same registration, so this isn't what's breaking the sign-in.",
  };
}
