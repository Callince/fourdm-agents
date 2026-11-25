"""Legal guardrails: acceptable use, authority, claims, regulated sectors, dark patterns, licences."""
from __future__ import annotations

import re

TERMS_VERSION = "2026-11"

# Work the factory refuses outright. Matching is deliberately narrow, with a model screen behind it.
PROHIBITED = {
    "phishing or impersonation": r"\b(phish(ing|er)? (page|site|website|kit|form|link|email|campaign)s?(?!\s*(awareness|detection|protection|prevention|training|simulation|reporting))|to phish|clone of .*(bank|login)|fake (bank|login|government|police) (site|page|website)|look ?alike site|spoof\w*)\b",
    "counterfeit goods": r"\b(counterfeit|replica (watch|bag|shoe|handbag|sneaker)\w*|first copy (watch|shoe|bag)\w*|super ?copy)\b",
    "illegal drugs": r"\b(buy|sell|order)\b.{0,20}\b(cocaine|heroin|mdma|lsd|ganja|marijuana|meth)\b",
    "weapons sales": r"\b(sell|buy|order)\b.{0,20}\b(?<!glue )(?<!massage )(?<!heat )(?<!nail )(?<!spray )(?<!water )(?<!toy )(?<!tattoo )(?<!staple )(firearm|gun|ammunition|explosive)s?\b",
    "unlawful betting": r"\b(satta|matka (king|result|number|game|gambling|betting|jodi|chart|tips?)s?|online betting|sports betting|real money casino|online casino)\b",
    "malware or hacking services": r"\b(hacking service|ddos|stresser|carding|stolen card|malware for sale|ransomware)\b",
    "sexual services or minors": r"\b(escort service|call girls?|child porn\w*|csam)\b",
    "forged documents": r"\b(fake (degree|certificate|passport|id card|aadhaar|pan card|licen[cs]e|documents?))\b",
    "fraudulent finance": r"\b(ponzi|money doubling|guaranteed (daily )?returns|chit fund scheme)\b",
    "fake reviews": r"\b(buy|sell)\b.{0,15}\b(google )?reviews\b",
}

# Lawful, but the sign-off sheet gets extra items and the site gets extra notices.
REGULATED = {
    "health": (r"\b(clinic|hospital|doctor|medicine|pharma\w*|ayurved\w*|supplement|therapy|dental|diagnostic|ivf|nutraceutical)\w*\b",
               ["Health claims checked against the Drugs and Magic Remedies (Objectionable Advertisements) Act, 1954",
                "Practitioner names and registration numbers confirmed"],
               "Information on this site is general and is not medical advice. Please consult a qualified practitioner."),
    "finance": (r"\b(loan|insurance|invest\w*|mutual fund|stock broker|trading|nbfc|wealth|credit card|crypto\w*)\b",
                ["RBI / SEBI / IRDAI registration details confirmed and displayed",
                 "Risk disclosures reviewed by the client's compliance team"],
                "Products are subject to terms and risk. Read all related documents carefully before deciding."),
    "legal": (r"\b(law firm|advocate|lawyer|legal services|solicitor)\w*\b",
              ["Content reviewed against Bar Council of India Rule 36, which bars soliciting work"],
              "This site is for information only. It is not an advertisement or a solicitation."),
    "food": (r"\b(food|restaurant|dairy|spice|snack|bakery|beverage|organic|masala|sweets|catering)\w*\b",
             ["FSSAI licence number confirmed for display where food is sold"], ""),
    "alcohol or tobacco": (r"\b(whisky|whiskey|beer|wine(?![- ]?(grape|grower|growing|grow))|liquor|brewery|distillery|vape|tobacco|cigar\w*)\b",
                           ["Advertising limits for alcohol / tobacco in the target region reviewed by counsel",
                            "Age gate approved"], ""),
    "education": (r"\b(school|college|university|coaching|edtech|institute|academy)\w*\b",
                  ["Affiliation, accreditation and placement claims confirmed (ASCI education guidelines)",
                   "If under-18s use the site: DPDP Act 2023 section 9, verifiable parental consent"], ""),
    "real estate": (r"\b(real estate|builder|apartments?|villas?|(?:residential|villa|open) plots?|plots? for sale|township|realty)\b",
                    ["RERA registration numbers confirmed for every promoted project"], ""),
    "jobs": (r"\b(recruitment|staffing|job placement|manpower)\b",
             ["No fee or guaranteed-job claims without proof"], ""),
}

