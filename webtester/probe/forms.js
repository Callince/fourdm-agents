// Form testing — installed into a freshly loaded page by site_probe.py.
//
// SAFE MODE IS THE DEFAULT, and it is a real sandbox rather than a promise:
// every route by which a form can send data off the page is intercepted before
// the test touches a field — native submission, form.submit(), fetch(),
// XMLHttpRequest and sendBeacon. The site's own JavaScript still runs (that is
// the validation being tested), but nothing it tries to send leaves the
// browser; the attempt is recorded instead. A lead form tested here does NOT
// land in the client's CRM.
//
// Only "submit" mode (an explicit opt-in on the audit form, with a test email
// the user supplies) lets a valid submission through.
//
// Usage from Python:  __wtFormsInstall(guard:boolean) then __wtFormsRun(formIndex, scenario, testEmail)
window.__wtFormsInstall = function (guard) {
  if (window.__wtF) return;
  const F = window.__wtF = { submits: [], blocked: [], invalid: [], navigations: 0 };
  document.addEventListener('invalid', e => { F.invalid.push((e.target && (e.target.name || e.target.id || e.target.type)) || '?'); }, true);
  // Two listeners on window. The capture one runs before any site handler and
  // only records. The bubble one runs AFTER every site handler, so it can see
  // whether the site's JavaScript took the submission over (defaultPrevented —
  // an AJAX form) or left the browser to post it natively — and only then, in
  // safe mode, cancels the native post. A browser performs a submit's default
  // action after dispatch completes, so cancelling here is still in time.
  // (site_probe.py additionally blocks the form's target URL at the DevTools
  // network layer, so a handler that stops propagation cannot leak a post.)
  window.addEventListener('submit', e => {
    // getAttribute, not .action/.method: a field named "action" or "method" shadows them (WordPress search forms do this).
    const f = e.target, act = f.getAttribute && f.getAttribute('action');
    F.submits.push({ action: act ? new URL(act, location.href).href : location.href, method: String((f.getAttribute && f.getAttribute('method')) || 'get').toLowerCase() });
  }, true);
  window.addEventListener('submit', e => {
    const last = F.submits[F.submits.length - 1];
    if (last) last.native = !e.defaultPrevented;
    if (guard) e.preventDefault();
  }, false);
  if (!guard) return;
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () { const act = this.getAttribute('action'); F.blocked.push({ via: 'form.submit()', url: act ? new URL(act, location.href).href : location.href }); };
  HTMLFormElement.prototype.__wtNativeSubmit = nativeSubmit;
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (method !== 'GET' && method !== 'HEAD') {
      F.blocked.push({ via: 'fetch', method, url: String(url).slice(0, 300) });
      // Answer as a generic success so the site's "thank you" path runs and can
      // be observed — the request itself went nowhere.
      return Promise.resolve(new Response('{"success":true,"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return nativeFetch.apply(this, arguments);
  };
  const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__wtM = String(m || 'GET').toUpperCase(); this.__wtU = String(u || ''); return open.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (this.__wtM && this.__wtM !== 'GET' && this.__wtM !== 'HEAD') { F.blocked.push({ via: 'XMLHttpRequest', method: this.__wtM, url: this.__wtU.slice(0, 300) }); return; }
    return send.apply(this, arguments);
  };
  if (navigator.sendBeacon) navigator.sendBeacon = function (u) { F.blocked.push({ via: 'sendBeacon', url: String(u).slice(0, 300) }); return true; };
};

// Multi-step forms: find the visible "Next / Continue" control of the current
// step. Returns atSubmit when the final submit button is the visible one.
const __wtVis = e => {
  if (!e) return false;
  const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
  if (!(r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0)) return false;
  // Not clipped out by an overflow container (the off-screen steps of a slider form).
  for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
    const ps = getComputedStyle(n);
    if (Number(ps.opacity) === 0 || n.getAttribute('aria-hidden') === 'true') return false;
    if (ps.overflowX !== 'visible' || ps.overflowY !== 'visible') {
      const q = n.getBoundingClientRect();
      if (r.right <= q.left + 1 || r.left >= q.right - 1 || r.bottom <= q.top + 1 || r.top >= q.bottom - 1) return false;
    }
  }
  return true;
};
// The text a user can actually SEE inside a container. A slider form keeps its
// later steps — even its thank-you slide — in the DOM from the start, so only
// what comes into view after the click counts as a response.
const __wtVisibleText = root => Array.from(root.querySelectorAll('*'))
  .filter(e => Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim()) && __wtVis(e))
  .map(e => Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').trim()).filter(Boolean).join('\n').slice(0, 4000);
const __wtNextBtn = f => Array.from(f.querySelectorAll('button, [role="button"], input[type="button"], a')).find(b => __wtVis(b) && /^(next|continue|proceed|next step|go to step)\b/i.test((b.innerText || b.value || '').trim()));
const __wtSubmitBtn = f => Array.from(f.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])')).filter(b => !/^(next|continue|proceed|back|previous)\b/i.test((b.innerText || b.value || '').trim()));
window.__wtFormsNext = function (index) {
  const f = document.forms[index];
  if (!f) return { error: 'form gone' };
  if (__wtSubmitBtn(f).some(__wtVis)) return { atSubmit: true };
  const n = __wtNextBtn(f);
  if (!n) return { atSubmit: true, noNext: true };
  n.click();
  return { advanced: true, label: (n.innerText || n.value || '').trim().slice(0, 30) };
};

