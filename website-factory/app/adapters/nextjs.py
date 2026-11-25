"""Next.js adapter: App Router, TypeScript strict, server components, content from JSON or headless WordPress."""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from .. import fonts, tokens, vector
from ..sir import Site
from . import compile as comp, static

UI = {
    "Picture": """import media from '@/content/media.json';

interface Asset {
  alt: string;
  w: number;
  h: number;
  sizes: { w: number; file: string }[];
  svg?: string;
}

const assets = media as Record<string, Asset>;

interface Props {
  id?: string;
  className?: string;
  sizes?: string;
  eager?: boolean;
}

/** Responsive AVIF with WebP fallback. Sizes are fixed at build time, so nothing shifts while loading. */
export function Picture({ id = '', className, sizes = '100vw', eager = false }: Props) {
  const asset = assets[id];
  if (!asset) return <span className={className} aria-hidden="true" />;
  if (asset.svg) return <span className={className} dangerouslySetInnerHTML={{ __html: asset.svg }} />;

  const set = (ext: string) => asset.sizes.map((s) => `/media/${s.file}.${ext} ${s.w}w`).join(', ');
  const fallback = asset.sizes.find((s) => s.w >= 800) ?? asset.sizes[asset.sizes.length - 1];

  return (
    <picture className={className}>
      <source type="image/avif" srcSet={set('avif')} sizes={sizes} />
      {/* eslint-disable-next-line @next/next/no-img-element -- variants are generated at build time */}
      <img
        src={`/media/${fallback.file}.webp`}
        srcSet={set('webp')}
        sizes={sizes}
        width={asset.w}
        height={asset.h}
        alt={asset.alt}
        loading={eager ? 'eager' : 'lazy'}
        fetchPriority={eager ? 'high' : 'auto'}
        decoding="async"
      />
    </picture>
  );
}
""",
    "Button": """import { Icon } from '@/components/ui/Icon';
import type { Link } from '@/types/sections';

const EVENTS = { primary: 'cta_primary', ghost: 'cta_secondary', text: 'link' } as const;

interface Props {
  link?: Link;
  kind: keyof typeof EVENTS;
}

export function Button({ link, kind }: Props) {
  if (!link?.label) return null;
  return (
    <a className={`btn ${kind}`} href={link.href} data-event={EVENTS[kind]}>
      {link.label}
      {kind !== 'ghost' && <Icon name="arrow-right" />}
    </a>
  );
}
""",
    "Icon": """import icons from '@/content/icons.json';

const paths = icons as Record<string, string>;

export function Icon({ name = '', className }: { name?: string; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: paths[name] ?? paths['circle-check'] }}
    />
  );
}
""",
    "Title": """import { Fragment, type ReactNode } from 'react';

interface Props {
  as: 'h1' | 'h2' | 'h3';
  text?: string;
  className?: string;
  reveal?: string;
}

/** Headings may mark emphasis with *asterisks* and a line break with |. */
function emphasise(text: string): ReactNode[] {
  return text.split('|').flatMap((line, row) => [
    ...(row > 0 ? [<br key={`br-${row}`} />] : []),
    ...line
      .split('*')
      .map((bit, i) => (i % 2 ? <em key={`${row}-${i}`}>{bit}</em> : <Fragment key={`${row}-${i}`}>{bit}</Fragment>)),
  ]);
}

export function Title({ as: Tag, text, className, reveal }: Props) {
  if (!text) return null;
  return (
    <Tag className={className} data-reveal={reveal}>
      {emphasise(text)}
    </Tag>
  );
}
""",
    "Rich": """import type { ReactNode } from 'react';

interface Props {
  text?: string;
  level?: 'h2' | 'h3';
}

function inline(line: string): ReactNode[] {
  return line.split('**').map((bit, i) => (i % 2 ? <strong key={i}>{bit}</strong> : bit));
}

/** Paragraphs, '- ' lists and '## ' subheads. Nothing else, so content can never inject markup. */
export function Rich({ text, level: Heading = 'h3' }: Props) {
  if (!text) return null;
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];

  const flush = () => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={blocks.length}>
        {bullets.map((bullet) => (
          <li key={bullet}>{inline(bullet)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  for (const line of text.split(/\\n+/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('- ')) {
      bullets.push(line.slice(2));
      continue;
    }
    flush();
    blocks.push(
      line.startsWith('## ') ? (
        <Heading key={blocks.length}>{inline(line.slice(3))}</Heading>
      ) : (
        <p key={blocks.length}>{inline(line)}</p>
      ),
    );
  }
  flush();
  return <div className="rich">{blocks}</div>;
}
""",
    "Art": """import art from '@/content/art.json';

const drawings = art as Record<string, string>;

export function Art({ name = '', className }: { name?: string; className?: string }) {
  const svg = drawings[name] ?? drawings.hero;
  return <span className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}
""",
    "EnquiryForm": """import { Icon } from '@/components/ui/Icon';
import type { FormField, FormSpec, SiteInfo } from '@/types/sections';

const DEFAULT_FIELDS: FormField[] = [
  { name: 'name', label: 'Your name', type: 'text', required: true },
  { name: 'phone', label: 'Phone', type: 'tel' },
  { name: 'email', label: 'Email', type: 'email', required: true, wide: true },
  { name: 'message', label: 'How can we help?', type: 'textarea', required: true },
];

const AUTOCOMPLETE: Record<string, string> = { name: 'name', email: 'email', phone: 'tel', company: 'organization' };

function Control({ field, id }: { field: FormField; id: string }) {
  const shared = {
    id,
    name: field.name,
    required: field.required,
    'aria-describedby': `${id}-err`,
    autoComplete: AUTOCOMPLETE[field.name],
  };
  if (field.type === 'textarea') return <textarea {...shared} />;
  if (field.type === 'select') {
    return (
      <select {...shared} defaultValue="">
        <option value="">Please choose</option>
        {field.options?.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    );
  }
  return <input type={field.type} {...shared} />;
}

interface Props {
  form?: FormSpec;
  id: string;
  site: SiteInfo;
}

/** Validation and sending are handled by /site.js, so the form stays a server component. */
export function EnquiryForm({ form, id, site }: Props) {
  const fields = form?.fields?.length ? form.fields : DEFAULT_FIELDS;
  const consent = form?.consent ?? `I agree to ${site.brand} using these details to answer my enquiry. I can withdraw this at any time.`;

  return (
    <form className="form" method="post" action={site.formEndpoint || '#'} data-endpoint={site.formEndpoint} data-mail={site.email}>
      {fields.map((field) => {
        const fieldId = `${id}-${field.name}`;
        return (
          <div key={field.name} className={field.type === 'textarea' || field.wide ? 'f full' : 'f'}>
            <label htmlFor={fieldId}>
              {field.label}
              {!field.required && <span className="opt"> (optional)</span>}
            </label>
            <Control field={field} id={fieldId} />
            <span className="err" id={`${fieldId}-err`} role="alert" />
          </div>
        );
      })}
      <p className="trap" aria-hidden="true">
        <label htmlFor={`${id}-website`}>Leave this empty</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
      </p>
      <div className="f full">
        <label className="agree" htmlFor={`${id}-agree`}>
          <input type="checkbox" id={`${id}-agree`} name="consent" value="yes" required aria-describedby={`${id}-agree-err`} />
          <span>
            {consent} <a href="/privacy/">Privacy notice</a>
          </span>
        </label>
        <span className="err" id={`${id}-agree-err`} role="alert" />
      </div>
      <div className="full">
        <button className="btn primary" type="submit" data-event="form_submit">
          {form?.submit ?? 'Send enquiry'}
          <Icon name="arrow-right" />
        </button>
      </div>
      <p className="status full" role="status" />
    </form>
  );
}
""",
}

