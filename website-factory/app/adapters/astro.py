"""Astro adapter: ships almost no JavaScript. Content sits in JSON that editors or a CMS export can replace."""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from ..sir import Site
from ..template import PIC, pic_sizes
from . import compile as comp, nextjs, static

UI = {
    "Picture": """---
import media from '../../content/media.json';

interface Asset {
  alt: string;
  w: number;
  h: number;
  sizes: { w: number; file: string }[];
  svg?: string;
}

interface Props {
  id?: string;
  class?: string;
  sizes?: string;
  eager?: boolean;
}

const { id = '', class: className, sizes = '100vw', eager = false } = Astro.props;
const asset = (media as Record<string, Asset>)[id];
const set = (ext: string) => asset.sizes.map((s) => `/media/${s.file}.${ext} ${s.w}w`).join(', ');
const fallback = asset?.sizes.find((s) => s.w >= 800) ?? asset?.sizes.at(-1);
---

{!asset && <span class={className} aria-hidden="true" />}
{asset?.svg && <span class={className} set:html={asset.svg} />}
{asset && !asset.svg && (
  <picture class={className}>
    <source type="image/avif" srcset={set('avif')} sizes={sizes} />
    <img
      src={`/media/${fallback!.file}.webp`}
      srcset={set('webp')}
      sizes={sizes}
      width={asset.w}
      height={asset.h}
      alt={asset.alt}
      loading={eager ? 'eager' : 'lazy'}
      fetchpriority={eager ? 'high' : 'auto'}
      decoding="async"
    />
  </picture>
)}
""",
    "Button": """---
import Icon from './Icon.astro';
import type { Link } from '../../types/sections';

interface Props {
  link?: Link;
  kind: 'primary' | 'ghost' | 'text';
}

const { link, kind } = Astro.props;
const events = { primary: 'cta_primary', ghost: 'cta_secondary', text: 'link' };
---

{link?.label && (
  <a class={`btn ${kind}`} href={link.href} data-event={events[kind]}>{link.label}{kind !== 'ghost' && <Icon name="arrow-right" />}</a>
)}
""",
    "Icon": """---
import icons from '../../content/icons.json';

interface Props {
  name?: string;
  class?: string;
}

const { name = '', class: className } = Astro.props;
const paths = icons as Record<string, string>;
---

<svg class={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" set:html={paths[name] ?? paths['circle-check']} />
""",
    "Title": """---
interface Props {
  as: 'h1' | 'h2' | 'h3';
  text?: string;
  class?: string;
  reveal?: string;
}

const { as: Tag, text = '', class: className, reveal } = Astro.props;
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const html = escape(text).replace(/\\*([^*]+)\\*/g, '<em>$1</em>').replace(/\\|/g, '<br>');
---

{text && <Tag class={className} data-reveal={reveal} set:html={html} />}
""",
    "Rich": """---
interface Props {
  text?: string;
  level?: 'h2' | 'h3';
}

const { text = '', level = 'h3' } = Astro.props;
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const inline = (value: string) => escape(value).replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
const html = text
  .split(/\\n+/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    if (line.startsWith('- ')) return `<li>${inline(line.slice(2))}</li>`;
    if (line.startsWith('## ')) return `<${level}>${inline(line.slice(3))}</${level}>`;
    return `<p>${inline(line)}</p>`;
  })
  .join('')
  .replace(/(<li>.*?<\\/li>)+/g, (list) => `<ul>${list}</ul>`);
---

{text && <div class="rich" set:html={html} />}
""",
    "Art": """---
import art from '../../content/art.json';

interface Props {
  name?: string;
  class?: string;
}

const { name = '', class: className } = Astro.props;
const drawings = art as Record<string, string>;
---

<span class={className} aria-hidden="true" set:html={drawings[name] ?? drawings.hero} />
""",
    "EnquiryForm": """---
import Icon from './Icon.astro';
import type { FormField, FormSpec, SiteInfo } from '../../types/sections';

interface Props {
  form?: FormSpec;
  id: string;
  site: SiteInfo;
}

const { form, id, site } = Astro.props;
const defaults: FormField[] = [
  { name: 'name', label: 'Your name', type: 'text', required: true },
  { name: 'phone', label: 'Phone', type: 'tel' },
  { name: 'email', label: 'Email', type: 'email', required: true, wide: true },
  { name: 'message', label: 'How can we help?', type: 'textarea', required: true },
];
const autocomplete: Record<string, string> = { name: 'name', email: 'email', phone: 'tel', company: 'organization' };
const fields = form?.fields?.length ? form.fields : defaults;
const consent = form?.consent ?? `I agree to ${site.brand} using these details to answer my enquiry. I can withdraw this at any time.`;
---

<form class="form" method="post" action={site.formEndpoint || '#'} data-endpoint={site.formEndpoint} data-mail={site.email}>
  {fields.map((field) => {
    const fieldId = `${id}-${field.name}`;
    const shared = { id: fieldId, name: field.name, required: field.required, 'aria-describedby': `${fieldId}-err`, autocomplete: autocomplete[field.name] };
    return (
      <div class={field.type === 'textarea' || field.wide ? 'f full' : 'f'}>
        <label for={fieldId}>{field.label}{!field.required && <span class="opt"> (optional)</span>}</label>
        {field.type === 'textarea' && <textarea {...shared} />}
        {field.type === 'select' && <select {...shared}><option value="">Please choose</option>{field.options?.map((option) => <option>{option}</option>)}</select>}
        {!['textarea', 'select'].includes(field.type) && <input type={field.type as astroHTML.JSX.HTMLInputTypeAttribute} {...shared} />}
        <span class="err" id={`${fieldId}-err`} role="alert"></span>
      </div>
    );
  })}
  <p class="trap" aria-hidden="true"><label for={`${id}-website`}>Leave this empty</label><input id={`${id}-website`} name="website" tabindex="-1" autocomplete="off" /></p>
  <div class="f full">
    <label class="agree" for={`${id}-agree`}>
      <input type="checkbox" id={`${id}-agree`} name="consent" value="yes" required aria-describedby={`${id}-agree-err`} />
      <span>{consent} <a href="/privacy/">Privacy notice</a></span>
    </label>
    <span class="err" id={`${id}-agree-err`} role="alert"></span>
  </div>
  <div class="full"><button class="btn primary" type="submit" data-event="form_submit">{form?.submit ?? 'Send enquiry'}<Icon name="arrow-right" /></button></div>
  <p class="status full" role="status"></p>
</form>
""",
}


