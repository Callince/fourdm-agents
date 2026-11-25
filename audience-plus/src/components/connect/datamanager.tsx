"use client";
import * as React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clipboard,
  Copy,
  ExternalLink,
  FileJson,
  Link2,
  Loader2,
  Power,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Field, Input, Label, Select, Textarea } from "@/components/ui/form";
import { Async, ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, fmtInt } from "@/lib/utils";
import { parseGoogleIds, type GoogleIdParse } from "@/server/connect/google/ids";
import type { EligibilityNote, GoogleFailure, GoogleStep } from "@/server/connect/google/checklist";
import type { ListPlan } from "@/server/connect/google/list";

/**
 * Google Customer Match — the card that finishes the job.
 *
 * What changed, and why:
 *  - It leads with the cheapest route for THIS brand instead of seven equal steps. If a Windsor
 *    key is already saved, Google audiences are two minutes away and the card says so.
 *  - Nobody reads IDs off Google's screens any more: paste the Google Ads link and both the
 *    customer ID and the audience ID come out of it, echoed back in words before anything saves.
 *  - The Customer Match list can be created for you, named after the segment, in the account you
 *    are looking at. Only ever on an explicit click, and only after saying what will be created.
 *  - Four steps that verify themselves. Steps 2 and 3 are invisible from here — Google only tells
 *    you when you try — so the free validate-only probe is the check, and its failure signature
 *    says which step is at fault. Nothing asks "have you done this yet?".
 *
 * Zero values to type when a Windsor key exists. One file to drag otherwise.
 */

export type DmStatus = {
  active: boolean;
  keySaved: boolean;
  keyError: string | null;
  clientEmail: string | null;
  clientEmailMasked: string | null;
  projectId: string | null;
  scope: string;
  operatingAccountId: string | null;
  operatingAccountDisplay: string | null;
  loginAccountId: string | null;
  loginAccountDisplay: string | null;
  audienceId: string | null;
  termsAccepted: boolean;
  termsAckBy: string | null;
  termsAckAt: string | null;
  ready: boolean;
  blocker: string | null;
  blockerHint: string | null;
  lastTest: { at: string; ok: boolean; message: string | null } | null;
  lastRequestId: string | null;
  minTargetable: number;
  batchSize: number;
  checklist: GoogleStep[];
  nextStep: GoogleStep["key"] | null;
  failure: GoogleFailure | null;
  route: { lead: string; headline: string; next: string; minutes: number };
  signals: { windsorKey: boolean; windsorKeyOk?: boolean; windsorAccount?: string | null; dmKey: boolean; dmOk?: boolean };
  eligibility: EligibilityNote | null;
  links: { cloudLibrary: string; adsAccess: string; adsAudiences: string; serviceAccounts: string };
};

type TestResult = { ok: boolean; message: string; failure?: GoogleFailure | null; checked?: string[]; status: DmStatus };
type IdsResult = { parse: GoogleIdParse; applied: boolean; verified: { ok: boolean; message: string; failure: GoogleFailure | null; checked: string[] } | null; audienceRejected?: boolean; status: DmStatus };
type ListResult = { plan: ListPlan; created: { userListId: string; name: string; accountDisplay: string; note: string } | null; verified: { ok: boolean; message: string } | null; status: DmStatus };

const DM_DOCS = "https://developers.google.com/data-manager/api/get-started/set-up-access";

// ───────────────────────── small pieces ─────────────────────────

function CopyButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={cn("shrink-0", className)}
      aria-label={`${label} to clipboard`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          window.setTimeout(() => setDone(false), 1600);
        } catch {
          toast.error("Your browser blocked the clipboard — select the text and copy it by hand.");
        }
      }}
    >
      {done ? <Check className="text-emerald-600 dark:text-emerald-400" /> : <Copy />}
      {done ? "Copied" : label}
    </Button>
  );
}

