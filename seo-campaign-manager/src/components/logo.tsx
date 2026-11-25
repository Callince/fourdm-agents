import { cn } from "@/lib/utils";
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className="brand-gradient grid size-8 place-items-center rounded-xl text-white shadow-lg shadow-fuchsia-500/25">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /><path d="M8.5 12.5 10.5 10l1.5 1.5 2-2.5" />
        </svg>
      </span>
      {!compact && (
        <span className="font-display text-lg font-bold tracking-tight">
          SEO<span className="brand-text"> Campaign Manager</span>
        </span>
      )}
    </span>
  );
}
