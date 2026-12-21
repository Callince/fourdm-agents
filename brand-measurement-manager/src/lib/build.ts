/**
 * A tab opened before a new version went live still holds the old version's code. Mixing the two is a common cause of
 * "x is not a function" on a screen that works after a refresh. The tab remembers the build it loaded; when a screen or
 * a section fails and the server is on a newer build, the page reloads itself once instead of showing the error.
 */
let loaded: Promise<string> | null = null;
const ask = () => fetch("/api/build", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { id: "" })).then((j: { id?: string }) => String(j.id ?? "")).catch(() => "");

export function rememberBuild() {
  if (typeof window !== "undefined") loaded ??= ask();
}

/** True when it reloaded the page (the caller should render nothing more). Reloads at most once per build, so it can never loop. */
export async function reloadIfNewBuild(): Promise<boolean> {
  if (typeof window === "undefined" || !loaded) return false;
  const [mine, now] = await Promise.all([loaded, ask()]);
  if (!mine || !now || mine === now) return false;
  try {
    if (sessionStorage.getItem("bmm-reloaded-for") === now) return false;
    sessionStorage.setItem("bmm-reloaded-for", now);
  } catch { return false; }
  window.location.reload();
  return true;
}
