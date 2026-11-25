import { cn } from "@/lib/utils";
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className="brand-gradient grid size-8 place-items-center rounded-xl text-white shadow-lg shadow-fuchsia-500/25">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
          <circle cx="9" cy="9" r="3.2" />
          <path d="M3.5 19c.8-3 3-4.6 5.5-4.6s4.7 1.6 5.5 4.6" />
          <path d="M18 6v6M15 9h6" />
        </svg>
      </span>
      {!compact && (
        <span className="font-display text-lg font-bold tracking-tight">
          Audience<span className="brand-text">+</span>
        </span>
      )}
    </span>
  );
}
