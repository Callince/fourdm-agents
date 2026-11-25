"""Date/time helpers: Tatkal window opening time and chart-preparation
deadline, both in IST since that's what every Indian Railways deadline runs
on regardless of where this app happens to be hosted."""
from datetime import datetime, timedelta, date, time as dtime
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")

AC_CLASSES = {"1A", "2A", "3A", "3E", "CC", "EC", "EA"}
NON_AC_CLASSES = {"SL", "2S"}


def parse_date(s: str) -> date:
    return datetime.strptime(s, "%Y-%m-%d").date()


def parse_time(s: str, fallback: dtime) -> dtime:
    if not s:
        return fallback
    try:
        return datetime.strptime(s, "%H:%M").time()
    except ValueError:
        return fallback


def tatkal_window_opens_at(journey_date: str, travel_class: str,
                            ac_open_time: str = "10:00", nonac_open_time: str = "11:00") -> datetime:
    """Tatkal opens at the configured time, exactly one calendar day before
    the journey date, at the originating station's zone (approximated as IST)."""
    jdate = parse_date(journey_date)
    open_time = parse_time(
        ac_open_time if travel_class in AC_CLASSES else nonac_open_time,
        dtime(10, 0) if travel_class in AC_CLASSES else dtime(11, 0),
    )
    open_date = jdate - timedelta(days=1)
    return datetime.combine(open_date, open_time, tzinfo=IST)


def chart_prep_deadline(journey_date: str, departure_time: str, hours_before: float) -> datetime:
    """Best-effort chart-preparation deadline: departure time minus the
    configured hours-before buffer. If no departure time is known, assumes a
    conservative default of 12:00 on the journey date so the app never
    over-promises how much time is left."""
    jdate = parse_date(journey_date)
    dtm = parse_time(departure_time, dtime(12, 0))
    departure_dt = datetime.combine(jdate, dtm, tzinfo=IST)
    return departure_dt - timedelta(hours=float(hours_before or 4))


def now_ist() -> datetime:
    return datetime.now(IST)
