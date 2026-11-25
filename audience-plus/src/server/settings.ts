import "server-only";
import dns from "node:dns/promises";
import { tx, type Q } from "./db";
import { COLLECTION_MODES, parseMode, type CollectionMode } from "./ingest/notag/mode";
import { generateNotice, hashString, type CustomRule } from "@/lib/taxonomy";

export const CNAME_TARGET_DEFAULT = "cname.audienceplus.app";
export const CNAME_TARGET = process.env.AUDIENCE_CNAME_TARGET || CNAME_TARGET_DEFAULT;
/** True while this deployment is still pointing at the built-in placeholder collector host. */
export const CNAME_TARGET_IS_PLACEHOLDER = !process.env.AUDIENCE_CNAME_TARGET;

/** Regenerate the itemized notice from the enabled selection; publish a new version only if the text changed. */
export async function republishNotice(q: Q, tenantId: string) {
  const t = await q.one<{ name: string }>(`select name from tenants where id = $1`, [tenantId]);
  const cfg = await q.one<{ enabled_categories: string[]; custom_rules: CustomRule[]; notice_overrides: Record<string, string>; notice_hash: string | null; notice_version: number; banner: { contact?: string } }>(
    `select enabled_categories, custom_rules, notice_overrides, notice_hash, notice_version, banner from tenant_event_config where tenant_id = $1`, [tenantId]);
  if (!t || !cfg) throw new Error("Tenant configuration missing");
  const notice = generateNotice(t.name, cfg.enabled_categories, cfg.custom_rules, { ...cfg.notice_overrides, contact: cfg.banner?.contact });
  const h = hashString(notice.text);
  if (h === cfg.notice_hash) return { version: cfg.notice_version, changed: false, notice };
  const version = cfg.notice_version + 1;
  await q.q(`insert into consent_notices (tenant_id, version, categories, notice, notice_hash) values ($1,$2,$3,$4,$5)`, [tenantId, version, cfg.enabled_categories, JSON.stringify(notice), h]);
  await q.q(`update tenant_event_config set notice_version = $2, notice_hash = $3, updated_at = now() where tenant_id = $1`, [tenantId, version, h]);
  return { version, changed: true, notice };
}

export type DnsFailure =
  /** the collector host this deployment points at cannot receive traffic — our problem, not the customer's */
  | "target_missing" | "target_no_address" | "target_lookup_failed"
  /** the customer's record isn't there yet, or points somewhere else */
  | "record_missing" | "record_mismatch" | "record_no_cname" | "lookup_failed";
export type DnsResult = {
  status: "verified" | "failed";
  detail: string;
  code: "verified" | DnsFailure;
  /** whose next action it is: "you" = this deployment's operator, "customer" = whoever holds the DNS */
  owner: "you" | "customer";
  target: string;
  /** true while AUDIENCE_CNAME_TARGET is unset and the built-in placeholder is in use */
  placeholder: boolean;
};

/** The three lookups verification needs — injectable so the logic can be tested without real DNS. */
export type DnsResolver = {
  resolveCname: (host: string) => Promise<string[]>;
  resolve4: (host: string) => Promise<string[]>;
  resolve6?: (host: string) => Promise<string[]>;
};

const nodeResolver: DnsResolver = { resolveCname: dns.resolveCname, resolve4: dns.resolve4, resolve6: dns.resolve6 };
const norm = (h: string) => h.toLowerCase().replace(/\.$/, "");
const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/**
 * Does the collector host itself resolve? A CNAME is only "verified" if the name it points at can
 * actually answer — otherwise we would tell a customer that tracking is live against nothing
 * (and clear their test-mode flag while we did it).
 */
async function resolveTarget(target: string, r: DnsResolver): Promise<{ ok: true; ips: string[] } | { ok: false; code: DnsFailure; detail: string }> {
  try {
    const ips = await r.resolve4(target);
    if (ips.length) return { ok: true, ips };
  } catch (e) {
    const code = errCode(e);
    if (code === "ENOTFOUND" || code === "NXDOMAIN" || code === "ESERVFAIL") {
      return { ok: false, code: "target_missing", detail: "" };
    }
    if (code !== "ENODATA") return { ok: false, code: "target_lookup_failed", detail: String(code) };
  }
  // Name exists but has no A record: an IPv6-only or CNAME-chained collector is still fine.
  try {
    if (r.resolve6 && (await r.resolve6(target)).length) return { ok: true, ips: [] };
  } catch { /* fall through */ }
  try {
    if ((await r.resolveCname(target)).length) return { ok: true, ips: [] };
  } catch { /* fall through */ }
  return { ok: false, code: "target_no_address", detail: "" };
}

