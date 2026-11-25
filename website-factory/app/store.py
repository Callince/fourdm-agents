"""SQLite persistence: jobs, memoised step results, questions, events, spend, audit."""
from __future__ import annotations

import asyncio
import json
import secrets
import sqlite3
import threading
import time
from collections import defaultdict
from pathlib import Path

from . import config

_lock = threading.RLock()
_db = sqlite3.connect(config.DB, check_same_thread=False)
_db.row_factory = sqlite3.Row
_db.executescript(
    """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, name TEXT, status TEXT, stage INTEGER DEFAULT 0,
  tier TEXT, autopilot INTEGER DEFAULT 1, created REAL, updated REAL, input TEXT, state TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS memo(job TEXT, key TEXT, value TEXT, at REAL, PRIMARY KEY(job,key));
CREATE TABLE IF NOT EXISTS questions(job TEXT, key TEXT, spec TEXT, answer TEXT, by TEXT, asked REAL, answered REAL,
  PRIMARY KEY(job,key));
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, at REAL, kind TEXT, data TEXT);
CREATE INDEX IF NOT EXISTS ev_job ON events(job,id);
CREATE TABLE IF NOT EXISTS spend(id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, at REAL, agent TEXT, model TEXT,
  tin INTEGER, tout INTEGER, tcache INTEGER, usd REAL, secs REAL, ok INTEGER);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, at REAL, who TEXT, action TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS fixes(rule TEXT, owner TEXT, fix TEXT, wins INTEGER DEFAULT 0, tries INTEGER DEFAULT 0,
  PRIMARY KEY(rule,fix));
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, job TEXT, kind TEXT, name TEXT, ref TEXT, stamp TEXT, summary TEXT, at REAL);
CREATE TABLE IF NOT EXISTS parts(id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, job TEXT, kind TEXT, name TEXT, value TEXT, file TEXT, uses INTEGER DEFAULT 1, at REAL);
CREATE INDEX IF NOT EXISTS part_job ON parts(job,kind);
CREATE VIRTUAL TABLE IF NOT EXISTS part_words USING fts5(job UNINDEXED, kind UNINDEXED, words, tokenize="porter unicode61");
CREATE TABLE IF NOT EXISTS heard(id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, at REAL, channel TEXT, key TEXT, raw TEXT, context TEXT, by TEXT, state TEXT DEFAULT 'new');
CREATE INDEX IF NOT EXISTS heard_job ON heard(job,id);
CREATE TABLE IF NOT EXISTS beliefs(id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, heard INTEGER, kind TEXT, topic TEXT, text TEXT, quote TEXT, basis TEXT, weight REAL, status TEXT DEFAULT 'live',
  uses INTEGER DEFAULT 0, seen REAL, at REAL, links TEXT DEFAULT '[]', agents TEXT DEFAULT '[]', outcome TEXT DEFAULT '', shapes TEXT DEFAULT '[]');
CREATE INDEX IF NOT EXISTS belief_job ON beliefs(job,status);
CREATE TABLE IF NOT EXISTS llm_cache(key TEXT PRIMARY KEY, value TEXT, at REAL);
"""
)
_db.commit()

_listeners: dict[str, set[asyncio.Queue]] = defaultdict(set)
_loop: asyncio.AbstractEventLoop | None = None


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


def q(sql: str, *args) -> list[dict]:
    with _lock:
        return [dict(r) for r in _db.execute(sql, args).fetchall()]


def x(sql: str, *args) -> int:
    with _lock:
        cur = _db.execute(sql, args)
        _db.commit()
        return cur.lastrowid


# ---- jobs -----------------------------------------------------------------
def new_job(name: str, payload: dict, tier: str, autopilot: bool) -> str:
    job = secrets.token_hex(6)
    now = time.time()
    x("INSERT INTO jobs(id,name,status,tier,autopilot,created,updated,input) VALUES(?,?,?,?,?,?,?,?)",
      job, name, "running", tier, int(autopilot), now, now, json.dumps(payload))
    job_dir(job)
    return job


def job(job_id: str) -> dict | None:
    rows = q("SELECT * FROM jobs WHERE id=?", job_id)
    if not rows:
        return None
    row = rows[0]
    row["input"] = json.loads(row["input"] or "{}")
    row["state"] = json.loads(row["state"] or "{}")
    return row


def jobs() -> list[dict]:
    return q("SELECT id,name,status,stage,tier,autopilot,created,updated FROM jobs ORDER BY created DESC")


def update_job(job_id: str, **fields) -> None:
    fields["updated"] = time.time()
    sets = ",".join(f"{k}=?" for k in fields)
    x(f"UPDATE jobs SET {sets} WHERE id=?", *fields.values(), job_id)


def set_state(job_id: str, **patch) -> None:
    with _lock:
        row = job(job_id)
        if row is None:
            return
        state = {**row["state"], **patch}
        x("UPDATE jobs SET state=?, updated=? WHERE id=?", json.dumps(state), time.time(), job_id)


def job_dir(job_id: str) -> Path:
    path = config.JOBS / job_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def delete_job(job_id: str) -> None:
    import shutil
    for table in ("memo", "questions", "events", "spend", "sources", "parts", "heard", "beliefs"):
        x(f"DELETE FROM {table} WHERE job=?", job_id)
    x("DELETE FROM part_words WHERE job=?", job_id)
    x("DELETE FROM jobs WHERE id=?", job_id)
    shutil.rmtree(config.JOBS / job_id, ignore_errors=True)


