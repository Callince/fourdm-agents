"""One-off patch: brief form survives the brand switch its own save causes; legacy .doc/.rtf accepted;
a workspace with no brand can open Overview."""
import io

def edit(path, pairs):
    s = io.open(path, encoding="utf-8").read()
    for a, b in pairs:
        assert a in s, "anchor not found in %s: %s" % (path, a[:70])
        s = s.replace(a, b, 1)
    io.open(path, "w", encoding="utf-8").write(s)

# 1. The shell remounts <main> when the brand changes. The brief form changes the brand itself
#    (first save creates it) — remounting there wiped the form and orphaned the upload in flight.
edit("src/components/shell/app-shell.tsx", [
    ('''export function AppShell({ auth, children }: { auth: ShellAuth; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);''',
     '''export function AppShell({ auth, children }: { auth: ShellAuth; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const pathname = usePathname();
  // Every page resets when the brand changes — except the brief, whose own first save creates the brand.
  const mainKey = pathname.startsWith("/brief") ? "brief" : auth.tenantId ?? "none";'''),
    ('<main key={auth.tenantId ?? "none"} ', '<main key={mainKey} '),
])

edit("src/app/(app)/brief/page.tsx", [
    ('import { useCampaign, type CampaignLite } from "@/lib/campaign";',
     'import { useCampaign, type CampaignLite } from "@/lib/campaign";\nimport { useShell } from "@/components/shell/app-shell";'),
    ('''  const [custom, setCustom] = React.useState("");
''',
     '''  const [custom, setCustom] = React.useState("");
  // The brand can change under this page two ways: our own save created it (keep the form exactly as it
  // is), or the user picked another brand in the switcher (load that brand's brief from scratch).
  const shell = useShell();
  const ownSwitch = React.useRef(false);
  const seenTenant = React.useRef(shell.tenantId);
  React.useEffect(() => {
    if (seenTenant.current === shell.tenantId) return;
    seenTenant.current = shell.tenantId;
    if (ownSwitch.current) {
      ownSwitch.current = false;
      reload();
    } else window.location.assign("/brief");
  }, [shell.tenantId, reload]);
'''),
    ('''      if (r.switchedBrand) router.refresh();
      if (isNew) window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);''',
     '''      if (r.switchedBrand) {
        ownSwitch.current = true;
        router.refresh();
      }
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);'''),
    ('accept=".docx,.pptx,.pdf,.xlsx" title="Drop documents here, or click to choose" body=".docx, .pptx, .pdf or .xlsx — up to 30 MB each"',
     'accept=".docx,.doc,.rtf,.pptx,.pdf,.xlsx,.csv,.txt" title="Drop documents here, or click to choose" body="Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) — up to 30 MB each"'),
    ('''        const j = await res.json().catch(() => null);
        if (!res.ok) throw new Error(j?.error?.message ? `${j.error.message}${j.error.hint ? ` — ${j.error.hint}` : ""}` : `Upload failed (${res.status})`);''',
     '''        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.document) throw new Error(j?.error?.message ? `${file.name}: ${j.error.message}${j.error.hint ? ` — ${j.error.hint}` : ""}` : `${file.name}: upload failed (HTTP ${res.status})`);'''),
    ('''    const id = await ensure();
    if (!id) return;
    for (const file of Array.from(files)) {''',
     '''    const list = Array.from(files); // copy first: the input is cleared while the brief is being saved
    const id = await ensure();
    if (!id) {
      toast.error("The file was not uploaded because the brief could not be saved yet", { description: "Enter the brand name (and fix any field marked in red), then add the file again." });
      return;
    }
    for (const file of list) {'''),
])

edit("src/server/documents.ts", [
    ('const ALLOWED = new Set([".docx", ".pptx", ".pdf", ".xlsx", ".xlsm", ".csv"]);',
     'const ALLOWED = new Set([".docx", ".doc", ".rtf", ".pptx", ".pdf", ".xlsx", ".xlsm", ".csv", ".txt"]);'),
    ('throw bad(`${ext || "This file type"} isn\'t supported`, "Upload a .docx, .pptx, .pdf or .xlsx file.");',
     'throw bad(`${ext || "This file type"} isn\'t supported`, ext === ".ppt" || ext === ".xls" ? `Save it as ${ext}x and upload that.` : "Upload a Word (.docx, .doc), PowerPoint (.pptx), PDF or Excel (.xlsx) file.");'),
])

edit("python/pcm/docs/__init__.py", [
    ('''READERS = {".docx": _docx,''',
     '''def _legacy_word(path):
    """.doc / .rtf: python-docx cannot read these. macOS ships `textutil`, which converts them to
    plain text exactly; elsewhere the user is told to save as .docx."""
    import shutil, subprocess
    tool = shutil.which("textutil") or ("/usr/bin/textutil" if os.path.exists("/usr/bin/textutil") else None)
    if not tool:
        raise ValueError("This is an older Word format (.doc). Open it in Word and save it as .docx, then upload that.")
    r = subprocess.run([tool, "-convert", "txt", "-stdout", path], capture_output=True, timeout=60)
    if r.returncode != 0:
        raise ValueError("This .doc file could not be read (%s). Open it in Word and save it as .docx." % (r.stderr.decode("utf-8", "ignore").strip()[:120] or "conversion failed"))
    return r.stdout.decode("utf-8", "ignore"), [], {"converted_with": "textutil"}


READERS = {".doc": _legacy_word, ".rtf": _legacy_word, ".docx": _docx,'''),
    ('''    text, tables, meta = READERS[ext](path)''',
     '''    try:
        text, tables, meta = READERS[ext](path)
    except ValueError:
        raise
    except Exception as e:
        # A file whose contents do not match its extension (a .doc renamed .docx, a password-protected
        # or damaged file) fails deep inside the reader — say what it means instead.
        kind = {".docx": "Word", ".pptx": "PowerPoint", ".xlsx": "Excel", ".xlsm": "Excel", ".pdf": "PDF"}.get(ext, "this")
        if ext == ".docx":
            try:
                text, tables, meta = _legacy_word(path)
            except Exception:
                raise ValueError("This file is not a readable %s document (%s). If it is password-protected, remove the password; if it is an older .doc, save it as .docx." % (kind, type(e).__name__))
        else:
            raise ValueError("This file is not a readable %s document (%s). If it is password-protected, remove the password and upload it again." % (kind, type(e).__name__))'''),
])

edit("src/app/api/overview/route.ts", [
    ('import { tenantRoute } from "@/server/http";', 'import { authed } from "@/server/http";'),
    ('''export const GET = tenantRoute(async ({ auth }) => {
  const t = auth.tenantId;''',
     '''export const GET = authed(async ({ auth }) => {
  // A new workspace has no brand yet: an empty overview that points at the brief, not an error.
  if (!auth.tenantId)
    return { brand: null, llm: { off: process.env.PCM_LLM === "off", openrouter: false, anthropic: false }, demo: demoSeedStatus(auth.agencyId),
      data: { ads: 0, spend: null, ga4: 0, gsc: 0, model_status: null, model_acc: null, scored: 0, snap: null }, connections: { ready: 0, total: 0, list: [] }, campaigns: [] };
  const t = auth.tenantId;'''),
])
print("patched")
