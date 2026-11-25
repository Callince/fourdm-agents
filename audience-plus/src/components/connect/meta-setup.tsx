"use client";
import * as React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Info,
  KeyRound,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Input } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  META_NO_APP_REVIEW,
  META_ROUTE_HONESTY,
  META_TOS_EXPLAINER,
  META_WALKTHROUGH,
  META_ZERO_CAUSES,
  whatsappReuse,
} from "@/server/connect/meta/steps";
import type { MetaAdAccount, MetaInspect, MetaTermsCheck } from "@/server/connect/meta/types";

/**
 * Meta audiences — the whole connection in one paste and one tick.
 *
 * Paste the system-user token → we ask Meta what it is (system user or personal login, which
 * business, which app, which permissions, real expiry) and which ad accounts it can actually see →
 * tick one → we check that account's Custom Audience terms with Meta before anything syncs → save.
 * An ad account ID is never typed, and nothing here claims a token never expires unless Meta said so.
 *
 * Saving reuses the existing credential API (`PUT /api/credentials/meta_ads`, then
 * `PUT /api/ads/selection`), so this screen is not a second source of truth.
 *
 * The token lives in this component's state for the length of the setup and is sent only to
 * Audience+'s own admin-only endpoints. Nothing renders it back: the server returns a last-4 mask.
 */

type ConnStatus = {
  canSave: boolean;
  brand: { id: string; name: string; website: string | null };
  cards: { key: string; title: string; state: "connected" | "attention" | "none"; detail: string }[];
  ads: { meta?: { source?: string; adAccountId?: string; accountName?: string } };
};

type Handoff = { subject: string; body: string; whatsapp: string; mailto: string; whatsappUrl: string; asks: string[]; safetyLine: string };

/* ──────────────────────────── small local bits (no shared-file edits) ──────────────────────────── */

function copyText(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(
    () => toast.success(what),
    () => toast.error("Couldn't reach the clipboard", { description: "Select the text and copy it by hand." }),
  );
}

function Note({ tone = "info", children }: { tone?: "info" | "warn" | "good"; children: React.ReactNode }) {
  const Icon = tone === "warn" ? AlertTriangle : tone === "good" ? Check : Info;
  return (
    <div
      className={cn(
        "flex gap-2.5 rounded-xl border p-3 text-sm",
        tone === "warn" && "border-amber-500/30 bg-amber-500/5",
        tone === "good" && "border-emerald-500/30 bg-emerald-500/5",
        tone === "info" && "bg-muted/50",
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "warn" && "text-amber-500", tone === "good" && "text-emerald-500", tone === "info" && "text-muted-foreground")} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function NumberedSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-2.5 text-sm">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold text-secondary-foreground tabular">{i + 1}</span>
          <span className="min-w-0 flex-1">{s}</span>
        </li>
      ))}
    </ol>
  );
}

/* ──────────────────────────────────── the card ──────────────────────────────────── */

