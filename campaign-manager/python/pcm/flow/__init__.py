"""Audience flow — what a visitor has to be able to do on the site, and what visitors actually do.

    flow_site   {brand_url, landing_url?, entries: [{url, segments: [..], goal?}], demo?, max_steps?, budget_s?}
                Scrapy maps the site (pages, kinds, forms, tags). Selenium then walks each entry page the way a phone
                visitor would: load it, read what is on the first screen, follow the main call to action, and stop at
                the lead form. Forms are NEVER submitted and nothing is typed into them.
    flow_live   {rows, segments: [{id, name, channels[], source_contains[], campaign_contains[], entry_paths[]}], start_date?}
                pandas over GA4 rows: for each audience segment, where its sessions really enter the site, how much of
                it follows the designed entry, and how each entry page engages and converts.
"""
import json
import os
import threading
import time
from urllib.parse import urljoin, urlparse

from pcm.util import log

GOAL = r"book|test ?ride|enquir|inquir|quote|price|callback|call back|buy|order|apply|register|sign ?up|contact|dealer|reserve|schedule|demo|brochure|download|whatsapp|get started|claim|offer"

JS_FACTS = r"""
const vh = innerHeight, vw = innerWidth;
const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity || 1) > 0.05; };
const txt = el => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 90);
const fixed = el => { for (let e = el; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
const CTA = new RegExp(arguments[0] + '|know more|learn more|explore|view|find|locate|start|try|subscribe|submit|send|next|continue', 'i');
const clickables = [...document.querySelectorAll('a[href],button,input[type=submit],[role=button]')].filter(vis).map(el => { const r = el.getBoundingClientRect(); const t = txt(el);
  return { text: t, href: el.href || '', tag: el.tagName.toLowerCase(), top: Math.round(r.top + scrollY), above: r.top < vh && r.bottom > 0, fixed: fixed(el), w: Math.round(r.width), h: Math.round(r.height), cta: CTA.test(t) }; }).filter(x => x.text);
const forms = [...document.querySelectorAll('form')].filter(vis).map(f => { const r = f.getBoundingClientRect();
  const fields = [...f.querySelectorAll('input,select,textarea')].filter(i => i.type !== 'hidden' && i.type !== 'submit' && i.type !== 'button' && vis(i));
  const sub = f.querySelector('button[type=submit],input[type=submit],button:not([type])');
  return { top: Math.round(r.top + scrollY), above: r.top < vh, action: f.getAttribute('action') || '', submit: sub ? txt(sub) : '',
    fields: fields.map(i => ({ name: (i.name || i.id || i.placeholder || '').slice(0, 40), type: (i.type || i.tagName).toLowerCase(), required: !!i.required })),
    consent: /consent|agree|privacy|terms|authori[sz]e/i.test(f.innerText || ''), hidden_utm: [...f.querySelectorAll('input[type=hidden]')].some(i => /utm|gclid|fbclid|source|campaign/i.test(i.name || '')) }; });
const n = performance.getEntriesByType('navigation')[0] || {};
const res = performance.getEntriesByType('resource');
const body = (document.body && document.body.innerText) || '';
const h1 = [...document.querySelectorAll('h1')].filter(vis).map(txt);
const firstScreen = [...document.querySelectorAll('h1,h2,h3,p,li,span,a,button')].filter(el => { if (!vis(el)) return false; const r = el.getBoundingClientRect(); return r.top < vh && r.bottom > 0; }).map(txt).filter(Boolean);
return {
  url: location.href, title: document.title.slice(0, 160), h1, viewport_meta: !!document.querySelector('meta[name=viewport]'), overflow_x: document.documentElement.scrollWidth > vw + 6,
  screen: { w: vw, h: vh }, page_height: document.documentElement.scrollHeight, screens_long: Math.round(document.documentElement.scrollHeight / vh * 10) / 10,
  timing: { ttfb_ms: Math.round(n.responseStart || 0), dom_ready_ms: Math.round(n.domContentLoadedEventEnd || 0), load_ms: Math.round(n.loadEventEnd || 0), requests: res.length, transfer_kb: Math.round(res.reduce((s, r) => s + (r.transferSize || 0), 0) / 1024) },
  first_screen_text: [...new Set(firstScreen)].join(' | ').slice(0, 700), words: body.split(/\s+/).filter(Boolean).length,
  ctas: clickables.filter(c => c.cta).slice(0, 40), cta_above_fold: clickables.filter(c => c.cta && c.above).map(c => c.text).slice(0, 6), sticky_cta: clickables.some(c => c.cta && c.fixed),
  small_tap_targets: clickables.filter(c => c.cta && (c.h < 36 || c.w < 36)).length, forms,
  tel_links: document.querySelectorAll('a[href^="tel:"]').length, whatsapp_links: document.querySelectorAll('a[href*="wa.me"],a[href*="api.whatsapp.com"],a[href*="whatsapp://"]').length,
  chat_widget: !!document.querySelector('[id*=chat i],[class*=chat-widget i],iframe[src*=tawk],iframe[src*=intercom],iframe[src*=freshchat],iframe[src*=zendesk],[class*=whatsapp-widget i]'),
  has_price: /(₹|rs\.?|inr|\$)\s?[\d,]{3,}/i.test(body), has_offer: /offer|discount|cashback|exchange bonus|emi|finance|% off/i.test(body), has_proof: /review|testimonial|rated|★|customers? (say|love)|award|trusted by|warranty/i.test(body),
  has_faq: /faq|frequently asked/i.test(body), videos: document.querySelectorAll('video,iframe[src*=youtube],iframe[src*=vimeo]').length, images: document.images.length,
  globals: { ga4_gtag: typeof window.gtag === 'function', gtm_datalayer: Array.isArray(window.dataLayer), meta_pixel: typeof window.fbq === 'function', tiktok: typeof window.ttq !== 'undefined', clarity: typeof window.clarity === 'function', hotjar: typeof window.hj === 'function' },
  privacy_link: [...document.querySelectorAll('a[href]')].some(a => /privacy/i.test(a.innerText + a.href)),
};
"""


