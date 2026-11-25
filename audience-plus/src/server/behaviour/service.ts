import "server-only";
import { z } from "zod";
import type { Q } from "@/server/db";
import { audit } from "@/server/audit";
import { republishNotice } from "@/server/settings";
import { invalidateIngestCache } from "@/server/ingest/tenant";
import { parseExperienceSettings, STUDY_CHANNELS, type ExperienceSettings } from "@/lib/experience";
import type { Filters, StudyConfig } from "./science";
import type { Auth } from "@/server/auth";

/** Request parsing and settings persistence shared by the /api/experience/** routes. */

export function filtersFrom(qs: Record<string, string>): Filters {
  const days = Number(qs.days);
  const channel = (STUDY_CHANNELS as readonly string[]).includes(qs.channel) ? (qs.channel as Filters["channel"]) : "all";
  const device = ["mobile", "tablet", "desktop"].includes(qs.device) ? (qs.device as Filters["device"]) : "all";
  return { days: [7, 14, 30, 60, 90, 180].includes(days) ? days : 90, channel, device };
}

export async function getExperienceSettings(q: Q, tenantId: string) {
  const r = await q.one<{ experience: unknown; enabled: boolean; notice_version: number }>(
    `select t.settings->'experience' experience, 'experience' = any(c.enabled_categories) enabled, c.notice_version
       from tenants t join tenant_event_config c on c.tenant_id = t.id where t.id = $1`,
    [tenantId],
  );
  return { enabled: !!r?.enabled, noticeVersion: r?.notice_version ?? 0, settings: parseExperienceSettings(r?.experience) };
}

export const SettingsInput = z.object({
  enabled: z.boolean(),
  replaySample: z.number().min(0).max(0.3),
  anonTier: z.boolean(),
  /** typed by the admin when switching the anonymous tier on */
  anonTierAcknowledgement: z.string().trim().max(200).optional(),
  keySections: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/i, "Section ids use letters, digits, - and _")).max(50),
  pathRules: z.array(z.object({ pattern: z.string().regex(/^\/[^?#\s]{0,200}$/, "Patterns start with /"), template: z.string().regex(/^\/[^?#\s]{0,200}$/, "Templates start with /") })).max(50),
  minEffect: z.number().min(0.01).max(1),
  replayDays: z.number().int().min(1).max(30),
  // "/ap" on the brand's own site; empty string clears it back to the CNAME behaviour.
  sameOriginPath: z.string().trim().max(40).regex(/^(\/[a-z0-9][a-z0-9/_-]*)?$/i).optional(),
});

export async function saveExperienceSettings(q: Q, auth: Pick<Auth, "userId" | "email">, tenantId: string, input: z.infer<typeof SettingsInput>) {
  const prev = await getExperienceSettings(q, tenantId);
  if (input.anonTier && !prev.settings.anonTier && !input.anonTierAcknowledgement)
    throw Object.assign(new Error("ack"), { code: "anon_ack" });
  const next: ExperienceSettings = {
    replaySample: input.replaySample,
    anonTier: input.anonTier,
    anonTierAcknowledgedBy: input.anonTier ? (input.anonTierAcknowledgement ? `${input.anonTierAcknowledgement} (${auth.email}, ${new Date().toISOString().slice(0, 10)})` : prev.settings.anonTierAcknowledgedBy) : null,
    keySections: input.keySections,
    pathRules: input.pathRules,
    minEffect: input.minEffect,
    replayDays: input.replayDays,
    sameOriginPath: input.sameOriginPath ? input.sameOriginPath : null,
  };
  await q.q(`update tenants set settings = jsonb_set(settings, '{experience}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify(next)]);
  let notice = { version: prev.noticeVersion, changed: false };
  if (input.enabled !== prev.enabled) {
    await q.q(
      input.enabled
        ? `update tenant_event_config set enabled_categories = array_append(array_remove(enabled_categories, 'experience'), 'experience'), updated_at = now() where tenant_id = $1`
        : `update tenant_event_config set enabled_categories = array_remove(enabled_categories, 'experience'), updated_at = now() where tenant_id = $1`,
      [tenantId],
    );
    const r = await republishNotice(q, tenantId);
    notice = { version: r.version, changed: r.changed };
  }
  await audit(q, auth, tenantId, "experience.settings", "experience", {
    enabled: input.enabled, replaySample: next.replaySample, anonTier: next.anonTier, anonTierAcknowledgedBy: next.anonTierAcknowledgedBy,
    keySections: next.keySections.length, pathRules: next.pathRules.length, minEffect: next.minEffect, replayDays: next.replayDays, noticeVersion: notice.version,
  });
  invalidateIngestCache(tenantId);
  return { enabled: input.enabled, settings: next, noticeVersion: notice.version, noticeChanged: notice.changed };
}

export const StudyInput = z.object({
  name: z.string().trim().min(2, "Name the study").max(80),
  channels: z.array(z.enum(STUDY_CHANNELS)).min(1, "Pick at least one cohort").max(3),
  days: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(180)]),
  device: z.enum(["all", "mobile", "tablet", "desktop"]),
  pages: z.array(z.string().max(200)).max(50),
  includeSynthetic: z.boolean(),
});
export const toStudyConfig = (i: z.infer<typeof StudyInput>): StudyConfig => ({ channels: i.channels, days: i.days, device: i.device, pages: i.pages, includeSynthetic: i.includeSynthetic });
