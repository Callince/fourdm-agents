"use client";
import * as React from "react";
import { toast } from "sonner";
import { ClipboardPaste, Eraser, Save, ShieldCheck, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Note } from "./bits";
import type { ConnKey, IdentifyResult, StatusResp } from "./types";

/**
 * "Paste anything you were given." The single biggest lever for a marketer with no developer
 * skills: they don't have to know what a value is called, or which connection it belongs to.
 *
 * The pasted text stays in this component. The server answers with masked findings plus the
 * offsets of each value, and only when the user presses Save does the browser slice the real
 * value out of its own copy and send it to the existing credential API.
 */
export function SmartPaste({ data, focus, onSaved, compact }: { data: StatusResp; focus?: ConnKey; onSaved: () => void; compact?: boolean }) {
  const [text, setText] = React.useState("");
  const [res, setRes] = React.useState<IdentifyResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [saving, setSaving] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);

  const run = React.useCallback(
    async (t: string) => {
      if (t.trim().length < 6) {
        setRes(null);
        return;
      }
      setBusy(true);
      setErr(null);
      try {
        setRes(await api.post<IdentifyResult>("/api/connect/identify", { text: t, focus }));
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [focus],
  );

  React.useEffect(() => {
    const id = setTimeout(() => void run(text), 500);
    return () => clearTimeout(id);
  }, [text, run]);

  /** Slice the real values out of our own copy of the text — they never came back from the server. */
  function valuesFor(kind: string): { ok: true; values: Record<string, string> } | { ok: false; error: string } {
    const group = res?.groups.find((g) => g.kind === kind);
    if (!group) return { ok: false, error: "Nothing to save" };
    const out: Record<string, string> = {};
    for (const fill of group.fills) {
      const f = res!.findings.find((x) => x.id === fill.findingId);
      if (!f) continue;
      const raw = text.slice(f.span[0], f.span[1]);
      if (f.decode === "base64_pair") {
        try {
          const plain = atob(raw);
          const i = plain.indexOf(":");
          out.login = plain.slice(0, i);
          out.password = plain.slice(i + 1);
        } catch {
          return { ok: false, error: "That DataForSEO blob wouldn't decode — paste the API login and API key separately instead." };
        }
      } else if (f.field) out[f.field] = raw;
    }
    return { ok: true, values: out };
  }

  async function save(kind: string, saveUrl: string) {
    setSaving(kind);
    try {
      const got = valuesFor(kind);
      if (!got.ok) {
        toast.error(got.error);
        return;
      }
      const values = got.values;
      const r = await api.put<{ ok: boolean; test: { ok: boolean; message: string } }>(saveUrl, { values });
      if (r.test.ok) toast.success("Saved and tested", { description: r.test.message });
      else toast.error("Saved, but the test failed", { description: `${r.test.message} — fix it and save again.` });
      // Make sure the brand actually uses what was just pasted (unless a working login is in use).
      const usesLogin = (key: "meta_audiences" | "google_audiences") => !!data.cards.find((c) => c.key === key)?.via?.startsWith("Signed in");
      if (kind === "meta_ads" && !usesLogin("meta_audiences"))
        await api.put("/api/ads/selection", { platform: "meta", source: "manual", ...(values.ad_account_id ? { adAccountId: values.ad_account_id } : {}) }).catch(() => {});
      if (kind === "google_ads" && !usesLogin("google_audiences"))
        await api.put("/api/ads/selection", { platform: "google", source: "manual", ...(values.customer_id ? { customerId: values.customer_id } : {}) }).catch(() => {});
      onSaved();
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    } finally {
      setSaving(null);
    }
  }

  return (
    <Card className={cn(!compact && "border-primary/25")}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" /> Paste anything you were given
        </CardTitle>
        <CardDescription>
          A token, a key, an account number, a whole email from your agency — drop it in. We work out what each value is and where it belongs. Nothing is saved until you press Save.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`Paste here. For example:\n\nHi, here's what you asked for — ad account act_1234567890, token EAAG… and the Windsor api_key is …`}
          className="min-h-[120px] font-mono text-xs"
          aria-label="Paste tokens, keys or ids"
          spellCheck={false}
          autoComplete="off"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void run(text)} loading={busy} disabled={text.trim().length < 6}>
            <ClipboardPaste /> Check what this is
          </Button>
          {text && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setText("");
                setRes(null);
              }}
            >
              <Eraser /> Clear
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            <ShieldCheck className="mr-1 inline size-3.5" />
            Values stay in this page until you save. We never show or log a secret back to you.
          </span>
        </div>

        {err && <Note tone="warn">{err}</Note>}

        {res && (
          <div className="flex flex-col gap-3">
            <p className="text-sm font-semibold">{res.summary}</p>

            {!!res.findings.length && (
              <ul className="flex flex-col gap-1.5">
                {res.findings.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-xl border p-2.5 text-sm">
                    <span className="font-semibold">{f.label}</span>
                    <span className="font-mono text-xs text-muted-foreground">{f.masked}</span>
                    {f.confidence === "likely" && <Badge variant="muted">best guess</Badge>}
                    {f.foreign && <Badge variant="danger">not used here</Badge>}
                    {f.elsewhere && <Badge variant="info">belongs to another connection</Badge>}
                    <span className="min-w-0 basis-full text-xs text-muted-foreground">{f.note}</span>
                    {f.warning && <span className="min-w-0 basis-full text-xs font-medium text-amber-600 dark:text-amber-400">{f.warning}</span>}
                  </li>
                ))}
              </ul>
            )}

            {res.groups.map((g) => (
              <div key={g.kind} className={cn("rounded-xl border p-3", g.ready && "border-emerald-500/30 bg-emerald-500/5")}>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{g.connTitle}</p>
                  <Badge variant={g.ready ? "success" : "warning"}>{g.ready ? "ready to save" : "incomplete"}</Badge>
                </div>
                <ul className="mt-1.5 flex flex-col gap-0.5 text-sm text-muted-foreground">
                  {g.fills.map((f) => (
                    <li key={f.field}>
                      {f.label}: <span className="font-mono text-xs">{f.masked}</span>
                    </li>
                  ))}
                  {g.alreadySaved.map((f) => (
                    <li key={f.field}>{f.label}: already saved, kept as it is</li>
                  ))}
                </ul>
                <p className="mt-1.5 text-sm">{g.whatToDoNext}</p>
                {g.saveUrl && (
                  <Button className="mt-2" size="sm" disabled={!g.ready || !data.canSave} loading={saving === g.kind} onClick={() => void save(g.kind, g.saveUrl!)}>
                    <Save /> Save to {g.kindName}
                  </Button>
                )}
                {!data.canSave && <p className="mt-1.5 text-xs text-muted-foreground">You can check values, but saving a credential needs the admin role on this brand.</p>}
              </div>
            ))}

            {!!res.notes.length && (
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {res.notes.map((n, i) => (
                  <li key={i}>• {n}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