CONTENT_TS = """import { cache } from 'react';
import pages from '@/content/pages.json';
import site from '@/content/site.json';
import { fetchWordPressPage } from '@/lib/wordpress';

export interface SectionData {
  id: string;
  type: string;
  tone: string;
  content: Record<string, unknown>;
}

export interface PageData {
  id: string;
  path: string;
  label: string;
  title: string;
  description: string;
  inNav: boolean;
  noindex: boolean;
  jsonLd: unknown;
  sections: SectionData[];
}

const localPages = pages as PageData[];

export const getSite = () => site;
export const getPages = () => localPages;

/** Headless WordPress wins when it is configured and has the page; the bundled content is the fallback. */
export const getPage = cache(async (path: string): Promise<PageData | undefined> => {
  const local = localPages.find((page) => page.path === path);
  const remote = await fetchWordPressPage(path);
  return remote && local ? { ...local, ...remote } : local;
});
"""

WORDPRESS_TS = """import type { PageData, SectionData } from '@/lib/content';

const QUERY = `
  query PageSections($uri: ID!) {
    page(id: $uri, idType: URI) {
      title
      siteSections
      siteDescription
    }
  }
`;

interface Response {
  data?: { page?: { title?: string; siteSections?: string; siteDescription?: string } };
}

/** Reads page sections from WPGraphQL. Needs the bundled plugin in /wordpress on the CMS side. */
export async function fetchWordPressPage(path: string): Promise<Partial<PageData> | undefined> {
  const endpoint = process.env.WORDPRESS_GRAPHQL_URL;
  if (!endpoint) return undefined;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { uri: path } }),
      next: { revalidate: 300, tags: ['wordpress'] },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return undefined;
    const page = ((await response.json()) as Response).data?.page;
    if (!page?.siteSections) return undefined;
    return {
      sections: JSON.parse(page.siteSections) as SectionData[],
      ...(page.title && { title: page.title }),
      ...(page.siteDescription && { description: page.siteDescription }),
    };
  } catch (error) {
    console.error('WordPress content could not be read, using bundled content', error);
    return undefined;
  }
}
"""

