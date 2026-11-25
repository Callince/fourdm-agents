"use client";
import * as React from "react";
import { Check, ChevronLeft, Loader2, MapPin, Phone, RefreshCw, RotateCcw, ThumbsDown, Trophy, CalendarCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Dealer close-out page (client part). Mobile-first: works at 360px, 56px tap targets, every
 * update in ≤ 2 taps (Contacted / Visit = 1 tap; Won → price band, Lost → reason = 2 taps).
 * English / simple Hindi toggle. Updates are serialized so each one carries the single-use nonce
 * the previous response handed back.
 */

export type PortalLead = {
  id: string; name: string; product: string | null; city: string | null; status: string; createdAt: string; ageDays: number;
  sla: "overdue" | "due" | "met" | "none"; slaDueAt: string | null; needsCloseOut: boolean;
};
export type PortalRecent = { id: string; name: string; product: string | null; converted: boolean; priceBand: string | null; lostReason: string | null; deliveredOn: string | null; recordedAt: string; canUndo: boolean };
export type PortalData = {
  brand: string; accent: string | null; dealer: string; closeOutDays: number; priceBands: string[]; lostReasons: string[];
  leads: PortalLead[]; recent: PortalRecent[]; counts: { open: number; needsCloseOut: number; slaOverdue: number; closedThisMonth: number };
  nonce: string; serverTime: string;
};
type Err = { code: string; message: string; brand?: string };
type Lang = "en" | "hi";

const T = {
  en: {
    updates: "Lead updates", open: "open", needs: "need close-out", month: "closed this month", needsTab: "Needs update", allTab: "All open",
    contacted: "Contacted", visit: "Visit booked", won: "Won", lost: "Lost", price: "Sale price — tap to save", why: "Why lost? — tap to save",
    delivered: "Delivered on (optional)", back: "Back", callNow: "Call now — overdue", callBy: "Call by", old: (n: number) => (n === 0 ? "today" : `${n}d old`),
    saved: "Saved", undo: "Undo", recent: "Updated in the last 14 days", setDelivery: "Add delivery date", save: "Save",
    empty: "All caught up — no open leads.", emptyNeeds: "Nothing overdue. Leads older than", emptyNeeds2: "days show here.",
    refresh: "Refresh", offline: "Couldn't save — check your connection and tap again.", privacy: "Customer names are shortened. Only leads assigned to you are shown.",
    status: { assigned: "New", contacted: "Contacted", visit_scheduled: "Visit booked", negotiation: "Negotiating" } as Record<string, string>,
    wonAt: "Won", lostBecause: "Lost",
    bad: { invalid: "This link isn't valid.", expired: "This link has expired.", revoked: "This link was replaced or switched off.", inactive: "This dealer account is inactive.", rate_limited: "Too many requests — wait a minute and reload." } as Record<string, string>,
    askNew: (b?: string) => (b ? `Ask ${b} to send you a new link on WhatsApp.` : "Ask the brand team to send you a new link."),
  },
  hi: {
    updates: "लीड अपडेट", open: "खुली", needs: "अपडेट बाकी", month: "इस महीने बंद", needsTab: "अपडेट बाकी", allTab: "सभी खुली",
    contacted: "बात हो गई", visit: "विज़िट तय", won: "बिक्री हुई", lost: "नहीं बिकी", price: "बिक्री कीमत — दबाएँ", why: "क्यों नहीं बिकी? — दबाएँ",
    delivered: "डिलीवरी की तारीख (ज़रूरी नहीं)", back: "पीछे", callNow: "तुरंत कॉल करें", callBy: "कॉल करें", old: (n: number) => (n === 0 ? "आज" : `${n} दिन पुरानी`),
    saved: "सेव हो गया", undo: "वापस लें", recent: "पिछले 14 दिन में अपडेट", setDelivery: "डिलीवरी तारीख जोड़ें", save: "सेव करें",
    empty: "सब अपडेट है — कोई खुली लीड नहीं।", emptyNeeds: "कुछ बाकी नहीं। जो लीड", emptyNeeds2: "दिन से पुरानी हैं, यहाँ दिखेंगी।",
    refresh: "रीफ़्रेश", offline: "सेव नहीं हुआ — इंटरनेट देखें और फिर दबाएँ।", privacy: "ग्राहक के नाम छोटे किए गए हैं। सिर्फ़ आपकी लीड दिखती हैं।",
    status: { assigned: "नई", contacted: "बात हुई", visit_scheduled: "विज़िट तय", negotiation: "मोलभाव" } as Record<string, string>,
    wonAt: "बिक्री", lostBecause: "नहीं बिकी",
    bad: { invalid: "यह लिंक सही नहीं है।", expired: "यह लिंक पुराना हो गया है।", revoked: "यह लिंक बदल दिया गया है या बंद है।", inactive: "यह डीलर खाता बंद है।", rate_limited: "बहुत ज़्यादा अनुरोध — एक मिनट बाद खोलें।" } as Record<string, string>,
    askNew: (b?: string) => (b ? `${b} से WhatsApp पर नया लिंक माँगें।` : "ब्रांड टीम से नया लिंक माँगें।"),
  },
};
const REASON_HI: Record<string, string> = {
  "Price too high": "कीमत ज़्यादा", "Bought competitor": "दूसरी कंपनी से ली", "Range concerns": "रेंज की चिंता", "Financing rejected": "लोन नहीं मिला",
  "No response": "जवाब नहीं मिला", "Delayed purchase": "बाद में लेंगे", "Not a genuine enquiry": "असली पूछताछ नहीं", Other: "अन्य",
};

function useLang(): [Lang, (l: Lang) => void] {
  const [lang, setLang] = React.useState<Lang>("en");
  React.useEffect(() => {
    let l: Lang | null = null;
    try {
      l = localStorage.getItem("ap_portal_lang") as Lang | null;
    } catch {}
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of a stored preference after hydration
    setLang(l === "hi" || l === "en" ? l : navigator.language?.toLowerCase().startsWith("hi") ? "hi" : "en");
  }, []);
  const set = React.useCallback((l: Lang) => {
    setLang(l);
    try {
      localStorage.setItem("ap_portal_lang", l);
    } catch {}
  }, []);
  return [lang, set];
}

export function DealerPortal({ token, initial, error }: { token: string; initial: PortalData | null; error: Err | null }) {
  const [lang, setLang] = useLang();
  const t = T[lang];
  const [data, setData] = React.useState<PortalData | null>(initial);
  const [fatal, setFatal] = React.useState<Err | null>(error);
  const [tab, setTab] = React.useState<"needs" | "all">(initial && initial.counts.needsCloseOut > 0 ? "needs" : "all");
  const [panel, setPanel] = React.useState<{ id: string; kind: "won" | "lost" } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [flash, setFlash] = React.useState<{ id: string; text: string; tone: "ok" | "err" } | null>(null);
  const [delivered, setDelivered] = React.useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = React.useState(false);
  const nonce = React.useRef(initial?.nonce ?? "");
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  const accent = data?.accent ?? "var(--m-leads)";

  const refresh = React.useCallback(async () => {
    setRefreshing(true);
    try {
      const r = await fetch(`/api/dealer-portal/${token}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) {
        if (["invalid", "expired", "revoked", "inactive"].includes(j?.error?.code)) setFatal({ code: j.error.code, message: j.error.message });
        return;
      }
      nonce.current = j.nonce;
      setData(j);
    } catch {
      /* offline: keep what we have */
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  React.useEffect(() => {
    const onVis = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [refresh]);

  const send = React.useCallback(
    (leadId: string, payload: Record<string, unknown>, okText: string) => {
      setBusy(leadId);
      const run = async () => {
        const once = async () => {
          const r = await fetch(`/api/dealer-portal/${token}/update`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-portal-nonce": nonce.current },
            body: JSON.stringify({ leadId, ...payload }),
            cache: "no-store",
          });
          const j = await r.json().catch(() => null);
          return { r, j };
        };
        try {
          let { r, j } = await once();
          if (r.status === 409 && j?.error?.code === "stale_nonce" && j.error.nonce) {
            nonce.current = j.error.nonce;
            ({ r, j } = await once());
          }
          if (!r.ok) {
            setFlash({ id: leadId, text: j?.error?.message ?? t.offline, tone: "err" });
            await refresh();
            return;
          }
          nonce.current = j.nonce;
          setPanel(null);
          setFlash({ id: leadId, text: okText, tone: "ok" });
          await refresh();
        } catch {
          setFlash({ id: leadId, text: t.offline, tone: "err" });
        } finally {
          setBusy(null);
        }
      };
      queue.current = queue.current.then(run, run);
    },
    [token, refresh, t.offline],
  );

  if (fatal || !data) {
    const e = fatal ?? { code: "invalid", message: "" };
    return (
      <Shell lang={lang} setLang={setLang} accent="var(--m-leads)" brand={e.brand ?? "Audience+"} title={t.updates}>
        <div className="mt-10 rounded-2xl border bg-card p-6 text-center">
          <p className="font-display text-lg font-bold">{t.bad[e.code] ?? e.message}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t.askNew(e.brand)}</p>
        </div>
      </Shell>
    );
  }

  const list = tab === "needs" ? data.leads.filter((l) => l.needsCloseOut || l.sla === "overdue") : data.leads;
  const reasonLabel = (r: string) => (lang === "hi" ? REASON_HI[r] ?? r : r);

  return (
    <Shell lang={lang} setLang={setLang} accent={accent} brand={data.brand} title={`${t.updates} · ${data.dealer}`}>
      <div className="grid grid-cols-3 gap-2 text-center">
        <Stat n={data.counts.open} label={t.open} />
        <Stat n={data.counts.needsCloseOut} label={t.needs} warn={data.counts.needsCloseOut > 0} />
        <Stat n={data.counts.closedThisMonth} label={t.month} />
      </div>

      <div className="mt-4 flex items-center gap-2">
        <div className="grid flex-1 grid-cols-2 rounded-xl bg-muted p-1 text-sm font-semibold">
          {(["needs", "all"] as const).map((k) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={cn("h-10 rounded-lg transition", tab === k ? "bg-card shadow-sm" : "text-muted-foreground")}>
              {k === "needs" ? `${t.needsTab} (${data.leads.filter((l) => l.needsCloseOut || l.sla === "overdue").length})` : `${t.allTab} (${data.leads.length})`}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => void refresh()} aria-label={t.refresh} className="grid size-12 shrink-0 place-items-center rounded-xl border bg-card">
          <RefreshCw className={cn("size-5", refreshing && "animate-spin")} />
        </button>
      </div>

      <ul className="mt-3 flex flex-col gap-3">
        {list.length === 0 && (
          <li className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {tab === "needs" ? `${t.emptyNeeds} ${data.closeOutDays} ${t.emptyNeeds2}` : t.empty}
          </li>
        )}
        {list.map((l) => {
          const open = panel?.id === l.id ? panel.kind : null;
          const isBusy = busy === l.id;
          return (
            <li key={l.id} className={cn("rounded-2xl border bg-card p-3.5 shadow-sm", l.sla === "overdue" && "border-rose-500/50")}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-display text-[17px] font-bold">{l.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
                    {l.product && <span className="truncate">{l.product}</span>}
                    {l.city && <span className="inline-flex items-center gap-0.5"><MapPin className="size-3" />{l.city}</span>}
                  </p>
                </div>
                <div className="shrink-0 text-right text-[12px]">
                  <p className={cn("font-semibold tabular", l.needsCloseOut && "text-amber-600 dark:text-amber-400")}>{t.old(l.ageDays)}</p>
                  <p className="text-muted-foreground">{t.status[l.status] ?? l.status}</p>
                </div>
              </div>
              {l.sla === "overdue" && (
                <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[13px] font-semibold text-rose-700 dark:text-rose-300">
                  <Phone className="size-3.5" />{t.callNow}
                </p>
              )}
              {l.sla === "due" && l.slaDueAt && (
                <p className="mt-2 text-[13px] text-muted-foreground">{t.callBy} {new Date(l.slaDueAt).toLocaleTimeString(lang === "hi" ? "hi-IN" : "en-IN", { hour: "numeric", minute: "2-digit" })}</p>
              )}

              {!open && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Act disabled={isBusy || l.status !== "assigned"} done={l.status !== "assigned"} onClick={() => send(l.id, { action: "contacted" }, t.saved)} icon={Phone}>{t.contacted}</Act>
                  <Act disabled={isBusy || ["visit_scheduled", "negotiation"].includes(l.status)} done={["visit_scheduled", "negotiation"].includes(l.status)} onClick={() => send(l.id, { action: "visit_scheduled" }, t.saved)} icon={CalendarCheck}>{t.visit}</Act>
                  <Act disabled={isBusy} tone="won" onClick={() => setPanel({ id: l.id, kind: "won" })} icon={Trophy}>{t.won}</Act>
                  <Act disabled={isBusy} tone="lost" onClick={() => setPanel({ id: l.id, kind: "lost" })} icon={ThumbsDown}>{t.lost}</Act>
                </div>
              )}

              {open === "won" && (
                <div className="mt-3">
                  <p className="text-[13px] font-semibold">{t.price}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {data.priceBands.map((b) => (
                      <Chip key={b} disabled={isBusy} tone="won" onClick={() => send(l.id, { action: "won", priceBand: b, deliveredOn: delivered[l.id] || null }, `${t.wonAt} · ${b}`)}>{b}</Chip>
                    ))}
                  </div>
                  <label className="mt-3 block text-[13px] text-muted-foreground">
                    {t.delivered}
                    <input type="date" max={new Date().toISOString().slice(0, 10)} value={delivered[l.id] ?? ""} onChange={(e) => setDelivered({ ...delivered, [l.id]: e.target.value })}
                      className="mt-1 block h-12 w-full rounded-xl border bg-background px-3 text-base text-foreground" />
                  </label>
                  <BackBtn onClick={() => setPanel(null)}>{t.back}</BackBtn>
                </div>
              )}
              {open === "lost" && (
                <div className="mt-3">
                  <p className="text-[13px] font-semibold">{t.why}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {data.lostReasons.map((r) => (
                      <Chip key={r} disabled={isBusy} tone="lost" onClick={() => send(l.id, { action: "lost", lostReason: r }, `${t.lostBecause} · ${reasonLabel(r)}`)}>{reasonLabel(r)}</Chip>
                    ))}
                  </div>
                  <BackBtn onClick={() => setPanel(null)}>{t.back}</BackBtn>
                </div>
              )}
              {isBusy && <p className="mt-2 flex items-center gap-1.5 text-[13px] text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />…</p>}
              {flash?.id === l.id && !isBusy && <Flash f={flash} />}
            </li>
          );
        })}
      </ul>

      {data.recent.length > 0 && (
        <section className="mt-7">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{t.recent}</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {data.recent.map((r) => (
              <li key={r.id} className="rounded-2xl border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{r.name}</p>
                    <p className={cn("text-[13px]", r.converted ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")}>
                      {r.converted ? `${t.wonAt} · ${r.priceBand ?? ""}` : `${t.lostBecause} · ${reasonLabel(r.lostReason ?? "")}`}
                      {r.deliveredOn ? ` · ${r.deliveredOn}` : ""}
                    </p>
                  </div>
                  {r.canUndo && (
                    <button type="button" disabled={busy === r.id} onClick={() => send(r.id, { action: "undo" }, t.saved)} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold">
                      <RotateCcw className="size-4" />{t.undo}
                    </button>
                  )}
                </div>
                {r.converted && !r.deliveredOn && (
                  <div className="mt-2 flex items-center gap-2">
                    <input type="date" aria-label={t.setDelivery} max={new Date().toISOString().slice(0, 10)} value={delivered[r.id] ?? ""} onChange={(e) => setDelivered({ ...delivered, [r.id]: e.target.value })}
                      className="h-11 min-w-0 flex-1 rounded-xl border bg-background px-3 text-base" />
                    <button type="button" disabled={!delivered[r.id] || busy === r.id} onClick={() => send(r.id, { action: "delivered", deliveredOn: delivered[r.id] }, t.saved)}
                      className="h-11 shrink-0 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-40" style={{ background: accent }}>{t.save}</button>
                  </div>
                )}
                {flash?.id === r.id && busy !== r.id && <Flash f={flash} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-8 text-center text-[12px] text-muted-foreground">{t.privacy}</p>
    </Shell>
  );
}

function Shell({ children, lang, setLang, accent, brand, title }: { children: React.ReactNode; lang: Lang; setLang: (l: Lang) => void; accent: string; brand: string; title: string }) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b bg-card/95 backdrop-blur" style={{ borderTop: `4px solid ${accent}` }}>
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: accent }}>{brand}</p>
            <h1 className="truncate font-display text-lg font-bold">{title}</h1>
          </div>
          <div className="flex shrink-0 rounded-xl border p-0.5 text-sm font-semibold" role="group" aria-label="Language">
            {(["en", "hi"] as const).map((l) => (
              <button key={l} type="button" onClick={() => setLang(l)} aria-pressed={lang === l} className={cn("h-10 min-w-11 rounded-lg px-2", lang === l ? "text-white" : "text-muted-foreground")} style={lang === l ? { background: accent } : undefined}>
                {l === "en" ? "EN" : "हिं"}
              </button>
            ))}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 pb-10 pt-4">{children}</main>
    </div>
  );
}

function Stat({ n, label, warn }: { n: number; label: string; warn?: boolean }) {
  return (
    <div className={cn("rounded-2xl border bg-card px-2 py-2.5", warn && "border-amber-500/50")}>
      <p className={cn("font-display text-2xl font-bold tabular", warn && "text-amber-600 dark:text-amber-400")}>{n}</p>
      <p className="text-[11.5px] leading-tight text-muted-foreground">{label}</p>
    </div>
  );
}

function Act({ children, onClick, disabled, done, tone, icon: Icon }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; done?: boolean; tone?: "won" | "lost"; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex h-14 items-center justify-center gap-2 rounded-xl border text-[15px] font-semibold transition active:scale-[0.98] disabled:opacity-45",
        tone === "won" && "border-emerald-600/40 bg-emerald-600 text-white",
        tone === "lost" && "border-slate-400/50 bg-muted",
        !tone && "bg-card",
      )}
    >
      {done ? <Check className="size-5" /> : <Icon className="size-5" />}
      {children}
    </button>
  );
}

function Chip({ children, onClick, disabled, tone }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; tone: "won" | "lost" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "min-h-14 rounded-xl border px-2 py-2 text-[15px] font-semibold leading-tight transition active:scale-[0.98] disabled:opacity-45",
        tone === "won" ? "border-emerald-600/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200" : "bg-muted",
      )}
    >
      {children}
    </button>
  );
}

function BackBtn({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="mt-2 inline-flex h-11 items-center gap-1 px-1 text-sm font-semibold text-muted-foreground">
      <ChevronLeft className="size-4" />{children}
    </button>
  );
}

function Flash({ f }: { f: { text: string; tone: "ok" | "err" } }) {
  return (
    <p role="status" className={cn("mt-2 flex items-center gap-1.5 text-[13px] font-semibold", f.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300")}>
      {f.tone === "ok" && <Check className="size-4" />}{f.text}
    </p>
  );
}
