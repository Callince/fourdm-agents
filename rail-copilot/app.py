import logging
from flask import Flask, render_template, request, redirect, url_for, flash, jsonify

import db
import llm
import railtime
import scheduler as sched
from providers import rail_data, pnr_status

logging.basicConfig(level=logging.INFO)

app = Flask(__name__)
app.secret_key = "rail-copilot-local-secret"  # local single-user app; not exposed beyond localhost


@app.context_processor
def inject_globals():
    return {"now_ist": railtime.now_ist()}


# ------------------------------------------------------------------ dashboard
@app.route("/")
def dashboard():
    settings = db.get_all_settings()
    watches = db.list_pnr_watches(active_only=True)
    plans = db.list_tatkal_plans()
    ac_open = settings.get("tatkal_ac_open_time", "10:00")
    nonac_open = settings.get("tatkal_nonac_open_time", "11:00")
    for p in plans:
        p["opens_at"] = railtime.tatkal_window_opens_at(
            p["journey_date"], p["travel_class"], ac_open, nonac_open
        )
    plans.sort(key=lambda p: p["opens_at"])
    activity = db.recent_activity(15)
    configured = bool(settings.get("openrouter_api_key"))
    return render_template(
        "dashboard.html", watches=watches, plans=plans, activity=activity,
        configured=configured, journeys=db.list_journeys()[:5],
    )


# ------------------------------------------------------------------ settings
@app.route("/settings", methods=["GET", "POST"])
def settings_page():
    if request.method == "POST":
        values = {
            "openrouter_api_key": request.form.get("openrouter_api_key", "").strip(),
            "openrouter_model": request.form.get("openrouter_model", llm.DEFAULT_MODEL),
            "rail_api_provider": request.form.get("rail_api_provider", "manual"),
            "rail_api_base_url": request.form.get("rail_api_base_url", "").strip(),
            "rail_api_key": request.form.get("rail_api_key", "").strip(),
            "rail_api_host": request.form.get("rail_api_host", "").strip(),
            "rail_api_list_path": request.form.get("rail_api_list_path", "").strip(),
            "rail_api_field_train_no": request.form.get("rail_api_field_train_no", "").strip(),
            "rail_api_field_train_name": request.form.get("rail_api_field_train_name", "").strip(),
            "rail_api_field_class": request.form.get("rail_api_field_class", "").strip(),
            "rail_api_field_quota": request.form.get("rail_api_field_quota", "").strip(),
            "rail_api_field_status": request.form.get("rail_api_field_status", "").strip(),
            "rail_api_field_fare": request.form.get("rail_api_field_fare", "").strip(),
            "pnr_api_provider": request.form.get("pnr_api_provider", "manual"),
            "pnr_api_base_url": request.form.get("pnr_api_base_url", "").strip(),
            "pnr_api_key": request.form.get("pnr_api_key", "").strip(),
            "pnr_api_host": request.form.get("pnr_api_host", "").strip(),
            "pnr_api_status_path": request.form.get("pnr_api_status_path", "").strip(),
            "pnr_api_waitlist_path": request.form.get("pnr_api_waitlist_path", "").strip(),
            "chart_prep_default_hours": request.form.get("chart_prep_default_hours", "4").strip(),
            "tatkal_ac_open_time": request.form.get("tatkal_ac_open_time", "10:00").strip(),
            "tatkal_nonac_open_time": request.form.get("tatkal_nonac_open_time", "11:00").strip(),
            "smtp_host": request.form.get("smtp_host", "").strip(),
            "smtp_port": request.form.get("smtp_port", "").strip(),
            "smtp_user": request.form.get("smtp_user", "").strip(),
            "smtp_pass": request.form.get("smtp_pass", "").strip(),
            "notify_email_to": request.form.get("notify_email_to", "").strip(),
        }
        # Preserve secrets already stored if the field was left blank on this save
        existing = db.get_all_settings(decrypt_secrets=True)
        for secret_key in db.SECRET_KEYS:
            if not values.get(secret_key) and existing.get(secret_key):
                values[secret_key] = existing[secret_key]
        db.set_settings(values)
        db.log_activity("settings", "Settings updated")
        flash("Settings saved.", "success")
        return redirect(url_for("settings_page"))

    settings = db.get_all_settings(decrypt_secrets=True)
    # Never echo secrets back into the form value attribute in plaintext
    masked = dict(settings)
    for k in db.SECRET_KEYS:
        if masked.get(k):
            masked[k] = ""  # blank = "leave unchanged"
    return render_template("settings.html", s=masked, has_secret=settings, models=llm.TOP_MODELS)


