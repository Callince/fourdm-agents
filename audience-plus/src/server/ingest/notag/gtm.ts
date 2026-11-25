import "server-only";
import { installSnippet, sdkUrl, type SnippetTenant } from "@/sdk/snippet";

/**
 * Google Tag Manager path — the one that removes the developer.
 *
 * The tag body is the ordinary Audience+ install snippet; GTM is only a delivery mechanism, so
 * nothing downstream behaves differently. What this file adds is the exact click-path, honest
 * guidance about Consent Mode, and a container export file the brand can import instead of typing.
 *
 * On the container file: the shape below was checked against real containers exported by GTM
 * (exportFormatVersion 2), not against the REST API reference, because the two disagree — the API
 * documents `template`/`boolean`/`pageview` in lowerCamel while exported files use UPPER_SNAKE.
 * Two consequences worth knowing:
 *  - the built-in "All Pages" trigger is NOT emitted as a trigger object by GTM; a tag that fires on
 *    it simply references the reserved id 2147479553. We do the same. Inventing a trigger object
 *    with that id is what breaks hand-written containers.
 *  - `consentSettings: { consentStatus: "NOT_SET" }` is the only consent shape we have seen in a real
 *    export. The "NEEDED" + consentType shape is documented but unverified, so we do not write it —
 *    the UI asks the brand to tick that box in GTM instead of shipping a file that may not import.
 */

/** GTM's reserved id for the built-in All Pages (Page View) trigger. Never define it; only reference it. */
export const ALL_PAGES_TRIGGER_ID = "2147479553";

/** What we were able to verify about the export format. Surfaced in the UI — do not flip it lightly. */
export const CONTAINER_EXPORT = {
  verified: true,
  formatVersion: 2,
  basis: "Checked against three containers exported by GTM itself (2016, 2019 and January 2025), not against the API reference — the two use different enum casing.",
  caveats: [
    "The built-in All Pages trigger is referenced, not defined — that is exactly what GTM's own exports do.",
    "Consent Mode's additional consent check is left at “not set” in the file and added by hand in GTM, because we could not verify that part of the format against a real export.",
    "Account and container ids are placeholders; GTM remaps them onto the container you import into.",
  ],
} as const;

export type GtmTag = { name: string; html: string };

export function gtmTag(t: SnippetTenant, brand: string): GtmTag {
  return { name: `Audience+ — ${brand}`.slice(0, 100), html: installSnippet(t) };
}

/** The click-path, written so it can be followed without knowing GTM. */
export const GTM_STEPS = [
  { n: 1, do: "Open tagmanager.google.com and pick the container that already runs on your website." },
  { n: 2, do: "Tags → New → Tag Configuration → Custom HTML." },
  { n: 3, do: "Paste the snippet below into the HTML box. Leave “Support document.write” unticked." },
  { n: 4, do: "Advanced Settings → Tag firing options → Once per page." },
  { n: 5, do: "Triggering → choose All Pages (the built-in Page View trigger)." },
  { n: 6, do: "Name the tag, Save, then Submit → Publish. The tag is live for everyone on the next page load." },
  { n: 7, do: "Come back to this page: Live events on the left fills up within seconds of someone accepting the banner." },
] as const;

/**
 * Consent Mode. Audience+ does not rely on GTM for consent — the collector refuses events that have
 * no consent record of its own — so the tag is safe on All Pages. The check below is an extra gate
 * for brands whose CMP already owns the decision.
 */
