"""A fully written demo site used by tests and visual checks. Fictional brand, no factual claims."""
from app import tokens
from app.sir import Asset, Page, Section, Site

DIRECTIONS = [
    {"name": "Clay and Cardamom", "palette": {"bg": "#fff6e9", "ink": "#2b1607", "accent": "#d9481c", "second": "#f3b61f", "deep": "#3b1a0b", "tint": "#ffe4c7"},
     "fonts": {"display": "Fraunces", "text": "Hanken Grotesk"}, "weight": 560, "scale": "confident", "tracking": -0.03, "art": "petals",
     "look": {"edge": "round", "texture": "grain", "button": "pill", "media": "arch", "rhythm": "airy", "motion": "lively", "header": "float", "divider": "curve"}},
    {"name": "Signal", "palette": {"bg": "#f2f4ee", "ink": "#101413", "accent": "#1f3bff", "second": "#d7ff3e", "deep": "#0c1030", "tint": "#e3e8ff"},
     "fonts": {"display": "Bricolage Grotesque", "text": "Instrument Sans"}, "weight": 700, "scale": "dramatic", "tracking": -0.045, "art": "bauhaus",
     "look": {"edge": "sharp", "texture": "grid", "button": "block", "media": "plain", "rhythm": "balanced", "motion": "lively", "header": "bar", "divider": "line"}},
    {"name": "Salon", "palette": {"bg": "#ffffff", "ink": "#1a1517", "accent": "#7b1e3a", "second": "#e9b7a3", "deep": "#24101a", "tint": "#f7ece8"},
     "fonts": {"display": "Bodoni Moda", "text": "Albert Sans"}, "weight": 500, "scale": "confident", "tracking": -0.02, "art": "contour",
     "look": {"edge": "sharp", "texture": "none", "button": "underline", "media": "offset", "rhythm": "airy", "motion": "calm", "header": "split", "divider": "none"}},
]