# ------------------------------------------------------------------ passengers
@app.route("/passengers", methods=["GET", "POST"])
def passengers_page():
    if request.method == "POST":
        db.add_passenger({
            "name": request.form.get("name", "").strip(),
            "age": request.form.get("age") or None,
            "gender": request.form.get("gender", ""),
            "berth_pref": request.form.get("berth_pref", ""),
            "id_type": request.form.get("id_type", ""),
            "id_number": request.form.get("id_number", "").strip(),
        })
        flash("Passenger saved.", "success")
        return redirect(url_for("passengers_page"))
    return render_template("passengers.html", passengers=db.list_passengers())


@app.route("/passengers/<int:passenger_id>/delete", methods=["POST"])
def delete_passenger(passenger_id):
    db.delete_passenger(passenger_id)
    flash("Passenger removed.", "success")
    return redirect(url_for("passengers_page"))


# ------------------------------------------------------------------ payment profiles
@app.route("/payment-profiles", methods=["GET", "POST"])
def payment_profiles_page():
    if request.method == "POST":
        db.add_payment_profile({
            "label": request.form.get("label", "").strip(),
            "method_type": request.form.get("method_type", ""),
            "note": request.form.get("note", "").strip(),
        })
        flash("Payment profile saved.", "success")
        return redirect(url_for("payment_profiles_page"))
    return render_template("payment_profiles.html", profiles=db.list_payment_profiles())


@app.route("/payment-profiles/<int:profile_id>/delete", methods=["POST"])
def delete_payment_profile(profile_id):
    db.delete_payment_profile(profile_id)
    flash("Payment profile removed.", "success")
    return redirect(url_for("payment_profiles_page"))


# ------------------------------------------------------------------ journey planner
@app.route("/journey/plan", methods=["GET", "POST"])
def journey_plan():
    settings = db.get_all_settings(decrypt_secrets=True)
    if request.method == "POST":
        journey_id = db.create_journey({
            "from_station": request.form.get("from_station", "").strip(),
            "to_station": request.form.get("to_station", "").strip(),
            "journey_date": request.form.get("journey_date", "").strip(),
            "travel_class": request.form.get("travel_class", "").strip(),
            "quota": request.form.get("quota", "").strip(),
            "preferences": request.form.get("preferences", "").strip(),
        })

        train_nos = request.form.getlist("opt_train_no")
        for i in range(len(train_nos)):
            if not train_nos[i]:
                continue
            db.add_journey_option(journey_id, {
                "train_no": train_nos[i],
                "train_name": request.form.getlist("opt_train_name")[i],
                "boarding_point": request.form.getlist("opt_boarding")[i],
                "travel_class": request.form.getlist("opt_class")[i],
                "quota": request.form.getlist("opt_quota")[i],
                "status_text": request.form.getlist("opt_status")[i],
                "fare": request.form.getlist("opt_fare")[i],
                "source": "manual",
            })

        if request.form.get("use_api") == "1":
            try:
                api_options = rail_data.fetch_options(
                    request.form.get("from_station"), request.form.get("to_station"),
                    request.form.get("journey_date"), settings,
                )
                for opt in api_options:
                    db.add_journey_option(journey_id, opt)
            except Exception as e:
                flash(f"Rail data API call failed: {e}", "error")

        journey = db.get_journey(journey_id)
        if journey["options"]:
            try:
                prompt = llm.build_journey_prompt(journey)
                text = llm.call_openrouter(
                    settings.get("openrouter_api_key"),
                    settings.get("openrouter_model", llm.DEFAULT_MODEL),
                    llm.JOURNEY_SYSTEM_PROMPT, prompt,
                )
                db.set_journey_recommendation(journey_id, text)
                db.log_activity("journey_ranked", f"Ranked {len(journey['options'])} options for journey #{journey_id}")
            except llm.LLMError as e:
                flash(str(e), "error")
        else:
            flash("No candidate options given -- add at least one before ranking.", "error")

        return redirect(url_for("journey_view", journey_id=journey_id))

    return render_template("journey_plan.html", rail_api_mode=settings.get("rail_api_provider", "manual"))


