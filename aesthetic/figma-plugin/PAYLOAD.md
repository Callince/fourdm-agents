# The payload format (version 4)

A payload is one JSON document. Aesthetic+ writes it for every study
(`/api/runs/<id>/figma.json`), and you can also write one by hand. To build it,
drop the file on the plugin's **Build from a payload file** box, or let Aesthetic+
push it over the live link (the live link also sends the photographs).

```json
{
  "version": 4,
  "meta":   { "brand": "Nambisan's", "category": "Ghee and honey", "runId": 14 },
  "system": {
    "fonts":  { "display": "Open Sans", "body": "Open Sans" },
    "colour": { "surface": "#fffaf2", "raised": "#ffffff", "ink": "#104633", "muted": "#3c281d",
                "accent": "#fecb02", "accentInk": "#104633", "line": "#e8dcc8" },
    "text":   { "display-1": { "size": 56, "weight": 750, "lineHeight": 1.15 } },
    "button": { "height": 52, "padX": 28, "radius": 999, "variants": ["primary", "secondary"] },
    "radius": 12, "container": 1200, "gutter": 24, "section": 96, "space": 16, "motion": { "ms": 900 }
  },
  "styles": {
    "text":   [{ "name": "Display/display-1", "key": "display-1", "family": "Open Sans", "size": 56, "weight": 750, "lineHeight": 1.15 }],
    "colour": [{ "name": "Colour/accent", "key": "accent", "value": "#fecb02", "use": "The action" }]
  },
  "components": { "button": { "height": 52, "padX": 28, "radius": 999, "variants": ["primary", "secondary"] } },
  "pages": [{
    "key": "home", "name": "Home", "status": "existing",
    "frames": [{
      "name": "Home — Desktop", "device": "desktop", "width": 1440,
      "children": [
        { "t": "frame", "name": "Hero", "dir": "v", "gap": 24, "padding": [96, 24, 96, 24], "fill": "#fffaf2", "w": "fill",
          "children": [
            { "t": "text", "style": "display-1", "chars": "The best ghee in your kitchen!", "color": "#104633", "maxWidth": 760 },
            { "t": "button", "variant": "primary", "label": "Explore the Ghee", "link": "ghee" },
            { "t": "rect", "name": "Photo", "w": 560, "h": 420, "radius": 12, "gradient": ["#104633", "#fecb02"], "image": "img/home-hero.jpg" }
          ] }
      ]
    }]
  }],
  "flows": [{ "name": "Buy", "steps": ["home", "ghee"] }],
  "assets": ["img/home-hero.jpg"]
}
```

Node types, all inside `children`:

| `t` | Fields |
|---|---|
| `frame` | `name`, `dir` (`v`/`h`), `gap`, `padding` [top,right,bottom,left], `fill`, `w` (`fill`/`hug`/number), `h`, `align` (`center`/`start`/`stretch`), `radius`, `stroke`, `borderTop`, `borderBottom`, `children` |
| `text` | `style` (a key in `styles.text`), `chars`, `color`, `size`, `maxWidth`, `align`, `w` |
| `button` | `variant`, `label`, `link` (a page key, which becomes an ON_CLICK prototype link) |
| `card` | `index`, `title`, `body` |
| `rect` | `w`, `h`, `fill` or `gradient` [from,to], `radius`, `image` (a path in `assets`; filled only over the live link) |

Any node can carry `link: "<page key>"`. Colours are hex. Sizes are in px.
Optional parts (`flows`, `coverNotes`, `assets`) can be left out.