WP_PLUGIN = """<?php
/**
 * Plugin Name: Site Sections
 * Description: Stores page sections and exposes them to WPGraphQL for the Next.js front end.
 * Version: 1.0.0
 * Requires PHP: 8.0
 *
 * @package SiteSections
 */

namespace SiteSections;

defined( 'ABSPATH' ) || exit;

add_action(
	'init',
	static function () {
		foreach ( array( 'site_sections', 'site_description' ) as $key ) {
			register_post_meta(
				'page',
				$key,
				array(
					'type'          => 'string',
					'single'        => true,
					'show_in_rest'  => true,
					'auth_callback' => static fn() => current_user_can( 'edit_pages' ),
				)
			);
		}
	}
);

add_action(
	'graphql_register_types',
	static function () {
		$fields = array(
			'siteSections'    => 'site_sections',
			'siteDescription' => 'site_description',
		);
		foreach ( $fields as $field => $meta ) {
			register_graphql_field(
				'Page',
				$field,
				array(
					'type'    => 'String',
					'resolve' => static fn( $page ) => get_post_meta( $page->databaseId, $meta, true ),
				)
			);
		}
	}
);

// Uploads are converted to WebP so the site stays fast after launch.
add_filter(
	'image_editor_output_format',
	static function ( $formats ) {
		$formats['image/jpeg'] = 'image/webp';
		$formats['image/png']  = 'image/webp';
		return $formats;
	}
);
"""