window.__wtFormsRun = function (index, scenario, testEmail, fillOnly) {
  const f = document.forms[index];
  if (!f) return { error: 'form not found after reload' };
  const F = window.__wtF;
  const fields = Array.from(f.elements).filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|reset|image|file)$/.test(e.type));
  const set = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    // Set through the native setter so React/Vue controlled inputs register it.
    if (desc && desc.set) desc.set.call(el, v); else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const validFor = el => {
    const k = (el.name + ' ' + el.id + ' ' + (el.getAttribute('autocomplete') || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase();
    if (el.type === 'email' || /e-?mail/.test(k)) return testEmail;
    if (el.type === 'tel' || /phone|mobile|tel\b|contact.?no/.test(k)) return '9876543210';
    if (el.type === 'url' || /website|url/.test(k)) return 'https://example.com';
    if (el.type === 'number') return el.min || '1';
    if (el.type === 'date') return new Date().toISOString().slice(0, 10);
    if (/first/.test(k)) return 'WebTester';
    if (/last|surname/.test(k)) return 'QA';
    if (/name/.test(k)) return 'WebTester QA';
    if (/company|organi[sz]ation|business/.test(k)) return 'WebTester QA Test';
    if (/city/.test(k)) return 'Chennai';
    if (/zip|postal|pin/.test(k)) return '600001';
    if (/subject/.test(k)) return 'Automated QA test';
    if (el.tagName === 'TEXTAREA' || /message|comment|enquiry|inquiry|query/.test(k)) return 'This is an automated QA test sent by WebTester+. Please ignore this message.';
    if (el.type === 'search') return 'test';
    return 'WebTester QA';
  };
  const invalidFor = el => {
    if (el.type === 'email' || /e-?mail/i.test(el.name)) return 'not-an-email';
    if (el.type === 'tel' || /phone|mobile/i.test(el.name)) return 'abc';
    if (el.type === 'url') return 'not a url';
    if (el.type === 'number') return 'x';
    return '';
  };
  for (const el of fields) {
    if (scenario === 'empty') {
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = false; else if (el.tagName !== 'SELECT') set(el, '');
    } else if (scenario === 'invalid') {
      if (el.type === 'checkbox' || el.type === 'radio') continue;
      if (el.tagName === 'SELECT') continue;
      set(el, invalidFor(el));
    } else {
      // Required boxes are ticked, and so is the first box of every group:
      // "pick at least one service" is usually enforced in JavaScript, not markup.
      if (el.type === 'checkbox') {
        const first = el.name && f.querySelector(`input[type=checkbox][name="${CSS.escape(el.name)}"]`) === el;
        if ((el.required || first || !el.name) && !el.checked) el.click();
        continue;
      }
      if (el.type === 'radio') { const grp = f.querySelectorAll(`input[type=radio][name="${CSS.escape(el.name)}"]`); if (grp[0] && !Array.from(grp).some(r => r.checked)) { grp[0].checked = true; grp[0].dispatchEvent(new Event('change', { bubbles: true })); } continue; }
      if (el.tagName === 'SELECT') { if (el.options.length > 1 && el.selectedIndex <= 0) { el.selectedIndex = 1; el.dispatchEvent(new Event('change', { bubbles: true })); } continue; }
      set(el, validFor(el));
    }
  }
  const before = { submits: F.submits.length, blocked: F.blocked.length, invalid: F.invalid.length,
    text: __wtVisibleText(f.parentElement || f) };
  const nativeValid = f.checkValidity();
  if (fillOnly) return { filled: fields.length };
  // Press what a user would press: the visible submit button; on an earlier
  // step of a multi-step form, the visible Next button.
  const subs = __wtSubmitBtn(f);
  const btn = subs.find(__wtVis) || __wtNextBtn(f) || subs[0] || f.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
  let clicked = false;
  try { if (btn) { btn.click(); clicked = true; } else if (f.requestSubmit) { f.requestSubmit(); clicked = true; } } catch (e) { /* recorded below */ }
  return { clicked, nativeValid, before, hadButton: !!btn };
};

// Human mode: Selenium types and clicks for real; these helpers only FIND
// things and take the before/after snapshots.
window.__wtFormsTargets = function (index) {
  const f = document.forms[index];
  if (!f) return null;
  const all = Array.from(f.elements).filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|reset|image|file)$/.test(e.type) && !e.disabled && !e.readOnly);
  // A custom-styled checkbox hides its real input; a person clicks the label.
  const viaLabel = e => (e.type === 'checkbox' || e.type === 'radio') && !__wtVis(e) && e.labels && e.labels[0] && __wtVis(e.labels[0]);
  const vis = all.filter(e => __wtVis(e) || viaLabel(e));
  const labelOf = e => ((e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || '').trim().slice(0, 80);
  const subs = __wtSubmitBtn(f);
  return {
    fields: vis,
    meta: vis.map(e => ({ tag: e.tagName.toLowerCase(), type: (e.type || '').toLowerCase(), name: e.getAttribute('name') || '', id: e.getAttribute('id') || '',
      autocomplete: e.getAttribute('autocomplete') || '', placeholder: e.getAttribute('placeholder') || '', label: labelOf(e), required: e.required || e.getAttribute('aria-required') === 'true',
      checked: !!e.checked, options: e.tagName === 'SELECT' ? e.options.length : 0, selectedIndex: e.tagName === 'SELECT' ? e.selectedIndex : -1, viaLabel: viaLabel(e),
      firstOfGroup: (e.type === 'checkbox' || e.type === 'radio') ? f.querySelector(`input[type="${e.type}"][name="${CSS.escape(e.getAttribute('name') || '')}"]`) === e : false })),
    hiddenFields: all.length - vis.length,
    submit: subs.find(__wtVis) || null,
    next: subs.some(__wtVis) ? null : (__wtNextBtn(f) || null),
    anySubmit: subs[0] || null
  };
};
window.__wtFormsSnapshot = function (index) {
  const f = document.forms[index], F = window.__wtF;
  return { submits: F.submits.length, blocked: F.blocked.length, invalid: F.invalid.length, text: f ? __wtVisibleText(f.parentElement || f) : '', valid: f ? f.checkValidity() : null };
};
// Has the page reacted to the submission yet (a send, a submit event, a
// validation state, new visible text)?
window.__wtFormsReacted = function (index, before) {
  const F = window.__wtF, f = document.forms[index];
  if (F.submits.length > before.submits || F.blocked.length > before.blocked || F.invalid.length > before.invalid) return true;
  if (!f) return true;
  if (f.querySelector('[aria-invalid="true"]')) return true;
  return __wtVisibleText(f.parentElement || f) !== before.text;
};