def _mobile_driver():
    from pcm.crawl.render import chrome_binary
    if os.environ.get("PCM_NO_SELENIUM") == "1":
        return None, "Selenium is switched off (PCM_NO_SELENIUM=1)"
    binary = chrome_binary()
    if not binary:
        return None, "Chrome is not installed on this machine, so the journeys could not be walked in a browser"
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
    except Exception as e:
        return None, "Selenium is not importable (%s)" % e
    o = Options()
    o.binary_location = binary
    for a in ("--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=412,915", "--disable-dev-shm-usage", "--disable-extensions", "--mute-audio", "--lang=en-IN",
              "--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"):
        o.add_argument(a)
    o.page_load_strategy = "normal"
    try:
        d = webdriver.Chrome(options=o)
        d.set_page_load_timeout(40)
        d.set_script_timeout(20)
        try:  # a true phone viewport (the window alone keeps a desktop layout on some sites)
            d.execute_cdp_cmd("Emulation.setDeviceMetricsOverride", {"width": 412, "height": 915, "deviceScaleFactor": 2.6, "mobile": True})
        except Exception:
            pass
        return d, None
    except Exception as e:
        return None, "Chrome could not be started by Selenium (%s)" % str(e).split("\n")[0][:200]


def _lead_form(forms):
    for f in forms or []:
        if any(x["type"] in ("tel", "email") or any(k in x["name"].lower() for k in ("phone", "mobile", "email", "contact")) for x in f["fields"]):
            return f
    return None


def _same_site(a, b):
    ha, hb = urlparse(a).netloc.lower().replace("www.", ""), urlparse(b).netloc.lower().replace("www.", "")
    return ha == hb or ha.endswith("." + hb) or hb.endswith("." + ha)