function targetProblem(code: DnsFailure, target: string, placeholder: boolean, extra: string): DnsResult {
  const fix = `Set AUDIENCE_CNAME_TARGET to the host your deployed collector answers on, restart Audience+, then verify again — or choose “Continue in test mode” and come back to this.`;
  const detail =
    code === "target_missing"
      ? placeholder
        ? `Audience+ is still pointing at its placeholder collector host ${target}, which doesn't exist in DNS — a record aimed at it can never receive a single event, so this can't be called verified. ${fix}`
        : `The collector host this deployment points at (${target}) doesn't exist in DNS, so a record aimed at it can never receive an event. ${fix}`
      : code === "target_no_address"
        ? `The collector host ${target} exists in DNS but has no address record, so it can't accept events. ${fix}`
        : `Couldn't look up the collector host ${target} (${extra}). Nothing about your DNS record was changed — check this server's own DNS resolution and verify again.`;
  return { status: "failed", detail, code, owner: "you", target, placeholder };
}

/**
 * Live DNS check of the tenant's tracking subdomain.
 *
 * Order matters: the collector host is checked first, because "your CNAME isn't set yet" and "the
 * host we told you to point at does not exist" are different problems with different owners, and
 * only the customer's one is worth nagging them about.
 */
export async function verifyCname(host: string, opts: { target?: string; dns?: DnsResolver } = {}): Promise<DnsResult> {
  const target = norm(opts.target ?? CNAME_TARGET);
  const placeholder = opts.target ? opts.target === CNAME_TARGET_DEFAULT : CNAME_TARGET_IS_PLACEHOLDER;
  const r = opts.dns ?? nodeResolver;
  const base = { target, placeholder } as const;

  const t = await resolveTarget(target, r);
  if (!t.ok) return targetProblem(t.code, target, placeholder, t.detail);

  try {
    const cn = (await r.resolveCname(host)).map(norm);
    if (cn.includes(target)) return { status: "verified", detail: `${host} → ${target} (CNAME), and ${target} resolves. The identity cookie is first-party from now on.`, code: "verified", owner: "customer", ...base };
    return { status: "failed", detail: `${host} is a CNAME to ${cn.join(", ")}, not ${target}. Change the record's target to ${target} and verify again.`, code: "record_mismatch", owner: "customer", ...base };
  } catch (e) {
    const code = errCode(e);
    if (code === "ENODATA") {
      // No CNAME: accept a flattened/ALIAS record that resolves to the same addresses as the target.
      try {
        const a = await r.resolve4(host);
        if (t.ips.length && a.some((ip) => t.ips.includes(ip)))
          return { status: "verified", detail: `${host} resolves to the same addresses as ${target} (flattened/ALIAS record). The identity cookie is first-party from now on.`, code: "verified", owner: "customer", ...base };
        return { status: "failed", detail: `${host} has A records (${a.join(", ")}) but none of them match ${target}. Replace it with CNAME ${host} → ${target} (or an ALIAS to the same host) and verify again.`, code: "record_mismatch", owner: "customer", ...base };
      } catch {
        return { status: "failed", detail: `${host} exists but has no CNAME record. Add CNAME ${host} → ${target} at the DNS provider, then verify again.`, code: "record_no_cname", owner: "customer", ...base };
      }
    }
    if (code === "ENOTFOUND" || code === "NXDOMAIN")
      return { status: "failed", detail: `${host} doesn't exist in DNS yet. Add CNAME ${host} → ${target}; changes can take a few minutes to propagate, then verify again.`, code: "record_missing", owner: "customer", ...base };
    if (code === "ETIMEOUT" || code === "ECONNREFUSED")
      return { status: "failed", detail: `The DNS lookup for ${host} timed out. Check this server's connection and verify again.`, code: "lookup_failed", owner: "you", ...base };
    return { status: "failed", detail: `The DNS lookup for ${host} failed (${code}). Verify again in a minute; if it keeps failing, check this server's DNS resolution.`, code: "lookup_failed", owner: "you", ...base };
  }
}

// ───────────────────────── setup state ─────────────────────────

export type SetupStepKey = "collection" | "brand" | "domain" | "install" | "consent" | "events" | "outcomes" | "credentials" | "team";

export type SetupStep = {
  key: SetupStepKey;
  label: string;
  body: string;
  /** what finishing this step switches on, in the customer's words */
  unlocks: string;
  /** false ⇒ this brand never needs this step, so it is removed from the wizard rather than greyed out */
  applies: boolean;
  /** 1 = "Start here": in-app, no credentials, no other person's permission. 2 = optional outside world. */
  phase: 1 | 2;
  optional: boolean;
  done: boolean;
  /** domain step only: the brand explicitly chose to continue without a verified CNAME */
  testMode?: boolean;
};