// Read back what happened ~1.5s after the click: native validation messages,
// ARIA error states, visible error text near the form, and what the page tried
// to send.
window.__wtFormsObserve = function (index, before) {
  const f = document.forms[index], F = window.__wtF;
  const out = {
    submitEvents: F.submits.length - before.submits, blockedSends: F.blocked.slice(before.blocked),
    nativeSubmit: F.submits.slice(before.submits).some(x => x.native),
    jsHandled: F.submits.slice(before.submits).some(x => x.native === false),
    nativeInvalidEvents: F.invalid.length - before.invalid, formStillPresent: !!f
  };
  if (!f) return out;
  const fields = Array.from(f.elements).filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(hidden|submit|button|reset|image)$/.test(e.type));
  out.invalidFields = fields.filter(e => !e.checkValidity()).map(e => ({ name: e.name || e.id || e.type, msg: e.validationMessage }));
  out.ariaInvalid = f.querySelectorAll('[aria-invalid="true"]').length;
  const scope = f.parentElement || f;
  // What came INTO VIEW after the click: a next step, an inline error, a
  // toast, a thank-you — "nothing happened" is claimed only when nothing did.
  const after = __wtVisibleText(scope);
  if (before.text != null && after !== before.text) {
    const seen = new Set(before.text.split('\n').map(x => x.trim()).filter(Boolean));
    out.newText = after.split('\n').map(x => x.trim()).filter(x => x && !seen.has(x)).slice(0, 8);
  }
  const fresh = (out.newText || []).join('\n');
  out.errorTexts = (out.newText || []).filter(t => t.length < 160 && /(required|invalid|please (enter|provide|fill|select|choose)|must be|is not valid|error|incorrect|enter a valid|select at least)/i.test(t)).slice(0, 6);
  out.successText = (fresh.match(/(thank you|thanks for|we('| wi)ll be in touch|will (reach|get back|contact)|reach you|successfully|received your|message (has been )?sent|subscribed|submitted)[^.\n]{0,80}/i) || [])[0] || '';
  return out;
};
