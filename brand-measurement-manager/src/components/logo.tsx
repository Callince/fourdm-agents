import { cn } from "@/lib/utils";
export function Logo({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className="brand-gradient grid size-8 place-items-center rounded-xl text-white shadow-lg shadow-fuchsia-500/25">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 19V10" /><path d="M10 19V5" /><path d="M16 19v-7" /><path d="m14 21 2 2 5-5" />
        </svg>
      </span>
      {!compact && (
        <span className="font-display text-lg font-bold tracking-tight">
          Brand<span className="brand-text"> Measurement Manager</span>
        </span>
      )}
    </span>
  );
}
