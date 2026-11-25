/* global BOOT */
// Audience+ first-party SDK. Plain ES2019, no dependencies.
// Served by /s/[key]/sdk.js, which wraps this file in a function that defines BOOT = { key, base, v }.
// Identity lives in an HttpOnly cookie that only the server reads; this script never sees it.
// Nothing is sent until the visitor makes a consent choice; with analytics refused, only an explicit
// lead-form submission (the visitor's own enquiry) is sent.

var w = window, d = document, loc = w.location;

var BASE = BOOT.base;
try {
  // Derive the base from where this script was actually served, so one build works for all three
  // deployments: this app's origin, the tenant's CNAME, or a same-origin rewrite such as
  // https://brand.example/ap/s/<key>/sdk.js. Keep the prefix before "/s/<key>/sdk.js" — taking only
  // the origin would send beacons to https://brand.example/c/... and miss the rewrite.
  if (d.currentScript && d.currentScript.src) {
    var u0 = new URL(d.currentScript.src);
    var i0 = u0.pathname.indexOf("/s/" + BOOT.key + "/");
    BASE = u0.origin + (i0 > 0 ? u0.pathname.slice(0, i0) : "");
  }
} catch (e) { /* keep BOOT.base */ }
var EP = BASE + "/c/" + BOOT.key;
var stubQ = (w.audience && w.audience.q) || [];
var noop = function () {};

var cfg = null, allowed = {}, consent = null, installed = false, reaffirmed = false;
var early = [], pending = [], queue = [], chain = Promise.resolve(), timer = 0, retryAt = 0, attempt = 0;
var page = null, listeners = [];
var FILE_RE = /\.(pdf|zip|docx?|xlsx?|pptx?|csv|txt|rtf|epub|dmg|exe|apk|mp3|mov|mp4)$/i;
var LEAD_FIELD = /name|phone|mobile|tel|whatsapp|email|city|town|state|region|pin|zip|post|model|product|vehicle|message|comment|query|notes|date|consent|lead_followup/i;
var ALWAYS = { identify: 1 };

// ───────────── small utilities ─────────────
function store(kind, k, v) {
  try {
    var s = kind === "l" ? w.localStorage : w.sessionStorage;
    if (v === undefined) return JSON.parse(s.getItem(k) || "null");
    if (v === null) s.removeItem(k); else s.setItem(k, JSON.stringify(v));
  } catch (e) { return null; }
  return null;
}
function uuid() {
  var c = w.crypto;
  if (c && c.randomUUID) { try { return c.randomUUID(); } catch (e) { /* insecure context */ } }
  var b = new Uint8Array(16), i, h = [];
  if (c && c.getRandomValues) c.getRandomValues(b); else for (i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  for (i = 0; i < 16; i++) h.push((b[i] + 256).toString(16).slice(1));
  h = h.join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
function assign(t) {
  for (var i = 1; i < arguments.length; i++) { var s = arguments[i]; if (s) for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k) && s[k] !== undefined && s[k] !== null && s[k] !== "") t[k] = s[k]; }
  return t;
}
function on(t, n, f, o) { t.addEventListener(n, f, o === undefined ? true : o); listeners.push([t, n, f, o]); }
// A site served under a sub-path can declare it (<meta name="audience:base" content="/shop">) so paths match the live site.
function base() { var m = d.querySelector('meta[name="audience:base"]'); var b = m ? m.getAttribute("content") || "" : ""; return /^\/[^?#]*[^/]$/.test(b) ? b : ""; }
function path() { var b = base(), p = loc.pathname; return b && p.indexOf(b) === 0 && (p.length === b.length || p[b.length] === "/") ? p.slice(b.length) || "/" : p; }
function clip(s, n) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 80); }
function label(el) {
  var t = el.getAttribute("data-audience-label") || el.getAttribute("aria-label") || el.getAttribute("title");
  if (!t) t = el.tagName === "INPUT" ? el.value : el.innerText || el.textContent;
  return clip(t, 60);
}
function closest(el, sel) { try { return el && el.closest ? el.closest(sel) : null; } catch (e) { return null; } }
var RESERVED = { event: 1, view: 1, change: 1, label: 1, ignore: 1, cta: 1, manual: 1, "lead-form": 1, page: 1, preferences: 1, search: 1 };
function declared(el) {
  var o = {};
  for (var i = 0; i < el.attributes.length; i++) {
    var a = el.attributes[i], n = a.name;
    if (n.indexOf("data-audience-") !== 0) continue;
    n = n.slice(14);
    if (RESERVED[n]) continue;
    var v = a.value;
    o[n.replace(/-/g, "_")] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : clip(v, 120);
  }
  return o;
}
function pageCtx() {
  var el = d.querySelector("[data-audience-page]"), o = {};
  if (el) o = declared(el);
  ["topic", "product"].forEach(function (k) {
    if (!o[k]) { var m = d.querySelector('meta[name="audience:' + k + '"]'); if (m) o[k] = clip(m.getAttribute("content"), 80); }
  });
  return o;
}

// ───────────── transport ─────────────
var entry = store("s", "_aud_entry");
var last = store("s", "_aud_last") || 0;
if (!entry || Date.now() - last > 30 * 60000) { entry = { url: loc.href, ref: d.referrer }; store("s", "_aud_entry", entry); }
function touch() { store("s", "_aud_last", Date.now()); }
touch();

function envelope(events) {
  var tz = "";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* ignore */ }
  return JSON.stringify({
    v: 1, sent_at: Date.now(), consent: consent || undefined, events: events,
    ctx: { url: loc.href, ref: d.referrer, entry_url: entry.url, entry_ref: entry.ref, lang: navigator.language, tz: tz, sw: w.screen ? w.screen.width : 0, base: base() || undefined }
  });
}
function post(url, body) {
  return fetch(url, { method: "POST", body: body, credentials: "include", keepalive: body.length < 60000, headers: { "content-type": "text/plain;charset=UTF-8" } });
}
function take() {
  var batch = [], size = 600;
  while (queue.length && batch.length < 100) {
    var s = JSON.stringify(queue[0]).length;
    if (batch.length && size + s > 60000) break;
    size += s; batch.push(queue.shift());
  }
  return batch;
}
function schedule(ms) {
  if (timer) return;
  timer = setTimeout(function () { timer = 0; flush(); }, ms == null ? 2000 : ms);
}
function backoff(batch, ra) {
  queue = batch.concat(queue);
  attempt++;
  if (attempt > 6) { persist(); attempt = 0; return; }
  var ms = ra ? ra * 1000 : Math.min(30000, 1000 * Math.pow(2, attempt - 1)) * (0.8 + Math.random() * 0.4);
  retryAt = Date.now() + ms;
  schedule(ms);
}
// Requests run one at a time so the first one's Set-Cookie (session, identity) reaches the next.
function sendBatch(batch, force) {
  var p = chain.then(function () {
    if (!force && Date.now() < retryAt) { queue = batch.concat(queue); schedule(retryAt - Date.now()); return null; }
    return post(EP + "/e", envelope(batch)).then(function (r) {
      if (r.status === 429 || r.status >= 500) { backoff(batch, Number(r.headers.get("retry-after")) || 0); return null; }
      attempt = 0;
      return r.json().catch(noop).then(function (j) {
        if (j && j.reasons && j.reasons.cookie_blocked && !reaffirmed && consent && consent.analytics) {
          // The identity cookie went missing (cleared, or expired): re-send the standing choice once so the server mints it again, then retry.
          reaffirmed = true;
          sendConsent(consent, "api");
          queue = batch.filter(function (e) { return !e.lead; }).concat(queue);
          schedule(200);
        }
        if (queue.length) schedule(50);
        return j || null;
      });
    }, function () { backoff(batch, 0); return null; });
  });
  chain = p.then(noop, noop);
  return p;
}
function flush(force) {
  if (!queue.length) return Promise.resolve(null);
  var p = null;
  while (queue.length) p = sendBatch(take(), force);
  return p;
}
function persist() {
  if (!queue.length) return;
  var saved = (store("l", "_aud_q") || []).concat(queue).slice(-200);
  store("l", "_aud_q", saved); store("l", "_aud_qt", Date.now());
  queue = [];
}
function beacon() {
  if (!queue.length) return;
  if (!navigator.sendBeacon) { flush(); return; }
  while (queue.length) {
    var b = take();
    var ok = false;
    try { ok = navigator.sendBeacon(EP + "/e", new Blob([envelope(b)], { type: "text/plain;charset=UTF-8" })); } catch (e) { ok = false; }
    if (!ok) { queue = b.concat(queue); persist(); return; }
  }
}

