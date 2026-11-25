"use client";
import * as React from "react";
import * as M from "@radix-ui/react-dropdown-menu";
import { cn } from "@/lib/utils";

export const Dropdown = M.Root;
export const DropdownTrigger = M.Trigger;
export function DropdownContent({ className, align = "start", ...p }: React.ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content align={align} sideOffset={6} className={cn("z-50 min-w-[14rem] rounded-xl border bg-card p-1.5 shadow-xl", className)} {...p} />
    </M.Portal>
  );
}
export function DropdownItem({ className, ...p }: React.ComponentProps<typeof M.Item>) {
  return <M.Item className={cn("flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-muted [&_svg]:size-4", className)} {...p} />;
}
export function DropdownLabel({ className, ...p }: React.ComponentProps<typeof M.Label>) {
  return <M.Label className={cn("px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground", className)} {...p} />;
}
export const DropdownSeparator = () => <M.Separator className="my-1 h-px bg-border" />;