@app.route("/journey/<int:journey_id>")
def journey_view(journey_id):
    journey = db.get_journey(journey_id)
    if not journey:
        flash("Journey not found.", "error")
        return redirect(url_for("journey_plan"))
    return render_template("journey_view.html", j=journey)


# ------------------------------------------------------------------ PNR watch
@app.route("/pnr")
def pnr_list():
    return render_template("pnr_list.html", watches=db.list_pnr_watches())


@app.route("/pnr/new", methods=["GET", "POST"])
def pnr_new():
    settings = db.get_all_settings()
    if request.method == "POST":
        watch_id = db.create_pnr_watch({
            "pnr_number": request.form.get("pnr_number", "").strip(),
            "train_no": request.form.get("train_no", "").strip(),
            "train_name": request.form.get("train_name", "").strip(),
            "journey_date": request.form.get("journey_date", "").strip(),
            "departure_time": request.form.get("departure_time", "").strip(),
            "travel_class": request.form.get("travel_class", "").strip(),
            "poll_interval_minutes": int(request.form.get("poll_interval_minutes") or 60),
            "chart_prep_hours_before": float(request.form.get("chart_prep_hours_before") or 4),
        })
        initial_status = request.form.get("initial_status", "").strip()
        initial_wl = request.form.get("initial_waitlist") or None
        if initial_status:
            db.update_pnr_watch_status(watch_id, initial_status, initial_wl)
        db.log_activity("pnr_watch_created", f"Watching PNR {request.form.get('pnr_number')}")
        flash("PNR is now being monitored.", "success")
        return redirect(url_for("pnr_view", watch_id=watch_id))
    return render_template("pnr_new.html", pnr_api_mode=settings.get("pnr_api_provider", "manual"))


@app.route("/pnr/<int:watch_id>")
def pnr_view(watch_id):
    watch = db.get_pnr_watch(watch_id)
    if not watch:
        flash("PNR watch not found.", "error")
        return redirect(url_for("pnr_list"))
    deadline = railtime.chart_prep_deadline(
        watch["journey_date"], watch.get("departure_time"), watch.get("chart_prep_hours_before", 4)
    )
    return render_template("pnr_view.html", w=watch, deadline=deadline)


@app.route("/pnr/<int:watch_id>/update-status", methods=["POST"])
def pnr_update_status(watch_id):
    status_text = request.form.get("status_text", "").strip()
    waitlist_number = request.form.get("waitlist_number") or None
    if status_text:
        db.update_pnr_watch_status(watch_id, status_text, waitlist_number)
        flash("Status recorded.", "success")
    return redirect(url_for("pnr_view", watch_id=watch_id))


@app.route("/pnr/<int:watch_id>/refresh", methods=["POST"])
def pnr_refresh(watch_id):
    sched.evaluate_pnr_watch(watch_id)
    return redirect(url_for("pnr_view", watch_id=watch_id))