def walk(driver, entry, goal, max_steps=4, deadline=None):
    """Follow the main call to action from the entry page until a lead form is on screen. → journey dict"""
    import re
    from pcm.crawl.parse import detect_tracking, looks_blocked
    from pcm.crawl.render import robots_allows
    goal_rx = re.compile(goal or GOAL, re.I)
    steps, seen, cur, notes = [], set(), entry, []
    reached = None
    for n in range(max_steps):
        if deadline and time.time() > deadline:
            notes.append("stopped at the time budget")
            break
        key = cur.split("#")[0].rstrip("/")
        if key in seen:
            break
        seen.add(key)
        if not robots_allows(cur):
            notes.append("robots.txt disallows %s — not opened" % cur)
            break
        t0 = time.time()
        try:
            driver.get(cur)
            time.sleep(1.5)
            html = driver.page_source or ""
            if looks_blocked(html) and len(html) < 60000:
                notes.append("%s answered with a bot/captcha wall — not bypassed" % cur)
                break
            f = driver.execute_script(JS_FACTS, GOAL)
        except Exception as e:
            notes.append("could not open %s (%s)" % (cur, type(e).__name__))
            break
        f["step"], f["requested_url"], f["wall_s"] = n + 1, cur, round(time.time() - t0, 1)
        f["tracking_tags"] = sorted(detect_tracking(html).keys())
        try:
            f["console_errors"] = len([l for l in driver.get_log("browser") if l.get("level") == "SEVERE"])
        except Exception:
            f["console_errors"] = None
        lf = _lead_form(f["forms"])
        f["lead_form"] = lf
        steps.append(f)
        log("  step %d: %s — %s%s" % (n + 1, f["url"][:90], ("lead form with %d fields" % len(lf["fields"])) if lf else "no lead form", "" if lf else ", %d calls to action" % len(f["ctas"])))
        if lf:
            reached = n + 1
            break
        # Choose what a motivated visitor would tap: a goal-worded call to action, the higher on the page the better.
        best, score = None, 0
        for c in f["ctas"]:
            h = c.get("href") or ""
            if not h.startswith("http") or not _same_site(h, cur) or h.split("#")[0].rstrip("/") in seen:
                continue
            s = (6 if goal_rx.search(c["text"]) else 0) + (3 if c["above"] else 0) + (2 if c["fixed"] else 0) + (1 if c["tag"] == "button" else 0) - min(3, c["top"] / 3000.0)
            if s > score:
                best, score = c, s
        if not best or score < 3:
            notes.append("no clear next step from %s: nothing on the page reads as the call to action for this goal" % f["url"])
            break
        f["next_click"] = {"text": best["text"], "href": best["href"], "above_fold": best["above"]}
        cur = best["href"]
    return {"entry": entry, "steps": steps, "reached_form": reached is not None, "steps_to_form": reached, "notes": notes,
            "call_or_whatsapp_only": reached is None and any(s["tel_links"] or s["whatsapp_links"] for s in steps)}


def _serve_fixture(man, base):
    """Demo brand: serve the bundled synthetic site on localhost so the browser walks real pages."""
    import http.server
    import socketserver
    routes = {}
    for e in man["brand"]:
        routes[urlparse(e["url"]).path.rstrip("/") or "/"] = os.path.join(base, e["file"])

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            p = urlparse(self.path).path.rstrip("/") or "/"
            fpath = routes.get(p)
            if not fpath:
                self.send_response(404)
                self.end_headers()
                return
            data = open(fpath, "rb").read()
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, "http://127.0.0.1:%d" % srv.server_address[1]


