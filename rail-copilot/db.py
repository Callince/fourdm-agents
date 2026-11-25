import os
import sqlite3
import json
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "data", "railcopilot.db")

SECRET_KEYS = {"openrouter_api_key", "rail_api_key", "pnr_api_key", "smtp_pass"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS passengers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    age INTEGER,
    gender TEXT,
    berth_pref TEXT,
    id_type TEXT,
    id_number TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS payment_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    method_type TEXT,
    note TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS journeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_station TEXT,
    to_station TEXT,
    journey_date TEXT,
    travel_class TEXT,
    quota TEXT,
    preferences TEXT,
    llm_recommendation TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS journey_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    journey_id INTEGER,
    train_no TEXT,
    train_name TEXT,
    boarding_point TEXT,
    travel_class TEXT,
    quota TEXT,
    status_text TEXT,
    fare TEXT,
    source TEXT,
    FOREIGN KEY(journey_id) REFERENCES journeys(id)
);

CREATE TABLE IF NOT EXISTS pnr_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pnr_number TEXT NOT NULL,
    train_no TEXT,
    train_name TEXT,
    journey_date TEXT,
    departure_time TEXT,
    travel_class TEXT,
    poll_interval_minutes INTEGER DEFAULT 60,
    chart_prep_hours_before REAL DEFAULT 4,
    current_status TEXT,
    current_waitlist INTEGER,
    last_checked_at TEXT,
    last_recommendation TEXT,
    active INTEGER DEFAULT 1,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS pnr_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pnr_watch_id INTEGER,
    checked_at TEXT,
    status_text TEXT,
    waitlist_number INTEGER,
    FOREIGN KEY(pnr_watch_id) REFERENCES pnr_watches(id)
);

CREATE TABLE IF NOT EXISTS tatkal_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    journey_date TEXT,
    travel_class TEXT,
    quota TEXT,
    from_station TEXT,
    to_station TEXT,
    primary_train_no TEXT,
    primary_train_name TEXT,
    boarding_point TEXT,
    fallback_trains_json TEXT,
    passenger_ids_json TEXT,
    payment_profile_id INTEGER,
    alert_minutes_before INTEGER DEFAULT 10,
    window_opens_at TEXT,
    alert_fired INTEGER DEFAULT 0,
    llm_ranking TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT,
    summary TEXT,
    detail TEXT,
    created_at TEXT
);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_conn():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    conn = get_conn()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


def log_activity(kind: str, summary: str, detail: str = ""):
    conn = get_conn()
    conn.execute(
        "INSERT INTO activity_log (kind, summary, detail, created_at) VALUES (?, ?, ?, ?)",
        (kind, summary, detail, now_iso()),
    )
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- settings
def get_all_settings(decrypt_secrets=False) -> dict:
    from crypto_util import decrypt
    conn = get_conn()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    conn.close()
    result = {r["key"]: r["value"] for r in rows}
    if decrypt_secrets:
        for k in SECRET_KEYS:
            if k in result and result[k]:
                result[k] = decrypt(result[k])
    return result


def get_setting(key: str, default=None, decrypt_secret=None):
    from crypto_util import decrypt
    if decrypt_secret is None:
        decrypt_secret = key in SECRET_KEYS
    conn = get_conn()
    row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    conn.close()
    if row is None or row["value"] is None:
        return default
    value = row["value"]
    if decrypt_secret:
        value = decrypt(value)
    return value if value != "" else default


def set_settings(values: dict):
    from crypto_util import encrypt
    conn = get_conn()
    for key, value in values.items():
        if value is None:
            continue
        to_store = value
        if key in SECRET_KEYS and value:
            to_store = encrypt(value)
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, to_store),
        )
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- passengers
def list_passengers():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM passengers ORDER BY id").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_passenger(data: dict):
    conn = get_conn()
    conn.execute(
        "INSERT INTO passengers (name, age, gender, berth_pref, id_type, id_number, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (data.get("name"), data.get("age"), data.get("gender"), data.get("berth_pref"),
         data.get("id_type"), data.get("id_number"), now_iso()),
    )
    conn.commit()
    conn.close()


def delete_passenger(passenger_id: int):
    conn = get_conn()
    conn.execute("DELETE FROM passengers WHERE id=?", (passenger_id,))
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- payment profiles
def list_payment_profiles():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM payment_profiles ORDER BY id").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_payment_profile(data: dict):
    conn = get_conn()
    conn.execute(
        "INSERT INTO payment_profiles (label, method_type, note, created_at) VALUES (?, ?, ?, ?)",
        (data.get("label"), data.get("method_type"), data.get("note"), now_iso()),
    )
    conn.commit()
    conn.close()


def delete_payment_profile(profile_id: int):
    conn = get_conn()
    conn.execute("DELETE FROM payment_profiles WHERE id=?", (profile_id,))
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- journeys
def create_journey(data: dict) -> int:
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO journeys (from_station, to_station, journey_date, travel_class, quota, "
        "preferences, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (data.get("from_station"), data.get("to_station"), data.get("journey_date"),
         data.get("travel_class"), data.get("quota"), data.get("preferences"), now_iso()),
    )
    conn.commit()
    journey_id = cur.lastrowid
    conn.close()
    return journey_id


def add_journey_option(journey_id: int, opt: dict):
    conn = get_conn()
    conn.execute(
        "INSERT INTO journey_options (journey_id, train_no, train_name, boarding_point, "
        "travel_class, quota, status_text, fare, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (journey_id, opt.get("train_no"), opt.get("train_name"), opt.get("boarding_point"),
         opt.get("travel_class"), opt.get("quota"), opt.get("status_text"), opt.get("fare"),
         opt.get("source", "manual")),
    )
    conn.commit()
    conn.close()


