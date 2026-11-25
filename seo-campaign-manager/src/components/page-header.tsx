import * as React from "react";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, accent = "var(--m-overview)", icon: Icon, actions, className }: {
  title: React.ReactNode; description?: React.ReactNode; accent?: string; icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; actions?: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn("mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between animate-fade-up", className)}>
      <div className="flex items-start gap-3">
        {Icon && (
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl" style={{ background: `color-mix(in oklab, ${accent} 14%, transparent)` }}>
            <Icon className="size-5" style={{ color: accent }} />
          </span>
        )}
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight sm:text-[28px]">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
