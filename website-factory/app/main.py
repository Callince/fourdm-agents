"""FastAPI service: jobs, live events, questions, previews, edits, downloads."""
from __future__ import annotations

import asyncio
import json
import re
import shutil
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import RedirectResponse, FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import browser, catalogue, config, engine, brandkit, images, legal, llm, media, netsafe, ops, readers, report, research, stages, store, mind
from .adapters import ADAPTERS
from .agents import think

import os
from urllib.parse import urlsplit

# The Apps Dashboard sets APP_PUBLIC_URL (e.g. https://website-factory.agent.fourdm.services) when it serves this
# app through its sign-in gateway. That one address is accepted as well; every other host and origin stays refused.
PUBLIC_URL = os.environ.get("APP_PUBLIC_URL", "").rstrip("/")
ALLOWED_HOSTS = {"localhost", "127.0.0.1"} | ({urlsplit(PUBLIC_URL).hostname} if PUBLIC_URL else set())
JOB_ID = re.compile(r"^[0-9a-f]{12}$")
MAX_UPLOAD = 15_000_000
busy: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)  # one change to a project at a time


SELF_CHECK = ""
CLOSING = False  # set the moment a restart begins, so live event streams end on their own instead of being cut off


def _closing_hook() -> None:
    from uvicorn.server import Server
    original = Server.handle_exit
    if getattr(original, "_wf", False):
        return

    def handle_exit(self, sig, frame):
        global CLOSING
        CLOSING = True
        return original(self, sig, frame)
    handle_exit._wf = True
    Server.handle_exit = handle_exit


_closing_hook()


@asynccontextmanager
async def lifespan(_: FastAPI):
    store.bind_loop(asyncio.get_running_loop())
    global SELF_CHECK
    try:  # the model client is built once at start, so a bad setting shows here and in /api/health, not halfway through a build
        await llm._client().close()
        SELF_CHECK = ""
    except Exception as err:  # noqa: BLE001
        SELF_CHECK = f"model client cannot start: {type(err).__name__}: {str(err)[:200]}"
        print("SELF-CHECK FAILED:", SELF_CHECK, flush=True)
    research.purge_old()
    from . import doctor
    # Everything builds need from the machine is checked and repaired in the background, so the app answers at once;
    # a build that reaches a missing part first repairs it itself (browser.get and engine._heal).
    asyncio.get_running_loop().create_task(doctor.check())
    for row in store.jobs():  # a restart resumes unfinished jobs at the stage they reached
        if row["status"] == "running":
            engine.start(row["id"], stages.pipeline(row["id"]))
    watcher = asyncio.create_task(watch())
    yield
    watcher.cancel()
    await engine.shutdown()
    await browser.close()


