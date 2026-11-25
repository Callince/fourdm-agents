"""Live train / seat-availability lookup.

Same philosophy as pnr_status.py:
  - "manual": no network call. The user pastes what they see on the IRCTC
    site (or any site they're allowed to use) straight into the comparison
    form. This is the default and needs no API key.
  - "rapidapi_generic": a generic REST GET against a rail-data API the user
    has legitimately subscribed to, configured entirely from Settings
    (base URL with {from}/{to}/{date} placeholders, headers, and a JSON path
    to the list of results plus per-field paths within each result item).

We do not scrape irctc.co.in and do not embed any specific vendor's API
contract -- the user points this at whatever legitimate data source they
have access to.
"""
from typing import List, Dict
from . import common


class RailDataProviderError(Exception):
    pass


def fetch_options_manual() -> List[Dict]:
    raise RailDataProviderError("Manual mode: add candidate options yourself in the form.")


def fetch_options_rapidapi_generic(from_station: str, to_station: str, journey_date: str,
                                    settings: dict) -> List[Dict]:
    base_url = settings.get("rail_api_base_url")
    api_key = settings.get("rail_api_key")
    api_host = settings.get("rail_api_host")
    list_path = settings.get("rail_api_list_path") or "data"
    field_paths = {
        "train_no": settings.get("rail_api_field_train_no") or "trainNumber",
        "train_name": settings.get("rail_api_field_train_name") or "trainName",
        "travel_class": settings.get("rail_api_field_class") or "class",
        "quota": settings.get("rail_api_field_quota") or "quota",
        "status_text": settings.get("rail_api_field_status") or "availability",
        "fare": settings.get("rail_api_field_fare") or "fare",
    }

    if not base_url or not api_key:
        raise RailDataProviderError(
            "Rail data API mode is selected but base URL / API key are missing in Settings."
        )

    url = (
        base_url.replace("{from}", from_station or "")
        .replace("{to}", to_station or "")
        .replace("{date}", journey_date or "")
    )
    headers = {"X-RapidAPI-Key": api_key}
    if api_host:
        headers["X-RapidAPI-Host"] = api_host

    try:
        data = common.generic_get(url, headers=headers)
    except Exception as e:
        raise RailDataProviderError(f"Rail data API call failed: {e}")

    items = common.dig(data, list_path)
    if not isinstance(items, list):
        raise RailDataProviderError(
            f"Expected a list at JSON path '{list_path}' but got {type(items).__name__}. "
            "Check the path in Settings against the API's actual response shape."
        )

    options = []
    for item in items:
        opt = {key: common.dig(item, path) for key, path in field_paths.items()}
        opt["source"] = "api"
        options.append(opt)
    return options


def fetch_options(from_station: str, to_station: str, journey_date: str, settings: dict) -> List[Dict]:
    provider = settings.get("rail_api_provider", "manual")
    if provider == "rapidapi_generic":
        return fetch_options_rapidapi_generic(from_station, to_station, journey_date, settings)
    raise RailDataProviderError("manual")
