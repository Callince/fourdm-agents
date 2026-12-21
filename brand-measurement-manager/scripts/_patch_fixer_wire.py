"""One-off: wire the Code Fixer into an app (nav, theme colour, pop-up mount, error capture). Run from the app root.
Idempotent: every step is skipped when already applied. Prints what it did and what it could not find."""
import pathlib, re, sys

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
done, missed = [], []

def edit(rel, fn, label):
    p = root / rel
    if not p.exists():
        missed.append(f"{label}: {rel} not found"); return
    s = p.read_text(); n = fn(s)
    if n is None: missed.append(f"{label}: anchor not found in {rel}")
    elif n == s: done.append(f"{label}: already in place")
    else: p.write_text(n); done.append(f"{label}: ok")

# 1. navigation
def nav(s):
    if '"/fixer"' in s: return s
    m = re.search(r'import \{([^}]*)\} from "lucide-react";', s)
    a = s.find('  { href: "/settings"')
    if not m or a < 0: return None
    if "Wrench" not in m.group(1): s = s.replace(m.group(0), f'import {{{m.group(1).rstrip()}, Wrench }} from "lucide-react";'.replace(",,", ","))
    a = s.find('  { href: "/settings"')
    return s[:a] + '  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },\n' + s[a:]
edit("src/components/shell/nav.ts", nav, "navigation entry")

# 2. theme colour (light and dark blocks both define --m-settings)
def css(s):
    if "--m-fixer" in s: return s
    hits = list(re.finditer(r"^(\s*)--m-settings:\s*[^;]+;\n", s, re.M))
    if not hits: return None
    cols = ["#ea580c", "#fb923c"]
    for i, h in reversed(list(enumerate(hits))):
        s = s[:h.end()] + f"{h.group(1)}--m-fixer: {cols[min(i, 1)]};\n" + s[h.end():]
    return s
edit("src/app/globals.css", css, "theme colour")

# 3. pop-up mount in the shell
def shell(s):
    if "ErrorWatch" in s: return s
    a = s.find("    </ShellCtx.Provider>")
    imp = s.find('import { NAV } from "./nav";')
    if a < 0 or imp < 0: return None
    s = s[:a] + '      <ErrorWatch admin={auth.user.role === "agency_admin"} />\n' + s[a:]
    return s.replace('import { NAV } from "./nav";', 'import { NAV } from "./nav";\nimport { ErrorWatch } from "@/components/fixer/error-watch";')
edit("src/components/shell/app-shell.tsx", shell, "pop-up mount")

# 4. server: unexpected API failures go to the inbox
def http(s):
    if "recordError" in s: return s
    old = "  console.error(`[api ${requestId}]`, e);\n"
    if old not in s or "export function errorResponse(e: unknown, requestId: string)" not in s: return None
    s = s.replace("export function errorResponse(e: unknown, requestId: string)", "export function errorResponse(e: unknown, requestId: string, req?: NextRequest)")
    s = s.replace(old, old + "  if (!req?.nextUrl.pathname.startsWith(\"/api/fixer\")) recordError({ source: \"server\", where: req ? `${req.method} ${req.nextUrl.pathname}` : `request ${requestId}`, message: (e as Error)?.message ?? String(e), stack: (e as Error)?.stack ?? null });\n")
    s = s.replace("return errorResponse(e, id);", "return errorResponse(e, id, req);")
    return s.replace('import { getAuth, type Auth } from "./auth";', 'import { getAuth, type Auth } from "./auth";\nimport { recordError } from "./fixer/store";')
edit("src/server/http.ts", http, "API error capture")

# 5. server: anything that escapes every handler
def instr(s):
    if "fixer/store" in s: return s
    a = s.find('  if (process.env.NEXT_RUNTIME === "nodejs") {\n')
    if a < 0: return None
    a += len('  if (process.env.NEXT_RUNTIME === "nodejs") {\n')
    add = ('    const { recordError } = await import("./server/fixer/store");\n'
           '    const g = globalThis as unknown as { __fixerHooks?: boolean };\n'
           '    if (!g.__fixerHooks) {\n'
           '      g.__fixerHooks = true;\n'
           '      process.on("unhandledRejection", (r) => void recordError({ source: "server", where: "background task", message: (r as Error)?.message ?? String(r), stack: (r as Error)?.stack ?? null }));\n'
           '      process.on("uncaughtExceptionMonitor", (e) => void recordError({ source: "server", where: "uncaught exception", message: e.message, stack: e.stack ?? null }));\n'
           '    }\n')
    return s[:a] + add + s[a:]
edit("src/instrumentation.ts", instr, "process-level capture")

# 6. browser: the page error boundary reports, and offers the fixer
def boundary(s):
    if "reportClientError" in s: return s
    if 'import { ErrorState } from "@/components/ui/states";' not in s or "  return (" not in s: return None
    s = s.replace('import { ErrorState } from "@/components/ui/states";', 'import * as React from "react";\nimport Link from "next/link";\nimport { ErrorState } from "@/components/ui/states";\nimport { reportClientError } from "@/components/fixer/error-watch";')
    s = s.replace("  return (", "  React.useEffect(() => {\n    reportClientError(error.message || \"A screen failed to render\", error.stack, typeof window !== \"undefined\" ? window.location.pathname : \"\");\n  }, [error]);\n  return (", 1)
    a = s.rfind("    </div>")
    return s[:a] + '      <p className="mt-3 text-center text-sm text-muted-foreground">This error has been sent to the <Link href="/fixer?tab=errors" className="font-semibold text-primary underline">Code Fixer</Link>, where it can be diagnosed and corrected.</p>\n' + s[a:]
edit("src/app/(app)/error.tsx", boundary, "error boundary")

# 7. agents: a failed agent run
def pipeline(s):
    if "recordError" in s: return s
    m = re.search(r"\n(\s*)await save\(`, status = 'error', finished_at = now\(\), error = \$3", s)
    imp = re.search(r'^import [^\n]+\n', s, re.M)
    if not m or not imp: return None
    line = f"\n{m.group(1)}recordError({{ source: \"agent\", where: `agent run`, message: (e as Error).message, stack: (e as Error).stack ?? null }});"
    s = s[:m.start()] + line + s[m.start():]
    last = list(re.finditer(r'^import [^\n]+;\n', s, re.M))[-1]
    return s[:last.end()] + 'import { recordError } from "../fixer/store";\n' + s[last.end():]
edit("src/server/agents/pipeline.ts", pipeline, "agent failure capture")

print("\n".join(["DONE"] + [f"  {d}" for d in done] + (["NOT APPLIED"] + [f"  {m}" for m in missed] if missed else [])))