export type SetupState = {
  mode: CollectionMode;
  /** false until someone has actually answered "can you put a tag on the site?" */
  modeAnswered: boolean;
  steps: SetupStep[];
  /** scored over the phase-1 steps this brand actually needs — never over the maximal install */
  progress: { done: number; total: number; pct: number | null };
  /** the one step worth doing next, and what it unlocks; null once nothing required is left */
  next: { key: SetupStepKey; label: string; unlocks: string } | null;
  optionalRemaining: number;
  visitors: number;
  step: number;
};

const STEP_COPY: Record<SetupStepKey, (m: CollectionMode) => { label: string; body: string; unlocks: string }> = {
  collection: () => ({
    label: "How we collect",
    body: "One question decides the rest of setup: can anything run on the brand's website? Nothing here needs DNS, a key or anyone else's permission.",
    unlocks: "The rest of setup — answer “I can't touch the site” and the tracking-domain step disappears instead of blocking you.",
  }),
  brand: (m) => ({
    label: "Brand details",
    body: m === "none"
      ? "Name and industry. The website domain is optional in no-tag mode — it is only used to build a tracking subdomain."
      : "Name and website. The website is what the first-party tracking subdomain is built from, so add it here if you skipped it.",
    unlocks: "The brand's name on its consent notice, reports and exports.",
  }),
  domain: (m) => ({
    label: "Tracking domain",
    body: m === "gtm"
      ? "Optional. GTM delivers the tag either way — this CNAME only decides whether the identity cookie is first-party (and so survives Safari's ITP)."
      : "One CNAME at the brand's DNS provider makes the identity cookie first-party, which is what survives Safari's ITP. If the DNS belongs to the client, continue in test mode and send them the record later.",
    unlocks: "First-party identity that survives Safari's cap on script-set cookies.",
  }),
  install: (m) => ({
    label: m === "none" ? "Bring your own data" : m === "gtm" ? "Add the GTM tag" : "Put the tag live",
    body: m === "none"
      ? "No tag and no DNS: import the customers and leads you already hold, or post events from your own backend. Aggregate GA4 and Search Console history can come in later from Connections."
      : m === "gtm"
        ? "Paste the same script into a Custom HTML tag firing on All Pages — or import the ready-made container file. No developer, no deploy."
        : "Paste one script into the <head> of every page. It shows your consent banner and only tracks the categories you enabled.",
    unlocks: m === "none"
      ? "Segments, lead scoring and audience activation over data you already own."
      : "On-site behaviour: sessions, engagement, funnel stages and the behavioural half of lead scoring.",
  }),
  consent: (m) => ({
    label: "Consent banner",
    body: m === "none"
      ? "No banner runs without a tag, so this is the notice you publish and the lawful basis every imported row carries. Read it before it goes live."
      : "Banner style and wording; the itemized list of what you collect is generated for you. Read it before it goes live.",
    unlocks: "A published, itemized DPDP notice and a consent record behind every person in the product.",
  }),
  events: () => ({
    label: "Event selection",
    body: "Opt in by category; the notice rewrites itself to match, so what you promise and what you collect can't drift apart.",
    unlocks: "Only the categories you chose are ever stored — and the notice proves it.",
  }),
  outcomes: () => ({
    label: "Dealers & outcome capture",
    body: "Add your dealers or sales outlets first (Leads → Dealers) — routing, SLA and the leaderboard all hang off them. Then pick how closed deals come back: a two-tap close-out link, a DMS webhook, or a CSV.",
    unlocks: "Lead→sale rate, dealer close rates, SLA, and a lead model that retrains on real outcomes.",
  }),
  credentials: () => ({
    label: "Data & AI keys",
    body: "Optional. Add keys when you want AI narration instead of rule-based summaries, ad spend, or market data — nothing above needs one.",
    unlocks: "AI-written narratives, ad cost per real lead, and search-demand data.",
  }),
  team: () => ({
    label: "Team",
    body: "Optional. Invite colleagues with the right role — you can work alone until then.",
    unlocks: "Colleagues on this brand, with dealer-ops and analyst roles kept apart.",
  }),
};