@app.route("/pnr/<int:watch_id>/recommend", methods=["POST"])
def pnr_recommend(watch_id):
    watch = db.get_pnr_watch(watch_id)
    try:
        text = sched.get_pnr_recommendation(watch)
        db.update_pnr_watch_status(watch_id, watch["current_status"], watch["current_waitlist"], text)
    except llm.LLMError as e:
        flash(str(e), "error")
    return redirect(url_for("pnr_view", watch_id=watch_id))


@app.route("/pnr/<int:watch_id>/toggle", methods=["POST"])
def pnr_toggle(watch_id):
    watch = db.get_pnr_watch(watch_id)
    db.set_pnr_watch_active(watch_id, not watch["active"])
    return redirect(url_for("pnr_view", watch_id=watch_id))


@app.route("/pnr/<int:watch_id>/delete", methods=["POST"])
def pnr_delete(watch_id):
    db.delete_pnr_watch(watch_id)
    flash("PNR watch deleted.", "success")
    return redirect(url_for("pnr_list"))


# ------------------------------------------------------------------ Tatkal drill
@app.route("/tatkal")
def tatkal_list():
    settings = db.get_all_settings()
    plans = db.list_tatkal_plans()
    ac_open = settings.get("tatkal_ac_open_time", "10:00")
    nonac_open = settings.get("tatkal_nonac_open_time", "11:00")
    for p in plans:
        p["opens_at"] = railtime.tatkal_window_opens_at(p["journey_date"], p["travel_class"], ac_open, nonac_open)
    return render_template("tatkal_list.html", plans=plans)


@app.route("/tatkal/new", methods=["GET", "POST"])
def tatkal_new():
    if request.method == "POST":
        fallback_trains = []
        nos = request.form.getlist("fb_train_no")
        for i in range(len(nos)):
            if not nos[i]:
                continue
            fallback_trains.append({
                "train_no": nos[i],
                "train_name": request.form.getlist("fb_train_name")[i],
                "travel_class": request.form.getlist("fb_class")[i],
                "quota": request.form.getlist("fb_quota")[i],
                "notes": request.form.getlist("fb_notes")[i],
            })
        passenger_ids = [int(x) for x in request.form.getlist("passenger_ids")]
        settings = db.get_all_settings()
        opens_at = railtime.tatkal_window_opens_at(
            request.form.get("journey_date"), request.form.get("travel_class"),
            settings.get("tatkal_ac_open_time", "10:00"), settings.get("tatkal_nonac_open_time", "11:00"),
        )
        plan_id = db.create_tatkal_plan({
            "journey_date": request.form.get("journey_date", "").strip(),
            "travel_class": request.form.get("travel_class", "").strip(),
            "quota": request.form.get("quota", "TATKAL").strip(),
            "from_station": request.form.get("from_station", "").strip(),
            "to_station": request.form.get("to_station", "").strip(),
            "primary_train_no": request.form.get("primary_train_no", "").strip(),
            "primary_train_name": request.form.get("primary_train_name", "").strip(),
            "boarding_point": request.form.get("boarding_point", "").strip(),
            "fallback_trains": fallback_trains,
            "passenger_ids": passenger_ids,
            "payment_profile_id": request.form.get("payment_profile_id") or None,
            "alert_minutes_before": int(request.form.get("alert_minutes_before") or 10),
            "window_opens_at": opens_at.isoformat(),
        })
        db.log_activity("tatkal_plan_created", f"Tatkal plan #{plan_id} for {request.form.get('journey_date')}")
        flash("Tatkal plan created. Ranking fallback options...", "success")
        plan = db.get_tatkal_plan(plan_id)
        try:
            settings_full = db.get_all_settings(decrypt_secrets=True)
            prompt = llm.build_tatkal_prompt(plan)
            text = llm.call_openrouter(
                settings_full.get("openrouter_api_key"),
                settings_full.get("openrouter_model", llm.DEFAULT_MODEL),
                llm.TATKAL_SYSTEM_PROMPT, prompt,
            )
            db.set_tatkal_ranking(plan_id, text)
        except llm.LLMError as e:
            flash(str(e), "error")
        return redirect(url_for("tatkal_view", plan_id=plan_id))

    return render_template(
        "tatkal_new.html", passengers=db.list_passengers(), profiles=db.list_payment_profiles(),
    )


