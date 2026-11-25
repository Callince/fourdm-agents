"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Send, Settings, Sparkles } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ago } from "@/lib/utils";
import { StateBadge } from "./bits";
import type { Card as BoardCard, StatusResp } from "./types";

/**
 * The one thing worth doing next, named — not a list of everything that's missing.
 *
 * None of these connections is required: Audience+ runs on the brand's own leads, imports and dealer
 * outcomes. So a brand-new customer is never told "0 of 10" as if it were a score, and the suggestion
 * is the cheapest self-serve connection rather than the most-permissioned one.
 */
export function NextBest({ data, onOpen }: { data: StatusResp; onOpen: (c: BoardCard) => void }) {
  const r = data.readiness;
  const broken = data.cards.filter((c) => c.state === "attention" && !c.bannerSkip).sort((a, b) => a.priority - b.priority);
  const absent = data.cards.filter((c) => c.state === "none" && !c.bannerSkip);
  // One paste, one console, no one else's permission — the only kind of suggestion a day-one
  // customer can act on alone. Falls back to the server's priority order.
  const selfServe = absent
    .filter((c) => c.routes.some((x) => /^easi/i.test(x.effort)))
    .sort((a, b) => a.priority - b.priority)[0];
  const serverTarget = r.cta ? data.cards.find((c) => c.key === r.cta!.conn) ?? null : null;
  const target = broken[0] ?? selfServe ?? serverTarget;
  const allDone = r.done > 0 && !broken.length && !absent.length;
  const headline = broken.length
    ? `${broken[0].title} needs attention.`
    : allDone
      ? `All ${r.total} connections are working.`
      : "Nothing here is required.";
  const detail = broken.length
    ? `${broken[0].detail} ${broken[0].fix ?? ""}`.trim()
    : allDone
      ? r.detail
      : `Audience+ works on your own data — imported customers, leads, dealer outcomes. These connections add outside data or push audiences out, and each one is optional. ${
          target ? `The cheapest one to start with is ${target.title.toLowerCase()}: ${target.unlocks.charAt(0).toLowerCase()}${target.unlocks.slice(1)}` : ""
        }`.trim();
  return (
    <Card className="border-primary/25">
      <CardContent className="flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <p className="font-display text-base font-semibold">{headline}</p>
          {!broken.length && !allDone && <Badge variant="muted">All optional</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">{detail}</p>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-40 flex-1">
            {r.done > 0 ? (
              <>
                <Progress value={(r.done / Math.max(1, r.total)) * 100} />
                <p className="mt-1 text-xs text-muted-foreground tabular">
                  {r.done} connected · {r.total - r.done} of the optional {r.total} not set up
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                Nothing connected yet — and nothing in the setup wizard waits for this page.
              </p>
            )}
          </div>
          {target && (
            <Button onClick={() => onOpen(target)}>
              {target.state === "attention" ? "Fix" : "Set up"} {target.title} <ArrowRight />
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function ConnectionCard({ card, onOpen, onAsk }: { card: BoardCard; onOpen: (c: BoardCard) => void; onAsk: (c: BoardCard) => void }) {
  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          <span>{card.title}</span>
          <span className="flex items-center gap-1.5">
            {card.state === "none" && <Badge variant="muted">Optional</Badge>}
            <StateBadge state={card.state} label={card.stateLabel} />
          </span>
        </CardTitle>
        <p className="text-sm text-muted-foreground">{card.detail}</p>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <dl className="flex flex-col gap-2 text-sm">
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">What this gives you</dt>
            <dd>{card.unlocks}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">What breaks without it</dt>
            <dd className="text-muted-foreground">{card.breaks}</dd>
          </div>
          {card.via && (
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">In use for this brand</dt>
              <dd>{card.via}</dd>
            </div>
          )}
        </dl>
        {card.fix && (
          <p className="rounded-xl bg-muted/60 p-3 text-sm">
            <b>Next step:</b> {card.fix}
          </p>
        )}
        {card.lastTest?.at && (
          <p className="text-xs text-muted-foreground">
            Last tested {ago(card.lastTest.at)} · {card.lastTest.ok ? "passed" : "failed"}
            {card.lastTest.message ? ` · ${card.lastTest.message}` : ""}
          </p>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" variant={card.state === "connected" ? "outline" : "default"} onClick={() => onOpen(card)}>
            {card.state === "connected" ? "Change or re-test" : card.action.label}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAsk(card)}>
            <Send /> Ask someone else
          </Button>
          {card.settingsHref && (
            <Button asChild size="sm" variant="ghost" className="ml-auto text-muted-foreground">
              <Link href={card.settingsHref} aria-label={`Expert settings for ${card.title}`}>
                <Settings />
              </Link>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
