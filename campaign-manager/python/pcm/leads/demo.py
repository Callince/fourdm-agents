"""leads_demo — a synthetic lead register for the demo brand (an electric two-wheeler maker).

It is built the way real lead data behaves: the outcome depends on observable fields (source, timeline, response
time, calls connected…) AND on things nobody recorded (a noise term), and a few percent of outcomes are simply
mis-recorded. So no model can score it perfectly — the accuracy the dashboard shows is whatever the pipeline
honestly achieves; nothing here is tuned towards a target. The intercept is only set so that roughly a third of
closed leads are positive.

The workbook also carries the usual CRM-export traps (ids, closed date, deal value, disqualification reason, sales
notes) so the leakage guard has something real to catch.
"""
import os

from pcm.util import log

SOURCES = [  # name, share, effect
    ("Meta Lead Form", 0.29, -0.55), ("Google Search", 0.22, 0.50), ("Instagram", 0.12, -0.60), ("Website Organic", 0.10, 0.40),
    ("Affiliate", 0.07, -1.00), ("Dealer Walk-in", 0.07, 1.30), ("YouTube", 0.07, -0.40), ("Referral", 0.06, 1.00),
]
CAMPAIGNS = {
    "Meta Lead Form": ["Festive Exchange Offer", "Volt S Launch — Lead Gen", "EMI ₹1,999 Lookalike", "Test Ride Week"],
    "Google Search": ["Brand — Voltra", "Generic — Electric Scooter", "Competitor Conquest", "Volt X — Range 150km"],
    "Instagram": ["Reels — Range Challenge", "Creator Collab — City Rides", "Story — Festive Offer"],
    "Website Organic": ["(organic)"], "Affiliate": ["BikeCompare Listing", "CashbackHub", "AutoPortal CPL"],
    "Dealer Walk-in": ["(walk-in)"], "YouTube": ["Volt X Film — In-stream", "Shorts — Charging Myth"], "Referral": ["Owner Referral Programme"],
}
CITIES = [("Bengaluru", 0.14, 0.25), ("Pune", 0.11, 0.20), ("Hyderabad", 0.10, 0.15), ("Chennai", 0.09, 0.10), ("Delhi NCR", 0.11, 0.0),
          ("Mumbai", 0.09, 0.0), ("Ahmedabad", 0.06, 0.05), ("Jaipur", 0.05, -0.10), ("Kochi", 0.04, 0.15), ("Coimbatore", 0.04, 0.10),
          ("Lucknow", 0.04, -0.20), ("Indore", 0.03, -0.10), ("Nagpur", 0.03, -0.15), ("Surat", 0.03, -0.05), ("Bhubaneswar", 0.02, -0.20), ("Patna", 0.02, -0.35)]
