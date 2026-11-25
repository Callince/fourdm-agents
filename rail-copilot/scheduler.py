"""Background jobs, all local: poll configured PNR watches on their own
interval, and fire the pre-Tatkal-window reminder. Nothing here ever submits
a booking or touches irctc.co.in -- polling only calls whatever PNR-status
API the user configured (or does nothing, in manual mode), and the Tatkal
job only sends a notification and marks the plan's alert as fired.
"""
import logging
from apscheduler.schedulers.background import BackgroundScheduler

import db
import llm
import notify
import railtime
from providers import pnr_status

log = logging.getLogger("rail-copilot.scheduler")

scheduler = BackgroundScheduler(daemon=True)


def evaluate_pnr_watch(watch_id: int):
    watch = db.get_pnr_watch(watch_id)
    if not watch or not watch.get("active"):
        return
    settings = db.get_all_settings(decrypt_secrets=True)
    provider = settings.get("pnr_api_provider", "manual")

    if provider != "manual":
        try:
            status_text, waitlist_number = pnr_status.fetch_status(watch["pnr_number"], settings)
        except Exception as e:
            db.log_activity("pnr_poll_error", f"PNR {watch['pnr_number']} check failed", str(e))
            return
        prev_status = watch.get("current_status")
        db.update_pnr_watch_status(watch_id, status_text, waitlist_number)
        watch = db.get_pnr_watch(watch_id)
        if status_text != prev_status:
            notify.notify(
                f"PNR {watch['pnr_number']} status moved",
                f"{prev_status or 'unknown'} -> {status_text}",
            )
    # Whether polled automatically or updated manually via the UI, refresh
    # the LLM's hold/switch/Tatkal call whenever there is any history.
    if watch.get("history"):
        try:
            recommendation = get_pnr_recommendation(watch, settings)
            db.update_pnr_watch_status(
                watch_id, watch["current_status"], watch["current_waitlist"], recommendation
            )
        except Exception as e:
            db.log_activity("llm_error", f"PNR {watch['pnr_number']} recommendation failed", str(e))


def get_pnr_recommendation(watch: dict, settings: dict = None) -> str:
    settings = settings or db.get_all_settings(decrypt_secrets=True)
    prompt = llm.build_pnr_prompt(watch)
    deadline = railtime.chart_prep_deadline(
        watch["journey_date"], watch.get("departure_time"), watch.get("chart_prep_hours_before", 4)
    )
    hours_left = (deadline - railtime.now_ist()).total_seconds() / 3600.0
    prompt += f"\n\nHours remaining until chart preparation: {hours_left:.1f}"
    text = llm.call_openrouter(
        settings.get("openrouter_api_key"),
        settings.get("openrouter_model", llm.DEFAULT_MODEL),
        llm.PNR_SYSTEM_PROMPT,
        prompt,
    )
    if hours_left <= float(watch.get("chart_prep_hours_before", 4)) / 4 and hours_left >= 0:
        text = f"[Chart preparation is close -- only {hours_left:.1f}h left]\n" + text
    return text


def check_tatkal_alerts():
    settings = db.get_all_settings(decrypt_secrets=True)
    ac_open = settings.get("tatkal_ac_open_time", "10:00")
    nonac_open = settings.get("tatkal_nonac_open_time", "11:00")
    for plan in db.list_tatkal_plans():
        if plan.get("alert_fired"):
            continue
        opens_at = railtime.tatkal_window_opens_at(
            plan["journey_date"], plan["travel_class"], ac_open, nonac_open
        )
        minutes_left = (opens_at - railtime.now_ist()).total_seconds() / 60.0
        if minutes_left <= plan.get("alert_minutes_before", 10):
            notify.notify(
                f"Tatkal window opens in ~{max(0, round(minutes_left))} min",
                f"Train {plan.get('primary_train_no')} {plan.get('primary_train_name')} | "
                f"{plan['travel_class']}/{plan['quota']} | window opens {opens_at.strftime('%Y-%m-%d %H:%M IST')}. "
                f"Open the Tatkal Cheat Sheet in Rail Co-Pilot now.",
            )
            db.mark_tatkal_alert_fired(plan["id"])


def poll_all_active_pnrs():
    for watch in db.list_pnr_watches(active_only=True):
        evaluate_pnr_watch(watch["id"])


def start():
    # Tatkal alerts need a tight cadence since the countdown matters down to
    # the minute; PNR polling defaults to a much slower cadence set per-watch
    # (min interval enforced by the UI), so this outer tick just re-checks
    # which watches are due.
    scheduler.add_job(check_tatkal_alerts, "interval", minutes=1, id="tatkal_alerts", replace_existing=True)
    scheduler.add_job(_poll_due_watches, "interval", minutes=1, id="pnr_poll_tick", replace_existing=True)
    scheduler.start()
    log.info("Scheduler started")


_last_polled = {}


def _poll_due_watches():
    import time
    now = time.time()
    for watch in db.list_pnr_watches(active_only=True):
        interval_s = max(5, int(watch.get("poll_interval_minutes", 60))) * 60
        last = _last_polled.get(watch["id"], 0)
        if now - last >= interval_s:
            _last_polled[watch["id"]] = now
            evaluate_pnr_watch(watch["id"])
