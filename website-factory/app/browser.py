"""One shared headless Chromium, with a small number of pages open at a time (this machine has 8 GB)."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from playwright.async_api import Browser, Playwright, async_playwright

_pw: Playwright | None = None
_browsers: dict[str, Browser] = {}
_lock = asyncio.Lock()
_pages = asyncio.Semaphore(3)


_owner: asyncio.AbstractEventLoop | None = None


async def get(engine: str = "chromium") -> Browser:
    global _pw, _owner
    here = asyncio.get_running_loop()
    if _pw is not None and _owner is not here:  # started under an event loop that has ended: that browser is gone, start afresh
        _pw, _owner = None, None
        _browsers.clear()
    async with _lock:
        if _pw is None:
            _owner = here
            _pw = await async_playwright().start()
        if engine not in _browsers or not _browsers[engine].is_connected():
            try:
                _browsers[engine] = await getattr(_pw, engine).launch(headless=True)
            except Exception as err:  # noqa: BLE001
                if "Executable doesn't exist" not in str(err):
                    raise
                from . import doctor  # the engine was deleted from disk: reinstall it once, then carry on
                report = await doctor.install_engines(doctor.engines_missing() or ["chromium", "chromium-headless-shell"])
                if report:
                    raise
                _browsers[engine] = await getattr(_pw, engine).launch(headless=True)
        return _browsers[engine]


async def forget() -> None:
    """Drop browsers started before a repair, so the next page uses the reinstalled engine."""
    async with _lock:
        for b in list(_browsers.values()):
            try:
                await b.close()
            except Exception:  # noqa: BLE001
                pass
        _browsers.clear()


@asynccontextmanager
async def page(width: int = 1440, height: int = 900, engine: str = "chromium", **kw):
    browser = await get(engine)
    async with _pages:
        context = await browser.new_context(viewport={"width": width, "height": height}, **kw)
        try:
            yield await context.new_page()
        finally:
            await context.close()


async def release(*engines: str) -> None:
    async with _lock:
        for engine in engines:
            browser = _browsers.pop(engine, None)
            if browser:
                await browser.close()


async def close() -> None:
    global _pw
    await release(*list(_browsers))
    if _pw:
        await _pw.stop()
        _pw = None


async def svg_to_png(svg: str, width: int, height: int, out: Path) -> None:
    async with page(width, height, java_script_enabled=False) as tab:
        await tab.set_content(f"<style>*{{margin:0}}svg{{width:{width}px;height:{height}px;display:block}}</style>{svg}")
        await tab.screenshot(path=str(out), clip={"x": 0, "y": 0, "width": width, "height": height})


async def settle(tab) -> None:
    """Reveal everything and let fonts and images finish, so captures show the finished page."""
    await tab.evaluate("""async () => {
      document.querySelectorAll('[data-reveal]').forEach(e => e.classList.add('in'));
      document.querySelectorAll('img[loading=lazy]').forEach(i => i.loading = 'eager');
      await document.fonts.ready;
      await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
      await Promise.race([Promise.all([...document.images].filter(i => i.getClientRects().length).map(i => i.decode().catch(() => 0))), new Promise(r => setTimeout(r, 5000))]);
    }""")
    await tab.wait_for_timeout(700)


class Tabs:
    """A few reusable tabs for many small renders (drawings, previews). Opening a window per render was the slow part;
    a tab is reused at any size, and a tab that breaks is thrown away instead of reused."""

    def __init__(self, size: int = 4):
        self.size, self.pools, self.counts, self.contexts = size, {}, {}, []

    @asynccontextmanager
    async def tab(self, scale: float, width: int, height: int):
        pool = self.pools.setdefault(scale, asyncio.Queue())
        if pool.empty() and self.counts.get(scale, 0) < self.size:
            self.counts[scale] = self.counts.get(scale, 0) + 1
            try:
                context = await (await get("chromium")).new_context(viewport={"width": width, "height": height}, device_scale_factor=scale)
                self.contexts.append(context)
                page = await context.new_page()
            except BaseException:
                self.counts[scale] -= 1
                raise
        else:
            page = await pool.get()
        try:
            await page.set_viewport_size({"width": width, "height": height})
            yield page
        except BaseException:
            self.counts[scale] -= 1  # a tab that failed mid-render is not trusted again
            try:
                await page.close()
            except Exception:  # noqa: BLE001
                pass
            raise
        else:
            pool.put_nowait(page)

    async def close(self) -> None:
        for context in self.contexts:
            try:
                await context.close()
            except Exception:  # noqa: BLE001
                pass
        self.contexts.clear()


async def together(work) -> list:
    """Run many jobs at once; if one fails, the rest are stopped too, so nothing keeps running after the step has ended."""
    tasks = [asyncio.ensure_future(w) for w in work]
    try:
        return await asyncio.gather(*tasks)
    except BaseException:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