PRODUCTS = [("Volt S", 0.36, 0.15), ("Volt X", 0.30, 0.25), ("Volt Cargo", 0.12, 0.10), ("Not sure", 0.22, -0.55)]
BUDGETS = [("Under ₹80k", 0.22, -0.35), ("₹80k–1L", 0.30, 0.20), ("₹1L–1.5L", 0.26, 0.40), ("Above ₹1.5L", 0.10, 0.10), (None, 0.12, -0.30)]
TIMELINES = [("Immediately", 0.16, 1.10), ("Within 1 month", 0.27, 0.70), ("1–3 months", 0.30, 0.0), ("Just exploring", 0.27, -1.20)]
VEHICLES = [("Petrol scooter", 0.38, 0.20), ("Motorcycle", 0.30, 0.0), ("No vehicle", 0.20, -0.20), ("Electric two-wheeler", 0.07, 0.10), (None, 0.05, -0.10)]
FIRST = ["Aarav", "Vivaan", "Aditya", "Ananya", "Diya", "Ishaan", "Kavya", "Rohan", "Sneha", "Arjun", "Meera", "Karthik", "Priya", "Rahul", "Neha", "Suresh", "Lakshmi", "Imran", "Fatima", "Joseph", "Harpreet", "Nisha", "Manoj", "Divya", "Sanjay", "Pooja"]
LAST = ["Sharma", "Reddy", "Iyer", "Patel", "Nair", "Khan", "Singh", "Gupta", "Menon", "Das", "Joshi", "Kulkarni", "Fernandes", "Rao", "Verma", "Pillai", "Chopra", "Mishra", "Shetty", "Bose"]
FREE = ["gmail.com", "yahoo.com", "outlook.com", "rediffmail.com", "hotmail.com"]
CORP = ["tcs.example", "infosys.example", "wipro.example", "hcl.example", "larsen.example", "zoho.example", "flipkart.example", "bosch.example"]
REASONS = ["Budget mismatch", "Bought a competitor", "Not reachable after 5 attempts", "No purchase intent", "Outside service area", "Wrong number", "Duplicate enquiry"]
NOTES_POS = ["Took test ride, liked pickup. Token paid.", "Visited showroom with family, finance approved.", "Confirmed colour and variant, booking done.", "Exchange valuation accepted; delivery date shared.", "Asked for on-road quote and proceeded with booking."]
NOTES_NEG = ["Not interested, asked not to call again.", "Just browsing, no plan to buy this year.", "Number switched off across attempts.", "Says budget is far lower than on-road price.", "Already bought another brand last week.", "Form filled by mistake."]


def _pick(rng, table, n):
    import numpy as np
    p = np.array([t[1] for t in table], dtype=float)
    idx = rng.choice(len(table), size=n, p=p / p.sum())
    return idx


