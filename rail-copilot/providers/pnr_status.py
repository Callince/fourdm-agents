"""PNR status lookup.

Two modes, chosen in Settings:
  - "manual": the app does no network call at all; the user (or a browser
    extension/other tool they trust) types the latest status into the app by
    hand. Zero automation, zero risk, always available.
  - "rapidapi_generic": a generic REST GET against ANY PNR-status API the
    user has legitimately subscribed to (e.g. one of the several such APIs
    listed on RapidAPI). The user supplies the base URL, required headers,
    and the JSON field paths for status/waitlist -- we never hardcode a
    specific vendor's contract because those change and we don't want to
    silently misreport a PNR based on a stale assumption.

This module never talks to irctc.co.in directly and never automates a
booking action -- it only reads a status a third-party API is contracted to
provide.
"""
from typing import Optional, Tuple
from . import common


class PNRProviderError(Exception):
    pass


def fetch_status_manual() -> Tuple[Optional[str], Optional[int]]:
    """Manual mode has nothing to fetch -- the caller should not invoke this;
    the UI collects status directly from the user instead."""
    raise PNRProviderError("Manual mode: enter the PNR status yourself in the form.")


def fetch_status_rapidapi_generic(pnr_number: str, settings: dict) -> Tuple[str, Optional[int]]:
    base_url = settings.get("pnr_api_base_url")
    api_key = settings.get("pnr_api_key")
    api_host = settings.get("pnr_api_host")  # e.g. some-pnr-api.p.rapidapi.com
    status_path = settings.get("pnr_api_status_path") or "data.currentStatus"
    waitlist_path = settings.get("pnr_api_waitlist_path") or ""

    if not base_url or not api_key:
        raise PNRProviderError(
            "PNR API mode is selected but base URL / API key are missing in Settings."
        )

    url = base_url.replace("{pnr}", pnr_number)
    headers = {"X-RapidAPI-Key": api_key}
    if api_host:
        headers["X-RapidAPI-Host"] = api_host

    try:
        data = common.generic_get(url, headers=headers)
    except Exception as e:
        raise PNRProviderError(f"PNR API call failed: {e}")

    status_text = common.dig(data, status_path)
    if status_text is None:
        raise PNRProviderError(
            f"Could not find status at JSON path '{status_path}' in the API response. "
            "Check the path in Settings against the API's actual response shape."
        )
    waitlist_number = None
    if waitlist_path:
        raw = common.dig(data, waitlist_path)
        try:
            waitlist_number = int(raw)
        except (TypeError, ValueError):
            waitlist_number = None
    return str(status_text), waitlist_number


def fetch_status(pnr_number: str, settings: dict) -> Tuple[str, Optional[int]]:
    provider = settings.get("pnr_api_provider", "manual")
    if provider == "rapidapi_generic":
        return fetch_status_rapidapi_generic(pnr_number, settings)
    raise PNRProviderError("manual")
