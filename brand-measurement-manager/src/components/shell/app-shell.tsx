"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Eye, Check, ChevronsUpDown, LogOut, Menu, Moon, Plus, Sun, Monitor, Building2, FlaskConical } from "lucide-react";
import { Logo } from "@/components/logo";
import { NAV } from "./nav";
import { ErrorWatch } from "@/components/fixer/error-watch";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownSeparator, DropdownTrigger } from "@/components/ui/dropdown";
import { Sheet } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { NewBrandDialog } from "./new-brand";
import { ClientCtx } from "@/components/ui/states";

export type ShellAuth = {
  user: { name: string; email: string; role: string };
  tenants: { id: string; name: string; slug: string; role: string; isDemo: boolean; setupStep: number }[];
  tenantId: string | null;
};

const ShellCtx = React.createContext<ShellAuth | null>(null);
export const useShell = () => React.useContext(ShellCtx)!;
/** Whether this person may change the open brand's data (the server's `min: "analyst"`). Viewers and clients only read. */
export function useCanEdit() {
  const a = useShell();
  const role = a.tenants.find((t) => t.id === a.tenantId)?.role;
  return role === "admin" || role === "analyst";
}

/** A client sign-in (read-only, sees only the brands shared with it). */
export const useIsClient = () => useShell().user.role === "client_user";

