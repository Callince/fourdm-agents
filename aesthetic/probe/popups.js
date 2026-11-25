/* Aesthetic+ pop-up handler — injected into the page by the Selenium harness.
 *
 * window.__wtPopups(stage, mode) finds what stands between a visitor and the
 * page — cookie/consent banners, modal dialogs, newsletter / lead / offer
 * pop-ups, full-screen interstitials, scroll locks — records each one (what it
 * says, how much of the screen it covers, whether it offers a way out) and,
 * with mode 'close', dismisses it the way a visitor would:
 *
 *   consent banners   the privacy-preserving choice first (Reject / Necessary
 *                     only / Decline); Accept only when no such choice exists
 *   dialogs & popups  the close control (×, Close, No thanks, Not now …)
 *
 * With mode 'hide' (used after Escape has also failed) a layer that still
 * blocks the page is hidden with CSS and the page's scroll lock is released —
 * recorded as "hidden by the tester", because a visitor cannot do that.
 *
 * It never presses a button that submits, subscribes, buys or signs in, and
 * never follows a link to another page: nothing is sent to or changed on the
 * measured site beyond what any visitor's cookie choice records.
 */
(function () {
  if (window.__wtPopups) return;
  const vw = () => window.innerWidth, vh = () => window.innerHeight;
  const txt = e => ((e && (e.innerText || e.textContent)) || '').replace(/\s+/g, ' ').trim();
  const attr = (e, n) => (e && e.getAttribute && e.getAttribute(n)) || '';
  const shown = e => {
    if (!e || !e.getBoundingClientRect) return false;
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.bottom > 0 && r.right > 0 && r.top < vh() && r.left < vw();
  };
  const cover = e => {
    const r = e.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, vw()) - Math.max(r.left, 0)), h = Math.max(0, Math.min(r.bottom, vh()) - Math.max(r.top, 0));
    return Math.round(100 * w * h / (vw() * vh()));
  };
  // How much of the screen a layer REALLY takes from the visitor: the share of
  // a 5x5 grid of points where a click would land on it. A full-screen but
  // transparent, click-through container (Wix's "pinned layer", sticky-element
  // wrappers) scores ~0 and is not a pop-up.
  const hitCover = e => {
    let hit = 0;
    for (let i = 1; i <= 5; i++) for (let j = 1; j <= 5; j++) {
      const p = document.elementFromPoint(vw() * (i - 0.5) / 5, vh() * (j - 0.5) / 5);
      if (p && (p === e || e.contains(p))) hit++;
    }
    return hit * 4;
  };
  const sel = e => {
    if (!e || e === document.body) return 'body';
    if (e.id && !/^\d/.test(e.id)) return '#' + CSS.escape(e.id);
    const cls = (typeof e.className === 'string' ? e.className : '').trim().split(/\s+/).filter(c => c && !/[:\[\]]/.test(c)).slice(0, 2);
    return e.tagName.toLowerCase() + (cls.length ? '.' + cls.map(c => CSS.escape(c)).join('.') : '');
  };
  // Controls that must never be pressed: they send, subscribe, buy or sign in.
  const DANGER = /subscribe|sign ?up|register|submit|send|buy|order|checkout|pay|add to cart|book|download|login|log in|sign in|get (the )?(offer|deal|quote|started)|claim|call me|request|apply|enquire|whatsapp/i;
  const REJECT = /^(reject( all)?|decline( all)?|deny( all)?|refuse( all)?|disagree|only (necessary|essential|required)( cookies)?|(use )?(necessary|essential|required) (cookies )?only|continue without accepting|no,? thanks|i do not accept)$/i;
  const ACCEPT = /^(accept( all)?( cookies)?|allow( all)?( cookies)?|agree( and close)?|i agree|got it|ok(ay)?|i understand|understood|continue|close|dismiss|yes,? i agree|accept & close|accept and continue)$/i;
  const CLOSE_TXT = /^(×|✕|✖|x|close|close (this|popup|dialog|window)|no,? thanks|no thank you|not now|maybe later|later|skip|dismiss|cancel|continue to (the )?(site|website)|i'?m not interested|not interested|back to site)$/i;
  const CLOSE_SEL = '[aria-label*="close" i], [aria-label*="dismiss" i], [title*="close" i], [data-dismiss], [data-bs-dismiss], [data-close], .close, .btn-close, [class*="close" i], [class*="dismiss" i], .mfp-close, .fancybox-close, .fancybox-button--close, .swal2-close, .pum-close, .dialog-close-button, .elementor-popup-modal .dialog-close-button, .modal-close, .popup-close';
  const clickableOk = b => {
    if (!b || !shown(b) || DANGER.test(txt(b)) || DANGER.test(attr(b, 'aria-label'))) return false;
    if (b.type === 'submit' && b.form && !/close|dismiss|cancel/i.test(txt(b) + attr(b, 'aria-label'))) return false;
    if (b.tagName === 'A') { const h = attr(b, 'href'); if (h && !/^(#|javascript:)/i.test(h)) return false; }   // never navigate away
    return true;
  };
  const press = b => { try { b.click(); return true; } catch (e) { return false; } };

  const CMPS = [
    ['OneTrust', '#onetrust-banner-sdk, #onetrust-consent-sdk', '#onetrust-reject-all-handler, .ot-pc-refuse-all-handler', '#onetrust-accept-btn-handler'],
    ['Cookiebot', '#CybotCookiebotDialog', '#CybotCookiebotDialogBodyButtonDecline', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept'],
    ['Didomi', '#didomi-host, #didomi-notice', '#didomi-notice-disagree-button', '#didomi-notice-agree-button'],
    ['Quantcast', '.qc-cmp2-container', '.qc-cmp2-summary-buttons button[mode="secondary"]', '.qc-cmp2-summary-buttons button[mode="primary"]'],
    ['CookieYes', '.cky-consent-container', '.cky-btn-reject', '.cky-btn-accept'],
    ['GDPR Cookie Consent', '#cookie-law-info-bar', '#cookie_action_close_header_reject', '#cookie_action_close_header'],
    ['Complianz', '#cmplz-cookiebanner-container, .cmplz-cookiebanner', '.cmplz-deny', '.cmplz-accept'],
    ['TrustArc', '#truste-consent-track, #truste-consent-content', '#truste-consent-required', '#truste-consent-button'],
    ['Osano', '.osano-cm-window', '.osano-cm-deny', '.osano-cm-accept-all'],
    ['iubenda', '#iubenda-cs-banner', '.iubenda-cs-reject-btn', '.iubenda-cs-accept-btn'],
    ['Cookie Notice', '#cookie-notice', '#cn-refuse-cookie', '#cn-accept-cookie'],
    ['Borlabs', '#BorlabsCookieBox', '[data-cookie-refuse], ._brlbs-refuse-btn', '[data-cookie-accept], ._brlbs-btn-accept-all'],
    ['Usercentrics', '#usercentrics-root, #usercentrics-cmp-ui', '[data-testid="uc-deny-all-button"]', '[data-testid="uc-accept-all-button"]'],
    ['Termly', '[data-tid="banner"], #termly-code-snippet-support', '[data-tid="banner-decline"]', '[data-tid="banner-accept"]'],
    ['Shopify', '#shopify-pc__banner', '#shopify-pc__banner__btn-decline', '#shopify-pc__banner__btn-accept'],
    ['Magento', '#notice-cookie-block, .message.global.cookie', null, '#btn-cookie-allow'],
    ['Wix', '[data-hook="consent-banner-root"]', '[data-hook="consent-banner-decline-button"]', '[data-hook="consent-banner-apply-button"]'],
    ['Squarespace', '.sqs-cookie-banner-v2, [data-test="cookie-banner"]', '.sqs-cookie-banner-v2-decline, [data-test="cookie-banner-decline"]', '.sqs-cookie-banner-v2-accept, [data-test="cookie-banner-accept"]'],
    ['HubSpot', '#hs-eu-cookie-confirmation', '#hs-eu-decline-button', '#hs-eu-confirmation-button'],
    ['CookieScript', '#cookiescript_injected', '#cookiescript_reject', '#cookiescript_accept'],
    ['Klaro', '.klaro .cookie-notice, .klaro .cookie-modal', '.klaro .cm-btn-decline, .klaro .cn-decline', '.klaro .cm-btn-accept-all, .klaro .cm-btn-success'],
    ['Moove GDPR', '#moove_gdpr_cookie_info_bar', '.moove-gdpr-infobar-reject-btn', '.moove-gdpr-infobar-allow-all'],
    ['Axeptio', '#axeptio_overlay', '#axeptio_btn_dismiss', '#axeptio_btn_acceptAll'],
    ['Finsweet (Webflow)', '[fs-cc="banner"]', '[fs-cc="deny"]', '[fs-cc="allow"]'],
    ['CookieFirst', '.cookiefirst-root', '[data-cookiefirst-action="reject"]', '[data-cookiefirst-action="accept"]'],
    ['Civic', '#ccc', '#ccc-reject-settings, #ccc-notify-reject', '#ccc-recommended-settings, #ccc-notify-accept'],
    ['Real Cookie Banner', '#real-cookie-banner', null, null]
  ];
  // Search a root and, if it has one, its open shadow DOM (web-component banners).
  const within = (root, sel) => sel ? Array.from(root.querySelectorAll(sel)).concat(root.shadowRoot ? Array.from(root.shadowRoot.querySelectorAll(sel)) : []) : [];
  const hostShown = e => shown(e) || (e.shadowRoot && Array.from(e.shadowRoot.querySelectorAll('*')).some(shown));

  function buttonsIn(root) {
    return within(root, 'button, a, [role="button"], input[type="button"], input[type="submit"], span, div')
      .filter(b => (b.tagName !== 'SPAN' && b.tagName !== 'DIV') || getComputedStyle(b).cursor === 'pointer' || b.onclick)
      .filter(shown).slice(0, 80);
  }
  const byText = (root, re) => buttonsIn(root).find(b => re.test(txt(b) || attr(b, 'aria-label') || attr(b, 'value')) && clickableOk(b));

  function consent(mode, out, handled) {
    for (const [vendor, root, rej, acc] of CMPS) {
      const box = Array.from(document.querySelectorAll(root)).find(hostShown);
      if (!box) continue;
      handled.add(box);
      const boxText = txt(box) || (box.shadowRoot ? Array.from(box.shadowRoot.querySelectorAll('p, div, span, h2')).map(txt).filter(Boolean).slice(0, 4).join(' ') : '');
      const rec = { type: 'consent', vendor, text: boxText.slice(0, 180), cover: cover(box), sel: sel(box), rejectOffered: false };
      const r = rej && (Array.from(document.querySelectorAll(rej)).concat(within(box, rej))).find(clickableOk);
      const r2 = r || byText(box, REJECT);
      rec.rejectOffered = !!r2;
      if (mode !== 'look') {
        const a = !r2 && ((acc && (Array.from(document.querySelectorAll(acc)).concat(within(box, acc))).find(clickableOk)) || byText(box, ACCEPT));
        rec.action = r2 && press(r2) ? 'rejected non-essential cookies' : a && press(a) ? 'accepted (no reject option offered)' : 'could not dismiss';
      }
      out.push(rec);
    }
    // A home-grown banner: a fixed/sticky block that talks about cookies.
    const generic = Array.from(document.querySelectorAll('body *')).filter(e => {
      if (handled.has(e) || Array.from(handled).some(h => h.contains(e) || e.contains(h))) return false;
      const cs = getComputedStyle(e); if (!/fixed|sticky/.test(cs.position)) return false;
      const t = txt(e); return t.length > 20 && t.length < 1500 && /cookie|consent|gdpr|privacy (settings|preferences)|we use cookies/i.test(t) && shown(e);
    }).slice(0, 2);
    for (const box of generic) {
      handled.add(box);
      const rec = { type: 'consent', vendor: 'custom banner', text: txt(box).slice(0, 180), cover: cover(box), sel: sel(box) };
      const r = byText(box, REJECT); rec.rejectOffered = !!r;
      if (mode !== 'look') { const a = !r && byText(box, ACCEPT); rec.action = r && press(r) ? 'rejected non-essential cookies' : a && press(a) ? 'accepted (no reject option offered)' : 'could not dismiss'; }
      out.push(rec);
    }
  }

  const POPUP_HINT = /modal|popup|pop-up|overlay|lightbox|newsletter|subscribe|interstitial|promo|offer|signup|lead|exit|mfp-|fancybox|swal|sweet|elementor-popup|pum-|dialog|drawer-open/i;
  function layers(handled) {
    const found = new Set();
    document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]').forEach(e => { if (shown(e)) found.add(e); });
    for (const e of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(e);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      if (!shown(e)) continue;
      const c = cover(e), z = parseInt(cs.zIndex, 10) || 0, hint = POPUP_HINT.test(String(e.className) + ' ' + e.id);
      const r = e.getBoundingClientRect();
      const topBar = r.top <= 2 && r.height < vh() * 0.2;          // a sticky header is not a pop-up
      if (topBar || e.tagName === 'HEADER' || e.tagName === 'NAV' || cs.pointerEvents === 'none') continue;
      if (!((cs.position === 'fixed' && c >= 30 && (z >= 10 || hint)) || (hint && c >= 15 && z >= 5))) continue;
      // Geometry alone is not enough — it must actually stand in the visitor's way.
      if (hitCover(e) < (hint ? 12 : 24)) continue;
      found.add(e);
    }
    // Keep the outermost of nested candidates; skip the consent banners already handled.
    return Array.from(found).filter(e => !Array.from(found).some(o => o !== e && o.contains(e)) && !Array.from(handled).some(h => h.contains(e) || e.contains(h)));
  }

  function closeLayer(e) {
    const scope = [e, e.parentElement].filter(Boolean);
    for (const s of scope) {
      const b = Array.from(s.querySelectorAll(CLOSE_SEL)).find(x => clickableOk(x) && !DANGER.test(txt(x)));
      if (b && press(b)) return 'closed (' + (attr(b, 'aria-label') || txt(b) || sel(b)).slice(0, 30) + ')';
      const t = byText(s, CLOSE_TXT);
      if (t && press(t)) return 'closed ("' + (txt(t) || attr(t, 'aria-label')).slice(0, 30) + '")';
    }
    if (e.tagName === 'DIALOG' && e.close) { try { e.close(); return 'closed (dialog.close)'; } catch (x) { /* next */ } }
    // A full-screen backdrop that closes on click (most modal libraries).
    const back = document.querySelector('.modal-backdrop, .mfp-bg, .fancybox-bg, .swal2-container, .pum-overlay, [class*="backdrop" i]');
    if (back && shown(back) && !DANGER.test(txt(back))) { try { back.click(); if (!shown(e)) return 'closed (backdrop click)'; } catch (x) { /* next */ } }
    return null;
  }

  window.__wtPopups = function (stage, mode) {
    mode = mode || 'close';
    const out = [], handled = new Set();
    try { consent(mode, out, handled); } catch (e) { out.push({ type: 'error', text: 'consent: ' + e.message }); }
    let remaining = 0;
    try {
      for (const e of layers(handled)) {
        const rec = { type: 'popup', text: txt(e).slice(0, 180), cover: hitCover(e), sel: sel(e), role: attr(e, 'role') || (e.tagName === 'DIALOG' ? 'dialog' : ''), hasForm: !!e.querySelector('form, input[type="email"], input[type="tel"]') };
        rec.closeOffered = !!Array.from(e.querySelectorAll(CLOSE_SEL)).find(x => clickableOk(x)) || !!byText(e, CLOSE_TXT);
        if (mode === 'close') {
          rec.action = closeLayer(e);
          if (!rec.action || shown(e)) { rec.action = rec.action ? rec.action + ' — still visible' : null; remaining++; }
        } else if (mode === 'hide') {
          e.setAttribute('data-wt-hidden', stage || '1');
          e.style.setProperty('display', 'none', 'important');
          rec.action = 'hidden by the tester (no working close control)';
        }
        out.push(rec);
      }
    } catch (e) { out.push({ type: 'error', text: 'layers: ' + e.message }); }
    // A page that locks scrolling after its pop-up is gone traps the visitor.
    const lock = ['html', 'body'].some(t => { const el = document.querySelector(t); return el && /hidden|clip/.test(getComputedStyle(el).overflowY); });
    if (lock && mode === 'hide') {
      document.documentElement.style.setProperty('overflow', 'auto', 'important');
      document.body.style.setProperty('overflow', 'auto', 'important');
      out.push({ type: 'scroll-lock', action: 'released by the tester', text: 'page scrolling was locked (overflow: hidden on html/body)' });
    }
    return { stage: stage || '', events: out, remaining, scrollLocked: lock };
  };
})();