app = FastAPI(title="Website Factory", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    """Local-only service: refuse foreign Host headers (DNS rebinding) and cross-site writes (CSRF)."""
    host = (request.headers.get("host") or "").split(":")[0]
    if host not in ALLOWED_HOSTS:
        return JSONResponse({"error": "unknown host"}, 421)
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("origin")
        if origin and origin != PUBLIC_URL and not re.match(rf"^http://(localhost|127\.0\.0\.1):{config.PORT}$", origin):
            return JSONResponse({"error": "cross-site request refused"}, 403)
        if request.headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
            return JSONResponse({"error": "cross-site request refused"}, 403)
    response = await call_next(request)
    path = request.url.path
    response.headers["X-Content-Type-Options"] = "nosniff"
    if path.startswith("/site/"):
        # Generated pages run in a sandboxed frame with an opaque origin, so they can never call this API.
        response.headers["Access-Control-Allow-Origin"] = "*"
        response.headers["Content-Security-Policy"] = "sandbox allow-scripts allow-forms allow-popups; default-src 'self' 'unsafe-inline' data:; connect-src 'none'; form-action 'none'"
        response.headers["Cache-Control"] = "no-store"
    else:
        response.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        response.headers["Cache-Control"] = "no-cache"
    return response


def need(job: str) -> dict:
    row = store.job(job) if JOB_ID.match(job) else None
    if row is None:
        raise HTTPException(404, "No such project")
    return row


# ---- app shell ----------------------------------------------------------------------
@app.get("/", response_class=HTMLResponse)
async def home():
    return FileResponse(config.WEB / "index.html")


@app.get("/api/health")
async def health():
    from . import doctor
    found = doctor.last()
    problems = [p for p in [SELF_CHECK, *found.get("problems", [])] if p]
    return {"ok": not problems, "jobs": len(store.jobs()), **({"problems": problems} if problems else {}), **({"repaired": found["repaired"]} if found.get("repaired") else {})}


@app.post("/api/figma/file")
async def figma_file(file: UploadFile = File(...)):
    """A design saved from Figma ("Save local copy", .fig). Read from the file itself: no Figma account, API or limit is involved."""
    import hashlib
    data = await file.read(600_000_001)
    if len(data) > 600_000_000:
        raise HTTPException(413, "Figma files up to 600 MB, please.")
    if not (data[:8] == b"fig-kiwi" or (data[:2] == b"PK" and b"canvas.fig" in data[:4096] + data[-65536:])):
        raise HTTPException(415, "That is not a Figma design file. In Figma choose File, then Save local copy, and upload the .fig file it saves.")
    digest = hashlib.sha1(data).hexdigest()[:24]
    folder = config.DATA / "figma-files"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{digest}.fig").write_bytes(data)
    name = re.sub(r"[^\w.\- ]", "", Path(file.filename or "design.fig").stem)[:80] or "Figma design"
    (folder / f"{digest}.json").write_text(json.dumps({"name": name, "bytes": len(data)}))
    return {"fig": digest, "name": name, "mb": round(len(data) / 1e6, 1)}


@app.get("/api/figma/desktop")
async def figma_desktop():
    """Is the Figma desktop app serving designs to this app? Free: no Figma read is spent."""
    from .figma import mcp
    return await mcp.probe()


@app.get("/api/config")
async def get_config():
    return {"settings": config.settings(), "keys": config.secret_status(), "tiers": {k: {x: v[x] for x in ("label", "estimate", "minutes", "pages", "corpus", "budget", "limit")} for k, v in engine.TIERS.items()},
            "stages": engine.STAGES, "attestations": legal.ATTESTATIONS, "ready": llm.available(),
            "adapters": [{"key": a.key, "label": a.label, "note": a.note, "locked": a.locked} for a in ADAPTERS.values()]}


@app.post("/api/config")
async def set_config(request: Request):
    body = await request.json()
    patch = {}
    for key in config.KEY_NAMES:
        if key in body:
            patch[key] = str(body[key]).strip()[:300]
    if "autopilot_seconds" in body:
        try:
            patch["autopilot_seconds"] = max(10, min(600, int(body["autopilot_seconds"])))
        except (TypeError, ValueError):
            raise HTTPException(400, "The autopilot pause must be a number of seconds.") from None
    if isinstance(body.get("models"), dict):
        patch["models"] = {r: str(m)[:120] for r, m in body["models"].items() if r in config.DEFAULTS["models"] and m}
    if "openrouter_fallback" in body:
        patch["openrouter_fallback"] = bool(body["openrouter_fallback"])
    config.save_settings(patch)
    return await get_config()


@app.post("/api/config/test")
async def test_keys():
    a, o = await asyncio.gather(llm.check_anthropic(), llm.check_openrouter())
    return {"anthropic": {"ok": a["ok"], "error": a.get("error", "")}, "openrouter": o}


@app.get("/api/models")
async def models():
    rows = await llm.openrouter_models()
    anthropic_ids = [f"anthropic/{m}" for m in llm.PRICES]
    return {"anthropic": [{"id": i, "in": llm.PRICES[i.split('/')[1]][0], "out": llm.PRICES[i.split('/')[1]][1]} for i in anthropic_ids],
            "openrouter": sorted((r for r in rows if ":" not in r["id"]), key=lambda r: r["id"])}


# ---- projects ---------------------------------------------------------------------------
@app.get("/api/jobs")
async def list_jobs():
    out = []
    for row in store.jobs():
        full = store.job(row["id"])
        direction = store.memo_get(row["id"], "direction") or {}
        out.append({**row, "spent": store.spent(row["id"]), "build": full["state"].get("build"), "palette": direction.get("palette"), "waiting": full["status"] == "running" and any(not q["answered"] for q in store.questions(row["id"])), "mode": full["input"].get("mode", "brief"), "package": full["state"].get("package")})
    return out


@app.post("/api/jobs")
async def create_job(request: Request):
    body = await request.json()
    text = str(body.get("text", "")).strip()[:6000]
    tier = body.get("tier") if body.get("tier") in engine.TIERS else "express"
    figma, extra = str(body.get("figma", "")).strip()[:400], {}
    fig = re.sub(r"[^0-9a-f]", "", str(body.get("fig", "")))[:24]  # a saved .fig, uploaded first: read with no Figma API at all
    if fig and not (config.DATA / "figma-files" / f"{fig}.fig").exists():
        raise HTTPException(400, "That Figma file upload was not found. Upload the .fig again.")
    if not figma and (hit := re.search(r"https?://(?:www\.)?figma\.com/\S+", text)):
        figma, text = hit.group(), text.replace(hit.group(), " ").strip()
    if fig and not figma:
        tier, text = "exact", text or "Build the supplied design exactly."
        extra = {"mode": "design", "figma": "", "fig": fig, "platform": body.get("platform") if body.get("platform") in ADAPTERS else "static"}
    elif figma:
        from .figma import client
        try:
            client.parse_link(figma)
        except client.FigmaError as err:
            raise HTTPException(400, str(err)) from err
        if not config.secret("figma_token") and not fig:
            from .figma import mcp
            if not (await mcp.probe())["ok"]:
                raise HTTPException(400, "Add a Figma access token in Settings, or open the design in the Figma desktop app with \"Enable desktop MCP server\" on in Dev Mode, so the design can be read.")
        tier, text = "exact", text or "Build the supplied design exactly."
        extra = {"mode": "design", "figma": figma, **({"fig": fig} if fig else {}), "platform": body.get("platform") if body.get("platform") in ADAPTERS else "static"}
    elif body.get("platform") in ADAPTERS and not ADAPTERS[body["platform"]].locked:
        extra = {"platform": body["platform"]}
    if len(text) < 12 and not body.get("url"):
        raise HTTPException(400, "Tell me a little about the business, or paste its website address.")
    agreed = set(body.get("attest") or [])
    if agreed != {k for k, _ in legal.ATTESTATIONS}:
        raise HTTPException(400, "Please confirm the four statements first.")
    url = ""
    found = body.get("url") or (re.search(r"(?:https?://|www\.)\S+", text) or [None])[0]
    if found:
        try:
            url = netsafe.normalise(str(found).rstrip(".,)"))
        except netsafe.Blocked as err:
            raise HTTPException(400, str(err)) from err
    refused = legal.screen(text)
    if refused:
        store.audit("", "Compliance Officer", "refused at intake", refused)
        raise HTTPException(422, f"This looks like {refused}. The factory will not build it.")
    if len([j for j in store.jobs() if j["status"] == "running"]) >= 3:
        raise HTTPException(429, "Three projects are already running. Let one finish first.")
    job = store.new_job(text[:40] or netsafe.host(url), {"text": text or f"Website at {url}", "url": url, "attest": sorted(agreed), "terms": legal.TERMS_VERSION, **extra}, tier, bool(body.get("autopilot", True)))
    budget = body.get("budget")
    store.set_state(job, budget=float(budget) if isinstance(budget, (int, float)) and 0 < budget <= 25 else engine.TIERS[tier]["budget"], assumptions=[])
    store.audit(job, "person", "attested", sorted(agreed))
    mind.hear(job, "brief", text, context={"kind": "text", "question": "The first thing they said about the project", "website": url, "tier": tier})
    if body.get("defer"):  # files are being added first
        store.update_job(job, status="paused")
    else:
        engine.start(job, stages.pipeline(job))
    return {"id": job}


@app.get("/api/jobs/{job}")
async def get_job(job: str):
    row = need(job)
    keep = {k: store.memo_get(job, k) for k in ("brief", "direction", "strategy", "digest", "plan", "facts", "gates", "history", "signed", "platform", "variant", "readiness")}
    site = None
    if (store.job_dir(job) / "sir.json").exists():
        s = stages.load_site(store.job_dir(job))
        site = {"version": s.version, "brand": s.brand, "pages": [{"id": p.id, "path": p.path, "label": p.label} for p in s.pages]}
    return {"stages": engine.titles(row), "mode": row["input"].get("mode", "brief"), "limit": engine.TIERS[row["tier"]]["limit"], "match": store.memo_get(job, "match"),
            "job": {k: row[k] for k in ("id", "name", "status", "stage", "tier", "autopilot", "created", "state")}, "spent": store.spent(job), "data": keep, "site": site,
            "questions": [{"key": q["key"], "spec": q["spec"], "answered": bool(q["answered"]), "answer": q["answer"], "by": q["by"]} for q in store.questions(job)],
            "spend": store.q("SELECT agent, model, SUM(usd) usd, COUNT(*) n, SUM(secs) secs FROM spend WHERE job=? GROUP BY agent, model ORDER BY usd DESC", job)}


@app.get("/api/jobs/{job}/events")
async def stream(job: str, request: Request, after: int = 0):
    need(job)
    last = int(request.headers.get("last-event-id") or after)

    async def feed():
        queue, sent = store.subscribe(job), last
        try:
            yield ": open\n\n"
            for event in store.events(job, last):
                sent = event["id"]
                yield f"id: {event['id']}\ndata: {json.dumps(event)}\n\n"
            quiet = 0
            while not CLOSING:
                try:
                    event = await asyncio.wait_for(queue.get(), 1)
                except asyncio.TimeoutError:
                    quiet += 1
                    if quiet >= 20:
                        quiet = 0
                        yield ": keep-alive\n\n"
                    continue
                quiet = 0
                if event["kind"] == "pulse":  # a heartbeat is never stored, so it carries no id to resume from
                    yield f"data: {json.dumps(event)}\n\n"
                elif event["id"] > sent:
                    sent = event["id"]
                    yield f"id: {event['id']}\ndata: {json.dumps(event)}\n\n"
        except asyncio.CancelledError:  # the app is restarting or the tab closed: the browser reconnects by itself
            return
        finally:
            store.unsubscribe(job, queue)

    return StreamingResponse(feed(), media_type="text/event-stream")


@app.post("/api/jobs/{job}/answer")
async def answer(job: str, request: Request):
    need(job)
    body = await request.json()
    key = str(body.get("key", ""))[:60]
    question = store.question(job, key)
    if question is None or question["answered"]:
        raise HTTPException(409, "That question is already settled.")
    value = body.get("value")
    if key == "fonts":
        value = settle_fonts(job, value if isinstance(value, dict) else {})
    if key == "shelf":
        offered = {o["value"] for o in question["spec"].get("options", [])}
        value = [v for v in value if v in offered] if isinstance(value, list) else []
    if key == "catalogue":
        value = settle_goods(job, value if isinstance(value, dict) else {}, question["spec"])
    if key == "assets" and isinstance(value, dict):
        value = settle_assets(job, value, question["spec"])
    engine.answer(job, key, value)
    return {"ok": True}


def settle_fonts(job: str, value: dict) -> dict:
    """Typeface files that were uploaded here, and only with the licence box ticked."""
    folder = store.job_dir(job) / "uploads"
    known = json.loads((folder / "index.json").read_text()) if (folder / "index.json").exists() else {}
    files = [known[i] for i in value.get("files", []) if i in known]
    if files and not value.get("rights"):
        raise HTTPException(400, "Please confirm your licence covers use on a website.")
    return {"files": files, "rights": bool(value.get("rights"))}


def settle_goods(job: str, value: dict, spec: dict) -> dict:
    """Only files uploaded here and products that were offered, and only with the box ticked."""
    folder = store.job_dir(job) / "uploads"
    known = json.loads((folder / "index.json").read_text()) if (folder / "index.json").exists() else {}
    files = [known[i] for i in value.get("files", []) if i in known and Path(known[i]["path"]).suffix in (".csv", ".xlsx")]
    offered = {o["value"] for o in spec.get("options", [])}
    keep = [n for n in value.get("keep", []) if n in offered]
    if (files or keep) and not value.get("rights"):
        raise HTTPException(400, "Please confirm these are your products and the prices are right.")
    for f in files:
        try:
            catalogue.read(Path(f["path"]).read_bytes(), f["name"])
        except catalogue.BadList as err:
            raise HTTPException(400, f"{f['name']}: {err}") from err
    return {"files": files, "keep": keep, "rights": bool(value.get("rights"))}


def settle_assets(job: str, value: dict, spec: dict) -> dict:
    """Only files that were uploaded to this project, and only with the rights box ticked."""
    folder = store.job_dir(job) / "uploads"
    known = json.loads((folder / "index.json").read_text()) if (folder / "index.json").exists() else {}
    allow = {".svg": ("logo",), ".json": ("design",), ".html": ("design",), ".htm": ("design",)}
    files = [{**known[f["id"]], "kind": f["kind"]} for f in value.get("files", []) if isinstance(f, dict) and f.get("id") in known and f.get("kind") in ("logo", "photo", "design")]
    for f in files:
        kinds = allow.get(Path(f["path"]).suffix, ("logo", "photo"))
        f["kind"] = f["kind"] if f["kind"] in kinds else kinds[0]
    use_own = bool(value.get("use_own"))
    if (files or use_own) and not value.get("rights"):
        raise HTTPException(400, "Please confirm you have the right to use these.")
    allowed = set(spec.get("own_images", []))
    return {"files": files, "use_own": use_own, "own_images": [u for u in value.get("own_images", []) if u in allowed], "figma": str(value.get("figma", ""))[:300], "rights": bool(value.get("rights"))}


@app.post("/api/jobs/{job}/hold")
async def hold(job: str, request: Request):
    need(job)
    engine.hold(job, str((await request.json()).get("key", "")))
    return {"ok": True}


@app.post("/api/jobs/{job}/upload")
async def upload(job: str, file: UploadFile = File(...)):
    need(job)
    name = re.sub(r"[^\w.\- ]", "", Path(file.filename or "file").name)[:80] or "file"
    suffix = Path(name).suffix.lower()
    cap = 160_000_000 if suffix in readers.KNOWN - {".json", ".html", ".htm", ".svg", ".png", ".jpg", ".jpeg", ".webp"} else MAX_UPLOAD
    data = await file.read(cap + 1)
    if len(data) > cap:
        raise HTTPException(413, f"Files up to {cap // 1_000_000} MB, please.")
    folder = store.job_dir(job) / "uploads"
    folder.mkdir(exist_ok=True)
    index = json.loads((folder / "index.json").read_text()) if (folder / "index.json").exists() else {}
    if len(index) >= 40:
        raise HTTPException(400, "That is enough files for one project.")
    try:
        if suffix == ".svg":
            data, guess, suffix = media.lint_svg_upload(data).encode(), "logo", ".svg"
        elif suffix in readers.HELP:
            raise media.BadMedia(readers.HELP[suffix])
        elif suffix in (".csv", ".xlsx"):
            guess = "list"
        elif suffix in (".ttf", ".otf", ".woff", ".woff2"):
            guess = "font"
        elif suffix in (".json", ".html", ".htm", ".css", ".pdf", ".ai", ".psd", ".psb", ".xd", ".idml", ".ase", ".aco", ".pptx", ".docx", ".zip", ".sketch"):
            guess = "design"
        else:
            img = await asyncio.to_thread(media.safe_open, data)
            guess, suffix = ("logo" if img.width < 900 and (img.mode == "RGBA" or "logo" in name.lower()) else "photo"), ".img"
    except media.BadMedia as err:
        raise HTTPException(415, str(err)) from err
    fid = f"u{len(index) + 1}"
    path = folder / f"{fid}{suffix}"
    path.write_bytes(data)
    index[fid] = {"path": str(path), "name": name}
    (folder / "index.json").write_text(json.dumps(index))
    return {"id": fid, "name": name, "kind": guess}


@app.post("/api/jobs/{job}/control")
async def control(job: str, request: Request):
    need(job)
    body = await request.json()
    action = body.get("action")
    if busy[job].locked() and action not in ("pause", "autopilot"):
        raise HTTPException(409, "A change is being made. Try again in a moment.")
    if action in ("pause", "autopilot"):
        return await steer(job, action, body)
    async with busy[job]:
        return await steer(job, action, body)


async def steer(job: str, action: str, body: dict) -> dict:
    row = need(job)
    ready = (store.job_dir(job) / "sir.json").exists()
    if action == "begin" and row["status"] == "paused" and row["stage"] == 0:
        folder = store.job_dir(job) / "uploads"
        known = json.loads((folder / "index.json").read_text()) if (folder / "index.json").exists() else {}
        store.x("UPDATE jobs SET input=? WHERE id=?", json.dumps({**row["input"], "files": list(known.values())}), job)
        engine.start(job, stages.pipeline(job))
    elif action == "pause" and row["status"] == "running":
        await engine.stop(job)
    elif action == "resume" and row["status"] in ("paused", "error"):
        engine.start(job, stages.pipeline(job))
    elif action == "autopilot":
        store.update_job(job, autopilot=int(bool(body.get("on"))))
    elif action == "delete":
        await engine.stop(job)
        store.audit(job, "person", "deleted project")
        store.delete_job(job)
    elif action == "reverify" and row["status"] in ("done", "released", "draft", "error", "paused") and row["stage"] >= 9 and ready:
        rewind(job, 9)
    elif action == "rebuild" and row["status"] not in ("running", "refused") and row["stage"] >= 3 and store.memo_get(job, "direction"):
        rewind(job, 3)
    elif action == "redirect" and row["status"] not in ("running", "refused") and row["stage"] >= 2 and store.memo_get(job, "brief"):
        rewind(job, 2)
    else:
        raise HTTPException(409, "That is not possible right now.")
    return {"ok": True}


def rewind(job: str, stage: int) -> None:
    """Go back to a stage, dropping only what depends on it."""
    if store.job(job)["input"].get("mode") == "design":
        first = {9: 4, 3: 0, 2: 0}[stage]  # checks start from the typefaces, so newly added font files take effect
        store.memo_drop(job, *(("type", "tuned", "gates", "history", "signed", "verified", "accepted", "match") if first else ("figma", "found", "frames", "guide", "rows", "sems", "links", "type", "artwork", "tuned", "alts", "gates", "history", "signed", "verified", "accepted", "match")))
        for key in ("fonts", "final", "signoff") if first else ("fonts", "final", "signoff", "pages", "claims"):
            store.x("DELETE FROM questions WHERE job=? AND key=?", job, key)
        store.emit(job, "withdrawn", keys=["fonts", "final", "signoff", "pages", "claims"])
        store.update_job(job, stage=first)
        store.set_state(job, worked=0)
        engine.start(job, stages.pipeline(job))
        return
    drop = {9: ("word", "gates", "history", "signed", "verified", "accepted"), 3: ("plan", "copy", "bespoke", "variant", "critique", "proof", "pictures", "atelier", "jury", "word", "gates", "history", "signed", "verified"), 2: ("strategy", "direction", "plan", "copy", "bespoke", "variant", "critique", "proof", "pictures", "atelier", "jury", "brand_type", "word", "gates", "history", "signed", "verified", "imagery")}[stage]
    store.memo_drop(job, *drop)
    keys = {9: ("claims", "signoff", "final"), 3: ("pages", "hero", "claims", "signoff", "final"), 2: ("direction", "pages", "platform", "imagery", "hero", "claims", "signoff", "final")}[stage]
    for key in keys:
        store.x("DELETE FROM questions WHERE job=? AND (key=? OR key LIKE ?)", job, key, f"{key}:%")
    store.emit(job, "withdrawn", keys=list(keys))
    if stage == 2:
        shutil.rmtree(store.job_dir(job) / "boards", ignore_errors=True)
    store.set_state(job, worked=0)
    store.update_job(job, stage=stage)
    engine.start(job, stages.pipeline(job))


# ---- edits after the build ---------------------------------------------------------------
@app.post("/api/jobs/{job}/edit")
async def edit(job: str, request: Request):
    settled(job)
    body = await request.json()
    text = str(body.get("text", "")).strip()[:1200]
    folder = store.job_dir(job)
    if not (folder / "sir.json").exists():
        raise HTTPException(409, "There is no site to change yet.")
    async with busy[job]:
        site = stages.load_site(folder)
        if site.exact:
            raise HTTPException(409, "This website is built exactly from your Figma, so its design is locked here. Change it in Figma, then choose \"read it again\" at the final step.")
        ctx = engine.Context(job)
        if text:
            if legal.screen(text):
                raise HTTPException(422, "That request is outside what the factory will build.")
            mind.hear(job, "change", text, key=f"v{site.version}", context={"question": "Looking at the website, they asked for a change", "kind": "text"})
            await mind.settle(ctx)
            plan = await think.edit(ctx, text, ops.outline(site), site.direction, stages.facts_of(ctx))
        else:
            plan = {"reply": "Done.", "ops": [o for o in body.get("ops", []) if isinstance(o, dict)][:20]}
        done = [d for d in (ops.apply(site, o) for o in plan.get("ops", [])[:20]) if d]
        if done:
            wanted = {a.id for a in site.assets.values() if not a.media and a.origin == "pending"}
            if wanted:
                mode = store.memo_get(job, "imagery") or "vector"
                await images.fill(site, job, folder, mode, ctx.tier["images"], [], lambda a: None, 6, wanted, seconds=60)
            ops.tidy(site)
            before = (folder / "sir.json").read_text()
            stages.save_site(folder, site)
            try:
                await stages.publish(job, folder, site, text[:60] or "Direct edit")
            except Exception as err:  # the preview and the saved site must never disagree
                (folder / "sir.json").write_text(before)
                raise HTTPException(500, f"That change could not be built, so it was not kept ({type(err).__name__}).") from err
            store.audit(job, "person", "edit", {"request": text, "done": done})
            mark_changed(job, site)
        return {"reply": plan.get("reply", ""), "done": done, "version": site.version}


def settled(job: str) -> None:
    """Changes wait for the build: only a project at rest, or one waiting at the sign-off sheet, can be edited."""
    if need(job)["status"] == "running" and not {(job, "signoff"), (job, "final")} & set(engine.waits):
        raise HTTPException(409, "The build is still running. Ask again at sign-off.")
    if busy[job].locked():
        raise HTTPException(409, "One change at a time, please.")


def mark_changed(job: str, site) -> None:
    """An edited site is a draft until the checks and the sign-off are done again."""
    if store.job(job)["status"] in ("released", "draft") and store.memo_get(job, "signed"):
        status = "released" if stages.is_released(job, site) else "draft"
        store.update_job(job, status=status)
        store.emit(job, "status", status=status)


@app.get("/api/jobs/{job}/mind")
async def understanding(job: str):
    """What was heard and what was made of it."""
    need(job)
    return mind.overview(job)


@app.post("/api/jobs/{job}/mind")
async def tell(job: str, request: Request):
    """Say anything, at any time, or put an understanding right."""
    need(job)
    body = await request.json()
    text = str(body.get("text", "")).strip()[:4000]
    if text and legal.screen(text):
        raise HTTPException(422, "That is outside what the factory will build.")
    if body.get("belief"):
        if not mind.correct(job, int(body["belief"]), str(body.get("action", "")), text):
            raise HTTPException(404, "That could not be changed.")
    elif text:
        mind.hear(job, "say", text, key=f"say{int(time.time())}", context={"question": f"Said while the work was at stage {need(job)['stage'] + 1}", "kind": "text"})
        store.audit(job, "person", "said", text)
        asyncio.get_running_loop().create_task(think_soon(job))
    return mind.overview(job)


async def think_soon(job: str) -> None:
    """A remark made mid-work is thought about at once, so the next step already knows."""
    try:
        await mind.settle(engine.Context(job))
    except Exception as err:  # thinking must never stop the work
        store.audit(job, "Mind", "could not think about a remark", str(err)[:200])


@app.post("/api/jobs/{job}/undo")
async def undo(job: str):
    settled(job)
    async with busy[job]:
        return await step_back(job)


async def step_back(job: str) -> dict:
    folder = store.job_dir(job)
    versions = sorted((folder / "versions").glob("sir-*.json"), key=lambda p: int(p.stem.split("-")[1]))
    if not versions:
        raise HTTPException(409, "Nothing to undo.")
    (folder / "sir.json").write_text(versions[-1].read_text())
    versions[-1].unlink()
    site = stages.load_site(folder)
    await stages.publish(job, folder, site, "Undo")
    store.audit(job, "person", "undo", f"back to version {site.version}")
    mind.regret(job)
    mark_changed(job, site)
    return {"version": site.version}


@app.get("/api/jobs/{job}/library")
async def library(job: str, kind: str = "", q: str = "", find: str = ""):
    """Everything the project has learnt from its sources, for the screen and for any agent."""
    need(job)
    if find.strip():
        return {"parts": [{k: p[k] for k in ("id", "kind", "name", "value", "file", "uses")} for p in brandkit.search(job, find[:160], limit=24)]}
    return {"sources": brandkit.sources(job), "parts": [{k: p[k] for k in ("id", "kind", "name", "value", "file", "uses")} for p in brandkit.find(job, kind[:20], q[:60], 400)], "guide": store.memo_get(job, "guide")}


@app.get("/api/jobs/{job}/package")
async def final_package(job: str):
    row = need(job)
    pack = row["state"].get("package")
    path = store.job_dir(job) / "export" / Path((pack or {}).get("file", "none")).name
    if not pack or not path.exists():
        raise HTTPException(409, "The final folder is packed once you say the website is final and sign it off.")
    return FileResponse(path, filename=path.name, media_type="application/zip")


@app.get("/api/jobs/{job}/outline")
async def outline(job: str):
    need(job)
    return ops.outline(stages.load_site(store.job_dir(job)))


# ---- downloads and files --------------------------------------------------------------------
@app.get("/api/jobs/{job}/download/{key}")
async def download(job: str, key: str):
    row = need(job)
    if key not in ADAPTERS or ADAPTERS[key].locked:
        raise HTTPException(404, "That format is not available.")
    folder = store.job_dir(job)
    build = folder / "builds" / str(row["state"].get("build"))
    if not (folder / "sir.json").exists() or not (build / "sitemap.xml").exists():
        raise HTTPException(409, "The site is not built yet.")
    site = stages.load_site(folder)
    report.write(job, folder, site)
    archive = await stages.deliver(job, folder, site, build, key)
    status = "released" if stages.is_released(job, site) else "draft-not-released"
    store.audit(job, "person", "download", f"{key} ({status})")
    return FileResponse(archive, filename=f"{archive.stem}-{status}.zip")


@app.get("/api/jobs/{job}/report", response_class=HTMLResponse)
async def get_report(job: str):
    need(job)
    folder = store.job_dir(job)
    path = report.write(job, folder, stages.load_site(folder))
    return HTMLResponse(path.read_text().replace('src="shots/', f'src="/files/{job}/shots/'))


@app.get("/api/jobs/{job}/build-document", response_class=HTMLResponse)
async def get_build_document(job: str):
    """Everything about the built site in one document, read fresh from the project and the built pages."""
    from . import builddoc
    need(job)
    folder = store.job_dir(job)
    build = folder / "builds" / str((store.job(job)["state"] or {}).get("build", ""))
    if not (folder / "sir.json").exists() or not build.exists():
        raise HTTPException(409, "The build document is written once the site is built.")
    return HTMLResponse(builddoc.write(job, folder, stages.load_site(folder), build).read_text())


def inside(base: Path, rel: str) -> Path:
    path = (base / rel).resolve()
    if not path.is_relative_to(base.resolve()) or not path.is_file():
        raise HTTPException(404)
    return path


@app.get("/files/{job}/{rel:path}")
async def files(job: str, rel: str):
    need(job)
    if not re.match(r"^(shots|variants|style|media|review|architecture|match|library)/", rel) or not rel.endswith((".jpg", ".png", ".webp", ".avif", ".svg", ".mmd", ".md", ".css")):
        raise HTTPException(404)
    return FileResponse(inside(store.job_dir(job), rel))


@app.get("/ref/{host}.jpg")
async def reference(host: str):
    """Internal mood-board thumbnails only; never linked from a client build."""
    return FileResponse(inside(config.CORPUS, f"{re.sub(r'[^a-z0-9.-]', '', host)}.jpg"))


@app.get("/site/{job}/{build}/{rel:path}")
async def preview(job: str, build: str, rel: str):
    need(job)
    folder = store.job_dir(job)
    base = folder / "boards" / build[6:] if re.match(r"^board-\d$", build) else folder / "builds" / build if build.isdigit() else None
    if base is None or not base.exists():
        latest = store.job(job)["state"].get("build")
        if build.isdigit() and latest and str(latest) != build and (folder / "builds" / str(latest)).exists():
            return RedirectResponse(f"/site/{job}/{latest}/{rel}", status_code=307)  # an older build was tidied away: show the newest
        raise HTTPException(404)
    target = base / rel
    if rel == "" or rel.endswith("/") or target.is_dir():
        rel = f"{rel.rstrip('/')}/index.html".lstrip("/")
    return FileResponse(inside(base, rel))


# ---- post-launch watch ---------------------------------------------------------------------------
@app.post("/api/jobs/{job}/monitor")
async def monitor(job: str, request: Request):
    need(job)
    body = await request.json()
    url = ""
    if body.get("url"):
        try:
            url = await netsafe.assert_public(str(body["url"]))
        except netsafe.Blocked as err:
            raise HTTPException(400, str(err)) from err
    store.set_state(job, monitor={"url": url, "rows": []} if url else None)
    return {"ok": True, "check": await check_live(job) if url else None}


async def check_live(job: str) -> dict:
    """Uptime, title, privacy link and speed of the live address. Read-only."""
    row = store.job(job)
    state = (row["state"].get("monitor") or {}) if row else {}
    if not state.get("url"):
        return {"at": time.time(), "ok": False, "note": "not monitored"}
    started = time.monotonic()
    row = {"at": time.time(), "ok": False, "note": ""}
    try:
        async with netsafe.client() as http:
            r = await netsafe.get(state["url"], http, 2_000_000)
        row.update(ok=r.status_code == 200 and "<h1" in r.text, secs=round(time.monotonic() - started, 2), note=f"HTTP {r.status_code}" + ("" if "privacy" in r.text.lower() else ", no privacy link"))
    except Exception as err:  # a monitor records every failure instead of raising
        row["note"] = type(err).__name__
    now = store.job(job)
    if not now or (now["state"].get("monitor") or {}).get("url") != state["url"]:
        return row  # switched off, moved or deleted while the check ran
    state = now["state"]["monitor"]
    state["rows"] = (state.get("rows", []) + [row])[-120:]
    store.set_state(job, monitor=state)
    if not row["ok"]:
        store.emit(job, "note", level="warn", text=f"Live site check failed: {row['note']}")
    return row


async def watch() -> None:
    while True:
        await asyncio.sleep(4 * 3600)
        for row in store.jobs():
            try:
                live = store.job(row["id"])
                if live and (live["state"].get("monitor") or {}).get("url"):
                    await check_live(row["id"])
            except Exception as err:  # one project must never end the watch for the others
                print(f"watch {row['id']}: {type(err).__name__}: {err}")


app.mount("/web", StaticFiles(directory=config.WEB), name="web")
