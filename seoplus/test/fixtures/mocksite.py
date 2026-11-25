"""Mock sites for the crawler tests. One server, behaviour chosen by port:
  P+0  'wp'     WordPress-like: gzipped sitemap file, wp-sitemap index, XHTML headings, a page with no
                Content-Type, a meta-refresh page, faceted ?color= links, utm links, a path loop.
  P+1  'move'   home 301s to another host name (127.0.0.1 → localhost) where the site really lives.
  P+2  'wall'   every page answers 403 with a plain body (no challenge markers).
  P+3  'spa'    a JavaScript-only home page: no links, no sitemap.
  P+4  'slow'   every page takes 2 s (for the SIGTERM test).
  P+5  'shop'   a store whose /collections/<c>/products/<p> copies answer 200 and call themselves canonical.
  P+6  'mixed'  Shopify as Durable Chrome Factory serves it: half the copies 301 to /products/<p>, half answer 200
                with a canonical to it.
"""
import gzip, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

BASE = int(sys.argv[1])
KIND = {BASE: 'wp', BASE + 1: 'move', BASE + 2: 'wall', BASE + 3: 'spa', BASE + 4: 'slow', BASE + 5: 'shop', BASE + 6: 'mixed'}


def page(title, links, extra=''):
    a = ''.join(f'<a href="{h}">{h}</a> ' for h in links)
    return f'<!doctype html><html><head><title>{title}</title>{extra}</head><body><h1>{title}</h1><p>{"word " * 80}</p>{a}</body></html>'


class H(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def send(self, code, body=b'', ctype='text/html; charset=utf-8', headers=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        if ctype:
            self.send_header('Content-Type', ctype)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        port = self.server.server_address[1]
        kind = KIND[port]
        host = (self.headers.get('Host') or '').split(':')[0]
        p = self.path
        me = f'http://{host}:{port}'
        if kind == 'wp':
            if p == '/robots.txt':
                return self.send(200, f'User-agent: *\nDisallow: /wp-admin/\nSitemap: {me}/sitemap.xml.gz\n', 'text/plain')
            if p == '/sitemap.xml.gz':
                xml = '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{me}/post-{i}/</loc></url>' for i in range(5)) + '</urlset>'
                return self.send(200, gzip.compress(xml.encode()), 'application/x-gzip')
            if p == '/wp-sitemap.xml':
                return self.send(200, f'<?xml version="1.0"?><?xml-stylesheet href="/x.xsl"?><!-- {"pad " * 2000} --><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>{me}/wp-sitemap-pages-1.xml</loc></sitemap></sitemapindex>', 'application/xml')
            if p == '/wp-sitemap-pages-1.xml':
                return self.send(200, f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>{me}/orphan-page/</loc></url></urlset>', 'application/xml')
            if p in ('/sitemap.xml', '/sitemap_index.xml'):
                return self.send(404, 'nope')
            if p == '/':
                links = ['/xhtml/', '/no-ctype/', '/refresh/', '/shop/?utm_source=x', '/a/b/a/b/a/', '/shop/'] + [f'/shop/?color={i}' for i in range(60)]
                return self.send(200, page('Home', links))
            if p == '/xhtml/':
                return self.send(200, '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>X</title></head><body><h1>One</h1><h2>Two</h2><p>text</p></body></html>', 'application/xhtml+xml')
            if p == '/no-ctype/':
                return self.send(200, page('No content type', ['/post-1/']), ctype=None)
            if p == '/refresh/':
                return self.send(200, '<html><head><meta http-equiv="refresh" content="0; url=/refreshed-target/"><title>r</title></head><body></body></html>')
            return self.send(200, page(p, ['/']))
        if kind == 'move':
            if host == '127.0.0.1':
                return self.send(301, '', headers={'Location': f'http://localhost:{port}{p}'})
            if p == '/robots.txt':
                return self.send(200, 'User-agent: *\nAllow: /\n', 'text/plain')
            if p == '/':
                return self.send(200, page('Moved home', ['/about/', '/contact/']))
            if p.startswith('/sitemap'):
                return self.send(404, '')
            return self.send(200, page(p, ['/']))
        if kind == 'wall':
            if p == '/robots.txt':
                return self.send(404, '')
            if p == '/':
                return self.send(200, page('Home', [f'/p{i}/' for i in range(200)]))
            return self.send(403, 'Forbidden')
        if kind == 'spa':
            if p == '/':
                return self.send(200, '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>')
            if p == '/app.js':
                return self.send(200, "for (const u of ['/app/dashboard','/app/pricing','/app/about']) { const a=document.createElement('a'); a.href=u; a.textContent=u; document.getElementById('root').appendChild(a); }", 'application/javascript')
            if p.startswith('/app/'):
                return self.send(200, page(p, []))
            return self.send(404, 'not found')
        if kind == 'mixed':
            if p == '/robots.txt':
                return self.send(200, f'User-agent: *\nSitemap: {me}/sitemap.xml\n', 'text/plain')
            if p == '/sitemap.xml':
                locs = [f'/products/p{i}' for i in range(40)] + [f'/collections/c{i}' for i in range(10)]
                return self.send(200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{me}{u}</loc></url>' for u in locs) + '</urlset>', 'application/xml')
            if p == '/':
                return self.send(200, page('Shop', [f'/collections/c{i}' for i in range(10)]))
            if p.startswith('/collections/') and '/products/' not in p:
                return self.send(200, page(p, [f'{p}/products/p{i}' for i in range(40)]))
            if p.startswith('/collections/'):
                name = p.split('/products/')[1]
                if int(name[1:]) % 2:
                    return self.send(301, '', headers={'Location': f'{me}/products/{name}'})
                return self.send(200, page('Product ' + name, ['/'], f'<link rel="canonical" href="{me}/products/{name}">'))
            if p.startswith('/products/'):
                return self.send(200, page('Product ' + p, ['/'], f'<link rel="canonical" href="{me}{p}">'))
            return self.send(404, '')
        if kind == 'shop':
            if p == '/robots.txt':
                return self.send(200, f'User-agent: *\nSitemap: {me}/sitemap.xml\n', 'text/plain')
            if p == '/sitemap.xml':
                locs = [f'/products/p{i}' for i in range(40)] + [f'/collections/c{i}' for i in range(10)]
                return self.send(200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{me}{u}</loc></url>' for u in locs) + '</urlset>', 'application/xml')
            if p == '/':
                return self.send(200, page('Shop', [f'/collections/c{i}' for i in range(10)]))
            if p.startswith('/collections/') and '/products/' not in p:
                return self.send(200, page(p, [f'{p}/products/p{i}' for i in range(40)]))
            if '/products/' in p:
                name = p.split('/products/')[1]
                return self.send(200, page('Product ' + name, ['/'], f'<link rel="canonical" href="{me}{p}">').replace('word ' * 80, ('about ' + name + ' ') * 40))
            return self.send(404, '')
        if kind == 'slow':
            time.sleep(2)
            if p == '/':
                return self.send(200, page('Slow', [f'/s{i}/' for i in range(300)]))
            return self.send(200, page(p, [f'/s{int(p[2:-1] or 0) + 300}/']) if p.startswith('/s') else page(p, []))


for port in KIND:
    srv = ThreadingHTTPServer(('127.0.0.1', port), H)
    Thread(target=srv.serve_forever, daemon=True).start()
print('ready', flush=True)
while True:
    time.sleep(3600)