def generate(n, seed, start, end, with_outcome=True, id_start=100001):
    """→ DataFrame of leads created between start and end (pd.Timestamp)."""
    import numpy as np
    import pandas as pd
    rng = np.random.default_rng(seed)

    si = _pick(rng, SOURCES, n)
    ci = _pick(rng, CITIES, n)
    pi = _pick(rng, PRODUCTS, n)
    bi = _pick(rng, BUDGETS, n)
    ti = _pick(rng, TIMELINES, n)
    vi = _pick(rng, VEHICLES, n)

    span = (end - start).total_seconds()
    # more leads towards the festive months and in the evening
    t = np.sort(rng.beta(1.25, 1.0, size=n)) * span
    hour = np.clip(rng.normal(15.5, 4.8, size=n), 0, 23.99)
    created = pd.to_datetime(start) + pd.to_timedelta(t, unit="s")
    created = created.normalize() + pd.to_timedelta(hour * 3600, unit="s")
    created = pd.Series(created).dt.floor("min")
    night = (created.dt.hour < 6).to_numpy()
    weekend = (created.dt.dayofweek >= 5).to_numpy()

    test_ride = rng.random(n) < (0.22 + 0.25 * np.isin(ti, [0, 1]))
    finance = rng.choice(["Yes", "No", None], size=n, p=[0.48, 0.40, 0.12])
    device = rng.choice(["Mobile", "Desktop", "Tablet"], size=n, p=[0.78, 0.19, 0.03])

    phone_ok = rng.random(n) > (0.03 + 0.07 * np.isin(si, [4]))            # affiliates send more junk numbers
    email_kind = rng.choice(["free", "corp", "bad", "none"], size=n, p=[0.66, 0.16, 0.05, 0.13])

    resp = np.exp(rng.normal(np.log(45), 1.25, size=n))                     # minutes to first response
    resp = np.where(night, resp + rng.uniform(300, 600, size=n), resp)
    never = rng.random(n) < 0.05
    attempts = 1 + rng.poisson(1.6, size=n)
    attempts = np.clip(attempts, 1, 7)
    reach_p = np.clip(0.52 + 0.10 * np.isin(ti, [0, 1]) - 0.5 * (~phone_ok) - 0.08 * np.isin(si, [4, 2]), 0.02, 0.95)
    connected = rng.binomial(attempts, reach_p)
    connected = np.where(never, 0, connected)

    z = (np.array([SOURCES[i][2] for i in si]) + np.array([CITIES[i][2] for i in ci]) + np.array([PRODUCTS[i][2] for i in pi])
         + np.array([BUDGETS[i][2] for i in bi]) + np.array([TIMELINES[i][2] for i in ti]) + np.array([VEHICLES[i][2] for i in vi])
         + 0.90 * test_ride + 0.15 * (finance == "Yes") - 0.45 * night + 0.10 * weekend
         - 0.35 * np.log10(np.maximum(resp, 1) / 30.0) - 1.0 * never
         + np.where(connected == 0, -2.2, 0.5 * np.minimum(connected, 3))
         + np.where(email_kind == "corp", 0.30, 0.0) - 0.5 * np.isin(email_kind, ["bad"]) - 2.5 * (~phone_ok)
         + rng.normal(0, 0.9, size=n))                                       # everything nobody wrote down
    p = 1.0 / (1.0 + np.exp(-(1.6 * z - 1.55)))
    positive = rng.random(n) < p
    flipped = rng.random(n) < 0.03                                           # mis-recorded outcomes
    positive = np.where(flipped, ~positive, positive)

    names = ["%s %s" % (FIRST[a], LAST[b]) for a, b in zip(rng.integers(0, len(FIRST), n), rng.integers(0, len(LAST), n))]
    emails = []
    for i, nm in enumerate(names):
        k = email_kind[i]
        handle = nm.lower().replace(" ", ".") + str(rng.integers(1, 999))
        if k == "none":
            emails.append(None)
        elif k == "bad":
            emails.append(rng.choice([handle, handle + "@gmail", "test@test.com", "na@na"]))
        elif k == "corp":
            emails.append("%s@%s" % (handle, CORP[rng.integers(0, len(CORP))]))
        else:
            emails.append("%s@%s" % (handle, FREE[rng.integers(0, len(FREE))]))
    phones = []
    for ok in phone_ok:
        if ok:
            phones.append("+91 %d%09d" % (rng.integers(6, 10), rng.integers(0, 10 ** 9)))
        else:
            phones.append(rng.choice(["9999999999", "1234567890", "98765", "+91 0000000000", "12345 67890"]))

    src = [SOURCES[i][0] for i in si]
    messy = rng.random(n) < 0.03
    src_out = [s.upper() if (m and j % 2) else (s.lower() if m else s) for j, (s, m) in enumerate(zip(src, messy))]
    camp = [CAMPAIGNS[s][rng.integers(0, len(CAMPAIGNS[s]))] for s in src]
    city = [CITIES[i][0] for i in ci]
    city = [None if rng.random() < 0.04 else c for c in city]

    df = pd.DataFrame({
        "Lead ID": ["VM-%d" % (id_start + i) for i in range(n)],
        "Created At": created.dt.strftime("%Y-%m-%d %H:%M"),
        "Name": names, "Email": emails, "Phone": phones,
        "Source": src_out, "Campaign": camp, "City": city,
        "Product Interest": [PRODUCTS[i][0] for i in pi],
        "Budget Band": [BUDGETS[i][0] for i in bi],
        "Purchase Timeline": [TIMELINES[i][0] for i in ti],
        "Test Ride Requested": np.where(test_ride, "Yes", "No"),
        "Current Vehicle": [VEHICLES[i][0] for i in vi],
        "Finance Required": finance,
        "Device": device,
        "First Response (min)": np.where(never, np.nan, np.round(resp, 0)),
        "Calls Attempted": attempts,
        "Calls Connected": connected,
    })
    if not with_outcome:
        return df

    last = created.max()
    age_days = (last - created).dt.total_seconds().to_numpy() / 86400.0
    is_open = rng.random(n) < np.where(age_days < 21, 0.70, 0.03)
    status = np.where(positive, rng.choice(["Qualified", "Converted"], size=n, p=[0.6, 0.4]),
                      np.where(~phone_ok & (rng.random(n) < 0.8), "Junk", rng.choice(["Not Interested", "Lost", "Junk"], size=n, p=[0.62, 0.28, 0.10])))
    status = np.where(is_open, rng.choice(["New", "Contacted", "Follow-up"], size=n, p=[0.3, 0.4, 0.3]), status)
    closed_gap = pd.to_timedelta(rng.integers(1, 28, size=n), unit="D")
    closed = (created + closed_gap).dt.strftime("%Y-%m-%d")
    df["Status"] = status
    df["Closed Date"] = np.where(is_open, None, closed)
    df["Deal Value (₹)"] = np.where(status == "Converted", rng.choice([94999, 109999, 124999, 139999, 164999], size=n), np.nan)
    neg = np.isin(status, ["Not Interested", "Lost", "Junk"])
    df["Disqualification Reason"] = np.where(neg, rng.choice(REASONS, size=n), None)
    notes = np.where(np.isin(status, ["Qualified", "Converted"]), rng.choice(NOTES_POS, size=n), np.where(neg, rng.choice(NOTES_NEG, size=n), None))
    df["Sales Notes"] = notes
    # a CRM export always has a few rows entered twice
    dup = df.sample(n=max(1, int(n * 0.01)), random_state=seed)
    df = pd.concat([df, dup], ignore_index=True).sort_values("Created At", kind="stable").reset_index(drop=True)
    return df


