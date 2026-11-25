import * as React from "react";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, accent = "var(--m-overview)", icon: Icon, actions, className }: {
  title: React.ReactNode; description?: React.ReactNode; accent?: string; icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; actions?: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn("mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between animate-fade-up", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="hidden size-11 shrink-0 place-items-center rounded-2xl sm:grid" style={{ background: `color-mix(in oklab, ${accent} 14%, transparent)` }}>
            <Icon className="size-5" style={{ color: accent }} />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight text-balance sm:text-[28px]">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground text-pretty">{description}</p>}
        </div>
      </div>
      {actions && <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 scrollbar-thin md:mx-0 md:flex-wrap md:overflow-visible md:px-0">{actions}</div>}
    </div>
  );
}