/** Which steps a brand in this collection mode actually has, in order. */
function stepPlan(mode: CollectionMode): { key: SetupStepKey; applies: boolean; phase: 1 | 2; optional: boolean }[] {
  const tagged = mode !== "none";
  return [
    { key: "collection", applies: true, phase: 1, optional: false },
    { key: "brand", applies: true, phase: 1, optional: false },
    // "I can't touch the site" removes the DNS record from setup outright; GTM keeps it as a
    // nice-to-have rather than a gate, because the tag arrives either way.
    { key: "domain", applies: tagged, phase: mode === "sdk" ? 1 : 2, optional: mode !== "sdk" },
    { key: "install", applies: true, phase: 1, optional: false },
    { key: "consent", applies: true, phase: 1, optional: false },
    { key: "events", applies: true, phase: 1, optional: false },
    { key: "outcomes", applies: true, phase: 1, optional: false },
    { key: "credentials", applies: true, phase: 2, optional: true },
    { key: "team", applies: true, phase: 2, optional: true },
  ];
}

export async function setupState(tenantId: string): Promise<SetupState> {
  return tx([tenantId], async (q) => {
    const t = await q.one<{ cname_status: string; setup_step: number; settings: Record<string, unknown>; is_demo: boolean }>(`select cname_status, setup_step, settings, is_demo from tenants where id = $1`, [tenantId]);
    const cfg = await q.one<{ enabled_categories: string[]; notice_version: number }>(`select enabled_categories, notice_version from tenant_event_config where tenant_id = $1`, [tenantId]);
    const creds = await q.q<{ kind: string; status: string }>(`select kind, status from credentials where tenant_id = $1`, [tenantId]);
    const events = await q.one<{ n: number }>(`select count(*)::int n from visitors where tenant_id = $1`, [tenantId]);
    // Outcome capture is live once dealers have close-out links, a DMS/CSV feed has delivered, or outcomes are arriving.
    const outcomesLive = await q.one<{ ok: boolean }>(
      `select (exists (select 1 from dealer_portal_tokens where tenant_id = $1 and revoked_at is null)
            or exists (select 1 from outcome_ingest where tenant_id = $1)
            or exists (select 1 from deal_outcomes where tenant_id = $1 and recorded_at > now() - interval '30 days')) ok`, [tenantId]).catch(() => null);
    // Imported rows are the no-tag brand's equivalent of "the tag is live".
    const imported = await q.one<{ n: number }>(
      `select coalesce(sum((counts->>'imported')::int), 0)::int n from import_batches where tenant_id = $1`, [tenantId]).catch(() => null);

    const s = (t?.settings ?? {}) as { collection_mode?: unknown; test_mode?: unknown; consent_reviewed?: boolean; events_reviewed?: boolean; team_reviewed?: boolean; install_reviewed?: boolean };
    const demo = Boolean(t?.is_demo);
    const modeAnswered = typeof s.collection_mode === "string" && (COLLECTION_MODES as readonly string[]).includes(s.collection_mode);
    const mode = parseMode(s.collection_mode);
    // "I can't touch the site" is its own answer to the domain step, not a side-effect of test mode.
    const noTag = mode === "none";
    const testMode = Boolean(s.test_mode) || noTag;
    const visitors = events?.n ?? 0;

    const done: Record<SetupStepKey, boolean> = {
      collection: modeAnswered || demo,
      brand: true,
      domain: t?.cname_status === "verified",
      install: visitors > 0 || (imported?.n ?? 0) > 0 || Boolean(s.install_reviewed) || demo,
      consent: (cfg?.notice_version ?? 0) > 0 && Boolean(s.consent_reviewed || demo),
      events: (cfg?.enabled_categories.length ?? 0) > 0 && Boolean(s.events_reviewed || demo),
      outcomes: Boolean(outcomesLive?.ok || demo),
      credentials: creds.some((c) => c.status === "ok"),
      team: Boolean(s.team_reviewed || demo),
    };

    const steps: SetupStep[] = stepPlan(mode).map((p) => ({
      ...p,
      ...STEP_COPY[p.key](mode),
      done: done[p.key],
      ...(p.key === "domain" ? { testMode } : {}),
    }));

    // Progress is scored over what THIS brand needs: phase-1 steps that apply and aren't optional.
    // An explicit "continue in test mode" counts as settled, because it is an answer, not a skip.
    const required = steps.filter((x) => x.applies && x.phase === 1 && !x.optional);
    const settled = (x: SetupStep) => x.done || (x.key === "domain" && Boolean(x.testMode));
    const nDone = required.filter(settled).length;
    const nextStep = required.find((x) => !settled(x)) ?? null;
    return {
      mode,
      modeAnswered,
      steps,
      progress: { done: nDone, total: required.length, pct: required.length ? Math.round((100 * nDone) / required.length) : null },
      next: nextStep ? { key: nextStep.key, label: nextStep.label, unlocks: nextStep.unlocks } : null,
      optionalRemaining: steps.filter((x) => x.applies && (x.optional || x.phase === 2) && !x.done).length,
      visitors,
      step: t?.setup_step ?? 1,
    };
  });
}