export const CONSENT_GUIDANCE = {
  summary:
    "Audience+ carries its own itemised notice and stores its own consent record. The collector drops any event from a visitor who has not agreed, so the tag is safe to fire on All Pages even before your CMP has answered.",
  withoutCmp: {
    title: "You do not use a consent platform in GTM",
    body: "Leave the tag's consent settings at “No additional consent required”. Audience+ shows the banner, records the choice per purpose, and is the system of record for erasure and ad activation.",
    consentStatus: "notSet" as const,
    types: [] as string[],
  },
  withCmp: {
    title: "You already run a CMP with GTM Consent Mode",
    body: "On the tag: Advanced Settings → Consent Settings → “Require additional consent for tag to fire”, and add analytics_storage. Add the advertising types only if you want the whole tag withheld until advertising consent — Audience+ asks for marketing consent separately, so gating everything on ad consent would also switch analytics off.",
    consentStatus: "needed" as const,
    types: ["analytics_storage"],
    optionalTypes: ["ad_storage", "ad_user_data", "ad_personalization"],
  },
  /** The limitation to be straight about. */
  caveat:
    "There is no way to hand a CMP's decision to Audience+: the SDK has no setConsent API, and the consent record Audience+ stores is the one erasure, retention and ad uploads read. With a CMP in front, the visitor answers twice — once in the CMP, once in the itemised Audience+ notice. If that is not acceptable, let Audience+ own the notice and leave the tag's consent check off.",
  consentTypes: ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization", "functionality_storage", "personalization_storage", "security_storage"],
} as const;

const stamp = (d = new Date()) => d.toISOString().replace("T", " ").slice(0, 19);

/**
 * A container export file: one Custom HTML tag, firing on the built-in All Pages trigger.
 * Import with GTM → Admin → Import Container → choose this file → Existing workspace → **Merge**
 * → Rename conflicting tags → Confirm → then Submit and Publish.
 */
export function containerExport(tag: GtmTag, brand: string, now = new Date()) {
  return {
    exportFormatVersion: CONTAINER_EXPORT.formatVersion,
    exportTime: stamp(now),
    containerVersion: {
      accountId: "0",
      containerId: "0",
      containerVersionId: "0",
      container: {
        accountId: "0",
        containerId: "0",
        name: `Audience+ for ${brand}`.slice(0, 100),
        publicId: "GTM-XXXXXXX",
        usageContext: ["WEB"],
      },
      tag: [
        {
          accountId: "0",
          containerId: "0",
          tagId: "1",
          name: tag.name,
          type: "html",
          parameter: [
            { type: "TEMPLATE", key: "html", value: tag.html },
            { type: "BOOLEAN", key: "supportDocumentWrite", value: "false" },
          ],
          // The reserved built-in All Pages trigger. GTM's own exports reference it without
          // defining it; defining one with this id is a known way to break an import.
          firingTriggerId: [ALL_PAGES_TRIGGER_ID],
          tagFiringOption: "ONCE_PER_EVENT",
          monitoringMetadata: { type: "MAP" },
          consentSettings: { consentStatus: "NOT_SET" },
        },
      ],
    },
  };
}

/**
 * Serialize for download. `</` inside the HTML value is escaped as `<\/` — a legal JSON escape and
 * the convention GTM's own exports use, so the file can be embedded in a page without terminating
 * the surrounding script element.
 */
export function containerExportJson(tag: GtmTag, brand: string, now = new Date()) {
  return JSON.stringify(containerExport(tag, brand, now), null, 2).replace(/<\//g, "<\\/");
}

export function containerFilename(slug: string) {
  return `audience-plus-gtm-${(slug || "brand").replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "brand"}.json`;
}

export function gtmPayload(t: SnippetTenant, brand: string, slug: string) {
  const tag = gtmTag(t, brand);
  return {
    tag,
    sdkUrl: sdkUrl(t),
    steps: GTM_STEPS,
    consent: CONSENT_GUIDANCE,
    container: {
      available: CONTAINER_EXPORT.verified,
      filename: containerFilename(slug),
      href: "/api/ingest/import/setup/container",
      importPath: "GTM → Admin → Import Container → choose the file → Existing workspace → Merge → Rename conflicting tags → Confirm → Submit → Publish",
      basis: CONTAINER_EXPORT.basis,
      caveats: CONTAINER_EXPORT.caveats,
    },
    /** GTM runs inside the page, so everything the SDK measures still works. */
    losesNothing: true,
  };
}