export function MetaSetupCard({
  className,
  canSave: canSaveProp,
  onSaved,
}: {
  className?: string;
  /** Pass it if the parent already knows; otherwise the card reads it from /api/connect/status. */
  canSave?: boolean;
  onSaved?: () => void;
}) {
  const status = useApi<ConnStatus>(canSaveProp === undefined ? "/api/connect/status" : null);
  const canSave = canSaveProp ?? status.data?.canSave ?? false;

  const [token, setToken] = React.useState("");
  const [insp, setInsp] = React.useState<MetaInspect | null>(null);
  const [account, setAccount] = React.useState("");
  const [terms, setTerms] = React.useState<MetaTermsCheck | null>(null);
  const [handoff, setHandoff] = React.useState<Handoff | null>(null);
  const [busy, setBusy] = React.useState<null | "check" | "terms" | "save" | "ask">(null);
  const [saved, setSaved] = React.useState(false);

  const chosen: MetaAdAccount | null = React.useMemo(() => insp?.adAccounts.find((a) => a.id === account) ?? null, [insp, account]);

  /** The terms verdict for the chosen account: the live check if we have one, else Meta's own flag. */
  const termsAccepted: boolean | null = terms && terms.adAccountId === account ? terms.accepted : (chosen?.termsAccepted ?? null);

  async function check() {
    setBusy("check");
    setInsp(null);
    setTerms(null);
    setAccount("");
    setSaved(false);
    try {
      const r = await api.post<MetaInspect>("/api/connect/meta/inspect", { token });
      setInsp(r);
      if (r.adAccounts.length === 1) {
        setAccount(r.adAccounts[0].id);
        void verifyTerms(r.adAccounts[0].id);
      }
      if (!r.ok) toast.error(r.message, { description: r.hint ?? undefined });
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(null);
    }
  }

  async function verifyTerms(id: string) {
    if (!id || !token.trim()) return;
    setBusy("terms");
    try {
      const r = await api.post<MetaTermsCheck>("/api/connect/meta/terms", { token, adAccountId: id });
      setTerms(r);
      if (r.accepted) toast.success("Custom Audience terms are accepted for this ad account");
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(null);
    }
  }

  function pick(id: string) {
    setAccount(id);
    setTerms(null);
    setSaved(false);
    void verifyTerms(id);
  }

  async function save() {
    setBusy("save");
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>("/api/credentials/meta_ads", {
        values: { access_token: token, ad_account_id: account },
      });
      await api.put("/api/ads/selection", { platform: "meta", source: "manual", adAccountId: account });
      setSaved(true);
      setToken("");
      if (r.test.ok) toast.success("Meta is connected", { description: r.test.message });
      else
        toast.error("Saved, but Meta refused the first call", {
          description: `${r.test.message} — press Check the terms again above; an un-accepted Custom Audience agreement is the usual cause.`,
        });
      onSaved?.();
      status.reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(null);
    }
  }

  async function ask() {
    setBusy("ask");
    try {
      const r = await api.post<Handoff>("/api/connect/handoff", { conn: "meta_audiences", adAccountId: account || undefined });
      setHandoff(r);
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }

  if (canSaveProp === undefined && status.loading) return <LoadingBlock rows={4} />;
  if (canSaveProp === undefined && status.error)
    return <ErrorState error={status.error} onRetry={status.reload} />;

  const metaConnected = saved || status.data?.cards.find((c) => c.key === "meta_audiences")?.state === "connected";
  const wa = whatsappReuse({
    metaConnected: !!metaConnected,
    businessName: insp?.businesses[0]?.name ?? null,
    publicUrl: typeof window === "undefined" ? null : window.location.origin,
  });

  return (
    <Card className={cn("flex flex-col", className)}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Connect Meta audiences
          {metaConnected && <Badge variant="success">connected</Badge>}
        </CardTitle>
        <CardDescription>One paste, then tick the ad account from the list Meta gives us. You never type an account ID.</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <Note tone="good">
          <p className="font-semibold">{META_NO_APP_REVIEW}</p>
        </Note>
        <Note>
          <p className="text-muted-foreground">{META_ROUTE_HONESTY}</p>
        </Note>

        {/* ── the walkthrough ── */}
        <details className="rounded-xl border p-3" open={!metaConnected}>
          <summary className="cursor-pointer text-sm font-semibold">Where the token comes from — six steps inside Meta</summary>
          <ol className="mt-3 flex flex-col gap-3">
            {META_WALKTHROUGH.map((s, i) => (
              <li key={s.id} className="flex gap-3">
                <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground tabular">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{s.title}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p>
                  {s.verify && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      <ShieldCheck className="mr-1 inline size-3.5" />
                      We check this for you: {s.verify}
                    </p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {s.link && (
                      <Button asChild size="sm" variant="outline">
                        <a href={s.link} target="_blank" rel="noreferrer">
                          Open <ExternalLink />
                        </a>
                      </Button>
                    )}
                    {s.copy && (
                      <Button size="sm" variant="outline" onClick={() => copyText(s.copy!, `“${s.copy}” copied`)}>
                        <Copy /> Copy “{s.copy}”
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </details>

        {/* ── the one paste ── */}
        <Field label="Paste the system-user token" hint="It starts with EAA. We check it with Meta before anything is saved, and only ever show its last 4 characters back.">
          <Input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="EAA…"
            autoComplete="off"
            spellCheck={false}
            disabled={!canSave}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void check()} disabled={!token.trim() || !canSave} loading={busy === "check"}>
            <ShieldCheck /> Check this token with Meta
          </Button>
          <Button variant="ghost" onClick={() => void ask()} loading={busy === "ask"}>
            <Send /> Ask an admin to do this
          </Button>
        </div>
        {!canSave && <p className="text-xs text-muted-foreground">You can read this page, but saving a credential needs the admin role on this brand — Settings → Team lists who has it.</p>}

        {/* ── what you pasted, in words ── */}
        {insp && (
          <div className="flex flex-col gap-3 rounded-xl border p-3">
            <div>
              <p className="text-sm font-semibold">{insp.message}</p>
              {insp.hint && <p className="mt-0.5 text-sm text-muted-foreground">{insp.hint}</p>}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Badge variant={insp.tokenType === "system_user" ? "success" : insp.tokenType === "user" ? "warning" : "danger"}>
                {insp.tokenType === "system_user" ? "system-user token" : insp.tokenType === "user" ? "personal login token" : insp.tokenType === "page" ? "Page token" : insp.tokenType === "app" ? "app token" : "token type unknown"}
              </Badge>
              <Badge variant={insp.neverExpires ? "success" : insp.expiryWarning ? "danger" : "muted"}>
                {insp.neverExpires ? "no expiry" : insp.expiresAt ? `expires ${new Date(insp.expiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : "expiry unknown"}
              </Badge>
              <Badge variant={insp.hasAdsManagement ? "success" : "danger"}>{insp.hasAdsManagement ? "ads_management granted" : "ads_management missing"}</Badge>
              <Badge variant="muted">token {insp.masked}</Badge>
            </div>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              {insp.summary.map((line, i) => (
                <li key={i} className="flex gap-2">
                  <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                  <span className="min-w-0 flex-1">{line}</span>
                </li>
              ))}
            </ul>
            {insp.expiryWarning && (
              <Note tone="warn">
                <p className="font-semibold">{insp.expiryWarning}</p>
              </Note>
            )}
          </div>
        )}

        {/* ── nothing visible: one cause, one click path ── */}
        {insp && !insp.adAccounts.length && insp.zeroCause && (
          <Note tone="warn">
            <p className="font-semibold">{META_ZERO_CAUSES[insp.zeroCause].title}</p>
            <p className="mt-0.5 text-muted-foreground">{META_ZERO_CAUSES[insp.zeroCause].why}</p>
            <div className="mt-2">
              <NumberedSteps steps={insp.zeroSteps} />
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <a href={META_ZERO_CAUSES[insp.zeroCause].docsUrl} target="_blank" rel="noreferrer">
                  Meta&apos;s own page on this <ExternalLink />
                </a>
              </Button>
              <Button size="sm" variant="outline" onClick={() => void check()} loading={busy === "check"}>
                <RefreshCw /> Check the same token again
              </Button>
            </div>
          </Note>
        )}

        {/* ── the person can't finish this themselves ── */}
        {insp?.rightsProblem && (
          <Note tone="warn">
            <p className="font-semibold">{insp.rightsProblem.what}</p>
            <p className="mt-0.5 text-muted-foreground">
              What&apos;s needed: <b>{insp.rightsProblem.roleNeeded}</b>. Send them the request below — it asks for the token and the ad account ID, and tells them not to send any password.
            </p>
            <Button className="mt-2" size="sm" onClick={() => void ask()} loading={busy === "ask"}>
              <Send /> Write that request for me
            </Button>
          </Note>
        )}

        {/* ── the handoff, pre-filled ── */}
        {handoff && (
          <div className="flex flex-col gap-2 rounded-xl border p-3">
            <p className="text-sm font-semibold">{handoff.subject}</p>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-2.5 text-xs scrollbar-thin">{handoff.body}</pre>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => copyText(handoff.body, "Request copied")}>
                <Copy /> Copy the request
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={handoff.mailto}>Open in email</a>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={handoff.whatsappUrl} target="_blank" rel="noreferrer">
                  Send on WhatsApp <ExternalLink />
                </a>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setHandoff(null)}>
                Hide
              </Button>
            </div>
          </div>
        )}

        {/* ── the one tick ── */}
        {insp && insp.adAccounts.length > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 flex items-center gap-1.5 text-sm font-semibold">
              <Users className="size-4" /> Which ad account is {status.data?.brand.name ?? "this brand"}&apos;s?
            </legend>
            <p className="text-xs text-muted-foreground">Only accounts this token can actually see are listed. Tick one.</p>
            <ul className="flex flex-col gap-1.5">
              {insp.adAccounts.map((a) => (
                <li key={a.id}>
                  <label
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-sm transition hover:bg-muted/60",
                      account === a.id && "border-primary/50 bg-primary/5",
                    )}
                  >
                    <input
                      type="radio"
                      name="meta-ad-account"
                      className="mt-1 size-4 shrink-0 accent-[var(--primary)]"
                      checked={account === a.id}
                      onChange={() => pick(a.id)}
                      disabled={!canSave}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{a.name}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground tabular">
                        {a.id}
                        {a.currency ? ` · ${a.currency}` : ""}
                        {a.business ? ` · ${a.business.name}` : ""}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        <Badge variant={a.statusOk ? "success" : "danger"}>{a.status}</Badge>
                        <Badge variant={a.termsAccepted === true ? "success" : a.termsAccepted === false ? "warning" : "muted"}>
                          {a.termsAccepted === true ? "Custom Audience terms accepted" : a.termsAccepted === false ? "terms not accepted yet" : "terms not confirmed yet"}
                        </Badge>
                      </span>
                      {!a.statusOk && a.statusNote && <span className="mt-1 block text-xs text-amber-600 dark:text-amber-400">{a.statusNote}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        )}

        {/* ── the terms gate, checked with Meta, never clicked for you ── */}
        {chosen && (
          <div className="flex flex-col gap-2 rounded-xl border p-3">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              Custom Audience terms for {chosen.name}
              <Badge variant={termsAccepted === true ? "success" : termsAccepted === false ? "warning" : "muted"}>
                {termsAccepted === true ? "accepted" : termsAccepted === false ? "not accepted" : "not confirmed"}
              </Badge>
            </p>
            <p className="text-sm text-muted-foreground">{terms && terms.adAccountId === account ? terms.message : META_TOS_EXPLAINER}</p>
            {terms && terms.adAccountId === account && !terms.accepted && <p className="text-sm text-muted-foreground">{terms.hint}</p>}
            {terms && terms.adAccountId === account && terms.subcode && <p className="text-xs text-muted-foreground tabular">Meta&apos;s code for this: {terms.subcode}</p>}
            <div className="flex flex-wrap gap-2">
              {termsAccepted !== true && (
                <Button asChild size="sm">
                  <a href={chosen.tosUrl} target="_blank" rel="noreferrer">
                    Accept the terms in Ads Manager <ExternalLink />
                  </a>
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => void verifyTerms(chosen.id)} loading={busy === "terms"} disabled={!token.trim() && !saved}>
                <RefreshCw /> Check again
              </Button>
            </div>
          </div>
        )}

        {/* ── save, through the existing credential API ── */}
        {insp && insp.adAccounts.length > 0 && (
          <div className="flex flex-col gap-2">
            <Button className="w-fit" onClick={() => void save()} disabled={!token.trim() || !account || !canSave} loading={busy === "save"}>
              <CheckCircle2 /> Save and use this for Meta audiences
            </Button>
            {termsAccepted === false && (
              <p className="text-xs text-muted-foreground">
                You can save now, but the first upload will be refused until those terms are accepted — we&apos;d rather tell you here than in a failed sync.
              </p>
            )}
            {saved && (
              <Note tone="good">
                <p className="font-semibold">Saved. Meta audiences now go to {chosen?.name ?? account}.</p>
                <p className="mt-0.5 text-muted-foreground">Only SHA-256 hashes of people whose consent covers marketing ever leave Audience+.</p>
              </Note>
            )}
          </div>
        )}

        {/* ── WhatsApp, honestly ── */}
        <details className="rounded-xl border p-3">
          <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold">
            <MessageCircle className="size-4" /> Doing WhatsApp next? What carries over, and what doesn&apos;t
          </summary>
          <div className="mt-3 flex flex-col gap-3 text-sm">
            <p className="font-semibold">{wa.headline}</p>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Reusable</p>
              <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
                {wa.reusable.map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                    <span className="min-w-0 flex-1">{r}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Genuinely different</p>
              <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
                {wa.different.map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
                    <span className="min-w-0 flex-1">{r}</span>
                  </li>
                ))}
              </ul>
            </div>
            <Note tone="warn">
              <p className="text-muted-foreground">{wa.localhost}</p>
            </Note>
            <Button asChild size="sm" variant="outline" className="w-fit">
              <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noreferrer">
                <KeyRound /> Generate the WhatsApp token on the same system user <ExternalLink />
              </a>
            </Button>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

export default MetaSetupCard;