def site(n=0, hero="hero-poster"):
    d = tokens.normalise(dict(DIRECTIONS[n]))
    assets = {f"a{i}": Asset(id=f"a{i}", shape=["portrait", "landscape", "square"][i % 3], brief="x", alt=f"Pattern study {i}") for i in range(1, 16)}
    L = lambda t, h="/contact/": {"label": t, "href": h}
    heroes = {"hero-poster": {"title": "Pots that *breathe*", "intro": "Hand-thrown cookware from a small studio. Cook slowly, serve at the table, keep for years.", "cta": L("Order a set"), "cta2": L("See the range", "/range/"), "art": d["art"]},
              "hero-split": {"eyebrow": "Terracotta cookware", "title": "Cook the way clay *wants* to", "intro": "Hand-thrown cookware from a small studio. Cook slowly, serve at the table, keep for years.", "image": "a1", "cta": L("Order a set"), "cta2": L("See the range", "/range/"), "points": [{"label": "Lead-free clay"}, {"label": "Wood fired"}]},
              "hero-editorial": {"title": "A kitchen built around one clay pot", "intro": "Hand-thrown cookware from a small studio.", "image": "a2", "caption": "Pattern study from the studio", "cta": L("Order a set")}}
    items = [{"title": t, "text": "A short, honest line about what this is and who it suits.", "image": f"a{i + 3}", "icon": "leaf", "link": L("See details", "/range/")} for i, t in enumerate(["Rice pots", "Curry bowls", "Water jars", "Griddles", "Serving plates"])]
    home = [Section(id="hero", type=hero, tone="second" if hero == "hero-poster" else "base", content=heroes[hero]),
            Section(id="strip", type="marquee", tone="deep", content={"items": [{"label": x} for x in ["Slow cooking", "Wood fired", "Hand thrown", "Everyday use"]]}),
            Section(id="say", type="statement", tone="base", content={"title": "Clay holds water, heat and time. That is why food cooked in it tastes *like itself*.", "cta": L("How we work", "/about/")}),
            Section(id="bento", type="bento", tone="base", content={"title": "What we make", "intro": "Five shapes, each for a job.", "items": [{**i, **({"image": i["image"]} if n2 in (0,) else {})} if n2 == 0 else {k: v for k, v in i.items() if k != "image"} for n2, i in enumerate(items)]}),
            Section(id="split", type="split", tone="tint", content={"eyebrow": "The studio", "title": "Two wheels, one kiln", "body": "We throw each pot by hand and fire it with wood.\n\nEvery piece is tested with water before it leaves.", "image": "a6", "cta": L("Read our story", "/about/")}),
            Section(id="story", type="story", tone="deep", content={"title": "How a pot is made", "image": "a7", "items": [{"title": t, "text": "The clay rests, then it is shaped, then it waits again until it is ready."} for t in ["Wedge", "Throw", "Dry", "Fire"]]}),
            Section(id="rail", type="rail", tone="base", content={"title": "From the shelf", "items": items}),
            Section(id="faq", type="faq", tone="tint", content={"title": "Before you buy", "items": [{"q": "Can I use it on gas?", "a": "Yes, on a low flame with a diffuser. Warm it slowly."}, {"q": "How do I clean it?", "a": "Use warm water and a soft brush. Skip soap."}, {"q": "Do you ship?", "a": "Yes. Write to us for delivery times."}]}),
            Section(id="cta", type="cta", tone="base", content={"title": "Start with *one* pot", "intro": "Tell us how many people you cook for and we will suggest a size.", "cta": L("Ask us"), "cta2": L("See the range", "/range/")})]
    rng = [Section(id="rh", type="page-hero", content={"title": "The range", "intro": "Everything we make, in one place."}), Section(id="cards", type="cards", content={"title": "Shapes", "items": items}),
           Section(id="idx", type="index", tone="base", content={"title": "By use", "items": [{"title": t, "text": "What it is for and how to care for it."} for t in ["Rice", "Curry", "Water"]]}),
           Section(id="feat", type="features", tone="accent", content={"title": "Good to know", "items": [{"title": t, "text": "One plain sentence.", "icon": ic} for t, ic in [("Oven", "flame"), ("Water", "droplet"), ("Table", "utensils")]]}),
           Section(id="cmp", type="compare", content={"title": "Which size", "colA": "Small", "colB": "Large", "items": [{"label": "Serves", "a": "Two", "b": "Six"}, {"label": "Weight", "a": "Light", "b": "Heavy"}, {"label": "Best for", "a": "Curry", "b": "Rice"}]}),
           Section(id="gal", type="gallery", content={"title": "In use", "items": [{"image": f"a{i}", "caption": "At the table"} for i in range(8, 14)]}), Section(id="rc", type="cta", content={"title": "Ask about a size", "cta": L("Ask us")})]
    about = [Section(id="ah", type="page-hero", content={"title": "About the studio", "image": "a14"}), Section(id="steps", type="steps", tone="second", content={"title": "How to start", "items": [{"title": t, "text": "One plain sentence on this step."} for t in ["Ask", "Choose", "Cook"]]}),
             Section(id="tl", type="timeline", content={"title": "So far", "items": [{"label": "First", "title": "A shared wheel", "text": "We learned."}, {"label": "Then", "title": "Our own kiln", "text": "We fired."}]}), Section(id="ac", type="cta", content={"title": "Visit the studio", "cta": L("Plan a visit")})]
    contact = [Section(id="ch", type="page-hero", content={"title": "Talk to us"}), Section(id="cf", type="contact", content={"title": "Send a note", "form": {}})]
    P = lambda i, p, l, s: Page(id=i, path=p, label=l, title=f"{l} | Mitti Studio", description=f"{l} page of Mitti Studio, hand-thrown clay cookware for slow everyday cooking.", sections=s)
    return Site(brand="Mitti Studio", tagline="Clay for slow cooking", url="https://mitti.test", phone="+91 00000 00000", email="hello@mitti.test", address="Coimbatore, Tamil Nadu",
                cta=L("Order"), footer_line="Cook slowly.", direction=d, assets=assets,
                pages=[P("home", "/", "Home", home), P("range", "/range/", "Range", rng), P("about", "/about/", "About", about), P("contact", "/contact/", "Contact", contact),
                       Page(id="privacy", path="/privacy/", label="Privacy", title="Privacy notice | Mitti Studio", description="How Mitti Studio collects, uses and protects personal data sent through this website.", in_nav=False, sections=[Section(id="ph", type="page-hero", content={"title": "Privacy notice"}), Section(id="pt", type="article", content={"body": "## What we collect\n\nOnly what you send us."})])])