// ───────────── events ─────────────
function emit(type, payload, extra) {
  extra = extra || {};
  if (!cfg) { early.push([type, payload, extra]); return Promise.resolve(null); }
  if (!allowed[type] && !ALWAYS[type] && !extra.lead) {
    // Taxonomy types the brand switched off are never sent; other names are custom events (if enabled).
    if (!allowed.custom || CATS[type]) return Promise.resolve(null);
    payload = assign({ name: type }, payload);
    type = "custom";
  }
  var ev = { event_id: uuid(), type: type, ts: Date.now(), url: loc.href, payload: assign({ path: path() }, payload) };
  if (extra.lead) ev.lead = extra.lead;
  if (extra.traits) ev.traits = extra.traits;
  touch();
  if (!consent || !consent.analytics) {
    // No analytics consent (yet): hold events until the visitor chooses; only their own enquiry is sent now.
    if (!ev.lead) { if (!consent && pending.length < 60) pending.push(ev); return Promise.resolve(null); }
    ev.payload = { path: path(), form_id: ev.payload.form_id };
  }
  queue.push(ev);
  if (extra.now) return flush(true);
  if (queue.length >= 20) flush(); else schedule();
  return Promise.resolve(null);
}
var CATS = {}; // filled from config: every known taxonomy type (so unknown names become "custom")

function track(type, payload) {
  if (typeof type !== "string") return Promise.resolve(null);
  type = type.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 47);
  if (cfg && !allowed[type] && CATS[type]) return Promise.resolve(null); // category switched off
  return emit(type, payload && typeof payload === "object" ? payload : {});
}

// ───────────── page lifecycle ─────────────
function visibleNow() { return d.visibilityState === "visible"; }
function newPage() {
  endPage();
  var c = pageCtx();
  page = { path: path(), start: Date.now(), vis: 0, since: visibleNow() ? Date.now() : 0, depths: {}, forms: [], exit: false, seen: [], hovered: [], ctx: c };
  emit("page_view", assign({ title: clip(d.title, 120) }, c));
  if (c.product) emit("product_view", { product: c.product, topic: c.topic });
  rules("page");
  setTimeout(scan, 300);
  xpNewPage();
}
function endPage() {
  if (!page) return;
  xpEndPage();
  if (page.since) { page.vis += Date.now() - page.since; page.since = visibleNow() ? Date.now() : 0; }
  var s = Math.round(page.vis / 1000);
  if (s >= 1 && !page.timed) { page.timed = true; emit("time_on_page", { path: page.path, seconds: s }); }
  page.forms.forEach(function (st) {
    if (st.touched && !st.submitted && !st.abandoned) { st.abandoned = true; emit("form_abandon", { path: page.path, form_id: st.id, last_field: st.last }); }
  });
}
function onScroll() {
  if (!page) return;
  var h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0);
  if (h <= w.innerHeight + 4) return;
  var pct = ((w.scrollY || w.pageYOffset) + w.innerHeight) / h * 100;
  [25, 50, 75, 100].forEach(function (t) {
    if (pct >= t - (t === 100 ? 2 : 0) && !page.depths[t]) { page.depths[t] = 1; emit("scroll_depth", { depth: t }); }
  });
}
var scrollQueued = false;
function scrollTick() { if (!scrollQueued) { scrollQueued = true; setTimeout(function () { scrollQueued = false; onScroll(); }, 250); } }
function onNav() {
  setTimeout(function () { if (page && path() !== page.path) newPage(); }, 120);
}
function patchHistory() {
  ["pushState", "replaceState"].forEach(function (m) {
    var orig = history[m];
    if (!orig) return;
    history[m] = function () { var r = orig.apply(this, arguments); onNav(); return r; };
  });
}