async def export(site: Site, build: Path, out: Path) -> None:
    site = static.whole(site) if site.exact else site
    w = lambda rel, text: ((out / rel).parent.mkdir(parents=True, exist_ok=True), (out / rel).write_text(text))
    for name in ("fonts", "media", "img"):
        if (build / name).exists():
            shutil.copytree(build / name, out / "public" / name)
    for name in ("robots.txt", "sitemap.xml", "_headers"):
        shutil.copy(build / name, out / "public" / name)
    shutil.copy(static.STATIC / "site.js", out / "public/site.js")
    families = await static.families_for(site)
    w("public/site.css", static.stylesheet(site, families).replace(static.WIRE, ""))
    used = sorted({s.type for p in site.pages for s in p.sections if s.type != "bespoke"})
    for name in used:
        w(f"src/components/sections/{comp.pascal(name)}.astro", comp.astro(name))
    for name, text in UI.items():
        w(f"src/components/ui/{name}.astro", text)
    w("src/types/sections.ts", comp.types(used))
    kit = static.Kit(site, site.pages[0], "/media/", "/")
    for s in (s for p in site.pages for s in p.sections if s.type == "bespoke"):
        pics = PIC.sub(lambda m: kit.pic(m.group(1), "pic", pic_sizes(m), bool(m.group(3))), s.content["html"])
        w(f"src/components/sections/{comp.pascal(s.id)}.astro", "---\n// One-off signature section.\n---\n\n" + pics.replace("{", "&#123;").replace("}", "&#125;") + "\n")
    signatures = [(s.id, comp.pascal(s.id)) for p in site.pages for s in p.sections if s.type == "bespoke"]
    w("src/content/pages.json", json.dumps(nextjs.page_rows(site, kit), indent=1, ensure_ascii=False))
    for name, value in (("site", nextjs.site_info(site, kit)), ("media", nextjs.media_rows(site, kit)), ("icons", nextjs.icon_rows(site)), ("art", nextjs.art_rows(site))):
        w(f"src/content/{name}.json", json.dumps(value, indent=1, ensure_ascii=False))
    imports = "".join(f"import {comp.pascal(n)} from './sections/{comp.pascal(n)}.astro';\n" for n in used) + "".join(f"import {n} from './sections/{n}.astro';\n" for _, n in signatures)
    table = "".join(f"  '{n}': {comp.pascal(n)},\n" for n in used) + "".join(f"  '{i}': {n},\n" for i, n in signatures)
    w("src/components/Sections.astro", f"""---
{imports}
const library: Record<string, any> = {{
{table}}};

const {{ sections, site }} = Astro.props;
---

{{sections.map((section: any) => {{
  const Section = library[section.id] ?? library[section.type];
  return Section && <Section s={{{{ ...section.content, id: section.id, tone: section.tone }}}} site={{site}} />;
}})}}
""")
    attrs = " ".join(f'data-{k}="{v}"' for k, v in site.direction["look"].items())
    preload = re.findall(r'href="(?:\.\./)*fonts/([^"]+)" as="font"', (build / "index.html").read_text())
    fonts = "".join(f'    <link rel="preload" href="/fonts/{f}" as="font" type="font/woff2" crossorigin />\n' for f in preload)
    w("src/pages/[...slug].astro", f"""---
import Button from '../components/ui/Button.astro';
import Icon from '../components/ui/Icon.astro';
import Sections from '../components/Sections.astro';
import pages from '../content/pages.json';
import site from '../content/site.json';

export function getStaticPaths() {{
  return pages.map((page) => ({{ params: {{ slug: page.path.replace(/^\\/|\\/$/g, '') || undefined }}, props: {{ page }} }}));
}}

const {{ page }} = Astro.props;
const legal = new Set(['privacy', 'terms', 'cookies', 'accessibility', 'credits']);
const canonical = new URL(page.path, site.url).href;
---

<!doctype html>
<html lang="{site.locale}" {attrs}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>{{page.title}}</title>
    <meta name="description" content={{page.description}} />
    <link rel="canonical" href={{canonical}} />
    <meta name="robots" content={{page.noindex ? 'noindex,follow' : 'index,follow,max-image-preview:large'}} />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content={{site.brand}} />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="theme-color" content="{site.direction["palette"]["bg"]}" />
    <meta property="og:title" content={{page.title}} />
    <meta property="og:description" content={{page.description}} />
    <meta property="og:url" content={{canonical}} />
    <meta property="og:image" content={{new URL('/img/og.png', site.url).href}} />
    <link rel="icon" href="/img/icon.svg" type="image/svg+xml" />
{fonts}    <link rel="stylesheet" href="/site.css" />
    <script is:inline src="/site.js" defer></script>
    <script is:inline type="application/ld+json" set:html={{JSON.stringify(page.jsonLd).replace(/</g, '\\\\u003c')}} />
  </head>
  <body>
    <a class="skip" href="#main">Skip to content</a>
    <header class="site-head" data-tone="base">
      <div class="wrap">
        <a class="brand" href="/">{{site.logo ? <img src={{`/media/${{site.logo}}`}} alt={{site.brand}} height="42" /> : site.brand}}</a>
        <button class="menu" type="button" aria-expanded="false" aria-controls="nav" aria-label="Menu"><Icon name="menu" class="bars" /><Icon name="x" class="x" /></button>
        <nav class="nav" id="nav" aria-label="Main">
          <ul>{{pages.filter((p) => p.inNav && p.path !== '/').slice(0, 6).map((p) => <li><a href={{p.path}} aria-current={{p.path === page.path ? 'page' : undefined}}>{{p.label}}</a></li>)}}</ul>
          <Button link={{site.cta}} kind="primary" />
        </nav>
      </div>
    </header>
    <main id="main"><Sections sections={{page.sections}} site={{site.info}} /></main>
    <footer class="site-foot" data-tone="deep">
      <div class="wrap">
        <div class="cols">
          <p class="say">{{site.footerLine}}</p>
          <div><h2>Pages</h2><ul>{{pages.filter((p) => !legal.has(p.id)).map((p) => <li><a href={{p.path}}>{{p.label}}</a></li>)}}</ul></div>
          <div><h2>Reach us</h2><address>{{site.info.phone && <a href={{site.info.phoneHref}}>{{site.info.phone}}</a>}}{{site.info.email && <a href={{site.info.emailHref}}>{{site.info.email}}</a>}}{{site.info.address && <span>{{site.info.address}}</span>}}</address></div>
        </div>
        <p class={{`giant ${{site.giant}}`}} aria-hidden="true">{{site.brand}}</p>
        {{site.notice && <p class="notice">{{site.notice}}</p>}}
        <div class="legal"><span>© {{new Date().getFullYear()}} {{site.brand}}</span><ul>{{pages.filter((p) => legal.has(p.id)).map((p) => <li><a href={{p.path}}>{{p.label}}</a></li>)}}</ul></div>
      </div>
    </footer>
  </body>
</html>
""")
    if site.exact:
        page_file = out / "src/pages/[...slug].astro"
        text = re.sub(r'    <header class="site-head".*?</header>\n', "", page_file.read_text(), flags=re.S)
        page_file.write_text(re.sub(r'    <footer class="site-foot".*?</footer>\n', "", text, flags=re.S))
        for extra in build.glob("page-*.css"):
            shutil.copy(extra, out / "public" / extra.name)
    shutil.copy(build / "404.html", out / "public/404.html")
    w("astro.config.mjs", f"import {{ defineConfig }} from 'astro/config';\n\nexport default defineConfig({{\n  site: '{site.url or 'https://www.example.org'}',\n  trailingSlash: 'always',\n}});\n")
    w("package.json", json.dumps({"name": re.sub(r"[^a-z0-9]+", "-", site.brand.lower()).strip("-") or "site", "type": "module", "private": True, "scripts": {"dev": "astro dev", "build": "astro build", "preview": "astro preview"},
                                  "dependencies": {"astro": "^5.0.0"}}, indent=2))
    w("tsconfig.json", '{ "extends": "astro/tsconfigs/strict" }\n')
    w(".gitignore", "node_modules\ndist\n.astro\n")
    w("README.md", f"# {site.brand}\n\nAstro.\n\n```bash\nnpm install\nnpm run dev\n```\n\nContent lives in `src/content/`.\n")