def demo(inp):
    import pandas as pd
    out = inp.get("out_xlsx")
    if not out:
        raise ValueError("out_xlsx is required")
    n = int(inp.get("rows", 6000))
    seed = int(inp.get("seed", 42))
    end = pd.Timestamp(inp.get("end") or pd.Timestamp.now().normalize()) - pd.Timedelta(days=28 if inp.get("new_dir") else 0)
    start = end - pd.Timedelta(days=int(inp.get("days", 420)))
    df = generate(n, seed, start, end)
    d = os.path.dirname(out)
    if d:
        os.makedirs(d, exist_ok=True)
    log("Generated %d synthetic leads (%s → %s)" % (len(df), start.date(), end.date()))
    with pd.ExcelWriter(out, engine="openpyxl") as xw:
        pd.DataFrame({"About": [
            "SYNTHETIC DEMO DATA — generated by Performance Campaign Manager for the demo brand. Not real people.",
            "Sheet 'Lead Register' is a CRM-style export: one row per lead, outcome in the Status column.",
            "Outcomes depend on the recorded fields plus unrecorded noise, and ~3% are deliberately mis-recorded, as in real CRMs.",
        ]}).to_excel(xw, sheet_name="Read me", index=False)
        df.to_excel(xw, sheet_name="Lead Register", index=False, startrow=2)
        ws = xw.sheets["Lead Register"]
        ws["A1"] = "Voltra Motors — lead register export (synthetic demo data)"
        by = df.groupby("Status").size().reset_index(name="Leads")
        by.to_excel(xw, sheet_name="Summary", index=False)
    res = {"xlsx": out, "rows": int(len(df)), "from": str(start.date()), "to": str(end.date()),
           "status_counts": {str(k): int(v) for k, v in df["Status"].value_counts().items()}, "synthetic": True, "new_batches": []}
    nd = inp.get("new_dir")
    if nd:
        os.makedirs(nd, exist_ok=True)
        weeks = int(inp.get("new_weeks", 4))
        per = int(inp.get("new_per_week", 120))
        for w in range(weeks):
            ws_ = end + pd.Timedelta(days=7 * w)
            we = ws_ + pd.Timedelta(days=7)
            nf = generate(per, seed + 1000 + w, ws_, we, with_outcome=False, id_start=200001 + w * 1000)
            pth = os.path.join(nd, "new-leads-week-%d.csv" % (w + 1))
            nf.to_csv(pth, index=False)
            res["new_batches"].append({"name": "New leads · week of %s" % ws_.strftime("%-d %b %Y"), "csv": pth, "rows": int(len(nf)), "week_start": str(ws_.date())})
        log("Wrote %d weekly batches of new, unscored leads" % weeks)
    return res