// ───────────── observers (views: forms, CTAs, declared, custom rules) ─────────────
var io = null;
function observe(el, fn) {
  if (!io) {
    if (!w.IntersectionObserver) return;
    io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting && e.intersectionRatio >= 0.5 && e.target.__audView) { var f = e.target.__audView; e.target.__audView = null; io.unobserve(e.target); f(); }
      });
    }, { threshold: [0.5] });
  }
  if (el.__audView !== undefined && el.__audPage === page) return;
  el.__audPage = page; el.__audView = fn; io.observe(el);
}
function scan() {
  if (!page || !d.body) return;
  var forms = d.forms;
  for (var i = 0; i < forms.length; i++) (function (f) {
    if (closest(f, "[data-audience-ignore]")) return;
    formState(f);
    observe(f, function () { var st = formState(f); if (!st.viewed) { st.viewed = true; emit("form_view", { form_id: st.id }); } });
  })(forms[i]);
  each("[data-audience-view]", function (el) { observe(el, function () { emit(el.getAttribute("data-audience-view"), declared(el)); }); });
  each("[data-audience-cta]", function (el) { observe(el, function () { emit("button_viewport_impression", { label: label(el), button_id: el.id || undefined }); }); });
  (cfg.rules || []).forEach(function (r) {
    if (r.trigger !== "view" || !r.selector || !urlMatch(r)) return;
    each(r.selector, function (el) { observe(el, function () { emit("custom", { name: r.name, rule_id: r.id }); }); });
  });
}
function each(sel, fn) { var l; try { l = d.querySelectorAll(sel); } catch (e) { return; } for (var i = 0; i < l.length; i++) fn(l[i]); }
var mo = null, moT = 0;
function watchDom() {
  if (!w.MutationObserver) return;
  mo = new MutationObserver(function (ms) {
    for (var i = 0; i < ms.length; i++) {
      var m = ms[i];
      if (m.type === "attributes" && m.attributeName === "aria-invalid" && m.target.getAttribute("aria-invalid") === "true") fieldError(m.target);
    }
    if (!moT) moT = setTimeout(function () { moT = 0; scan(); }, 400);
  });
  mo.observe(d.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-invalid"] });
}

// ───────────── custom rules ─────────────
function urlMatch(r) {
  var p = r.urlPattern;
  if (!p) return true;
  try {
    if (p.length > 2 && p[0] === "/" && p[p.length - 1] === "/") return new RegExp(p.slice(1, -1)).test(loc.pathname);
    var re = new RegExp("^" + p.split("*").map(function (s) { return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"); }).join(".*") + "$");
    return re.test(loc.pathname) || re.test(loc.href);
  } catch (e) { return false; }
}
function rules(trigger, target) {
  if (!cfg) return;
  (cfg.rules || []).forEach(function (r) {
    if (!urlMatch(r)) return;
    if (trigger === "page" && r.trigger === "view" && !r.selector) emit("custom", { name: r.name, rule_id: r.id });
    else if (r.trigger === trigger && target && r.selector && closest(target, r.selector)) {
      if (trigger === "hover") { var el = closest(target, r.selector); if (page.hovered.indexOf(el) >= 0) return; page.hovered.push(el); }
      emit("custom", { name: r.name, rule_id: r.id });
    } else if (trigger === "form" && r.trigger === "form" && target && (!r.selector || closest(target, r.selector))) emit("custom", { name: r.name, rule_id: r.id });
  });
}

// ───────────── clicks, links, rage ─────────────
var rage = { el: null, n: 0, t: 0, x: 0, y: 0 };
function onClick(e) {
  var t = e.target;
  if (!t || !t.closest || closest(t, "[data-audience-ignore]")) return;
  xpOnClick(e);
  var pref = closest(t, "[data-audience-preferences]");
  if (pref) { e.preventDefault(); openPreferences(); return; }
  var now = Date.now(), btn = closest(t, "button,[role=button],input[type=submit],input[type=button],a[data-audience-cta],[data-audience-cta]");
  var tgt = btn || t;
  if (rage.el === tgt && now - rage.t < 700 && Math.abs(e.clientX - rage.x) < 30 && Math.abs(e.clientY - rage.y) < 30) {
    rage.n++;
    if (rage.n === 3) emit("repeated_click", { label: label(tgt), button_id: tgt.id || undefined, clicks: 3 });
  } else rage = { el: tgt, n: 1, t: now, x: e.clientX, y: e.clientY };
  rage.t = now;
  var decl = closest(t, "[data-audience-event]");
  if (decl) emit(decl.getAttribute("data-audience-event"), declared(decl));
  var a = closest(t, "a[href]");
  if (a) link(a);
  if (btn && (!a || a.hasAttribute("data-audience-cta") || a.getAttribute("role") === "button")) emit("button_click", { label: label(btn), button_id: btn.id || btn.getAttribute("name") || undefined });
  rules("click", t);
}
function net(host) { var m = /(facebook|instagram|youtube|linkedin|twitter|x|pinterest|threads)\.(com|net)$/.exec(host.replace(/^www\./, "")); return m ? m[1] : null; }
function link(a) {
  var u;
  try { u = new URL(a.getAttribute("href"), loc.href); } catch (e) { return; }
  var lbl = label(a);
  if (u.protocol === "tel:") return emit("tel_link_click", { label: lbl });
  if (u.protocol === "mailto:") return emit("mailto_click", { label: lbl });
  if (u.protocol === "whatsapp:" || /(^|\.)wa\.me$|whatsapp\.com$/.test(u.hostname)) {
    // wa.me/<number> opens a chat with the brand; wa.me/?text=… (no number) shares a page.
    if (/^\/?$/.test(u.pathname) && /text=/.test(u.search)) return emit("share_click", { network: "whatsapp" });
    return emit("whatsapp_click_to_chat", { label: lbl });
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return;
  if (FILE_RE.test(u.pathname) || a.hasAttribute("download")) {
    var file = clip(u.pathname.split("/").pop(), 80);
    var dt = a.getAttribute("data-audience-download-type") || (/brochure/i.test(file) ? "brochure" : /spec/i.test(file) ? "spec-sheet" : /price/i.test(file) ? "price-list" : /warrant/i.test(file) ? "warranty-doc" : /catalog/i.test(file) ? "catalog" : (FILE_RE.exec(file) || ["", "file"])[1].toLowerCase());
    var prod = a.getAttribute("data-audience-product") || (page && page.ctx.product);
    emit("material_download_start", { file: file, download_type: dt, product: prod });
    if (/\.pdf$/i.test(u.pathname)) emit("brochure_download", { file: file, download_type: dt, product: prod });
    return;
  }
  var n = net(u.hostname);
  if (n && /sharer|intent|share/i.test(u.pathname + u.search)) return emit("share_click", { network: n });
  if (n) return emit("social_icon_click", { network: n });
  if (u.host !== loc.host) return emit("external_link_click", { to: clip(u.hostname + u.pathname, 200), label: lbl });
  if (closest(a, '[aria-label*="breadcrumb" i],.breadcrumb,.breadcrumbs')) return emit("breadcrumb_click", { to: u.pathname, label: lbl });
  if (closest(a, "nav,[role=navigation]")) return emit("menu_click", { to: u.pathname, label: lbl });
  emit("internal_link_click", { to: u.pathname, label: lbl });
}
var hoverT = 0;
function onOver(e) {
  var t = e.target;
  if (!t || !t.closest || !page) return;
  rules("hover", t);
  var c = closest(t, "[data-audience-cta]");
  if (!c || page.hovered.indexOf(c) >= 0) return;
  clearTimeout(hoverT);
  hoverT = setTimeout(function () { if (page.hovered.indexOf(c) < 0) { page.hovered.push(c); emit("cta_hover", { label: label(c) }); } }, 500);
}
function onOut(e) {
  if (e.relatedTarget === null && e.clientY <= 0 && page && !page.exit) { page.exit = true; emit("exit_intent", {}); }
  clearTimeout(hoverT);
}

// ───────────── forms ─────────────
function formState(f) {
  if (f.__aud && f.__aud.page === page) return f.__aud;
  var i = Array.prototype.indexOf.call(d.forms, f);
  var st = { page: page, id: clip(f.getAttribute("data-audience-form") || f.id || f.getAttribute("name") || "form_" + i, 60), fields: {}, done: {}, last: "", touched: false, submitted: false, viewed: false };
  f.__aud = st;
  if (page) page.forms.push(st);
  return st;
}
function fieldName(el) { return clip(el.getAttribute("data-audience-field") || el.name || el.id || el.type || "field", 60); }
function fieldOf(t) {
  if (!t || !t.form || !/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || /^(hidden|submit|button|reset|image)$/.test(t.type)) return null;
  if (closest(t, "[data-audience-ignore]")) return null;
  return t;
}
function onFocus(e) {
  var el = fieldOf(e.target);
  if (!el) return;
  var st = formState(el.form), n = fieldName(el);
  if (!st.viewed) { st.viewed = true; emit("form_view", { form_id: st.id }); }
  st.touched = true; st.last = n;
  if (!st.fields[n]) { st.fields[n] = 1; emit("field_focus", { form_id: st.id, field: n }); }
}
function onChange(e) {
  var t = e.target;
  if (t && t.tagName === "SELECT" && t.hasAttribute("data-audience-change")) emit(t.getAttribute("data-audience-change"), assign(declared(t), { filter: fieldName(t), value: clip(t.value, 60) }));
  var el = fieldOf(t);
  if (!el) return;
  var st = formState(el.form), n = fieldName(el);
  var filled = el.type === "checkbox" || el.type === "radio" ? el.checked : !!clip(el.value, 1);
  var valid = !el.validity || el.validity.valid;
  if (filled && valid && !st.done[n]) { st.done[n] = 1; emit("field_complete", { form_id: st.id, field: n }); }
  else if (filled && !valid) fieldError(el);
}
var errAt = {};
function fieldError(el) {
  if (!el.form) return;
  var st = formState(el.form), n = fieldName(el), k = st.id + "|" + n;
  if (errAt[k] && Date.now() - errAt[k] < 1500) return;
  errAt[k] = Date.now();
  emit("field_error", { form_id: st.id, field: n });
}
function hasPhone(f) { try { return !!f.querySelector('input[type=tel],[name*=phone i],[name*=mobile i]'); } catch (e) { return false; } }
function isLeadForm(f, st) {
  if (f.hasAttribute("data-audience-lead-form") || (cfg.lead_forms || []).indexOf(st.id) >= 0) return "explicit";
  return hasPhone(f) ? "phone" : "";
}
function collect(f) {
  var o = {}, n = 0;
  for (var i = 0; i < f.elements.length && n < 20; i++) {
    var el = f.elements[i], k = el.name;
    if (!k || !LEAD_FIELD.test(k) || /^(password|hidden|file|submit|button|reset|image)$/.test(el.type)) continue;
    if (el.type === "checkbox") { o[k] = !!el.checked; n++; }
    else if (el.type === "radio") { if (el.checked) { o[k] = clip(el.value, 200); n++; } }
    else if (clip(el.value, 1)) { o[k] = String(el.value).slice(0, 1500); n++; }
  }
  return o;
}
function submitForm(f) {
  if (!f || f.tagName !== "FORM") return Promise.resolve(null);
  var st = formState(f);
  st.submitted = true;
  var kind = isLeadForm(f, st), extra = { now: true };
  // A form the brand marked as a lead form is sent even without analytics consent (it is the visitor's
  // own enquiry). A form merely containing a phone field is only captured with analytics consent.
  if (kind === "explicit" || (kind === "phone" && consent && consent.analytics)) extra.lead = collect(f);
  rules("form", f);
  return emit("form_submit", { form_id: st.id, fields: f.elements.length }, extra);
}
function onSubmit(e) {
  var f = e.target;
  if (!f || f.tagName !== "FORM" || closest(f, "[data-audience-ignore]")) return;
  if (f.hasAttribute("data-audience-search")) {
    var inp = f.querySelector("input[type=search],input[type=text],input:not([type])");
    if (inp && clip(inp.value, 1)) search(inp.value);
    return;
  }
  if (f.hasAttribute("data-audience-manual")) return; // the page calls audience.submitForm(form) itself
  submitForm(f);
}
function onInvalid(e) { var el = fieldOf(e.target); if (el) fieldError(el); }

function search(term, results) {
  term = clip(term, 120);
  if (!term) return Promise.resolve(null);
  var p = { term: term };
  if (typeof results === "number") p.results = results;
  var r = emit("search_query", p);
  if (results === 0) emit("zero_result_search", { term: term });
  return r;
}

// ───────────── media ─────────────
var media = typeof WeakMap === "function" ? new WeakMap() : null;
function onMedia(e) {
  var m = e.target;
  if (!m || !media || (m.tagName !== "VIDEO" && m.tagName !== "AUDIO") || closest(m, "[data-audience-ignore]")) return;
  var id = clip(m.getAttribute("data-audience-video-id") || m.id || (m.currentSrc || "").split("/").pop().split("?")[0] || "video", 80);
  var st = media.get(m);
  if (!st) { st = { p: {}, started: false, done: false }; media.set(m, st); }
  if (m.tagName === "AUDIO") { if (e.type === "play") emit("audio_play", { audio_id: id }); return; }
  var dur = m.duration, pct = isFinite(dur) && dur > 0 ? m.currentTime / dur * 100 : 0;
  if (e.type === "play" && !st.started) { st.started = true; emit("video_play", { video_id: id }); }
  else if (e.type === "pause" && !m.ended && pct < 99) emit("video_pause", { video_id: id, percent: Math.round(pct) });
  else if (e.type === "timeupdate" || e.type === "ended") {
    if (e.type === "ended") pct = 100;
    [25, 50, 75, 100].forEach(function (t) { if (pct >= t - 0.5 && !st.p[t]) { st.p[t] = 1; emit("video_progress", { video_id: id, percent: t }); } });
    if (pct >= 99.5 && !st.done) { st.done = true; emit("video_complete", { video_id: id }); }
  }
}

// ───────────── experience analytics (heatmaps, frustration, attention, replay) ─────────────
// Runs only when the brand switched the category on AND either (a) the visitor granted analytics +
// experience ("consented" tier), or (b) the brand enabled the anonymous tier and the visitor has not
// made any choice yet ("anon" tier: element + offset counters only, sent without cookies). A refusal
// stops it. Typed values are never read: labels come only from buttons and links, fields by name.
var XS = { tier: null, pv: null, seq: 0, ev: [], sent: 0, sec: {}, secT: {}, mv: {}, mvN: 0, maxScroll: 0, lcp: 0, cls: 0, inp: 0,
  timer: 0, io: null, mo: null, mut: 0, last: null, clicks: [], focusAt: 0, focusEl: null, rec: null, rq: [], rqB: 0, rseq: 0, recLoading: false, vitals: false };
var XP_SEL_ATTR = /^[a-z0-9][a-z0-9_-]{0,47}$/i, XP_CLASS = /^[a-z][a-z0-9_-]{0,30}$/i, XP_ID = /^[a-z][a-z0-9_-]{0,40}$/i;
var XP_EMAIL = /[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}/gi, XP_PHONE = /(?:\+?\d[\s-]?){9,14}\d/g;
function xpTier() {
  var x = cfg && cfg.experience;
  if (!x || !x.on) return null;
  if (consent && consent.analytics && consent.experience) return "consented";
  if (x.anon && !consent) return "anon";
  return null;
}
function hex16() { return uuid().replace(/-/g, "").slice(0, 16); }
function xpSelector(el) {
  var parts = [], n = el, depth = 0;
  while (n && n.nodeType === 1 && n !== d.body && depth < 5) {
    var tag = n.tagName.toLowerCase(), part = tag;
    if (n.id && XP_ID.test(n.id) && !/\d{4,}/.test(n.id)) { parts.unshift("#" + n.id); break; }
    var key = n.getAttribute("data-ap-key");
    if (key && XP_SEL_ATTR.test(key)) part += '[data-ap-key="' + key + '"]';
    else {
      var cls = (typeof n.className === "string" ? n.className : "").split(/\s+/).filter(function (c) { return XP_CLASS.test(c) && !/\d{3,}/.test(c); }).slice(0, 2);
      if (cls.length) part += "." + cls.join(".");
      var p = n.parentElement;
      if (p) {
        var same = 0, idx = 0;
        for (var i = 0; i < p.children.length; i++) if (p.children[i].tagName === n.tagName) { same++; if (p.children[i] === n) idx = same; }
        if (same > 1) part += ":nth-of-type(" + idx + ")";
      }
    }
    parts.unshift(part);
    if (key) break;
    n = n.parentElement; depth++;
  }
  var sel = parts.join(" > ");
  return sel.length <= 300 ? sel : sel.slice(sel.length - 300).replace(/^[^ ]* > /, "");
}
function xpLabel(el) {
  // Only controls whose visible text is the site's own copy. Never a field's typed value.
  var c = closest(el, "a,button,[role=button],input[type=submit],input[type=button]");
  if (!c) return undefined;
  var t = c.getAttribute("data-audience-label") || c.getAttribute("aria-label") || (c.tagName === "INPUT" ? c.value : c.innerText || c.textContent);
  t = clip(t, 60).replace(XP_EMAIL, "[email]").replace(XP_PHONE, "[phone]");
  return t || undefined;
}
function xpTarget(t) { return closest(t, "a,button,[role=button],input,select,textarea,label,summary,[data-ap-key],[onclick]") || t; }
function xpPush(e) { if (!XS.pv || XS.ev.length - XS.sent > 400) return; e.s = XS.seq++; e.ts = Date.now(); XS.ev.push(e); }
function xpOnClick(e) {
  if (!XS.tier || !XS.pv || !e.target || e.target.nodeType !== 1) return;
  var el = xpTarget(e.target), r;
  try { r = el.getBoundingClientRect(); } catch (er) { return; }
  var sel = xpSelector(el);
  if (!sel) return;
  var ox = r.width ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0.5, oy = r.height ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0.5;
  ox = Math.round(ox * 1000) / 1000; oy = Math.round(oy * 1000) / 1000;
  var lbl = XS.tier === "consented" ? xpLabel(el) : undefined;
  xpPush({ t: "click", sel: sel, ox: ox, oy: oy, lbl: lbl });
  // rage: 3+ clicks within 600 ms inside a 30 px radius
  var now = Date.now();
  XS.clicks = XS.clicks.filter(function (c) { return now - c.t < 600 && Math.abs(c.x - e.clientX) < 30 && Math.abs(c.y - e.clientY) < 30; });
  XS.clicks.push({ t: now, x: e.clientX, y: e.clientY });
  if (XS.clicks.length === 3) xpPush({ t: "rage", sel: sel, ox: ox, oy: oy, n: 3 });
  // dead: a click on something that looks clickable, followed by no DOM change, navigation or request within 1 s
  var looksClickable = /^(A|BUTTON|IMG|SVG|SUMMARY)$/.test(el.tagName) || el.getAttribute("role") === "button" || el.hasAttribute("data-ap-key");
  try { looksClickable = looksClickable || w.getComputedStyle(el).cursor === "pointer"; } catch (er) { /* detached */ }
  if (/^(INPUT|SELECT|TEXTAREA|LABEL)$/.test(el.tagName)) looksClickable = false;
  XS.last = { at: now, sel: sel, ox: ox, oy: oy };
  if (looksClickable) {
    var mut0 = XS.mut, href0 = loc.href, res0 = 0;
    try { res0 = performance.getEntriesByType("resource").length; } catch (er) { /* unsupported */ }
    setTimeout(function () {
      var res1 = res0;
      try { res1 = performance.getEntriesByType("resource").length; } catch (er) { /* unsupported */ }
      if (XS.mut === mut0 && loc.href === href0 && res1 === res0) xpPush({ t: "dead", sel: sel, ox: ox, oy: oy });
    }, 1000);
  }
}
function xpOnError() { if (XS.tier && XS.last && Date.now() - XS.last.at < 1000) { xpPush({ t: "error_click", sel: XS.last.sel, ox: XS.last.ox, oy: XS.last.oy }); XS.last = null; } }
function xpFieldName(el) { var n = clip(el.getAttribute("data-audience-field") || el.name || el.id || el.type || "field", 60).replace(/[^a-z0-9_.-]/gi, "_"); return /^[a-z0-9]/i.test(n) ? n : "field"; }
function xpFocusIn(e) { if (XS.tier !== "consented") return; var el = fieldOf(e.target); if (el) { XS.focusEl = el; XS.focusAt = Date.now(); } }
function xpFocusOut(e) {
  if (XS.tier !== "consented" || !XS.focusEl || e.target !== XS.focusEl) return;
  var ms = Date.now() - XS.focusAt; XS.focusEl = null;
  if (ms > 150) xpPush({ t: "field", f: xpFieldName(e.target), ms: Math.min(ms, 3600000) });
}
var xpMoveAt = 0;
function xpMove(e) {
  if (!XS.tier || XS.tier !== "consented" || !XS.pv || w.innerWidth < 1024) return;
  var now = Date.now();
  if (now - xpMoveAt < 100) return;
  xpMoveAt = now;
  var c = Math.min(39, Math.max(0, Math.floor(e.clientX / w.innerWidth * 40))), r = Math.min(2500, Math.floor((e.clientY + (w.scrollY || 0)) / 40));
  var k = c + "," + r;
  if (!XS.mv[k]) { if (XS.mvN >= 4000) return; XS.mvN++; XS.mv[k] = 0; }
  XS.mv[k]++;
}
function xpScroll() {
  if (!XS.pv) return;
  var h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0);
  var pct = h <= w.innerHeight ? 100 : Math.min(100, ((w.scrollY || w.pageYOffset) + w.innerHeight) / h * 100);
  if (pct > XS.maxScroll) XS.maxScroll = Math.round(pct);
}
function xpSections() {
  if (!w.IntersectionObserver || !XS.pv) return;
  if (!XS.io) XS.io = new IntersectionObserver(function (es) {
    var now = Date.now();
    es.forEach(function (en) {
      var id = en.target.getAttribute("data-ap-section");
      if (!id || !XP_SEL_ATTR.test(id)) return;
      if (!XS.sec[id]) XS.sec[id] = { ms: 0, w: 0 };
      if (en.intersectionRatio >= 0.5 && d.visibilityState === "visible") { if (!XS.secT[id]) XS.secT[id] = now; }
      else if (XS.secT[id]) { XS.sec[id].ms += now - XS.secT[id]; XS.secT[id] = 0; }
    });
  }, { threshold: [0, 0.5, 1] });
  each("[data-ap-section]", function (el) {
    if (el.__apSec === XS.pv.id) return;
    el.__apSec = XS.pv.id;
    var id = el.getAttribute("data-ap-section");
    if (!id || !XP_SEL_ATTR.test(id)) return;
    if (!XS.sec[id]) XS.sec[id] = { ms: 0, w: 0 };
    // Word count of the brand's own copy (expected read time). Fields are excluded; only the count leaves.
    try { XS.sec[id].w = Math.min(100000, String(el.innerText || "").split(/\s+/).filter(Boolean).length); } catch (er) { /* ignore */ }
    XS.io.observe(el);
  });
}
function xpSettle() { var now = Date.now(); for (var id in XS.secT) if (XS.secT[id]) { XS.sec[id].ms += now - XS.secT[id]; XS.secT[id] = d.visibilityState === "visible" ? now : 0; } }
function xpVitals() {
  if (XS.vitals || !w.PerformanceObserver) return;
  XS.vitals = true;
  try { new PerformanceObserver(function (l) { var es = l.getEntries(); if (es.length) XS.lcp = Math.round(es[es.length - 1].startTime); }).observe({ type: "largest-contentful-paint", buffered: true }); } catch (e) { /* unsupported */ }
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { if (!en.hadRecentInput) XS.cls += en.value; }); }).observe({ type: "layout-shift", buffered: true }); } catch (e) { /* unsupported */ }
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { if (en.interactionId && en.duration > XS.inp) XS.inp = Math.round(en.duration); }); }).observe({ type: "event", buffered: true, durationThreshold: 40 }); } catch (e) { /* unsupported */ }
}
function xpMutations() {
  if (XS.mo || !w.MutationObserver || !d.body) return;
  XS.mo = new MutationObserver(function (ms) { for (var i = 0; i < ms.length; i++) if (!closest(ms[i].target.nodeType === 1 ? ms[i].target : ms[i].target.parentElement, "#audience-consent")) { XS.mut++; return; } });
  XS.mo.observe(d.body, { childList: true, subtree: true, attributes: true, characterData: true });
}
function xpBody(final) {
  xpSettle();
  var sec = [], id;
  for (id in XS.sec) sec.push({ id: id, ms: XS.sec[id].ms, w: XS.sec[id].w });
  var b = {
    v: 1, sent_at: Date.now(), tier: XS.tier,
    pv: { id: XS.pv.id, path: path(), vw: w.innerWidth, vh: w.innerHeight, doc_h: Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0),
      ts_start: XS.pv.start, dur_ms: Date.now() - XS.pv.start, max_scroll: XS.maxScroll, lcp: XS.lcp || undefined, inp: XS.inp || undefined, cls: XS.cls ? Math.round(XS.cls * 1000) / 1000 : undefined, final: !!final },
    ev: XS.ev.slice(XS.sent, XS.sent + 200), sec: sec.slice(0, 60)
  };
  if (final && XS.mvN && XS.tier === "consented") b.mv = XS.mv;
  var s = JSON.stringify(b);
  if (s.length > 60000) { delete b.mv; s = JSON.stringify(b); }
  while (s.length > 60000 && b.ev.length) { b.ev = b.ev.slice(0, Math.floor(b.ev.length / 2)); s = JSON.stringify(b); }
  return { s: s, n: b.ev.length };
}
function xpSend(final) {
  if (!XS.tier || !XS.pv) return;
  var hasNew = XS.ev.length > XS.sent;
  if (!final && !hasNew && !Object.keys(XS.secT).some(function (k) { return XS.secT[k]; })) return;
  var b = xpBody(final), tier = XS.tier;
  XS.sent += b.n;
  var url = EP + "/b";
  if (final && tier === "consented" && navigator.sendBeacon) {
    try { if (navigator.sendBeacon(url, new Blob([b.s], { type: "text/plain;charset=UTF-8" }))) return; } catch (e) { /* fall through */ }
  }
  // The anonymous tier never sends cookies.
  try { fetch(url, { method: "POST", body: b.s, credentials: tier === "anon" ? "omit" : "include", keepalive: b.s.length < 60000, headers: { "content-type": "text/plain;charset=UTF-8" } }).catch(noop); } catch (e) { /* offline */ }
}
function xpNewPage() {
  xpEndPage();
  XS.tier = xpTier();
  if (!XS.tier) return;
  XS.pv = { id: "pv_" + hex16(), start: Date.now() };
  XS.seq = 0; XS.ev = []; XS.sent = 0; XS.sec = {}; XS.secT = {}; XS.mv = {}; XS.mvN = 0; XS.maxScroll = 0; XS.lcp = 0; XS.cls = 0; XS.inp = 0; XS.clicks = [];
  xpVitals(); xpMutations(); xpScroll();
  setTimeout(xpSections, 400);
  if (!XS.timer) XS.timer = setInterval(function () { xpSections(); xpSend(false); }, 10000);
  if (XS.tier === "consented") xpReplay();
}
function xpEndPage() { if (XS.pv) { xpSend(true); XS.pv = null; } }
function xpRefresh() {
  var t = xpTier();
  if (t === XS.tier) return;
  if (XS.tier === "consented" && t !== "consented") xpStopReplay();
  xpEndPage();
  XS.tier = t;
  if (t && page) xpNewPage();
  if (!t && XS.timer) { clearInterval(XS.timer); XS.timer = 0; }
}
// Session replay: sampled once per browser session, recorder fetched only when this session is in the sample.
function xpReplay() {
  var rate = (cfg.experience && cfg.experience.replay) || 0;
  if (rate <= 0 || XS.rec || XS.recLoading) return;
  var s = store("s", "_aud_rs");
  if (!s || s.r !== rate) { s = { r: rate, on: Math.random() < rate }; store("s", "_aud_rs", s); }
  if (!s.on) return;
  var go = function () {
    if (XS.tier !== "consented" || !w.rrwebRecord || XS.rec) return;
    try {
      XS.rec = w.rrwebRecord.record({
        emit: function (ev) { XS.rq.push(ev); XS.rqB += 200; if (XS.rqB > 150000) xpReplayFlush(false); },
        maskAllInputs: true,
        maskTextSelector: "[data-ap-mask],[data-audience-mask]",
        maskTextFn: function (t) { return String(t).replace(XP_EMAIL, "[email]").replace(XP_PHONE, "[phone]"); },
        maskInputFn: function (t) { return String(t).replace(/./g, "*"); },
        blockSelector: "[data-ap-block],#audience-consent",
        recordCanvas: false, collectFonts: false, inlineImages: false, inlineStylesheet: true,
        sampling: { mousemove: 50, scroll: 150, media: 800, input: "last" },
        slimDOMOptions: "all"
      });
      if (!XS.rtimer) XS.rtimer = setInterval(function () { xpReplayFlush(false); }, 10000);
    } catch (e) { XS.rec = null; }
  };
  if (w.rrwebRecord) { go(); return; }
  XS.recLoading = true;
  var sc = d.createElement("script");
  sc.async = true; sc.src = BASE + "/s/" + BOOT.key + "/rec.js";
  sc.setAttribute("data-audience-ignore", "");
  sc.onload = function () { XS.recLoading = false; go(); };
  sc.onerror = function () { XS.recLoading = false; };
  var run = function () { (d.head || d.documentElement).appendChild(sc); };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 4000 }); else setTimeout(run, 1500);
}
function xpReplayFlush(final) {
  if (!XS.rq.length || XS.tier !== "consented") return;
  var evs = XS.rq; XS.rq = []; XS.rqB = 0;
  var pvId = XS.pv ? XS.pv.id : "pv_" + hex16();
  var send = function (list) {
    var body = JSON.stringify({ pv: pvId, path: path(), seq: XS.rseq++, events: list });
    if (body.length > 250000 && list.length > 1) { XS.rseq--; var h = Math.floor(list.length / 2); send(list.slice(0, h)); send(list.slice(h)); return; }
    if (body.length > 250000) return; // a single oversized event (huge inline style): skip it rather than fail the session
    if (final && body.length < 60000 && navigator.sendBeacon) { try { if (navigator.sendBeacon(EP + "/r", new Blob([body], { type: "text/plain;charset=UTF-8" }))) return; } catch (e) { /* fall through */ } }
    try { fetch(EP + "/r", { method: "POST", body: body, credentials: "include", keepalive: body.length < 60000, headers: { "content-type": "text/plain;charset=UTF-8" } }).catch(noop); } catch (e) { /* offline */ }
  };
  send(evs);
}
function xpStopReplay() {
  if (XS.rec) { try { XS.rec(); } catch (e) { /* already stopped */ } XS.rec = null; }
  if (XS.rtimer) { clearInterval(XS.rtimer); XS.rtimer = 0; }
  XS.rq = []; XS.rqB = 0;
  store("s", "_aud_rs", null);
}