# ---- memo (durable step results) ------------------------------------------
def memo_get(job_id: str, key: str):
    rows = q("SELECT value FROM memo WHERE job=? AND key=?", job_id, key)
    return json.loads(rows[0]["value"]) if rows else None


def memo_set(job_id: str, key: str, value) -> None:
    x("INSERT OR REPLACE INTO memo VALUES(?,?,?,?)", job_id, key, json.dumps(value), time.time())


def memo_drop(job_id: str, *prefixes: str) -> None:
    for prefix in prefixes:
        x("DELETE FROM memo WHERE job=? AND key LIKE ?", job_id, prefix + "%")


# ---- events ----------------------------------------------------------------
def emit(job_id: str, kind: str, **data) -> None:
    at = time.time()
    eid = x("INSERT INTO events(job,at,kind,data) VALUES(?,?,?,?)", job_id, at, kind, json.dumps(data))
    message = {"id": eid, "at": at, "kind": kind, **data}
    _heard[job_id] = at
    if kind == "agent":
        key = f"{data.get('agent')}|{data.get('title')}"
        if data.get("state") == "start":
            _working[job_id][key] = at
        else:
            _working[job_id].pop(key, None)
            _doing[job_id].pop(str(data.get("agent")), None)
    _send(job_id, message)


# ---- liveness: what is working right now, and when the job last showed a sign of life. Kept in memory, never stored.
_heard: dict[str, float] = {}
_working: dict[str, dict[str, float]] = defaultdict(dict)
_doing: dict[str, dict[str, str]] = defaultdict(dict)


def doing(job_id: str, agent: str, text: str) -> None:
    """A step's own progress, such as '7 of 12 pictures ready'. Counts as a sign of life."""
    _doing[job_id][agent] = text
    _heard[job_id] = time.time()


def pulse(job_id: str, **data) -> None:
    """A heartbeat for the screen: who is working, for how long, and how long since anything happened."""
    now = time.time()
    active = [{"agent": k.split("|", 1)[0], "title": k.split("|", 1)[1], "secs": round(now - t), "doing": _doing[job_id].get(k.split("|", 1)[0], "")}
              for k, t in sorted(_working[job_id].items(), key=lambda kv: kv[1])]
    _send(job_id, {"id": 0, "at": now, "kind": "pulse", "active": active[:8], "quiet": round(now - _heard.get(job_id, now)), **data})


def settle(job_id: str) -> None:
    """The run let go (paused, stopped or finished): nothing is working any more."""
    _working.pop(job_id, None)
    _doing.pop(job_id, None)


def _send(job_id: str, message: dict) -> None:

    def push():
        for queue in list(_listeners[job_id]):
            queue.put_nowait(message)

    if _loop is None or _loop.is_closed():
        return
    try:
        running = asyncio.get_running_loop()
    except RuntimeError:
        running = None
    push() if running is _loop else _loop.call_soon_threadsafe(push)


def events(job_id: str, after: int = 0) -> list[dict]:
    rows = q("SELECT * FROM events WHERE job=? AND id>? ORDER BY id", job_id, after)
    return [{"id": r["id"], "at": r["at"], "kind": r["kind"], **json.loads(r["data"])} for r in rows]


def subscribe(job_id: str) -> asyncio.Queue:
    queue: asyncio.Queue = asyncio.Queue()
    _listeners[job_id].add(queue)
    return queue


def unsubscribe(job_id: str, queue: asyncio.Queue) -> None:
    _listeners[job_id].discard(queue)


# ---- questions ---------------------------------------------------------------
def ask(job_id: str, key: str, spec: dict) -> None:
    x("INSERT OR REPLACE INTO questions(job,key,spec,asked) VALUES(?,?,?,?)", job_id, key, json.dumps(spec), time.time())


def question(job_id: str, key: str) -> dict | None:
    rows = q("SELECT * FROM questions WHERE job=? AND key=?", job_id, key)
    if not rows:
        return None
    row = rows[0]
    row["spec"] = json.loads(row["spec"])
    row["answer"] = json.loads(row["answer"]) if row["answer"] else None
    return row


def answer(job_id: str, key: str, value, by: str) -> None:
    x("UPDATE questions SET answer=?, by=?, answered=? WHERE job=? AND key=?",
      json.dumps(value), by, time.time(), job_id, key)


def questions(job_id: str) -> list[dict]:
    rows = q("SELECT key FROM questions WHERE job=? ORDER BY asked", job_id)
    return [question(job_id, r["key"]) for r in rows]


# ---- spend and audit -----------------------------------------------------------
def add_spend(job_id: str, agent: str, model: str, tin: int, tout: int, tcache: int, usd: float, secs: float, ok: bool):
    x("INSERT INTO spend(job,at,agent,model,tin,tout,tcache,usd,secs,ok) VALUES(?,?,?,?,?,?,?,?,?,?)",
      job_id, time.time(), agent, model, tin, tout, tcache, usd, secs, int(ok))
    emit(job_id, "spend", agent=agent, model=model, usd=usd, total=spent(job_id))


def spent(job_id: str) -> float:
    return q("SELECT COALESCE(SUM(usd),0) t FROM spend WHERE job=?", job_id)[0]["t"]


def audit(job_id: str, who: str, action: str, detail="") -> None:
    x("INSERT INTO audit(job,at,who,action,detail) VALUES(?,?,?,?,?)", job_id, time.time(), who, action,
      detail if isinstance(detail, str) else json.dumps(detail))