def site(inp):
    from pcm.crawl import FIXTURES, crawl_site, load_fixture_pages
    brand_url = (inp.get("brand_url") or "").strip()
    entries = [e for e in (inp.get("entries") or []) if e.get("url")]
    budget = int(inp.get("budget_s") or 240)
    t0 = time.time()
    out = {"read_at": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), "gaps": [], "notes": [], "device": "phone (412 × 915, Android Chrome), images loaded"}
    srv, rebase, origin = None, None, None
    if inp.get("demo"):
        base = os.path.join(FIXTURES, "voltra")
        with open(os.path.join(base, "manifest.json"), encoding="utf-8") as f:
            man = json.load(f)
        pages = load_fixture_pages(man["brand"], base)
        method = "fixture"
        origin = "%s://%s" % (urlparse(man["brand_url"]).scheme, urlparse(man["brand_url"]).netloc)
        srv, rebase = _serve_fixture(man, base)
        out["notes"].append("Demo brand: the bundled synthetic site was served locally and walked in the browser.")
    else:
        log("Mapping the site with Scrapy: %s" % brand_url)
        r = crawl_site([u for u in [brand_url, inp.get("landing_url")] if u], max_pages=int(inp.get("max_pages") or 30), budget_s=min(90, budget // 3), label="site", selenium=False)
        pages, method = r["pages"], r["method"]
        out["gaps"].extend(r["gaps"])
        out["notes"].extend(r["notes"])
    out["site"] = {"method": method, "pages": [{"url": p.get("url"), "kind": p.get("kind"), "title": (p.get("title") or "")[:120], "forms": len(p.get("forms") or []), "words": p.get("word_count"),
                                                "tracking": sorted((p.get("tracking") or {}).keys()), "h1": (p.get("h1") or [])[:1]} for p in pages[:60]]}
    urls = [p.get("url") or "" for p in pages]
    out["site"]["has_thank_you_page"] = any(any(k in u.lower() for k in ("thank", "success", "confirm")) for u in urls)
    out["site"]["has_privacy_page"] = any("privacy" in u.lower() for u in urls)

    if inp.get("map_only") or not entries:
        if srv:
            srv.shutdown()
        out["browser"], out["journeys"], out["seconds"] = {"ok": False, "error": "not requested"}, [], round(time.time() - t0, 1)
        return out
    driver, err = _mobile_driver()
    out["browser"] = {"ok": driver is not None, "error": err}
    journeys = []
    if not driver:
        out["gaps"].append("The journeys were not walked in a browser — %s." % err)
    else:
        try:
            deadline = t0 + budget
            for e in entries[:8]:
                url = e["url"]
                if rebase:  # demo: same path on the local copy
                    u = urlparse(url)
                    url = rebase + (u.path or "/")
                log("Walking the journey from %s (%s)" % (e["url"], ", ".join(e.get("segments") or [])[:120]))
                j = walk(driver, url, e.get("goal"), int(inp.get("max_steps") or 4), deadline)
                if rebase:  # report the brand's own addresses, not the local copy's
                    blob = json.dumps(j).replace(rebase, origin)
                    j = json.loads(blob)
                j["entry"], j["segments"] = e["url"], e.get("segments") or []
                journeys.append(j)
                if time.time() > deadline:
                    out["gaps"].append("The browser time budget ended before every entry page was walked.")
                    break
        finally:
            try:
                driver.quit()
            except Exception:
                pass
    if srv:
        srv.shutdown()
    out["journeys"] = journeys
    out["seconds"] = round(time.time() - t0, 1)
    return out


# ───────────────────────── live: designed flow vs what GA4 shows ─────────────────────────

def _path(u):
    u = str(u or "").strip()
    if u.startswith("http"):
        u = urlparse(u).path
    u = u.split("?")[0].split("#")[0].rstrip("/")
    return u or "/"


def live(inp):
    import pandas as pd
    df = pd.DataFrame(inp.get("rows") or [])
    segs = inp.get("segments") or []
    if df.empty:
        return {"has_data": False, "note": "No GA4 rows are stored for this brand yet. Connect GA4 and pull data; live intelligence starts as soon as sessions arrive."}
    for c in ("sessions", "engaged_sessions", "views", "leads", "key_events"):
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0) if c in df else 0.0
    for c in ("channel", "source_medium", "campaign", "landing_page", "device"):
        df[c] = df[c].fillna("").astype(str) if c in df else ""
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df[df["date"].notna()]
    start = pd.to_datetime(inp.get("start_date")) if inp.get("start_date") else None
    df["path"] = df["landing_page"].map(_path)
    window = df[df["date"] >= start] if start is not None and (df["date"] >= start).any() else df[df["date"] >= df["date"].max() - pd.Timedelta(days=13)]
    since_start = start is not None and (df["date"] >= start).any()
    out = {"has_data": True, "window": {"from": window["date"].min().date().isoformat(), "to": window["date"].max().date().isoformat(), "days": int(window["date"].nunique()), "basis": "since the campaign started" if since_start else "the last 14 days (the campaign has not started, or no session since its start is stored)"}}

    def rates(g):
        s = float(g["sessions"].sum())
        return {"sessions": round(s), "engagement_rate": float(g["engaged_sessions"].sum() / s) if s else None, "lead_rate": float(g["leads"].sum() / s) if s else None,
                "leads": round(float(g["leads"].sum()), 1), "pages_per_session": float(g["views"].sum() / s) if s else None}
    site_all = rates(window)
    out["site"] = site_all
    low = lambda s: s.str.lower()
    taken = pd.Series(False, index=window.index)
    res, groups = [], {}
    for sg in segs:
        m = pd.Series(False, index=window.index)
        camp = [t.lower() for t in sg.get("campaign_contains") or [] if t]
        if camp:
            m = m | low(window["campaign"]).apply(lambda v: any(t in v for t in camp))
        matched_by = "campaign name" if m.any() else None
        if not m.any():
            ch = [c.lower() for c in sg.get("channels") or []]
            src = [t.lower() for t in sg.get("source_contains") or []]
            mc = low(window["channel"]).isin(ch) if ch else pd.Series(True, index=window.index)
            ms = low(window["source_medium"]).apply(lambda v: any(t in v for t in src)) if src else pd.Series(True, index=window.index)
            m = (mc & ms) if (ch or src) else m
            matched_by = "channel and source" if m.any() else None
        g = window[m]
        taken = taken | m
        entry = {_path(p) for p in sg.get("entry_paths") or []}
        r = {"id": sg.get("id"), "name": sg.get("name"), "matched_by": matched_by, "designed_entry": sorted(entry), **rates(g)}
        if g.empty:
            r["status"] = "no_traffic"
            r["reading"] = "No session in GA4 matches this segment yet."
            res.append(r)
            continue
        on = g[g["path"].isin(entry)]
        r["on_flow_share"] = float(on["sessions"].sum() / g["sessions"].sum()) if g["sessions"].sum() else None
        r["on_flow"] = rates(on)
        r["off_flow"] = rates(g[~g["path"].isin(entry)])
        pages = []
        for p, pg in g.groupby("path"):
            x = rates(pg)
            x.update(path=p, share=float(pg["sessions"].sum() / g["sessions"].sum()), designed=p in entry)
            pages.append(x)
        pages.sort(key=lambda x: -x["sessions"])
        r["entry_pages"] = pages[:8]
        dev = g.groupby("device")[["sessions", "engaged_sessions", "leads"]].sum()
        r["devices"] = [{"device": d, "share": float(v["sessions"] / g["sessions"].sum()), "engagement_rate": float(v["engaged_sessions"] / v["sessions"]) if v["sessions"] else None, "lead_rate": float(v["leads"] / v["sessions"]) if v["sessions"] else None} for d, v in dev.sort_values("sessions", ascending=False).head(4).iterrows()]
        daily = g.assign(on=g["path"].isin(entry)).groupby("date").apply(lambda d: float(d.loc[d["on"], "sessions"].sum() / d["sessions"].sum()) if d["sessions"].sum() else None)
        r["on_flow_daily"] = [{"date": i.date().isoformat(), "share": v} for i, v in daily.tail(21).items()]
        share = r["on_flow_share"] or 0
        best = max(pages, key=lambda x: (x["lead_rate"] or 0) if x["sessions"] >= max(30, 0.05 * r["sessions"]) else -1)
        r["best_converting_entry"] = {"path": best["path"], "lead_rate": best["lead_rate"], "designed": best["designed"]} if best["sessions"] >= max(30, 0.05 * r["sessions"]) else None
        deviations = []
        if share < 0.5:
            top_off = next((p for p in pages if not p["designed"]), None)
            deviations.append("Most of this segment (%.0f%%) is NOT entering on the designed page%s." % ((1 - share) * 100, (" — the largest other entry is %s with %.0f%% of its sessions" % (top_off["path"], top_off["share"] * 100)) if top_off else ""))
        if r["on_flow"]["sessions"] and r["off_flow"]["sessions"] and (r["off_flow"]["lead_rate"] or 0) > (r["on_flow"]["lead_rate"] or 0) * 1.25 and r["off_flow"]["sessions"] >= 50:
            deviations.append("Sessions that entered elsewhere convert better (%.2f%%) than those on the designed entry (%.2f%%)." % ((r["off_flow"]["lead_rate"] or 0) * 100, (r["on_flow"]["lead_rate"] or 0) * 100))
        if r["on_flow"]["sessions"] >= 50 and (r["on_flow"]["engagement_rate"] or 0) < 0.35:
            deviations.append("Only %.0f%% of sessions on the designed entry engage — the first screen is losing them." % ((r["on_flow"]["engagement_rate"] or 0) * 100))
        if r["on_flow"]["sessions"] >= 50 and (r["on_flow"]["pages_per_session"] or 0) < 1.25 and (r["on_flow"]["lead_rate"] or 0) < 0.01:
            deviations.append("Visitors on the designed entry see %.1f pages a session and under 1%% become leads — they are not taking the next step." % (r["on_flow"]["pages_per_session"] or 0))
        mob = next((d for d in r["devices"] if d["device"].lower() == "mobile"), None)
        desk = next((d for d in r["devices"] if d["device"].lower() == "desktop"), None)
        if mob and desk and mob["share"] > 0.5 and (desk["lead_rate"] or 0) > (mob["lead_rate"] or 0) * 1.6 and (desk["lead_rate"] or 0) > 0:
            deviations.append("Phones are %.0f%% of this segment but convert at %.2f%% against %.2f%% on desktop." % (mob["share"] * 100, (mob["lead_rate"] or 0) * 100, (desk["lead_rate"] or 0) * 100))
        r["deviations"] = deviations
        r["status"] = "on_flow" if share >= 0.5 and not deviations else "deviating"
        r["reading"] = ("The majority (%.0f%%) follows the designed entry." % (share * 100)) if share >= 0.5 else ("The majority does not follow the designed entry (%.0f%% do)." % (share * 100))
        key = (matched_by, tuple(sorted(g.index[:50])))
        groups.setdefault(key, []).append(sg.get("name"))
        res.append(r)
    out["segments"] = res
    # Segments that resolve to exactly the same sessions cannot be told apart in analytics.
    out["indistinguishable"] = [names for names in groups.values() if len(names) > 1]
    rest = window[~taken]
    out["other_traffic"] = {**rates(rest), "top_channels": [{"channel": c, "sessions": round(float(v))} for c, v in rest.groupby("channel")["sessions"].sum().sort_values(ascending=False).head(5).items()]}
    lp = []
    for p, pg in window.groupby("path"):
        x = rates(pg)
        if x["sessions"] >= max(30, 0.01 * site_all["sessions"]):
            x["path"] = p
            lp.append(x)
    lp.sort(key=lambda x: -x["sessions"])
    out["landing_pages"] = lp[:15]
    return out


COMMANDS = {"flow_site": site, "flow_live": live}