function Out({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium underline decoration-dotted underline-offset-2 hover:decoration-solid">
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

/** A value to paste into Google, in full, with a copy button. */
function Paste({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-muted/40 p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="min-w-0 flex-1 break-all font-mono text-[12.5px] text-foreground">{value}</code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}

const TONE = {
  good: "border-emerald-500/30 bg-emerald-500/5",
  warn: "border-amber-500/30 bg-amber-500/5",
  bad: "border-destructive/30 bg-destructive/5",
  plain: "bg-muted/40",
} as const;

function Note({ tone = "plain", children, alert }: { tone?: keyof typeof TONE; children: React.ReactNode; alert?: boolean }) {
  return (
    <div role={alert ? "alert" : undefined} className={cn("rounded-xl border p-3 text-sm", TONE[tone])}>
      {children}
    </div>
  );
}

/** One checklist row: a self-verifying tick, one sentence, and at most one action. */
function StepRow({ step, children }: { step: GoogleStep; children?: React.ReactNode }) {
  const mark =
    step.state === "done" ? (
      <Check className="size-4" aria-hidden />
    ) : step.state === "blocked" ? (
      <AlertTriangle className="size-4" aria-hidden />
    ) : step.state === "unknown" ? (
      <Circle className="size-3.5" aria-hidden />
    ) : (
      <span className="text-[13px] font-semibold tabular">{step.n}</span>
    );
  return (
    <li className="flex gap-3 sm:gap-4">
      <div
        className={cn(
          "mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border",
          step.state === "done" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
          step.state === "blocked" && "border-destructive/40 bg-destructive/10 text-destructive",
          step.state === "todo" && "bg-secondary text-secondary-foreground",
          step.state === "unknown" && "border-dashed text-muted-foreground",
        )}
        aria-hidden
      >
        {mark}
      </div>
      <div className="min-w-0 flex-1 pb-6">
        <p className="flex flex-wrap items-center gap-2 font-display text-sm font-semibold sm:text-[15px]">
          {step.title}
          {step.state === "done" && (
            <Badge variant="success" className="font-normal">
              verified
            </Badge>
          )}
          {step.state === "blocked" && <Badge variant="danger" className="font-normal">this one is blocking it</Badge>}
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">{step.detail}</p>
        {children && <div className="mt-2.5 space-y-3 text-sm text-muted-foreground">{children}</div>}
      </div>
    </li>
  );
}

/** The href / copy pair the server chose for an unfinished step. */
function StepAction({ step }: { step: GoogleStep }) {
  const a = step.action;
  if (!a || (!a.href && !a.copy)) return null;
  return (
    <div className="space-y-3">
      {a.copy && <Paste label={a.copy.label} value={a.copy.value} />}
      {a.href && (
        <Button asChild size="sm" variant="outline">
          <a href={a.href} target="_blank" rel="noreferrer noopener">
            <ExternalLink /> {a.label}
          </a>
        </Button>
      )}
    </div>
  );
}

// ───────────────────────── the card ─────────────────────────

export function DataManagerCard({ className }: { className?: string }) {
  const state = useApi<DmStatus>("/api/ads/datamanager");
  return (
    <Card className={className}>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Users className="size-4 text-m-campaigns" aria-hidden />
              Google Customer Match
            </CardTitle>
            <CardDescription>
              Four steps, each one checked for you. Drag in the key file, paste a Google Ads link, and we read the account and audience out of it — or create the audience for you.
            </CardDescription>
          </div>
          <Async state={state} loading={<Badge variant="muted">Checking…</Badge>}>
            {(d) => (d.active && d.ready ? <Badge variant="success">Live</Badge> : d.active ? <Badge variant="danger">Needs attention</Badge> : <Badge variant="muted">Not switched on</Badge>)}
          </Async>
        </div>
      </CardHeader>
      <CardContent>
        <Async state={state} loading={<LoadingBlock rows={7} />}>
          {(d) => <Panel d={d} reload={state.reload} setData={state.setData} />}
        </Async>
      </CardContent>
    </Card>
  );
}

function Panel({ d, reload, setData }: { d: DmStatus; reload: () => void; setData: (s: DmStatus) => void }) {
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [testing, setTesting] = React.useState(false);
  const [toggling, setToggling] = React.useState(false);
  const [test, setTest] = React.useState<TestResult | null>(null);
  const pasteRef = React.useRef<HTMLTextAreaElement | null>(null);

  const fail = (e: unknown) => {
    const ce = e as ApiClientError;
    setErr(ce);
    toast.error(ce.message, { description: ce.hint });
  };
  const apply = (s: DmStatus) => setData(s);

  async function patch(p: Record<string, unknown>, ok?: string) {
    setErr(null);
    try {
      const s = await api.put<DmStatus>("/api/ads/datamanager", p);
      apply(s);
      if (ok) toast.success(ok);
      return s;
    } catch (e) {
      fail(e);
      return null;
    }
  }

  async function runTest() {
    setTesting(true);
    setErr(null);
    try {
      const r = await api.post<TestResult>("/api/ads/datamanager/test", {});
      apply(r.status);
      setTest(r);
      if (r.ok) toast.success("Google accepted the test upload");
      else toast.error(r.failure?.headline ?? "Google refused the test", { description: r.failure?.next });
    } catch (e) {
      fail(e);
    } finally {
      setTesting(false);
    }
  }

  const step = (k: GoogleStep["key"]) => d.checklist.find((c) => c.key === k)!;
  const focusPaste = () => {
    pasteRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    pasteRef.current?.focus();
  };

  return (
    <div className="space-y-5">
      {err && <ErrorState error={err} compact />}

      <RouteBanner d={d} />

      <ol className="mt-1">
        <StepRow step={step("key")}>
          <KeyStep d={d} apply={apply} onError={fail} />
        </StepRow>

        <StepRow step={step("api")}>
          <StepAction step={step("api")} />
          {step("api").state === "unknown" && step("api").action?.inApp === "test" && (
            <Button size="sm" variant="outline" loading={testing} onClick={() => void runTest()}>
              <Sparkles /> Check it now
            </Button>
          )}
        </StepRow>

        <StepRow step={step("access")}>
          {step("access").action?.inApp === "paste" ? (
            <Button size="sm" variant="outline" onClick={focusPaste}>
              <Link2 /> Paste the Google Ads link
            </Button>
          ) : (
            <StepAction step={step("access")} />
          )}
        </StepRow>

        <StepRow step={step("audience")}>
          <AudienceStep d={d} apply={apply} onError={fail} pasteRef={pasteRef} />
        </StepRow>
      </ol>

      <TermsRow d={d} patch={patch} />

      <TestBlock d={d} test={test} testing={testing} run={runTest} />

      {d.eligibility && <Eligibility note={d.eligibility} />}

      <div className="flex flex-col gap-3 rounded-2xl border bg-muted/30 p-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="font-display text-sm font-semibold">{d.active ? "This brand syncs Google audiences through Data Manager" : "Switch this route on"}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {d.active
              ? d.ready
                ? `Ready. Uploads go to audience ${d.audienceId} on Ads account ${d.operatingAccountDisplay ?? d.operatingAccountId}${
                    d.loginAccountDisplay ? ` via manager ${d.loginAccountDisplay}` : ""
                  }, in batches of up to ${fmtInt(d.batchSize)}.`
                : `${d.blocker}${d.blockerHint ? ` — ${d.blockerHint}` : ""}`
              : "Segments keep their existing Google destination until you turn this on. Turning it on replaces the Google Ads API route for this brand."}
          </p>
        </div>
        <Button
          variant={d.active ? "outline" : "default"}
          loading={toggling}
          onClick={async () => {
            setToggling(true);
            await patch({ active: !d.active }, d.active ? "Data Manager route switched off" : "Data Manager route is live");
            setToggling(false);
          }}
        >
          <Power /> {d.active ? "Switch off" : "Switch on"}
        </Button>
      </div>

      <div className="space-y-1.5 rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
        <p className="flex items-start gap-2">
          <ChevronRight className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Only SHA-256 hashes leave Audience+, only for members whose own consent covers marketing. Google matches asynchronously and reports no match rate on this API — check the audience
            size in Audience manager. Scope used: <code className="font-mono text-[12px]">{d.scope}</code>. <Out href={DM_DOCS}>Google&apos;s own setup guide</Out>.
          </span>
        </p>
        {d.lastRequestId && (
          <p className="flex items-start gap-2">
            <ChevronRight className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Last upload request id <code className="font-mono text-[12px]">{d.lastRequestId}</code> — quote it if you ask Google support about a missing audience.
            </span>
          </p>
        )}
      </div>

      <button type="button" onClick={reload} className="text-xs text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground">
        Refresh this card
      </button>
    </div>
  );
}

// ───────────────────────── the recommendation ─────────────────────────

/** Lead with the cheapest route for this brand, and be honest about the alternative. */
function RouteBanner({ d }: { d: DmStatus }) {
  const windsorLead = d.route.lead === "windsor";
  return (
    <div className={cn("rounded-2xl border p-4", windsorLead ? TONE.warn : TONE.good)}>
      <p className="flex items-start gap-2 font-display text-sm font-semibold">
        <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{d.route.headline}</span>
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{d.route.next}</p>
      {windsorLead ? (
        <p className="mt-2 text-sm text-muted-foreground">
          That route is on <a className="underline decoration-dotted underline-offset-2" href="/connections">Connections → Google Ads audiences</a>. Its one honest catch: Windsor holds the
          Google login and does the hashing, so consented contact details reach Windsor instead of hashes only. This card is the other way — about {d.route.minutes} minutes more work, and
          nothing but hashes ever leaves.
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          About {d.route.minutes} minute{d.route.minutes === 1 ? "" : "s"} left. A file download always works with no setup at all, and Windsor.ai is a one-key alternative on{" "}
          <a className="underline decoration-dotted underline-offset-2" href="/connections">
            Connections
          </a>{" "}
          — it is faster but sends consented contact details to Windsor rather than hashes only.
        </p>
      )}
    </div>
  );
}

// ───────────────────────── step 1: the key ─────────────────────────

function KeyStep({ d, apply, onError }: { d: DmStatus; apply: (s: DmStatus) => void; onError: (e: unknown) => void }) {
  const [text, setText] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [dropping, setDropping] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const depth = React.useRef(0);

  async function save(raw: string) {
    if (!raw.trim()) {
      toast.error("Nothing to save.", { description: "Drag the .json file onto the box, or paste its contents." });
      return;
    }
    setSaving(true);
    try {
      const r = await api.post<{ projectId: string; status: DmStatus }>("/api/ads/datamanager/key", { json: raw });
      apply(r.status);
      setText("");
      toast.success(`Key saved for project ${r.projectId}`, { description: "Next: paste a Google Ads link so we can read the account and audience out of it." });
    } catch (e) {
      onError(e);
    } finally {
      setSaving(false);
    }
  }

  /** Accept a dropped file, and also a dropped/pasted blob of text. */
  async function takeFile(file: File | null | undefined) {
    if (!file) return;
    if (file.size > 200_000) {
      toast.error("That file is too big to be a service-account key.", { description: "Pick the small .json file Google Cloud downloaded when you created the key." });
      return;
    }
    let raw: string;
    try {
      raw = await file.text();
    } catch {
      toast.error("That file couldn't be read.", { description: "Open it in a text editor, copy everything, and paste it into the box below instead." });
      return;
    }
    await save(raw);
  }

  const dropZone = (
    <div className="space-y-3">
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          depth.current++;
          setDropping(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropping(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDropping(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          depth.current = 0;
          setDropping(false);
          const file = e.dataTransfer.files?.[0];
          if (file) void takeFile(file);
          else {
            const dropped = e.dataTransfer.getData("text");
            if (dropped.trim()) void save(dropped);
            else toast.error("Nothing usable was dropped.", { description: "Drag the .json file Google Cloud downloaded, or paste its contents in the box below." });
          }
        }}
        className={cn(
          "flex flex-col items-center gap-2 rounded-2xl border border-dashed px-4 py-6 text-center transition-colors",
          dropping ? "border-primary bg-primary/10" : "bg-muted/30",
        )}
      >
        <FileJson className={cn("size-5", dropping ? "text-primary" : "text-muted-foreground")} aria-hidden />
        <p className="text-sm">
          {dropping ? (
            <span className="font-medium text-foreground">Let go to save the key</span>
          ) : (
            <>
              Drag the <code className="font-mono text-[12.5px]">.json</code> key file here
            </>
          )}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
          <Upload /> Choose file
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          onChange={(e) => {
            void takeFile(e.target.files?.[0]);
            e.currentTarget.value = "";
          }}
        />
      </div>
      <details>
        <summary className="cursor-pointer select-none text-sm font-medium text-foreground">…or paste the file&apos;s contents</summary>
        <div className="mt-2 space-y-2">
          <Label htmlFor="dm-key-json" className="sr-only">
            Service-account JSON key
          </Label>
          <Textarea
            id="dm-key-json"
            rows={5}
            spellCheck={false}
            className="font-mono text-[12.5px]"
            placeholder={'{\n  "type": "service_account",\n  "project_id": "…",\n  "private_key": "-----BEGIN PRIVATE KEY-----…",\n  "client_email": "…@….iam.gserviceaccount.com"\n}'}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button size="sm" loading={saving} onClick={() => void save(text)} disabled={!text.trim()}>
            Save key
          </Button>
        </div>
      </details>
      <p className="text-xs">
        No key yet? Make one in <Out href={d.links.serviceAccounts}>Google Cloud → IAM &amp; Admin → Service accounts → Keys → Add key → JSON</Out>. It needs no Cloud roles: the permission
        that matters is the one you grant inside Google Ads at step 3. Treat the file like a password — only the four fields we need are kept, encrypted per brand, and the private key is
        never shown again.
      </p>
    </div>
  );

  if (!d.keySaved) return dropZone;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
        <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <span className="min-w-0 flex-1 text-sm text-foreground">
          <span className="font-mono text-[12.5px]">{d.clientEmailMasked}</span>
          {d.projectId && <span className="text-muted-foreground"> · project {d.projectId}</span>}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            if (!window.confirm("Remove the saved service-account key? Audience uploads through this route stop until you add a new one.")) return;
            try {
              apply(await api.del<DmStatus>("/api/ads/datamanager/key"));
              toast.success("Key removed", { description: "Drag in a new JSON key to switch this route back on." });
            } catch (e) {
              onError(e);
            }
          }}
        >
          <Trash2 /> Remove
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer select-none text-sm font-medium text-foreground">Replace it with a different key</summary>
        <div className="mt-3">{dropZone}</div>
      </details>
    </div>
  );
}

