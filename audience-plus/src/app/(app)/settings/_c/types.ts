import type { CustomRule, Notice } from "@/lib/taxonomy";
import type { SetupState } from "@/server/settings";

export type SettingsData = {
  tenant: { name: string; slug: string; domain: string | null; cname_host: string | null; cname_status: "pending" | "verified" | "failed"; cname_detail: string | null; cname_checked_at: string | null; public_key: string; webhook_secret: string; settings: { industry?: string; timezone?: string; currency?: string; test_mode?: boolean }; is_demo: boolean };
  cnameTarget: string;
  events: { enabled_categories: string[]; custom_rules: CustomRule[]; banner: { position?: string; accent?: string; contact?: string }; notice_overrides: { intro?: string; rights?: string }; notice_version: number; updated_at: string };
  notice: Notice;
  versions: { version: number; categories: string[]; created_at: string }[];
  setup: SetupState;
  role: string;
};

export type { SetupState };
export type SetupStep = SetupState["steps"][number];