@app.route("/tatkal/<int:plan_id>")
def tatkal_view(plan_id):
    settings = db.get_all_settings()
    plan = db.get_tatkal_plan(plan_id)
    if not plan:
        flash("Tatkal plan not found.", "error")
        return redirect(url_for("tatkal_list"))
    plan["opens_at"] = railtime.tatkal_window_opens_at(
        plan["journey_date"], plan["travel_class"],
        settings.get("tatkal_ac_open_time", "10:00"), settings.get("tatkal_nonac_open_time", "11:00"),
    )
    all_passengers = {p["id"]: p for p in db.list_passengers()}
    plan["passengers"] = [all_passengers[pid] for pid in plan["passenger_ids"] if pid in all_passengers]
    return render_template("tatkal_view.html", p=plan)


@app.route("/tatkal/<int:plan_id>/rank", methods=["POST"])
def tatkal_rank(plan_id):
    plan = db.get_tatkal_plan(plan_id)
    settings = db.get_all_settings(decrypt_secrets=True)
    try:
        prompt = llm.build_tatkal_prompt(plan)
        text = llm.call_openrouter(
            settings.get("openrouter_api_key"), settings.get("openrouter_model", llm.DEFAULT_MODEL),
            llm.TATKAL_SYSTEM_PROMPT, prompt,
        )
        db.set_tatkal_ranking(plan_id, text)
    except llm.LLMError as e:
        flash(str(e), "error")
    return redirect(url_for("tatkal_view", plan_id=plan_id))


@app.route("/tatkal/<int:plan_id>/sheet")
def tatkal_sheet(plan_id):
    settings = db.get_all_settings()
    plan = db.get_tatkal_plan(plan_id)
    if not plan:
        flash("Tatkal plan not found.", "error")
        return redirect(url_for("tatkal_list"))
    plan["opens_at"] = railtime.tatkal_window_opens_at(
        plan["journey_date"], plan["travel_class"],
        settings.get("tatkal_ac_open_time", "10:00"), settings.get("tatkal_nonac_open_time", "11:00"),
    )
    all_passengers = {p["id"]: p for p in db.list_passengers()}
    plan["passengers"] = [all_passengers[pid] for pid in plan["passenger_ids"] if pid in all_passengers]
    profile = None
    if plan.get("payment_profile_id"):
        profile = next((p for p in db.list_payment_profiles() if p["id"] == int(plan["payment_profile_id"])), None)
    return render_template("tatkal_sheet.html", p=plan, profile=profile)


@app.route("/tatkal/<int:plan_id>/delete", methods=["POST"])
def tatkal_delete(plan_id):
    db.delete_tatkal_plan(plan_id)
    flash("Tatkal plan deleted.", "success")
    return redirect(url_for("tatkal_list"))


# ------------------------------------------------------------------ misc
@app.route("/logs")
def logs_page():
    return render_template("logs.html", activity=db.recent_activity(200))


@app.route("/api/countdown/<int:plan_id>")
def api_countdown(plan_id):
    settings = db.get_all_settings()
    plan = db.get_tatkal_plan(plan_id)
    if not plan:
        return jsonify({"error": "not found"}), 404
    opens_at = railtime.tatkal_window_opens_at(
        plan["journey_date"], plan["travel_class"],
        settings.get("tatkal_ac_open_time", "10:00"), settings.get("tatkal_nonac_open_time", "11:00"),
    )
    seconds_left = (opens_at - railtime.now_ist()).total_seconds()
    return jsonify({"opens_at": opens_at.isoformat(), "seconds_left": seconds_left})


if __name__ == "__main__":
    db.init_db()
    sched.start()
    app.run(host="127.0.0.1", port=4930, debug=False)