async def export(site: Site, build: Path, out: Path) -> None:
    """Write a complete project. `build` supplies the optimised fonts, media and scripts."""
    bare = bool(site.exact)
    if bare:
        site = static.whole(site)
    w = lambda rel, text: ((out / rel).parent.mkdir(parents=True, exist_ok=True), (out / rel).write_text(text))
    for name in ("fonts", "media", "img"):
        if (build / name).exists():
            shutil.copytree(build / name, out / "public" / name)
    shutil.copy(static.STATIC / "site.js", out / "public/site.js")
    for name in ("robots.txt", "sitemap.xml"):
        shutil.copy(build / name, out / "public" / name)
    families = await static.families_for(site)
    css = static.stylesheet(site, families).replace("url('fonts/", "url('/fonts/").replace('url("img/', 'url("/img/').replace(static.WIRE, "")
    w("app/globals.css", css.replace(".brand img", ".brand img"))

    types_used = sorted({s.type for p in site.pages for s in p.sections if s.type != "bespoke"})
    for name in types_used:
        w(f"components/sections/{comp.pascal(name)}.tsx", comp.tsx(name))
    for name, text in UI.items():
        w(f"components/ui/{name}.tsx", text)
    w("types/sections.ts", comp.types(types_used))

    signatures = [(s.id, comp.pascal(s.id), s) for p in site.pages for s in p.sections if s.type == "bespoke"]
    for _, name, s in signatures:
        w(f"components/sections/{name}.tsx", comp.jsx_static(s.content["html"], name))
    imports = "".join(f"import {{ {comp.pascal(n)} }} from '@/components/sections/{comp.pascal(n)}';\n" for n in types_used)
    imports += "".join(f"import {{ {n} }} from '@/components/sections/{n}';\n" for _, n, _ in signatures)
    cases = "".join(f"  '{n}': {comp.pascal(n)},\n" for n in types_used)
    unique = "".join(f"  '{i}': {n},\n" for i, n, _ in signatures)
    w("components/Sections.tsx", f"""import type {{ ComponentType }} from 'react';
{imports}import type {{ SectionData }} from '@/lib/content';
import type {{ SectionProps, SiteInfo }} from '@/types/sections';

// Content is validated when it is generated, so the registry can treat each section's props as opaque.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- one registry for many prop shapes
const library: Record<string, ComponentType<SectionProps<any>>> = {{
{cases}}};

const signatures: Record<string, ComponentType> = {{
{unique}}};

export function Sections({{ sections, site }}: {{ sections: SectionData[]; site: SiteInfo }}) {{
  return sections.map((section) => {{
    const Signature = signatures[section.id];
    if (Signature) return <Signature key={{section.id}} />;

    const Section = library[section.type];
    return Section && <Section key={{section.id}} s={{{{ ...section.content, id: section.id, tone: section.tone }}}} site={{site}} />;
  }});
}}
""")
    kit = static.Kit(site, site.pages[0], "/media/", "/")
    w("content/site.json", json.dumps(site_info(site, kit), indent=2, ensure_ascii=False))
    w("content/pages.json", json.dumps(page_rows(site, kit), indent=1, ensure_ascii=False))
    w("content/media.json", json.dumps(media_rows(site, kit), indent=1, ensure_ascii=False))
    w("content/icons.json", json.dumps(icon_rows(site), indent=1))
    w("content/art.json", json.dumps(art_rows(site), indent=1))
    w("lib/content.ts", CONTENT_TS)
    w("lib/wordpress.ts", WORDPRESS_TS)
    w("wordpress/site-sections.php", WP_PLUGIN)
    attrs = " ".join(f'data-{k}="{v}"' for k, v in site.direction["look"].items())
    preload = [f for f in re.findall(r'href="(?:\.\./)*fonts/([^"]+)" as="font"', (build / "index.html").read_text())]
    fonts_tsx = "".join(f'        <link rel="preload" href="/fonts/{f}" as="font" type="font/woff2" crossOrigin="anonymous" />\n' for f in preload)
    foot_import, foot_tag = ("", "") if bare else ("import { Footer } from '@/components/Footer';\n", "        <Footer />\n")
    w("app/layout.tsx", f"""import type {{ Metadata }} from 'next';
import type {{ ReactNode }} from 'react';
import Script from 'next/script';
{foot_import}import {{ getSite }} from '@/lib/content';
import './globals.css';

export const metadata: Metadata = {{
  metadataBase: new URL(getSite().url),
  icons: {{ icon: '/img/icon.svg' }},
  openGraph: {{ siteName: getSite().brand, type: 'website', images: ['/img/og.png'] }},
  twitter: {{ card: 'summary_large_image' }},
}};

export default function RootLayout({{ children }}: {{ children: ReactNode }}) {{
  return (
    <html lang="{site.locale}" {attrs}>
      <head>
{fonts_tsx}      </head>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        {{children}}
{foot_tag}        <Script src="/site.js" strategy="afterInteractive" />
      </body>
    </html>
  );
}}
""")
    w("app/[[...slug]]/page.tsx", """import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Header } from '@/components/Header';
import { Sections } from '@/components/Sections';
import { getPage, getPages, getSite } from '@/lib/content';

interface Props {
  params: Promise<{ slug?: string[] }>;
}

export const revalidate = 300;

const toPath = (slug?: string[]) => (slug?.length ? `/${slug.join('/')}/` : '/');

export function generateStaticParams() {
  return getPages().map((page) => ({ slug: page.path.split('/').filter(Boolean) }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await getPage(toPath((await params).slug));
  if (!page) return {};
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: { title: page.title, description: page.description, url: page.path, siteName: getSite().brand, type: 'website', images: ['/img/og.png'] },
    robots: page.noindex ? { index: false } : undefined,
  };
}

export default async function Page({ params }: Props) {
  const page = await getPage(toPath((await params).slug));
  if (!page) notFound();

  return (
    <>
      <Header current={page.path} />
      <main id="main">
        <Sections sections={page.sections} site={getSite().info} />
      </main>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(page.jsonLd).replace(/</g, '\\\\u003c') }}
      />
    </>
  );
}
""")
    if bare:  # a supplied design brings its own header and footer inside its sections
        page_file = out / "app/[[...slug]]/page.tsx"
        page_file.write_text(page_file.read_text().replace("import { Header } from '@/components/Header';\n", "").replace("      <Header current={page.path} />\n", ""))
    w("app/not-found.tsx", """import { Header } from '@/components/Header';

export default function NotFound() {
  return (
    <>
      <Header current="" />
      <main id="main">
        <section className="s s-page-hero" data-tone="base">
          <div className="wrap">
            <div className="copy">
              <h1 className="h1">This page is not here</h1>
              <p className="lede">The address may have changed. The menu above will take you to the main pages.</p>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
""")
    w("components/Header.tsx", """import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { getPages, getSite } from '@/lib/content';

export function Header({ current }: { current: string }) {
  const { brand, logo, cta } = getSite();
  const pages = getPages().filter((page) => page.inNav && page.path !== '/');

  return (
    <header className="site-head" data-tone="base">
      <div className="wrap">
        <a className="brand" href="/">
          {/* eslint-disable-next-line @next/next/no-img-element -- small static logo */}
          {logo ? <img src={`/media/${logo}`} alt={brand} height={42} /> : brand}
        </a>
        <button className="menu" type="button" aria-expanded="false" aria-controls="nav" aria-label="Menu">
          <Icon name="menu" className="bars" />
          <Icon name="x" className="x" />
        </button>
        <nav className="nav" id="nav" aria-label="Main">
          <ul>
            {pages.slice(0, 6).map((page) => (
              <li key={page.path}>
                <a href={page.path} aria-current={page.path === current ? 'page' : undefined}>
                  {page.label}
                </a>
              </li>
            ))}
          </ul>
          <Button link={cta} kind="primary" />
        </nav>
      </div>
    </header>
  );
}
""")
    w("components/Footer.tsx", """import { getPages, getSite } from '@/lib/content';

const LEGAL = new Set(['privacy', 'terms', 'cookies', 'accessibility', 'credits']);

export function Footer() {
  const { brand, footerLine, notice, info, giant } = getSite();
  const pages = getPages();

  return (
    <footer className="site-foot" data-tone="deep">
      <div className="wrap">
        <div className="cols">
          <p className="say">{footerLine}</p>
          <div>
            <h2>Pages</h2>
            <ul>
              {pages
                .filter((page) => !LEGAL.has(page.id))
                .map((page) => (
                  <li key={page.path}>
                    <a href={page.path}>{page.label}</a>
                  </li>
                ))}
            </ul>
          </div>
          <div>
            <h2>Reach us</h2>
            <address>
              {info.phone && <a href={info.phoneHref}>{info.phone}</a>}
              {info.email && <a href={info.emailHref}>{info.email}</a>}
              {info.address && <span>{info.address}</span>}
            </address>
          </div>
        </div>
        <p className={`giant ${giant}`} aria-hidden="true">
          {brand}
        </p>
        {notice && <p className="notice">{notice}</p>}
        <div className="legal">
          <span>
            © {new Date().getFullYear()} {brand}
          </span>
          <ul>
            {pages
              .filter((page) => LEGAL.has(page.id))
              .map((page) => (
                <li key={page.path}>
                  <a href={page.path}>{page.label}</a>
                </li>
              ))}
          </ul>
        </div>
      </div>
    </footer>
  );
}
""")
    heads = static.security_headers(site)
    # Next.js writes small inline bootstrap scripts, so script-src allows inline here. Everything else stays strict.
    heads["Content-Security-Policy"] = heads["Content-Security-Policy"].replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    policy = json.dumps(heads["Content-Security-Policy"])
    rows = "".join(f"  {{ key: '{k}', value: {'policy' if k == 'Content-Security-Policy' else json.dumps(v)} }},\n" for k, v in heads.items())
    w("next.config.ts", f"""import type {{ NextConfig }} from 'next';

// The development server needs eval for fast refresh. Production never allows it.
const policy = process.env.NODE_ENV === 'development' ? {policy}.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'") : {policy};

const securityHeaders = [
{rows}];

const config: NextConfig = {{
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  headers: async () => [{{ source: '/(.*)', headers: securityHeaders }}],
}};

export default config;
""")
    w("package.json", json.dumps({"name": re.sub(r"[^a-z0-9]+", "-", site.brand.lower()).strip("-") or "site", "version": "1.0.0", "private": True,
                                  "scripts": {"dev": "next dev", "build": "next build", "start": "next start", "typecheck": "tsc --noEmit", "lint": "eslint ."},
                                  "dependencies": {"next": "^16.0.0", "react": "^19.2.0", "react-dom": "^19.2.0"},
                                  "devDependencies": {"@types/node": "^24.0.0", "@types/react": "^19.2.0", "@types/react-dom": "^19.2.0", "eslint": "^9.0.0", "eslint-config-next": "^16.0.0", "typescript": "^5.9.0"}}, indent=2))
    w("tsconfig.json", json.dumps({"compilerOptions": {"target": "ES2022", "lib": ["dom", "dom.iterable", "esnext"], "strict": True, "noEmit": True, "esModuleInterop": True, "module": "esnext", "moduleResolution": "bundler",
                                   "resolveJsonModule": True, "isolatedModules": True, "jsx": "react-jsx", "incremental": True, "skipLibCheck": True, "plugins": [{"name": "next"}], "paths": {"@/*": ["./*"]}},
                                   "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"], "exclude": ["node_modules"]}, indent=2))
    w("eslint.config.mjs", "import next from 'eslint-config-next';\n\nexport default [\n  ...next,\n  {\n    rules: {\n      // Plain anchors keep full page loads, which the View Transitions styles animate.\n      '@next/next/no-html-link-for-pages': 'off',\n    },\n  },\n];\n")
    w(".gitignore", "node_modules\n.next\n.env*\nnext-env.d.ts\n")
    w(".env.example", "# Optional: read page content from headless WordPress.\nWORDPRESS_GRAPHQL_URL=\n")
    w("README.md", f"# {site.brand}\n\nNext.js (App Router, TypeScript strict).\n\n```bash\nnpm install\nnpm run dev\n```\n\nContent lives in `content/`. Set `WORDPRESS_GRAPHQL_URL` to read pages from headless WordPress (install `wordpress/site-sections.php` and WPGraphQL there).\n")
    _ = tokens, vector


