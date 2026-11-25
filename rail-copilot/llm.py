"""OpenRouter integration.

Every model offered here is an open-weight model available on OpenRouter, so
the user is never locked into a closed-weight provider. The LLM is only ever
used to *reason over data the app already fetched or the user already typed
in* (rank options, weigh a hold-vs-switch-vs-Tatkal call, order a fallback
list). It never touches booking, payment, or IRCTC directly.
"""
import json
import requests

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

# Curated shortlist: five open-weight models on OpenRouter well suited to
# structured reasoning / ranking tasks. IDs occasionally change on OpenRouter's
# end -- if one 404s, check https://openrouter.ai/models and update in Settings.
TOP_MODELS = [
    {
        "id": "deepseek/deepseek-r1",
        "label": "DeepSeek R1 (best reasoning, recommended for hold/switch/Tatkal calls)",
    },
    {
        "id": "deepseek/deepseek-chat",
        "label": "DeepSeek V3 (fast, cheap, strong general reasoning)",
    },
    {
        "id": "qwen/qwen-2.5-72b-instruct",
        "label": "Qwen 2.5 72B Instruct (strong structured-output ranking)",
    },
    {
        "id": "meta-llama/llama-3.3-70b-instruct",
        "label": "Llama 3.3 70B Instruct (reliable general-purpose baseline)",
    },
    {
        "id": "mistralai/mixtral-8x22b-instruct",
        "label": "Mixtral 8x22B Instruct (open MoE, good value)",
    },
]

DEFAULT_MODEL = TOP_MODELS[0]["id"]


class LLMError(Exception):
    pass


def call_openrouter(api_key: str, model: str, system_prompt: str, user_prompt: str,
                     temperature: float = 0.2, timeout: int = 60) -> str:
    if not api_key:
        raise LLMError("No OpenRouter API key configured. Add one in Settings.")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost",
        "X-Title": "Rail Co-Pilot (local)",
    }
    payload = {
        "model": model or DEFAULT_MODEL,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
    }
    try:
        resp = requests.post(OPENROUTER_URL, headers=headers, json=payload, timeout=timeout)
    except requests.RequestException as e:
        raise LLMError(f"Could not reach OpenRouter: {e}")
    if resp.status_code != 200:
        raise LLMError(f"OpenRouter error {resp.status_code}: {resp.text[:500]}")
    data = resp.json()
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError):
        raise LLMError(f"Unexpected OpenRouter response: {json.dumps(data)[:500]}")


JOURNEY_SYSTEM_PROMPT = """You are a pragmatic Indian Railways journey-planning advisor.
You are given a list of candidate train/class/quota/boarding-point options for a single
journey, exactly as reported by the user or a data feed -- you must not invent train numbers,
statuses, or fares that are not present in the input. Your job:
1. Rank the given options by realistic likelihood of the traveller actually getting a
   comfortable, confirmed way to make this trip -- factoring in confirmed vs waitlisted vs RAC,
   alternate routes/boarding points, class/quota trade-offs, and split-PNR opportunities
   (booking two overlapping-route PNRs for the same trip that are individually more likely to
   confirm than one long WL ticket).
2. Call out any split-PNR or alternate-boarding-point combination visible in the given data
   that beats the straightforward Tatkal attempt.
3. Give a short, direct recommendation a busy traveller can act on in under 30 seconds, then
   1-3 sentences of reasoning per top option.
Output plain text, no markdown tables. Be concise. If the data given is too sparse to rank
confidently, say so plainly instead of guessing."""

PNR_SYSTEM_PROMPT = """You are an Indian Railways waitlisted-PNR advisor. You are given the
polling history of one PNR (timestamped status/waitlist-number readings), the train and class,
days remaining until departure, and the chart-preparation deadline. You must reason only from
the numbers given -- do not invent typical confirmation rates you are not shown.
Decide, and clearly label, one of exactly three calls: HOLD, SWITCH, or GO_TATKAL.
- HOLD: waitlist is trending down fast enough, relative to time left before chart preparation,
  that confirmation is plausible.
- SWITCH: trend is flat/worsening and there is enough time left to book a different train/class/
  quota instead.
- GO_TATKAL: chart preparation is close enough, or the trend is stalled, that the traveller
  should stop waiting and go make a fresh Tatkal attempt instead.
Give the call on the first line as "CALL: <HOLD|SWITCH|GO_TATKAL>", then 2-4 sentences of
reasoning that explicitly reference the trend and the time left to chart preparation."""

TATKAL_SYSTEM_PROMPT = """You are an Indian Railways Tatkal-strategy advisor. You are given a
primary train and a list of fallback trains/classes/quotas for the same rough journey, plus
whatever availability/history data is available for each. Rank the full list (primary +
fallbacks) by realistic confirmation odds during a Tatkal booking attempt, best first.
Do not invent data you were not given -- where you lack information for an option, say so and
rank it conservatively rather than guessing a number. Output a short ranked list (one line per
option: rank, train, class/quota, one-clause reason), then a 1-sentence overall strategy note."""


def build_journey_prompt(journey: dict) -> str:
    lines = [
        f"From: {journey.get('from_station')}",
        f"To: {journey.get('to_station')}",
        f"Date: {journey.get('journey_date')}",
        f"Preferred class: {journey.get('travel_class')}",
        f"Preferred quota: {journey.get('quota')}",
        f"Traveller preferences/notes: {journey.get('preferences') or 'none given'}",
        "",
        "Candidate options:",
    ]
    for i, opt in enumerate(journey.get("options", []), 1):
        lines.append(
            f"{i}. Train {opt.get('train_no')} {opt.get('train_name')} | "
            f"boarding: {opt.get('boarding_point') or journey.get('from_station')} | "
            f"class: {opt.get('travel_class')} | quota: {opt.get('quota')} | "
            f"status: {opt.get('status_text')} | fare: {opt.get('fare') or 'n/a'} | "
            f"source: {opt.get('source')}"
        )
    return "\n".join(lines)


def build_pnr_prompt(watch: dict) -> str:
    lines = [
        f"Train: {watch.get('train_no')} {watch.get('train_name')}",
        f"Class: {watch.get('travel_class')}",
        f"Journey date: {watch.get('journey_date')}",
        f"Chart preparation: {watch.get('chart_prep_hours_before')} hours before departure",
        "",
        "Status history (oldest first):",
    ]
    for h in watch.get("history", []):
        lines.append(f"- {h.get('checked_at')}: {h.get('status_text')} (WL {h.get('waitlist_number')})")
    if not watch.get("history"):
        lines.append("(no history yet -- this is the first check)")
    return "\n".join(lines)


def build_tatkal_prompt(plan: dict) -> str:
    lines = [
        f"Journey date: {plan.get('journey_date')}",
        f"From: {plan.get('from_station')} To: {plan.get('to_station')}",
        f"Primary train: {plan.get('primary_train_no')} {plan.get('primary_train_name')} "
        f"| class {plan.get('travel_class')} | quota {plan.get('quota')}",
        "Fallback options:",
    ]
    for fb in plan.get("fallback_trains", []):
        lines.append(
            f"- Train {fb.get('train_no')} {fb.get('train_name')} | class {fb.get('travel_class')} "
            f"| quota {fb.get('quota')} | notes: {fb.get('notes') or 'none'}"
        )
    if not plan.get("fallback_trains"):
        lines.append("(no fallback options given)")
    return "\n".join(lines)