// ───────────── consent UI (shadow DOM, accessible) ─────────────
var host = null, root = null, lastFocus = null;
function h(tag, attrs, kids) {
  var el = d.createElement(tag);
  if (attrs) for (var k in attrs) { if (k === "text") el.textContent = attrs[k]; else el.setAttribute(k, attrs[k]); }
  (kids || []).forEach(function (c) { if (c) el.appendChild(typeof c === "string" ? d.createTextNode(c) : c); });
  return el;
}
function css() {
  var a = (cfg.banner && cfg.banner.accent) || "#7c3aed";
  return ":host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
    ".bar{position:fixed;left:16px;right:16px;" + (cfg.banner.position === "top" ? "top" : "bottom") + ":16px;max-width:760px;margin:0 auto;background:#fff;color:#111;border:1px solid #e5e5ee;border-radius:18px;box-shadow:0 20px 60px rgba(0,0,0,.18);padding:18px 20px;display:flex;gap:16px;flex-wrap:wrap;align-items:center;z-index:2147483646}" +
    ".bar h2{font-size:15px;margin:0 0 4px}.bar p{font-size:13px;line-height:1.45;margin:0;color:#444}.txt{flex:1 1 320px}" +
    ".btns{display:flex;gap:8px;flex-wrap:wrap}button{font:inherit;font-size:13px;font-weight:600;border-radius:999px;padding:10px 16px;cursor:pointer;border:1px solid " + a + "}" +
    ".pri{background:" + a + ";color:#fff}.sec{background:transparent;color:" + a + "}button:focus-visible{outline:3px solid " + a + ";outline-offset:2px}" +
    ".ov{position:fixed;inset:0;background:rgba(10,10,20,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:2147483647}" +
    ".dlg{position:relative;background:#fff;color:#111;border-radius:20px;max-width:640px;width:100%;max-height:88vh;overflow:auto;padding:24px}" +
    ".dlg h2{font-size:19px;margin:0 32px 8px 0}.dlg h3{font-size:14px;margin:20px 0 8px}.dlg p{font-size:13px;line-height:1.5;color:#444}" +
    "fieldset{border:0;padding:0;margin:12px 0}legend{font-weight:700;font-size:14px;margin-bottom:6px}" +
    ".row{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 0;border-top:1px solid #eee;font-size:13px}.row small{display:block;color:#666;margin-top:2px}" +
    ".row input{width:40px;height:22px;accent-color:" + a + ";flex:none}" +
    "details{border-top:1px solid #eee;padding:8px 0;font-size:13px}summary{cursor:pointer;font-weight:600}summary small{font-weight:400;color:#666}ul{margin:6px 0 0 18px;padding:0;color:#444}li{margin:2px 0}" +
    ".x{position:absolute;top:14px;right:14px;border:0;background:#f2f2f7;color:#111;width:34px;height:34px;padding:0;font-size:18px}" +
    ".fl{position:fixed;left:12px;bottom:12px;font-size:12px;padding:7px 12px;background:#fff;color:#333;border:1px solid #ddd;z-index:2147483645}" +
    "@media (prefers-color-scheme:dark){.bar,.dlg,.fl{background:#15151f;color:#eee;border-color:#2a2a3a}.bar p,.dlg p,ul{color:#bbb}.row,details{border-color:#2a2a3a}.x{background:#26263a;color:#eee}}";
}
function mount() {
  if (host) return;
  host = h("div", { "data-audience-ignore": "", id: "audience-consent" });
  root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
  root.appendChild(h("style", { text: css() }));
  d.body.appendChild(host);
}
function clearUI() { if (!root) return; Array.prototype.slice.call(root.childNodes).forEach(function (n) { if (n.tagName !== "STYLE") root.removeChild(n); }); }
function btn(txt, cls, fn) { var b = h("button", { type: "button", class: cls, text: txt }); b.addEventListener("click", fn); return b; }
var ALL = { analytics: true, marketing: true, lead_followup: true, experience: true }, NONE = { analytics: false, marketing: false, lead_followup: false, experience: false };
function showBanner() {
  if (!d.body) return;
  mount(); clearUI();
  var n = cfg.notice;
  var bar = h("div", { class: "bar", role: "region", "aria-label": "Privacy choices", "aria-live": "polite" }, [
    h("div", { class: "txt" }, [h("h2", { text: "Your privacy choices" }), h("p", { text: n.intro })]),
    h("div", { class: "btns" }, [
      btn("Choose", "sec", function () { openPreferences(); }),
      btn("Reject all", "pri", function () { choose(NONE, "banner"); }),
      btn("Accept all", "pri", function () { choose(ALL, "banner"); })
    ])
  ]);
  root.appendChild(bar);
}
function floating() {
  clearUI();
  if (!cfg.banner.floatingLink || d.querySelector("[data-audience-preferences]")) return;
  mount();
  root.appendChild(btn("Privacy choices", "fl", function () { openPreferences(); }));
}
function openPreferences() {
  if (!cfg || !d.body) { early.push(["__prefs"]); return; }
  mount(); clearUI();
  lastFocus = d.activeElement;
  var n = cfg.notice, cur = consent || { analytics: false, marketing: false, lead_followup: false, experience: false }, boxes = {};
  var purposes = h("fieldset", null, [h("legend", { text: "Purposes" })]);
  n.purposes.forEach(function (p) {
    var id = "aud-p-" + p.key, box = h("input", { type: "checkbox", role: "switch", id: id, "aria-describedby": id + "-d" });
    box.checked = !!cur[p.key]; boxes[p.key] = box;
    purposes.appendChild(h("label", { class: "row", for: id }, [h("span", null, [h("b", { text: p.name }), h("small", { id: id + "-d", text: p.description })]), box]));
  });
  var sections = n.sections.map(function (s) {
    return h("details", null, [h("summary", null, [s.title + " ", h("small", { text: "— " + s.purpose })]), h("ul", null, s.items.map(function (i) { return h("li", { text: i }); }))]);
  });
  var read = function () { var c = {}; for (var k in boxes) c[k] = boxes[k].checked; return c; };
  var dlg = h("div", { class: "dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "aud-pt" }, [
    h("h2", { id: "aud-pt", text: "Privacy choices — " + n.brand }),
    h("p", { text: n.intro }),
    purposes,
    h("h3", { text: "What we record with analytics consent" })
  ].concat(sections).concat([
    h("p", { text: n.rights }),
    h("div", { class: "btns" }, [
      btn("Reject all", "pri", function () { choose(NONE, "preferences"); }),
      btn("Save choices", "sec", function () { choose(read(), "preferences"); }),
      btn("Accept all", "pri", function () { choose(ALL, "preferences"); })
    ])
  ]));
  var x = btn("×", "x", function () { closePrefs(); });
  x.setAttribute("aria-label", "Close privacy choices");
  dlg.appendChild(x);
  var ov = h("div", { class: "ov" }, [dlg]);
  ov.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); closePrefs(); return; }
    if (e.key !== "Tab") return;
    var f = dlg.querySelectorAll("button,input,summary"), first = f[0], lastEl = f[f.length - 1], act = root.activeElement;
    if (e.shiftKey && act === first) { e.preventDefault(); lastEl.focus(); } else if (!e.shiftKey && act === lastEl) { e.preventDefault(); first.focus(); }
  });
  root.appendChild(ov);
  setTimeout(function () { (boxes.analytics || x).focus(); }, 0);
}
function closePrefs() {
  if (consent) floating(); else showBanner();
  if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) { /* gone */ }
}
function sendConsent(c, source) {
  var p = chain.then(function () {
    return post(EP + "/consent", JSON.stringify({ notice_version: cfg.notice_version, choices: c, source: source })).then(function (r) { return r.ok; }, function () { return false; });
  });
  chain = p.then(noop, noop);
  return p;
}
var consentFns = [];
function choose(c, source) {
  var had = consent;
  consent = { analytics: !!c.analytics, marketing: !!c.marketing, lead_followup: !!c.lead_followup, experience: !!c.experience && !!c.analytics };
  store("l", "_aud_consent", { v: cfg.notice_version, c: consent, at: Date.now() });
  var p = sendConsent(consent, source);
  if (consent.analytics) { queue = pending.concat(queue); pending = []; if (!had || !had.analytics) resend(); flush(); }
  else { pending = []; queue = queue.filter(function (e) { return e.lead; }); store("l", "_aud_q", null); }
  floating();
  if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) { /* gone */ }
  xpRefresh();
  consentFns.forEach(function (f) { try { f(consent); } catch (e) { /* site callback */ } });
  try { w.dispatchEvent(new CustomEvent("audience:consent", { detail: consent })); } catch (e) { /* old browser */ }
  return p;
}
function resend() {
  var saved = store("l", "_aud_q"), at = store("l", "_aud_qt") || 0;
  store("l", "_aud_q", null);
  if (saved && saved.length && Date.now() - at < 12 * 3600000) { queue = saved.concat(queue); schedule(500); }
}

