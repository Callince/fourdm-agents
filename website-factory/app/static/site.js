// Progressive enhancement only: every page works with this file blocked.
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Header: hide on the way down, return on the way up.
  const head = document.querySelector('.site-head');
  if (head) {
    let last = 0;
    addEventListener('scroll', () => {
      const y = scrollY;
      head.classList.toggle('moved', y > 8);
      head.classList.toggle('away', y > 420 && y > last + 4 && !head.classList.contains('open'));
      if (y < last - 4 || y < 420) head.classList.remove('away');
      last = y;
    }, { passive: true });
    const button = head.querySelector('.menu');
    const toggle = open => { head.classList.toggle('open', open); button.setAttribute('aria-expanded', open); };
    button?.addEventListener('click', () => toggle(!head.classList.contains('open')));
    addEventListener('keydown', e => { if (e.key === 'Escape' && head.classList.contains('open')) { toggle(false); button.focus(); } });
    head.querySelector('.nav')?.addEventListener('click', e => { if (e.target.closest('a')) toggle(false); });
  }

  // Large statements brighten word by word. The text stays one readable string for assistive technology.
  if (!calm) {
    document.querySelectorAll('[data-reveal=words]').forEach(el => {
      let n = 0;
      const walk = node => [...node.childNodes].forEach(child => {
        if (child.nodeType === 1) return walk(child);
        if (child.nodeType !== 3) return;
        const frag = document.createDocumentFragment();
        child.textContent.split(/(\s+)/).forEach(bit => {
          if (!bit.trim()) return frag.append(bit);
          const span = document.createElement('span');
          span.className = 'w';
          span.style.setProperty('--n', n++);
          span.textContent = bit;
          frag.append(span);
        });
        child.replaceWith(frag);
      });
      walk(el);
    });
    document.querySelectorAll('.s').forEach(s => s.querySelectorAll('[data-reveal=""]').forEach((el, i) => el.style.setProperty('--n', i % 6)));
  }
  const seen = new IntersectionObserver(entries => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); }
  }), { threshold: 0, rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('[data-reveal]').forEach(el => seen.observe(el));

  // Events go to whatever the owner approves; nothing is loaded here.
  const track = (name, detail) => dispatchEvent(new CustomEvent('site:event', { detail: { name, ...detail } }));
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-event]');
    if (el) track(el.dataset.event, { label: el.textContent.trim(), href: el.getAttribute('href') });
  });

  // Enquiry form: clear errors, no dead ends, and it never pretends to have sent something.
  document.querySelectorAll('form.form').forEach(form => {
    const fail = (input, text) => {
      const slot = form.querySelector(`#${input.id}-err`);
      if (slot) slot.textContent = text;
      input.toggleAttribute('aria-invalid', Boolean(text));
      if (text) input.setAttribute('aria-invalid', 'true');
    };
    const check = input => {
      const v = input.validity;
      const text = v.valid ? '' : v.valueMissing ? (input.type === 'checkbox' ? 'Please tick this to continue.' : 'Please fill this in.') : input.type === 'email' ? 'Please enter a full email address.' : 'Please check this entry.';
      fail(input, text);
      return !text;
    };
    form.noValidate = true;
    form.addEventListener('focusout', e => { if (e.target.matches('input,textarea,select') && e.target.value) check(e.target); });
    form.addEventListener('input', e => { if (e.target.getAttribute('aria-invalid') === 'true') check(e.target); });
    form.addEventListener('submit', async e => {
      if (form.hasAttribute('data-native') && [...form.querySelectorAll('input,textarea,select')].map(check).every(Boolean)) return; // the platform delivers it
      e.preventDefault();
      const bad = [...form.querySelectorAll('input,textarea,select')].filter(i => i.name !== 'website' && !check(i));
      if (bad.length) return bad[0].focus();
      if (form.elements.website?.value) return;
      const status = form.querySelector('.status');
      const data = Object.fromEntries(new FormData(form));
      delete data.website;
      const endpoint = form.dataset.endpoint;
      if (!endpoint) {
        const mail = form.dataset.mail;
        if (!mail) { status.textContent = 'This form is not connected yet. Please call or write to us using the details on this page.'; return; }
        const body = Object.entries(data).map(([k, v]) => `${k}: ${v}`).join('\n');
        location.href = `mailto:${mail}?subject=${encodeURIComponent('Website enquiry')}&body=${encodeURIComponent(body)}`;
        status.textContent = 'Your email app should now be open with the message ready to send.';
        return;
      }
      const button = form.querySelector('button');
      button.setAttribute('aria-busy', 'true');
      try {
        const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) });
        if (!r.ok) throw new Error(r.status);
        form.reset();
        status.textContent = 'Thank you. Your message has been sent.';
        track('form_sent', {});
      } catch {
        status.textContent = 'That did not go through. Please try again, or use the contact details on this page.';
      } finally { button.removeAttribute('aria-busy'); }
    });
  });

  // Consent: analytics stay off until someone says yes, and "no" is as easy as "yes".
  const box = document.querySelector('.consent');
  if (box) {
    const read = () => { try { return localStorage.getItem('consent'); } catch { return null; } };
    const write = v => { try { localStorage.setItem('consent', v); } catch { /* private mode: ask again next visit */ } };
    const load = () => {
      const id = box.dataset.ga;
      if (!id) return;
      const s = document.createElement('script');
      s.async = true; s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
      document.head.append(s);
      window.dataLayer = window.dataLayer || [];
      function gtag() { window.dataLayer.push(arguments); }
      gtag('js', new Date()); gtag('config', id, { anonymize_ip: true });
      addEventListener('site:event', e => gtag('event', e.detail.name, e.detail));
    };
    if (read() === 'yes') load();
    if (!read()) box.hidden = false;
    box.addEventListener('click', e => {
      const v = e.target.closest('[data-consent]')?.dataset.consent;
      if (!v) return;
      write(v); box.hidden = true;
      if (v === 'yes') load();
    });
    document.querySelectorAll('[data-consent-open]').forEach(b => b.addEventListener('click', () => { box.hidden = false; }));
  }
})();
// Pages built from a supplied design: menu, component states, forms and opening questions.
(() => {
  const all = (q, el = document) => [...el.querySelectorAll(q)];
  all('[data-menu]').forEach(b => {
    const drop = document.getElementById(b.getAttribute('aria-controls'));
    const set = open => { drop.classList.toggle('open', open); b.setAttribute('aria-expanded', open); };
    b.addEventListener('click', () => set(!drop.classList.contains('open')));
    addEventListener('keydown', e => { if (e.key === 'Escape' && drop.classList.contains('open')) { set(false); b.focus(); } });
    drop.addEventListener('click', e => { if (e.target.closest('a')) set(false); });
  });
  all('a[href$="#top"]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); scrollTo({ top: 0, behavior: 'smooth' }); }));
  const show = (host, to) => {
    const states = all(':scope > .st', host);
    const next = states.find(s => s.dataset.st === to) || states[(states.findIndex(s => s.classList.contains('on')) + 1) % states.length];
    states.forEach(s => s.classList.toggle('on', s === next));
  };
  all('[data-go]').forEach(b => b.addEventListener('click', () => {
    const [id, to] = b.dataset.go.split('|');
    const host = b.closest(`[data-host="${CSS.escape(id)}"]`) || b.closest('[data-host]');
    if (host) show(host, to);
  }));
  all('[data-on=click]').forEach(h => h.addEventListener('click', e => { if (!e.target.closest('a,button,input,select,textarea')) show(h, ''); }));
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) all('[data-on=timer]').forEach(h => setInterval(() => { if (!h.matches(':hover,:focus-within')) show(h, ''); }, Math.max(2500, Number(h.dataset.delay) || 4000)));
  all('[data-fxform]').forEach(form => {
    const note = document.createElement('p');
    note.className = 'fx-note'; note.setAttribute('role', 'status'); form.append(note);
    form.addEventListener('submit', e => {
      e.preventDefault();
      const bad = all('input,textarea,select', form).find(i => !i.checkValidity());
      if (bad) { note.textContent = `Please check: ${bad.getAttribute('aria-label') || 'this field'}.`; bad.focus(); return; }
      const ask = document.getElementById('fx-consent');
      if (!ask?.showModal) return;
      ask.returnValue = '';
      ask.onclose = async () => {
        if (ask.returnValue !== 'yes') return;
        const data = new FormData(form), lines = [...data].map(([k, v]) => `${k.replaceAll('_', ' ')}: ${v}`);
        if (ask.dataset.endpoint) {
          try { const r = await fetch(ask.dataset.endpoint, { method: 'POST', body: data, headers: { Accept: 'application/json' } }); note.textContent = r.ok ? 'Thank you. Your message was sent.' : 'It did not go through. Please write to us by email.'; if (r.ok) form.reset(); } catch { note.textContent = 'It did not go through. Please write to us by email.'; }
        } else { note.textContent = 'Your email app opens with this message. Press send there.'; location.href = `mailto:${ask.dataset.mail}?subject=${encodeURIComponent('Website enquiry')}&body=${encodeURIComponent(lines.join('\n'))}`; }
      };
      ask.showModal();
    });
  });
})();
