"""Open typefaces that stand in for commercial ones until the client supplies theirs. Widths are then tuned to the design."""
OPEN = {"museo": "Aleo", "museo slab": "Zilla Slab", "museo sans": "Nunito Sans", "proxima nova": "Figtree", "gotham": "Montserrat", "avenir": "Nunito Sans", "avenir next": "Nunito Sans", "futura": "Jost", "futura pt": "Jost", "century gothic": "Questrial",
        "helvetica": "Inter", "helvetica neue": "Inter", "neue haas grotesk": "Inter", "arial": "Arimo", "sf pro": "Inter", "sf pro display": "Inter", "sf pro text": "Inter", "segoe ui": "Open Sans", "circular": "Figtree", "circular std": "Figtree", "gilroy": "Urbanist",
        "sofia pro": "Outfit", "brandon grotesque": "Josefin Sans", "din": "Barlow", "din pro": "Barlow", "franklin gothic": "Libre Franklin", "garamond": "EB Garamond", "adobe garamond pro": "EB Garamond", "baskerville": "Libre Baskerville", "caslon": "Libre Caslon Text",
        "didot": "Playfair Display", "bodoni": "Bodoni Moda", "trajan pro": "Cinzel", "graphik": "Inter", "recoleta": "Fraunces", "cooper": "Chonburi", "tt norms": "Plus Jakarta Sans", "tt commons": "Plus Jakarta Sans", "product sans": "Outfit", "google sans": "Outfit",
        "times": "Tinos", "times new roman": "Tinos", "georgia": "Gelasio", "optima": "Marcellus", "gill sans": "Cabin", "myriad pro": "Source Sans 3", "frutiger": "Hind", "satoshi": "Plus Jakarta Sans", "general sans": "Hanken Grotesk", "clash display": "Syne", "cabinet grotesk": "Bricolage Grotesque",
        "neue montreal": "Instrument Sans", "suisse": "Inter", "aeonik": "Outfit", "canela": "Cormorant Garamond", "tiempos": "Source Serif 4", "lyon": "Newsreader", "freight": "Newsreader", "chaparral pro": "Bitter", "rockwell": "Roboto Slab"}


def for_family(name: str) -> str:
    key = name.lower().strip()
    if key in OPEN:
        return OPEN[key]
    for known in sorted(OPEN, key=len, reverse=True):
        if key.startswith(known):
            return OPEN[known]
    return "Merriweather" if "serif" in key and "sans" not in key else "Roboto Slab" if "slab" in key else "Inter"