def site_info(site: Site, kit) -> dict:
    digits = re.sub(r"[^\d+]", "", site.phone)
    fit = fonts.wordmark(site.direction.get("fonts", {}).get("display", ""), site.brand)
    return {"brand": site.brand, "url": site.url or "https://www.example.org", "logo": site.logo, "cta": {**site.cta, "href": kit.href(site.cta.get("href", "/"))}, "footerLine": site.footer_line or site.tagline or site.brand,
            "notice": site.notice, "giant": f"giant-{fit}",
            "info": {"brand": site.brand, "phone": site.phone, "phoneHref": f"tel:{digits}", "email": site.email, "emailHref": f"mailto:{site.email}", "address": site.address, "hours": site.hours, "formEndpoint": site.form_endpoint}}


def absolute(value, kit):
    if isinstance(value, dict):
        return {k: (kit.href(v) if k == "href" else absolute(v, kit)) for k, v in value.items()}
    return [absolute(v, kit) for v in value] if isinstance(value, list) else value


def page_rows(site: Site, kit) -> list[dict]:
    return [{"id": p.id, "path": p.path, "label": p.label, "title": p.title, "description": p.description, "inNav": p.in_nav, "noindex": p.noindex, "jsonLd": static.jsonld(site, p)[0],
             "sections": [{"id": s.id, "type": s.type, "tone": s.tone, "content": {} if s.type == "bespoke" else absolute(s.content, kit)} for s in p.sections]} for p in site.pages]


