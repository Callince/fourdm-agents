"""Shared helpers for the pluggable data providers."""
import requests


def dig(obj, path: str):
    """Fetch a value from nested dict/list JSON using a simple dot path,
    e.g. 'data.status' or 'items.0.currentStatus'."""
    if not path:
        return None
    cur = obj
    for part in path.split("."):
        if cur is None:
            return None
        if isinstance(cur, list):
            try:
                cur = cur[int(part)]
            except (ValueError, IndexError):
                return None
        elif isinstance(cur, dict):
            cur = cur.get(part)
        else:
            return None
    return cur


def generic_get(url: str, headers: dict, params: dict = None, timeout: int = 20) -> dict:
    resp = requests.get(url, headers=headers, params=params or {}, timeout=timeout)
    resp.raise_for_status()
    return resp.json()