// ───────────── boot ─────────────
function install() {
  if (installed) return;
  installed = true;
  on(d, "click", onClick);
  on(d, "mouseover", onOver, { passive: true });
  on(d, "mouseout", onOut, { passive: true });
  on(d, "focusin", onFocus);
  on(d, "change", onChange);
  on(d, "submit", onSubmit);
  on(d, "invalid", onInvalid);
  ["play", "pause", "timeupdate", "ended"].forEach(function (n) { on(d, n, onMedia); });
  on(w, "scroll", scrollTick, { passive: true });
  on(w, "scroll", xpScroll, { passive: true });
  on(d, "focusin", xpFocusIn);
  on(d, "focusout", xpFocusOut);
  on(d, "pointermove", xpMove, { passive: true });
  on(w, "error", xpOnError, false);
  on(w, "popstate", function () { emit("back_button", {}); onNav(); }, false);
  on(d, "visibilitychange", function () {
    if (page) { if (visibleNow()) page.since = Date.now(); else if (page.since) { page.vis += Date.now() - page.since; page.since = 0; } }
    if (!visibleNow()) { endPageSoft(); beacon(); xpSend(false); xpReplayFlush(true); }
  }, false);
  on(w, "pagehide", function () { endPage(); beacon(); xpReplayFlush(true); }, false);
  patchHistory();
  watchDom();
}
function endPageSoft() {
  // Tab hidden: report forms left mid-way now (the tab may never come back); time_on_page waits for pagehide.
  if (page) page.forms.forEach(function (st) { if (st.touched && !st.submitted && !st.abandoned) { st.abandoned = true; emit("form_abandon", { form_id: st.id, last_field: st.last }); } });
}
function loadTiming() {
  try {
    var nav = performance.getEntriesByType("navigation")[0];
    if (nav && nav.loadEventEnd > 0) emit("page_load_time", { ms: Math.round(nav.loadEventEnd) });
  } catch (e) { /* unsupported */ }
}
function start(c) {
  cfg = c;
  allowed = c.events || {};
  (c.all_types || []).forEach(function (t) { CATS[t] = 1; });
  var saved = store("l", "_aud_consent");
  if (saved && saved.c && saved.v === c.notice_version) consent = saved.c;
  install();
  var ready = function () {
    newPage();
    if (d.readyState === "complete") setTimeout(loadTiming, 0); else on(w, "load", function () { setTimeout(loadTiming, 0); }, false);
    if (!consent) showBanner(); else { floating(); if (consent.analytics) resend(); }
    var e = early; early = [];
    e.forEach(function (x) { if (x[0] === "__prefs") openPreferences(); else emit(x[0], x[1], x[2]); });
    stubQ.forEach(function (x) { try { api[x[0]].apply(null, x[1] || []); } catch (err) { /* bad call */ } });
    stubQ = [];
  };
  if (d.body) ready(); else on(d, "DOMContentLoaded", ready, false);
}
function load(n) {
  fetch(EP + "/config", { credentials: "omit" })
    .then(function (r) { if (!r.ok) throw new Error("config " + r.status); return r.json(); })
    .then(start, function () { if (n < 3) setTimeout(function () { load(n + 1); }, 2000 * (n + 1)); });
}

var api = {
  __v: 1,
  track: track,
  identify: function (t) {
    t = t || {};
    if (!consent || !consent.analytics) return Promise.resolve(null);
    return emit("identify", {}, { now: true, traits: { phone: t.phone ? String(t.phone).slice(0, 40) : undefined, email: t.email ? String(t.email).slice(0, 254) : undefined } });
  },
  page: function () { newPage(); },
  search: search,
  submitForm: submitForm,
  openPreferences: openPreferences,
  consent: function () { return consent; },
  onConsent: function (f) { if (typeof f === "function") { consentFns.push(f); if (consent) f(consent); } },
  flush: function () { return flush(true); }
};
w.audience = api;
load(0);
