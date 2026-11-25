# Rail Co-Pilot

A local, single-user Flask app for planning Indian Railways journeys, monitoring a waitlisted
PNR, and staging a Tatkal attempt — all reasoning done by an open-weight LLM of your choice via
OpenRouter.

## What this does NOT do (by design)

- It never automates a booking on irctc.co.in, never fills or submits IRCTC's own forms, and
  never bypasses a CAPTCHA. Section 143 of the Railways Act criminalises unauthorized booking
  software, and IRCTC's bot-detection exists specifically to stop this — so the final click on
  IRCTC, and solving its CAPTCHA, is always yours.
- It never stores card numbers, CVVs, or UPI PINs — "payment profiles" are just a text label/
  reminder ("HDFC UPI — have GPay open"), not a saved payment method.
- It never scrapes irctc.co.in. Live availability and PNR status come either from data you paste
  in yourself, or from a third-party rail-data/PNR-status API you've independently subscribed to
  and configured in Settings.

What it does do: compares journey options (including split-PNR / alternate-boarding-point ideas)
with LLM reasoning, polls a PNR on a schedule and gives a hold/switch/go-Tatkal call, and preps a
"cheat sheet" (passenger list, ranked fallback trains, payment reminder, countdown) so you can
move fast once you're on IRCTC yourself.

## Setup

```bash
cd ~/AIAgents/rail-copilot
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python app.py
```

Then open http://127.0.0.1:4930 in your browser.

## First-run configuration (Settings page)

1. **OpenRouter API key** — get one at https://openrouter.ai/keys. Pick one of the five curated
   open-weight models (DeepSeek R1/V3, Qwen 2.5 72B, Llama 3.3 70B, Mixtral 8x22B). Model IDs on
   OpenRouter occasionally change — if a call 404s, check https://openrouter.ai/models and update
   the dropdown's underlying value (edit `llm.py: TOP_MODELS` or type a custom ID).
2. **Live availability / PNR status data source** — defaults to "manual entry" (you type or paste
   what you see; no key needed, zero risk). If you have a subscription to a legitimate rail-data
   or PNR-status API (several exist on RapidAPI), switch the provider to "Generic REST API" and
   describe its URL pattern and response shape (JSON field paths) in Settings — the app is
   deliberately vendor-agnostic here so it isn't tied to (or silently trusting) one specific
   third party's contract.
3. **Timings** — Tatkal opening times default to 10:00 IST (AC classes) and 11:00 IST (non-AC),
   and the chart-preparation buffer defaults to 4 hours before departure; adjust if your train's
   zone differs.
4. **Notifications** — desktop notifications always fire; email is optional and uses your own
   SMTP account (e.g. a Gmail app password), never a third-party notification service.

## Data storage

Everything lives in `data/railcopilot.db` (SQLite) on this machine. API keys and SMTP passwords
are encrypted at rest with a key in `data/secret.key` — back both up together if you migrate
machines, and don't commit either to source control (see `.gitignore`).

## Layout

- `app.py` — routes / forms
- `db.py` — SQLite schema + queries
- `llm.py` — OpenRouter client + prompts for journey ranking, PNR hold/switch/Tatkal calls, and
  Tatkal fallback ranking
- `providers/rail_data.py`, `providers/pnr_status.py` — pluggable read-only data sources
- `scheduler.py` — background PNR polling + Tatkal countdown alerts (APScheduler)
- `railtime.py` — IST-aware Tatkal-window / chart-deadline math
- `notify.py` — desktop + user's-own-SMTP email alerts
- `crypto_util.py` — local-only secret encryption