// ───────────────────────── step 4: the audience ─────────────────────────

function AudienceStep({
  d,
  apply,
  onError,
  pasteRef,
}: {
  d: DmStatus;
  apply: (s: DmStatus) => void;
  onError: (e: unknown) => void;
  pasteRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [text, setText] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [result, setResult] = React.useState<IdsResult | null>(null);

  // Parsed in the browser as you type, so the echo is instant. The server re-parses before saving.
  const parse = React.useMemo(
    () => (text.trim() ? parseGoogleIds(text, { customerId: d.operatingAccountId, audienceId: d.audienceId }) : null),
    [text, d.operatingAccountId, d.audienceId],
  );

  async function saveIds() {
    setSaving(true);
    setResult(null);
    try {
      const r = await api.post<IdsResult>("/api/ads/datamanager/ids", { text, apply: true });
      apply(r.status);
      setResult(r);
      setText("");
      if (r.verified?.ok) toast.success("Google confirmed both IDs", { description: r.verified.message });
      else if (r.verified) toast.error(r.verified.failure?.headline ?? "Google refused these IDs", { description: r.verified.failure?.next });
      else toast.success("Saved", { description: "Press Test once the key and the account access are in place, and we'll check them with Google." });
    } catch (e) {
      onError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      {d.audienceId && (
        <Paste label="Audience Audience+ uploads into" value={d.audienceId} />
      )}

      <div>
        <Label htmlFor="dm-ads-link">Paste anything from Google Ads</Label>
        <Textarea
          id="dm-ads-link"
          ref={pasteRef}
          rows={3}
          spellCheck={false}
          className="mt-1.5 font-mono text-[12.5px]"
          placeholder={"https://ads.google.com/aw/audiences/management?ocid=…&__c=1234567890&userListId=987654321\n\nor just: 123-456-7890"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <p className="mt-1.5 text-xs">
          Open <Out href={d.links.adsAudiences}>Audience manager</Out>, click your Customer list, and copy the whole web address. The account number and the audience ID are both in it — we
          read them out so you never retype either.
        </p>
      </div>

      {parse && (
        <div className="space-y-2">
          <Note tone={parse.empty ? "warn" : "good"}>
            <p className="flex items-start gap-2 text-foreground">
              <Clipboard className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{parse.echo}</span>
            </p>
            {parse.hits.length > 0 && (
              <ul className="mt-2 space-y-1">
                {parse.hits.map((h) => (
                  <li key={`${h.kind}-${h.value}`} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <code className="font-mono text-[12px] text-foreground">{h.display}</code>
                    <span>{KIND_WORDS[h.kind] ?? h.kind}</span>
                    <span className="text-muted-foreground/70">· from {h.from}</span>
                    {h.confidence !== "certain" && <Badge variant={h.confidence === "unsure" ? "warning" : "muted"} className="font-normal">{h.confidence === "unsure" ? "not sure" : "probably"}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </Note>
          {parse.problems.map((p) => (
            <Note key={`${p.code}-${p.message}`} tone={p.code === "nothing_found" ? "plain" : "warn"}>
              <p className="text-foreground">{p.message}</p>
              <p className="mt-0.5 text-muted-foreground">{p.next}</p>
            </Note>
          ))}
          <Button size="sm" loading={saving} disabled={parse.empty} onClick={() => void saveIds()}>
            <Check /> Yes — save {parse.audienceId && parse.customerId ? "both" : "it"} and check with Google
          </Button>
        </div>
      )}

      {result?.verified && (
        <Note tone={result.verified.ok ? "good" : "bad"} alert={!result.verified.ok}>
          <p className="text-foreground">{result.verified.ok ? result.verified.message : result.verified.failure?.headline}</p>
          {!result.verified.ok && <p className="mt-0.5 text-muted-foreground">{result.verified.failure?.next}</p>}
          {result.audienceRejected && <p className="mt-1 text-muted-foreground">The audience ID wasn&apos;t saved, because it is the part Google objected to. The account number was.</p>}
        </Note>
      )}

      {!d.audienceId && <CreateList apply={apply} onError={onError} />}
    </div>
  );
}

const KIND_WORDS: Record<string, string> = {
  customer: "Google Ads account",
  login_customer: "manager (MCC) account",
  audience: "Customer Match audience",
  campaign: "campaign (not needed)",
  ocid: "Google's internal account reference — not the customer ID",
};

/** "Create the list for me" — or, when we can't, the two clicks and the exact settings. */
function CreateList({ apply, onError }: { apply: (s: DmStatus) => void; onError: (e: unknown) => void }) {
  const plan = useApi<{ plan: ListPlan; defaultName: string }>("/api/ads/datamanager/list");
  /** Edited name, or the server's suggestion until someone types over it — no effect needed. */
  const [edited, setEdited] = React.useState<string | null>(null);
  const [days, setDays] = React.useState("540");
  const [busy, setBusy] = React.useState(false);
  const [created, setCreated] = React.useState<ListResult | null>(null);
  const name = edited ?? plan.data?.defaultName ?? "";

  if (plan.loading) return <LoadingBlock rows={2} />;
  if (plan.error) return <ErrorState error={plan.error} onRetry={plan.reload} compact />;
  const p = plan.data?.plan;
  if (!p) return null;

  if (created?.created)
    return (
      <Note tone="good">
        <p className="text-foreground">{created.created.note}</p>
        {created.verified && <p className="mt-0.5 text-muted-foreground">{created.verified.ok ? created.verified.message : created.verified.message}</p>}
      </Note>
    );

  if (p.via === "manual")
    return (
      <div className="space-y-3 rounded-xl border p-3">
        <p className="font-medium text-foreground">Google Ads has to create this one — two clicks.</p>
        <p className="text-xs">{p.why}</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {p.manual?.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <div className="space-y-2">
          {p.manual?.settings.map((s) => (
            <Paste key={s.label} label={s.label} value={s.value} />
          ))}
        </div>
        {p.manual?.href && (
          <Button asChild size="sm" variant="outline">
            <a href={p.manual.href} target="_blank" rel="noreferrer noopener">
              <ExternalLink /> Open Audience manager{p.accountDisplay ? ` for ${p.accountDisplay}` : ""}
            </a>
          </Button>
        )}
      </div>
    );

  return (
    <div className="space-y-3 rounded-xl border p-3">
      <p className="font-medium text-foreground">Or let Audience+ create the list</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name it will have in Google Ads" hint="Named after this brand's segment, so you recognise it in a year.">
          <Input value={name} onChange={(e) => setEdited(e.target.value)} maxLength={255} />
        </Field>
        <Field label="How long someone stays in the list" hint="Google allows up to 540 days, or no expiry at all.">
          <Select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="540">540 days (Google&apos;s maximum)</option>
            <option value="180">180 days</option>
            <option value="90">90 days</option>
            <option value="30">30 days</option>
            <option value="10000">No expiry</option>
          </Select>
        </Field>
      </div>
      <Note>
        <p className="text-foreground">
          {p.willCreate.replace(p.name, name || p.name).replace(/members (?:never expire|drop out after \d+ days)/, days === "10000" ? "members never expire" : `members drop out after ${days} days`)}
        </p>
      </Note>
      <Button
        size="sm"
        loading={busy}
        disabled={!name.trim()}
        onClick={async () => {
          setBusy(true);
          try {
            const r = await api.post<ListResult>("/api/ads/datamanager/list", { name: name.trim(), membershipLifeSpanDays: Number(days), create: true });
            setCreated(r);
            apply(r.status);
            toast.success("Customer Match list created", { description: r.created?.note });
          } catch (e) {
            onError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Wand2 /> Create the list for me
      </Button>
      <p className="text-xs">Nothing is created until you press that. It arrives empty — the first sync fills it.</p>
    </div>
  );
}

// ───────────────────────── terms, test, eligibility ─────────────────────────

function TermsRow({ d, patch }: { d: DmStatus; patch: (p: Record<string, unknown>, ok?: string) => Promise<DmStatus | null> }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border p-4">
      <Checkbox
        checked={d.termsAccepted}
        onCheckedChange={(c) => void patch({ termsAccepted: c === true }, c === true ? "Acknowledgement recorded" : "Acknowledgement withdrawn — uploads will stop")}
        aria-label="Customer Match terms acknowledged"
      />
      <span className="min-w-0 text-sm">
        <span className="font-medium text-foreground">
          I confirm this brand has accepted Google&apos;s Customer Match terms and that the people in these audiences consented to marketing use of their data.
        </span>
        <span className="mt-1 block text-muted-foreground">
          Google requires the acknowledgement on every single upload, so this is the one thing we cannot work out for you. Accept the terms once in{" "}
          <Out href={d.links.adsAudiences}>Audience manager → Your data</Out>.
        </span>
        {d.termsAccepted && d.termsAckAt && (
          <span className="mt-1 block text-xs text-muted-foreground">
            Recorded {ago(d.termsAckAt)}
            {d.termsAckBy ? ` by ${d.termsAckBy}` : ""}
          </span>
        )}
      </span>
    </label>
  );
}

/** One Test that means something: what was checked, what Google said, which step, one action. */
function TestBlock({ d, test, testing, run }: { d: DmStatus; test: TestResult | null; testing: boolean; run: () => Promise<void> }) {
  const last = d.lastTest;
  const failure = test?.failure ?? d.failure;
  const checked = test?.checked ?? null;
  return (
    <div className="space-y-3 rounded-2xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button loading={testing} onClick={() => void run()}>
          {testing ? <Loader2 className="animate-spin" /> : <Sparkles />} Test the whole chain
        </Button>
        {last && <span className="text-xs text-muted-foreground">last run {ago(last.at)}</span>}
        <span className="text-xs text-muted-foreground">Validate-only: nothing is stored, nothing is charged.</span>
      </div>

      {checked && (
        <div className="text-sm text-muted-foreground">
          <p className="font-medium text-foreground">What was checked, in Google&apos;s own order</p>
          <ul className="mt-1 space-y-0.5">
            {checked.map((c) => (
              <li key={c} className="flex items-start gap-2">
                <ChevronRight className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {last ? (
        <Note tone={last.ok ? "good" : "bad"} alert={!last.ok}>
          {last.ok ? (
            <p className="text-foreground">{last.message ?? "Google accepted the test upload."}</p>
          ) : (
            <>
              <p className="text-foreground">{failure?.headline ?? last.message ?? "Google refused the test."}</p>
              {failure && (
                <p className="mt-1 text-muted-foreground">
                  <strong className="text-foreground">Step {d.checklist.find((c) => c.key === failure.step)?.n ?? "?"} of 4</strong> is what&apos;s holding it up. {failure.next}
                </p>
              )}
              {last.message && failure && last.message !== failure.headline && (
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-xs text-muted-foreground">Exactly what Google said</summary>
                  <p className="mt-1 text-xs text-muted-foreground">{last.message}</p>
                </details>
              )}
            </>
          )}
        </Note>
      ) : (
        <p className="text-sm text-muted-foreground">
          Not tested yet. The test sends Google two made-up hashed identifiers with <code className="font-mono text-[12px]">validateOnly</code> set, which proves the key, the API, the account
          access and the audience in one go — and tells you which of the four steps is at fault if it fails.
        </p>
      )}
    </div>
  );
}

/** The eligibility truth, said once, in the place where it matters: after a pass. */
function Eligibility({ note }: { note: EligibilityNote }) {
  return (
    <div className="space-y-2 rounded-2xl border bg-muted/30 p-4 text-sm">
      <p className="font-display font-semibold">What you can do with this list</p>
      <ul className="space-y-1">
        {note.can.map((c) => (
          <li key={c} className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
            <span>{c}</span>
          </li>
        ))}
        {note.conditional.map((c) => (
          <li key={c} className="flex items-start gap-2 text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <span>{c}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">{note.size}</p>
      {note.blocked && (
        <Note tone="bad" alert>
          <p className="text-foreground">{note.blocked}</p>
        </Note>
      )}
    </div>
  );
}

export default DataManagerCard;
