"""One-off patch: the document list refreshes with the campaign id it was uploaded to; the brand switcher
updates after the brief creates a brand."""
import io

p = "src/app/(app)/brief/page.tsx"
s = io.open(p, encoding="utf-8").read()
pairs = [
    ("docs: Doc[]; onChange: () => void; accept: string;", "docs: Doc[]; onChange: (campaignId?: string) => void; accept: string;"),
    ('''    setBusy(null);
    onChange();
  }
  async function remove(id: string) {''',
     '''    setBusy(null);
    onChange(id); // pass the id: on a first upload this component's props still predate the saved brief
  }
  async function remove(id: string) {'''),
    ('''      if (r.switchedBrand) {
        ownSwitch.current = true;
        router.refresh();
      }
      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);''',
     '''      window.history.replaceState(null, "", `/brief?c=${r.campaign.id}`);
      if (r.switchedBrand) {
        ownSwitch.current = true;
        // After the URL update has settled, so the refresh (which redraws the brand switcher) is not dropped.
        setTimeout(() => router.refresh(), 150);
      }'''),
]
for a, b in pairs:
    assert a in s, a[:60]
    s = s.replace(a, b, 1)
n = s.count("onChange={() => loadDocs()}")
assert n == 2, n
s = s.replace("onChange={() => loadDocs()}", "onChange={(id) => loadDocs(id)}")
io.open(p, "w", encoding="utf-8").write(s)
print("patched")
