// Shop behaviour. Every step also works without this file: forms post, links open pages.
(() => {
  const $ = (q, el = document) => el.querySelector(q);
  const $$ = (q, el = document) => [...el.querySelectorAll(q)];
  const body = document.body.dataset;
  document.documentElement.classList.replace('no-js', 'js');
  const parse = text => new DOMParser().parseFromString(text, 'text/html');
  const say = text => { const live = $('[data-live]'); if (live) live.textContent = text; };
  const wait = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // Drawers
  const open = id => { const box = document.getElementById(id); if (box && !box.open) box.showModal(); return box; };
  document.addEventListener('click', e => {
    const opener = e.target.closest('[data-open]');
    if (opener && document.getElementById(opener.dataset.open)) { e.preventDefault(); open(opener.dataset.open); }
    if (e.target.closest('[data-close]')) e.target.closest('dialog')?.close();
    if (e.target instanceof HTMLDialogElement) {
      const r = e.target.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close();
    }
  });

  // Cart
  const drawer = () => $('[data-drawer]');
  const page = () => $('[data-cart]');
  const sections = () => [drawer()?.dataset.drawer, page()?.dataset.cart].filter(Boolean);
  const paint = data => {
    Object.entries(data.sections || {}).forEach(([id, text]) => {
      if (!text) return;
      const fresh = parse(text);
      const box = drawer();
      if (box && box.dataset.drawer === id) box.innerHTML = $('[data-drawer]', fresh).innerHTML;
      const cart = page();
      if (cart && cart.dataset.cart === id) cart.innerHTML = $('[data-cart]', fresh).innerHTML;
    });
  };
  const refresh = async () => {
    const cart = await (await fetch(`${body.cartUrl}.js`)).json();
    $$('[data-cart-count]').forEach(c => { c.textContent = cart.item_count; c.hidden = cart.item_count === 0; });
  };
  const change = async (line, quantity) => {
    const r = await fetch(`${body.cartChange}.js`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ line, quantity, sections: sections(), sections_url: location.pathname }) });
    const data = await r.json();
    if (!r.ok) { say(data.description || data.message || ''); return; }
    paint(data);
    await refresh();
  };
  document.addEventListener('submit', async e => {
    const form = e.target.closest('form[data-add]');
    if (!form) return;
    e.preventDefault();
    const button = $('[name=add]', form), slot = $('[data-error]', form);
    if (!form.reportValidity()) return;
    button.setAttribute('aria-busy', 'true');
    if (slot) slot.textContent = '';
    try {
      const data = new FormData(form);
      data.append('sections', sections().join(','));
      data.append('sections_url', location.pathname);
      const r = await fetch(`${body.cartAdd}.js`, { method: 'POST', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: data });
      const out = await r.json();
      if (!r.ok) { if (slot) slot.textContent = out.description || out.message; return; }
      paint(out);
      await refresh();
      open('cart');
    } catch {
      form.submit();
    } finally { button.removeAttribute('aria-busy'); }
  });
  document.addEventListener('click', e => {
    const step = e.target.closest('[data-step]');
    if (step) {
      const input = $('input', step.closest('[data-qty]'));
      const size = Number(input.step) || 1, next = (Number(input.value) || 0) + Number(step.dataset.step) * size;
      input.value = Math.max(Number(input.min) || 0, input.max ? Math.min(Number(input.max), next) : next);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const gone = e.target.closest('[data-remove]');
    if (gone) { e.preventDefault(); change(Number(gone.dataset.remove), 0); }
  });
  const later = wait((line, n) => change(line, n), 350);
  document.addEventListener('change', e => {
    if (e.target.matches('input[data-line]')) later(Number(e.target.dataset.line), Number(e.target.value));
    if (e.target.matches('.locale select')) e.target.form.submit();
  });

  // Product options: the page part is drawn again by the shop, so price, stock and pictures are always right.
  $$('[data-product]').forEach(root => {
    const show = id => {
      const stage = $('[data-stage]', root), item = id && $(`[data-media="${CSS.escape(String(id))}"]`, root);
      if (!stage || !item) return;
      stage.scrollTo({ left: item.offsetLeft - stage.offsetLeft, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      $$('[data-show]', root).forEach(b => b.toggleAttribute('aria-current', false));
      $(`[data-show="${CSS.escape(String(id))}"]`, root)?.setAttribute('aria-current', 'true');
    };
    root.addEventListener('click', e => { const b = e.target.closest('[data-show]'); if (b) show(b.dataset.show); });
    const pickup = async () => {
      const box = $('[data-pickup]', root);
      if (!box || box.hidden || !box.dataset.pickup) return;
      const r = await fetch(`${box.dataset.root.replace(/\/$/, '')}/variants/${box.dataset.pickup}/?section_id=pickup-availability`);
      if (r.ok) box.innerHTML = $('.pickup', parse(await r.text()))?.outerHTML || '';
    };
    const recommend = () => $$('[data-recommend]', root).forEach(load);
    root.addEventListener('change', async e => {
      const picked = e.target.closest('[data-value]');
      if (!picked) return;
      const ids = $$('[data-value]:checked', root).map(i => i.dataset.value).join(',');
      const base = picked.dataset.productUrl || root.dataset.url;
      const focus = picked.id;
      const r = await fetch(`${base}?section_id=${root.dataset.section}&option_values=${ids}`);
      if (!r.ok) return;
      const fresh = $('[data-product]', parse(await r.text()));
      if (!fresh) return;
      const count = $('[name=quantity]', root)?.value;
      $('[data-buy]', root).replaceWith($('[data-buy]', fresh));
      const lead = $('[aria-current=true][data-show]', fresh)?.dataset.show;
      if (picked.dataset.productUrl) { $('[data-gallery]', root).replaceWith($('[data-gallery]', fresh)); root.dataset.url = fresh.dataset.url; } else show(lead);
      const q = $('[name=quantity]', root);
      if (q && count) q.value = count;
      document.getElementById(focus)?.focus();
      const id = $('form[data-add] [name=id]', root)?.value;
      if (id) history.replaceState({}, '', `${base}?variant=${id}`);
      say($('[data-price]', root)?.textContent.trim().replace(/\s+/g, ' ') || '');
      window.Shopify?.PaymentButton?.init();
      pickup(); recommend();
    });
    root.addEventListener('toggle', e => {
      if (!e.target.matches('.gift')) return;
      $$('[data-gift]', root).forEach(i => { i.disabled = !e.target.open; });
      const zone = $('[data-offset]', root);
      if (zone) zone.value = new Date().getTimezoneOffset();
    }, true);
    pickup();
  });

  // Recommendations load when they are about to be seen.
  async function load(box) {
    if (!box.dataset.url || box.dataset.done) return;
    box.dataset.done = '1';
    const r = await fetch(box.dataset.url);
    if (!r.ok) return;
    const fresh = $('[data-recommend]', parse(await r.text()));
    if (fresh && fresh.innerHTML.trim()) { box.innerHTML = fresh.innerHTML; $$('[data-reveal]', box).forEach(el => el.classList.add('in')); }
  }
  const near = new IntersectionObserver(rows => rows.forEach(row => { if (row.isIntersecting) { near.unobserve(row.target); load(row.target); } }), { rootMargin: '0px 0px 500px 0px' });
  $$('[data-recommend]').forEach(box => near.observe(box));

  // Filters
  document.addEventListener('change', wait(async e => {
    const form = e.target.closest?.('[data-facets]');
    if (!form) return;
    const query = new URLSearchParams([...new FormData(form)].filter(([, v]) => v !== ''));
    const box = form.closest('[data-results]');
    const url = `${form.getAttribute('action')}?${query}`;
    const r = await fetch(`${url}&section_id=${box.dataset.results}`);
    if (!r.ok) { location.href = url; return; }
    const fresh = $('[data-results]', parse(await r.text()));
    if (!fresh) { location.href = url; return; }
    const opened = $$('.facet', box).map(d => d.open), focus = document.activeElement?.name && [document.activeElement.name, document.activeElement.value];
    box.innerHTML = fresh.innerHTML;
    $$('.facet', box).forEach((d, i) => { d.open = Boolean(opened[i]); });
    $$('[data-reveal]', box).forEach(el => el.classList.add('in'));
    if (focus) $$('input,select', box).find(i => i.name === focus[0] && (i.tagName === 'SELECT' || i.value === focus[1]))?.focus();
    history.replaceState({}, '', url);
  }, 250));

  // Search suggestions
  $$('[data-predict]').forEach(input => {
    const out = input.closest('dialog')?.querySelector('[data-predict-results]');
    let last = 0;
    input.addEventListener('input', wait(async () => {
      const q = input.value.trim(), turn = ++last;
      if (q.length < 2) { out.replaceChildren(); input.setAttribute('aria-expanded', 'false'); return; }
      const r = await fetch(`${body.predictive}?q=${encodeURIComponent(q)}&resources[limit]=6&resources[options][unavailable_products]=last&section_id=predictive-search`);
      if (!r.ok || turn !== last) return;
      const found = $('.predict', parse(await r.text()));
      out.replaceChildren(...(found ? [found] : []));
      input.setAttribute('aria-expanded', String(Boolean(found)));
    }, 220));
  });
})();