def set_journey_recommendation(journey_id: int, text: str):
    conn = get_conn()
    conn.execute("UPDATE journeys SET llm_recommendation=? WHERE id=?", (text, journey_id))
    conn.commit()
    conn.close()


def get_journey(journey_id: int):
    conn = get_conn()
    j = conn.execute("SELECT * FROM journeys WHERE id=?", (journey_id,)).fetchone()
    opts = conn.execute("SELECT * FROM journey_options WHERE journey_id=?", (journey_id,)).fetchall()
    conn.close()
    if not j:
        return None
    result = dict(j)
    result["options"] = [dict(o) for o in opts]
    return result


def list_journeys():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM journeys ORDER BY id DESC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- PNR watches
def create_pnr_watch(data: dict) -> int:
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO pnr_watches (pnr_number, train_no, train_name, journey_date, departure_time, "
        "travel_class, poll_interval_minutes, chart_prep_hours_before, active, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
        (data.get("pnr_number"), data.get("train_no"), data.get("train_name"),
         data.get("journey_date"), data.get("departure_time"), data.get("travel_class"),
         data.get("poll_interval_minutes", 60), data.get("chart_prep_hours_before", 4), now_iso()),
    )
    conn.commit()
    watch_id = cur.lastrowid
    conn.close()
    return watch_id


def list_pnr_watches(active_only=False):
    conn = get_conn()
    q = "SELECT * FROM pnr_watches"
    if active_only:
        q += " WHERE active=1"
    q += " ORDER BY id DESC"
    rows = conn.execute(q).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_pnr_watch(watch_id: int):
    conn = get_conn()
    row = conn.execute("SELECT * FROM pnr_watches WHERE id=?", (watch_id,)).fetchone()
    history = conn.execute(
        "SELECT * FROM pnr_history WHERE pnr_watch_id=? ORDER BY checked_at", (watch_id,)
    ).fetchall()
    conn.close()
    if not row:
        return None
    result = dict(row)
    result["history"] = [dict(h) for h in history]
    return result


def update_pnr_watch_status(watch_id: int, status_text: str, waitlist_number, recommendation=None):
    conn = get_conn()
    conn.execute(
        "UPDATE pnr_watches SET current_status=?, current_waitlist=?, last_checked_at=?, "
        "last_recommendation=COALESCE(?, last_recommendation) WHERE id=?",
        (status_text, waitlist_number, now_iso(), recommendation, watch_id),
    )
    conn.execute(
        "INSERT INTO pnr_history (pnr_watch_id, checked_at, status_text, waitlist_number) "
        "VALUES (?, ?, ?, ?)",
        (watch_id, now_iso(), status_text, waitlist_number),
    )
    conn.commit()
    conn.close()


def set_pnr_watch_active(watch_id: int, active: bool):
    conn = get_conn()
    conn.execute("UPDATE pnr_watches SET active=? WHERE id=?", (1 if active else 0, watch_id))
    conn.commit()
    conn.close()


def delete_pnr_watch(watch_id: int):
    conn = get_conn()
    conn.execute("DELETE FROM pnr_history WHERE pnr_watch_id=?", (watch_id,))
    conn.execute("DELETE FROM pnr_watches WHERE id=?", (watch_id,))
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- tatkal plans
def create_tatkal_plan(data: dict) -> int:
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO tatkal_plans (journey_date, travel_class, quota, from_station, to_station, "
        "primary_train_no, primary_train_name, boarding_point, fallback_trains_json, "
        "passenger_ids_json, payment_profile_id, alert_minutes_before, window_opens_at, "
        "alert_fired, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
        (data["journey_date"], data["travel_class"], data["quota"], data.get("from_station"),
         data.get("to_station"), data.get("primary_train_no"), data.get("primary_train_name"),
         data.get("boarding_point"), json.dumps(data.get("fallback_trains", [])),
         json.dumps(data.get("passenger_ids", [])), data.get("payment_profile_id"),
         data.get("alert_minutes_before", 10), data.get("window_opens_at"), now_iso()),
    )
    conn.commit()
    plan_id = cur.lastrowid
    conn.close()
    return plan_id


def list_tatkal_plans():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM tatkal_plans ORDER BY journey_date").fetchall()
    conn.close()
    plans = []
    for r in rows:
        d = dict(r)
        d["fallback_trains"] = json.loads(d.get("fallback_trains_json") or "[]")
        d["passenger_ids"] = json.loads(d.get("passenger_ids_json") or "[]")
        plans.append(d)
    return plans


def get_tatkal_plan(plan_id: int):
    conn = get_conn()
    row = conn.execute("SELECT * FROM tatkal_plans WHERE id=?", (plan_id,)).fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    d["fallback_trains"] = json.loads(d.get("fallback_trains_json") or "[]")
    d["passenger_ids"] = json.loads(d.get("passenger_ids_json") or "[]")
    return d


def set_tatkal_ranking(plan_id: int, text: str):
    conn = get_conn()
    conn.execute("UPDATE tatkal_plans SET llm_ranking=? WHERE id=?", (text, plan_id))
    conn.commit()
    conn.close()


def mark_tatkal_alert_fired(plan_id: int):
    conn = get_conn()
    conn.execute("UPDATE tatkal_plans SET alert_fired=1 WHERE id=?", (plan_id,))
    conn.commit()
    conn.close()


def delete_tatkal_plan(plan_id: int):
    conn = get_conn()
    conn.execute("DELETE FROM tatkal_plans WHERE id=?", (plan_id,))
    conn.commit()
    conn.close()


def recent_activity(limit=50):
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM activity_log ORDER BY id DESC LIMIT ?", (limit,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]