DARK_PATTERNS = {
    "false urgency": r"\b(only \d+ left|hurry|selling fast|last chance|offer ends (soon|today|tonight)|act now|limited time only|\d+ people (are )?(viewing|looking))\b",
    "confirm shaming": r"\b(no thanks,? i|i don.?t want to (save|grow|succeed)|i prefer to pay)\b",
    "forced action": r"\b(by continuing you (agree|consent) to (receive|marketing))\b",
    "unsupported guarantee": r"\b(100% (guarantee|safe|cure|success|results)|guaranteed (results|success|cure|returns|placement)|risk[- ]free|miracle)\b",
}
SUPERLATIVES = r"(?i)\b(no\.? ?1|number one|#1|best in (the )?(world|india|country|class)|world.?s (best|leading|largest|first)|india.?s (best|leading|largest|first|no\.? ?1)|most trusted|award[- ]winning|market leader|leading provider|unmatched|certified|accredited|iso \d{4,5}|patented|clinically proven|fda)\b"
NUMBERS = r"(?<![\w.])(?:₹|rs\.?\s?|\$|€|£)?\d[\d,.]*\s?(?:\+|%|k\b|x\b|lakhs?|crores?|million|billion|years?|yrs|clients?|customers?|projects?|countries|cities|stores|awards?|hours?|days?|minutes?)(?!\w)"
PLACEHOLDER = r"(?i)(lorem ipsum|\bTODO\b|\bTBD\b|\bxxx+\b|placeholder text|your (company|business|brand) (name|here)|insert .{0,20} here|\[[a-z _-]{3,}\]|example\.com|john doe|jane doe|123-?456-?7890)"
BANNED_STYLE = r"(?i)\b(unlock(ing)? (the )?(power|potential)|elevate your|seamless(ly)?|cutting[- ]edge|game[- ]chang\w+|in today.s fast[- ]paced|delve|tapestry|embark on|revolutioni[sz]e|synerg\w+|leverage|one[- ]stop (shop|solution)|look no further|nestled|testament to|unleash|supercharge|next[- ]level)\b"


def screen(text: str) -> str:
    """Return the prohibited category, or an empty string."""
    for label, pattern in PROHIBITED.items():
        if re.search(pattern, text, re.I | re.S):
            return label
    return ""


def regulated(text: str) -> dict:
    """Regulated sectors that apply, with their checks and notice."""
    out = {}
    for label, (pattern, checks, notice) in REGULATED.items():
        if len(re.findall(pattern, text, re.I)) >= 1:
            out[label] = {"checks": checks, "notice": notice}
    return out


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"\d+", text.replace(",", "")))


def claims(text: str, confirmed: str) -> list[dict]:
    """Numbers and superlatives in copy that no confirmed fact supports."""
    known_numbers, known = _tokens(confirmed), confirmed.lower()
    found = []
    for match in re.finditer(NUMBERS, text, re.I):
        if not _tokens(match.group()) <= known_numbers:
            found.append({"kind": "number", "text": match.group().strip()})
    for match in re.finditer(SUPERLATIVES, text):
        if match.group().lower() not in known:
            found.append({"kind": "superlative", "text": match.group().strip()})
    return found


def dark_patterns(text: str) -> list[dict]:
    return [{"kind": label, "text": m.group()} for label, p in DARK_PATTERNS.items() for m in re.finditer(p, text, re.I)]


ATTESTATIONS = [
    ("authority", "I own this brand or have the owner's permission to build a website for it."),
    ("content", "I have the right to use every logo, photo, text and design I upload or point to."),
    ("truth", "Facts, prices and claims I confirm are accurate and can be proven if asked."),
    ("lawful", "The site will not be used for anything unlawful, deceptive or infringing."),
]

REPORT_NOTES = [
    "The privacy, cookie and terms pages are drafts. Have a lawyer review them before launch.",
    "Automated accessibility checks find only part of the barriers people meet. Do a short keyboard and screen-reader pass.",
    "Lab performance scores are measured. Google's field data appears only once the site has real visitors.",
    "Brand fit is a model's judgement and is shown as guidance, not proof.",
    "Originality is measured against the sites studied for this job. It is not a legal clearance search.",
    "Trademark clearance for the name, logo and domain is outside the factory. Ask counsel if the name is new.",
]