def media_rows(site: Site, kit) -> dict:
    out = {}
    for a in site.assets.values():
        if a.media.get("svg"):
            out[a.id] = {"alt": a.alt, "w": 0, "h": 0, "sizes": [], "svg": a.media["svg"]}
        elif a.media:
            out[a.id] = {"alt": a.alt, "w": a.media["w"], "h": a.media["h"], "sizes": a.media["sizes"]}
        else:
            svg = re.search(r"<svg[\s\S]*</svg>", kit.pic(a.id)).group()
            out[a.id] = {"alt": a.alt, "w": 0, "h": 0, "sizes": [], "svg": svg}
    return out


def icon_rows(site: Site) -> dict:
    names = {"arrow-right", "check", "plus", "menu", "x", "circle-check"}

    def walk(v):
        if isinstance(v, dict):
            if v.get("icon"):
                names.add(str(v["icon"]))
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    for p in site.pages:
        for s in p.sections:
            walk(s.content)
    return {n: re.search(r">(.*)</svg>", vector.icon(n), re.S).group(1) for n in sorted(names)}


def art_rows(site: Site) -> dict:
    kit = static.Kit(site, site.pages[0], "", "")
    out = {n: kit.art(n, "") for n in ("corner", "band", "panel")}
    out["hero"] = out[site.direction.get("art", "bauhaus")] = kit.art(site.direction.get("art", "bauhaus"), "")
    return out
