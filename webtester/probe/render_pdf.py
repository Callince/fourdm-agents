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


def main(src, dst):
    o = webdriver.ChromeOptions()
    o.add_argument('--headless=new')
    o.add_argument('--no-sandbox')
    o.add_argument('--disable-dev-shm-usage')
    if os.environ.get('WT_CHROME_BINARY'):
        o.binary_location = os.environ['WT_CHROME_BINARY']
    d = webdriver.Chrome(options=o)
    try:
        d.get('file://' + src)
        end = time.time() + 20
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
            'footerTemplate': '<div style="font-size:8px;color:#8a93a6;width:100%;text-align:center;font-family:Helvetica">WebTester+ &middot; page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
            'marginTop': 0.5, 'marginBottom': 0.6, 'marginLeft': 0.45, 'marginRight': 0.45})
        with open(dst, 'wb') as fh:
            fh.write(base64.b64decode(pdf['data']))
    finally:
        d.quit()


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
