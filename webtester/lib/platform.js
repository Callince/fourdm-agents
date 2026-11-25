// What the site is built with, and how its developer writes code.
//
// The Builder's promise is that its code reads as if the site's own developer
// wrote it. That starts with facts, not a guess: the platform fingerprint the
// harness recorded, the server headers, and a style profile measured from the
// site's own HTML, CSS and JavaScript — indentation, quote style, semicolons,
// class-naming convention, units, colour notation, custom properties. Minified
// production files hide formatting; when they are all the site serves, the
// profile says so and the Builder falls back to the platform's conventions
// (and asks for the source files, which are always better).
'use strict';

function mode(counts) { const e = Object.entries(counts).sort((a, b) => b[1] - a[1]); return e.length && e[0][1] > 0 ? e[0][0] : null; }

function indentOf(text) {
  const c = { tabs: 0, '2 spaces': 0, '4 spaces': 0 };
  for (const line of text.split('\n').slice(0, 4000)) {
    const m = line.match(/^(\t+|( +))\S/);
    if (!m) continue;
    if (m[1][0] === '\t') c.tabs++;
    else if (m[1].length % 4 === 0) c['4 spaces']++;
    else if (m[1].length % 2 === 0) c['2 spaces']++;
  }
  // Four-space files also have lines at multiples of 2 only when they are
  // mixed; a clear 4-space file has almost none.
  return mode(c);
}

function jsStyle(text) {
  const single = (text.match(/'[^'\n]{0,80}'/g) || []).length, double = (text.match(/"[^"\n]{0,80}"/g) || []).length;
  const lines = text.split('\n').filter(l => l.trim().length > 3);
  const semi = lines.filter(l => /;\s*$/.test(l)).length;
  return {
    quotes: single > double * 1.3 ? 'single' : double > single * 1.3 ? 'double' : 'mixed',
    semicolons: lines.length ? (semi / lines.length > 0.3 ? 'yes' : 'no') : null,
    declarations: /\bconst\b|\blet\b/.test(text) ? (/\bvar\b/.test(text) ? 'const/let with some var' : 'const/let') : /\bvar\b/.test(text) ? 'var' : null,
    arrows: /=>/.test(text), jquery: /\$\(|jQuery\(/.test(text), modules: /\bimport\s.+from\s|export\s(default|const|function)/.test(text)
  };
}

function cssStyle(text, classes) {
  const px = (text.match(/\d(px)\b/g) || []).length, rem = (text.match(/\d(rem|em)\b/g) || []).length;
  const hex = (text.match(/#[0-9a-f]{3,8}\b/gi) || []).length, rgb = (text.match(/rgba?\(/g) || []).length, hsl = (text.match(/hsla?\(/g) || []).length;
  const bem = classes.filter(c => /__|--/.test(c)).length;
  const modules = classes.filter(c => /^[A-Z][A-Za-z]+_[a-zA-Z]+__[A-Za-z0-9_-]{5}$/.test(c)).length;
  const utility = classes.filter(c => /^(m|p)[trblxy]?-\d|^(flex|grid|text-|bg-|w-|h-|gap-|rounded)/.test(c)).length;
  const camel = classes.filter(c => /^[a-z]+[A-Z]/.test(c)).length;
  const naming = modules > classes.length * 0.2 ? 'CSS Modules (hashed Component_class__hash names — edit the .module.css file, not the built class)'
    : utility > classes.length * 0.3 ? 'utility-first (Tailwind-style classes)' : bem > classes.length * 0.15 ? 'BEM (block__element--modifier)'
      : camel > classes.length * 0.3 ? 'camelCase class names' : 'plain kebab-case class names';
  return {
    units: rem > px ? 'rem/em' : 'px', colours: mode({ hex, 'rgb()': rgb, 'hsl()': hsl }) || 'hex',
    customProperties: (text.match(/--[\w-]+\s*:/g) || []).length, naming,
    braceStyle: /\{\n/.test(text) ? 'opening brace on the selector line, one declaration per line' : 'compact'
  };
}

/* probe: the brand probe; assets: asset-audit files (with .sample text);
   userFiles: [{ name, content }] pasted/uploaded by the user — which, when
   present, are the ground truth and override everything measured from the
   live (compiled) site. */
function profile(probe, assets = [], userFiles = []) {
  const home = ((probe && probe.pages) || [])[0] || {};
  const c = home.collect || {};
  const stack = c.stack || {};
  const headers = home.docHeaders || {};
  const classes = [];
  for (const b of c.buttons || []) (b.sel || '').split(/[ >.]/).forEach(x => { if (x && !/[:#(]/.test(x)) classes.push(x); });
  const pick = type => userFiles.filter(f => type.test(f.name)).map(f => f.content).join('\n') ||
    assets.filter(a => a.type === (String(type).includes('css') ? 'css' : 'js') && a.sample && a.minified === false).map(a => a.sample).join('\n');
  const js = pick(/\.(m?js|jsx|ts|tsx|vue|svelte)$/i), css = pick(/\.(css|scss|sass|less)$/i);
  const html = userFiles.filter(f => /\.(html?|php|liquid|twig|njk|hbs|erb|jsx|tsx|vue|astro)$/i.test(f.name)).map(f => f.content).join('\n');
  const minifiedOnly = !userFiles.length && assets.length && assets.every(a => a.minified !== false);
  const platform = (stack.detected || []);
  const conventions = [];
  if (platform.includes('Next.js')) conventions.push('Next.js: edit components under app/ or pages/ (JSX/TSX), styles in *.module.css or global CSS; config headers/redirects in next.config.js');
  if (platform.includes('WordPress')) conventions.push('WordPress: changes go in a CHILD theme (functions.php, template parts, style.css) or a site plugin — never in the parent theme or core');
  if (platform.includes('Elementor')) conventions.push('Elementor: layout lives in the page builder (JSON), so markup changes are made in the Elementor editor or via widget custom CSS/attributes');
  if (platform.includes('Shopify')) conventions.push('Shopify: Liquid sections/snippets in the theme (Online Store → Themes → Edit code); assets in /assets; use {{ \'file.css\' | asset_url }}');
  if (platform.includes('Webflow')) conventions.push('Webflow: design changes in the Designer; custom code in Page Settings / Site Settings → Custom Code');
  if (platform.includes('Wix') || platform.includes('Squarespace')) conventions.push('Hosted builder: markup cannot be edited directly — changes via the editor, Velo (Wix) or Code Injection (Squarespace)');
  if (platform.includes('Magento')) conventions.push('Magento: a child theme under app/design/frontend; layout XML + .phtml templates; LESS for styles');
  if (platform.includes('Drupal')) conventions.push('Drupal: a sub-theme (Twig templates, libraries.yml for assets)');
  if (platform.includes('React') && !platform.includes('Next.js')) conventions.push('React SPA: edit components (JSX/TSX) in the source repo; the live bundle is compiled');
  return {
    platform, server: headers.server || '', poweredBy: headers['x-powered-by'] || '', generator: stack.generator || '',
    html: html ? { indent: indentOf(html) } : null,
    js: js ? { indent: indentOf(js), ...jsStyle(js) } : null,
    css: css ? { indent: indentOf(css), ...cssStyle(css, classes) } : { ...cssStyle('', classes) },
    sourceOfStyle: userFiles.length ? 'the source files you provided' : minifiedOnly ? 'only minified production files were available — formatting follows the platform\'s conventions' : 'the unminified files the site serves',
    conventions
  };
}

module.exports = { profile, indentOf, jsStyle, cssStyle };