function initials(n: string) {
  return n.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

function TenantSwitcher({ auth, onDone }: { auth: ShellAuth; onDone?: () => void }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const active = auth.tenants.find((t) => t.id === auth.tenantId);
  async function pick(id: string) {
    try {
      await api.post("/api/me/tenant", { tenantId: id });
      onDone?.();
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <>
      <Dropdown>
        <DropdownTrigger asChild>
          <button className="flex w-full items-center gap-3 rounded-xl border bg-card p-2.5 text-left transition hover:bg-muted" aria-label="Switch brand">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-secondary font-display text-sm font-bold text-secondary-foreground">
              {active ? initials(active.name) : <Building2 className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{active?.name ?? "No brand yet"}</span>
              <span className="block truncate text-xs text-muted-foreground">{active?.isDemo ? "Demo data" : active ? (auth.user.role === "client_user" ? "Your brand" : `Role: ${active.role}`) : auth.user.role === "client_user" ? "No brand shared yet" : "Add your first brand"}</span>
            </span>
            <ChevronsUpDown className="size-4 text-muted-foreground" />
          </button>
        </DropdownTrigger>
        <DropdownContent className="w-72">
          <DropdownLabel>Brands you can access</DropdownLabel>
          {auth.tenants.map((t) => (
            <DropdownItem key={t.id} onSelect={() => pick(t.id)}>
              <span className="grid size-7 place-items-center rounded-md bg-muted text-[11px] font-bold">{initials(t.name)}</span>
              <span className="flex-1 truncate">{t.name}</span>
              {t.isDemo && <Badge variant="muted"><FlaskConical />Demo</Badge>}
              {t.id === auth.tenantId && <Check className="text-primary" />}
            </DropdownItem>
          ))}
          {auth.user.role === "agency_admin" && (
            <>
              <DropdownSeparator />
              <DropdownItem onSelect={() => setOpen(true)}>
                <Plus /> Add a brand
              </DropdownItem>
            </>
          )}
        </DropdownContent>
      </Dropdown>
      <NewBrandDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const [m, setM] = React.useState(false);
  React.useEffect(() => setM(true), []);
  const opts = [
    { k: "light", icon: Sun },
    { k: "dark", icon: Moon },
    { k: "system", icon: Monitor },
  ];
  return (
    <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5" role="radiogroup" aria-label="Theme">
      {opts.map(({ k, icon: I }) => (
        <button key={k} role="radio" aria-checked={m && theme === k} aria-label={k} onClick={() => setTheme(k)}
          className={cn("grid size-7 place-items-center rounded-md text-muted-foreground transition", m && theme === k && "bg-card text-foreground shadow-sm")}>
          <I className="size-3.5" />
        </button>
      ))}
    </div>
  );
}

function SidebarBody({ auth, onNavigate }: { auth: ShellAuth; onNavigate?: () => void }) {
  const path = usePathname();
  const client = auth.user.role === "client_user";
  const router = useRouter();
  async function logout() {
    const r = await api.post<{ to?: string; signout?: string }>("/api/auth/logout").catch(() => null);
    if (r?.signout) await fetch(r.signout, { method: "POST" }).catch(() => null); // ends the Apps Dashboard's sign-in too
    if (r?.to) return window.location.assign(r.to);
    router.push("/login");
    router.refresh();
  }
  return (
    <div className="flex h-full flex-col gap-4 p-4">
      <Link href="/overview" onClick={onNavigate} className="px-1 pt-1"><Logo /></Link>
      <TenantSwitcher auth={auth} onDone={onNavigate} />
      {client && (
        <div className="flex items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-xs font-semibold text-muted-foreground" role="note">
          <Eye className="size-4" /> Client view · read only
        </div>
      )}
      <nav className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1" aria-label="Main">
        {NAV.filter((n) => (client ? "forClients" in n : !("adminOnly" in n) || auth.user.role === "agency_admin")).map((n, i) => {
          const active = path === n.href || path.startsWith(n.href + "/");
          return (
            <React.Fragment key={n.href}>
              {"section" in n && n.section && <div className="px-3 pb-1 pt-3 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground/80">{n.section}</div>}
              <Link href={n.href} onClick={onNavigate}
                className={cn("group relative flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold transition", active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}
                aria-current={active ? "page" : undefined}>
                {active && <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full" style={{ background: n.accent }} />}
                <n.icon className="size-[18px]" style={{ color: active ? n.accent : undefined }} />
                {n.label}
                {"flagship" in n && n.flagship && <span className="brand-gradient ml-auto rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">5 labs</span>}
              </Link>
            </React.Fragment>
          );
        })}
      </nav>
      <div className="flex items-center gap-3 rounded-xl border bg-card p-2.5">
        <span className="brand-gradient grid size-9 place-items-center rounded-full text-xs font-bold text-white">{initials(auth.user.name)}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{auth.user.name}</p>
          <p className="truncate text-xs text-muted-foreground">{client ? "client" : auth.user.role.replace("_", " ")}</p>
        </div>
        <button onClick={logout} className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Sign out" title="Sign out">
          <LogOut className="size-4" />
        </button>
      </div>
      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] text-muted-foreground">Appearance</span>
        <ThemeToggle />
      </div>
    </div>
  );
}

export function AppShell({ auth, children }: { auth: ShellAuth; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const pathname = usePathname();
  // Every page resets when the brand changes — except the brief, whose own first save creates the brand.
  const mainKey = pathname.startsWith("/brief") ? "brief" : auth.tenantId ?? "none";
  const active = auth.tenants.find((t) => t.id === auth.tenantId);
  // A client sees only the pages meant for them (their data calls are refused anyway: clientMay in server/portal).
  const clientMiss = auth.user.role === "client_user" && !NAV.some((n) => "forClients" in n && (pathname === n.href || pathname.startsWith(n.href + "/")));
  return (
    <ShellCtx.Provider value={auth}><ClientCtx.Provider value={auth.user.role === "client_user"}>
      <div className="flex min-h-dvh">
        <aside className="sticky top-0 hidden h-dvh w-[272px] shrink-0 border-r bg-sidebar lg:block">
          <SidebarBody auth={auth} />
        </aside>
        <Sheet open={open} onOpenChange={setOpen} title="Navigation">
          <SidebarBody auth={auth} onNavigate={() => setOpen(false)} />
        </Sheet>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background/80 px-4 py-3 backdrop-blur lg:hidden">
            <button onClick={() => setOpen(true)} className="rounded-lg p-2 hover:bg-muted" aria-label="Open navigation"><Menu className="size-5" /></button>
            <Logo compact />
            <span className="truncate text-sm font-semibold">{active?.name ?? "Brand Measurement Manager"}</span>
          </header>
          {active?.isDemo && (
            <div className="border-b bg-secondary/60 px-4 py-1.5 text-center text-xs font-medium text-secondary-foreground">
              <FlaskConical className="mr-1 inline size-3.5" /> You're viewing <b>demo data</b> for a sample brand. Numbers are synthetic but flow through the real pipeline.
            </div>
          )}
          <main key={mainKey} className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {clientMiss ? (
              <div className="mx-auto max-w-md py-16 text-center" role="note">
                <h1 className="font-display text-xl font-bold">This page is not part of the client view</h1>
                <p className="mt-2 text-sm text-muted-foreground">Your agency keeps it for its own team. Pick a page from the menu.</p>
              </div>
            ) : children}
          </main>
        </div>
      </div>
      <ErrorWatch admin={auth.user.role === "agency_admin"} />
    </ClientCtx.Provider></ShellCtx.Provider>
  );
}
