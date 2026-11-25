#!/usr/bin/env python3
"""Print an HTML report to PDF with headless Chrome (DevTools Page.printToPDF).

Chrome is already on the machine for the test harness, and it lays out tables,
screenshots and Mermaid diagrams exactly as the dashboard shows them — which a
hand-rolled PDF writer cannot. Waits for window.__reportReady (set once the
Mermaid diagrams have rendered) for up to 20 seconds."""
import base64
import os
import sys
import time

from selenium import webdriver


def main(src, dst, wait=20.0):
    o = webdriver.ChromeOptions()
    o.add_argument('--headless=new')
    o.add_argument('--no-sandbox')
    o.add_argument('--disable-dev-shm-usage')
    if os.environ.get('AP_CHROME_BINARY'):
        o.binary_location = os.environ['AP_CHROME_BINARY']
    d = webdriver.Chrome(options=o)
    try:
        d.get('file://' + src)
        end = time.time() + wait
        while time.time() < end:
            try:
                if d.execute_script('return !!window.__reportReady'):
                    break
            except Exception:
                pass
            time.sleep(0.3)
        pdf = d.execute_cdp_cmd('Page.printToPDF', {
            'printBackground': True, 'preferCSSPageSize': True, 'displayHeaderFooter': True,
            'headerTemplate': '<div></div>',
            'footerTemplate': '<div style="font-size:8px;color:#8a93a6;width:100%;text-align:center;font-family:Helvetica">Aesthetic+ &middot; page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
            'marginTop': 0.5, 'marginBottom': 0.6, 'marginLeft': 0.45, 'marginRight': 0.45})
        with open(dst, 'wb') as fh:
            fh.write(base64.b64decode(pdf['data']))
    finally:
        d.quit()


def parse(argv):
    """Positional (src dst) or flagged (--in src --out dst). The caller used
    flags against a positional script, which silently produced no PDF at all."""
    args = list(argv)
    src = dst = None
    wait = 20.0
    rest = []
    i = 0
    while i < len(args):
        a = args[i]
        if a in ('--in', '-i') and i + 1 < len(args):
            src = args[i + 1]; i += 2; continue
        if a in ('--out', '-o') and i + 1 < len(args):
            dst = args[i + 1]; i += 2; continue
        if a == '--wait' and i + 1 < len(args):
            wait = float(args[i + 1]); i += 2; continue
        rest.append(a); i += 1
    if src is None and rest:
        src = rest.pop(0)
    if dst is None and rest:
        dst = rest.pop(0)
    if not src or not dst:
        raise SystemExit('usage: render_pdf.py <src.html> <out.pdf>   (or --in/--out)')
    return src, dst, wait


if __name__ == '__main__':
    a, b, w = parse(sys.argv[1:])
    main(a, b, w)
