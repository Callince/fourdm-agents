"""The contracts between the language models, Node and the renderers.

Every structure a model proposes and a renderer executes is validated here
with pydantic before it is used, so a malformed proposal is a clear error with
a field path — never a half-rendered page. Unknown fields are rejected on the
specs a renderer executes (``extra='forbid'``) and ignored on the analyses that
only inform a decision.
"""
from __future__ import annotations

from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

PATTERNS = ('hero', 'split', 'cards', 'stats', 'quote', 'gallery', 'timeline', 'accordion',
            'pricing', 'table', 'logos', 'form', 'band', 'editorial')
GROUNDS = ('base', 'raised', 'ink', 'accent')
WIDTHS = ('contained', 'wide', 'full')
SPACES = ('tight', 'normal', 'generous')
RATIOS = ('1:1', '4:5', '3:4', '2:3', '9:16', '16:9', '21:9', '4:3', '3:2')


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)


class Loose(BaseModel):
    model_config = ConfigDict(extra='ignore', str_strip_whitespace=True)


# ------------------------------------------------------------------ colour --
class ContrastPair(Loose):
    fg: str
    bg: str
    wcag: float
    apca: float                      # Lc, signed: positive = dark text on light
    passes_wcag_aa: bool
    passes_apca_body: bool           # |Lc| >= 75 for body text, 60 for large
    role: str = ''


class PaletteReport(Loose):
    roles: Dict[str, str] = Field(default_factory=dict)       # role -> #hex
    oklch: Dict[str, List[float]] = Field(default_factory=dict)
    harmony: str = ''                                          # analogous / complementary / ...
    pairs: List[ContrastPair] = Field(default_factory=list)
    from_images: List[str] = Field(default_factory=list)       # dominant colours of the photography
    suggestions: List[Dict[str, str]] = Field(default_factory=list)


# -------------------------------------------------------------------- type --
class FittedLine(Loose):
    text: str
    width_px: float


class TypeFit(Loose):
    font: str
    text: str
    max_width_px: float
    size_px: float                   # largest size at which the text fits the measure
    lines: List[FittedLine]
    clamp: str                       # the CSS clamp() for the step
    line_height: float


# ------------------------------------------------------------------ layout --
class Box(Strict):
    name: str
    x: float
    y: float
    w: float
    h: float


class LayoutSolution(Loose):
    frame: Dict[str, float]
    boxes: List[Box]
    baseline: float
    satisfied: List[str]
    relaxed: List[str] = Field(default_factory=list)   # rules that could only be met weakly


# -------------------------------------------------------- section decisions --
class SectionDecision(Strict):
    """What the build does with one section. Proposed by a model, validated
    here, executed by the renderers exactly as written."""
    page: str
    section: str
    pattern: Literal[PATTERNS]
    ground: Literal[GROUNDS] = 'base'
    width: Literal[WIDTHS] = 'contained'
    space: Literal[SPACES] = 'normal'
    emphasis: bool = False
    columns: Optional[int] = Field(default=None, ge=2, le=6)
    media_ratio: Optional[Literal[RATIOS]] = None
    headline: str = ''
    sub: str = ''
    items: List[str] = Field(default_factory=list, max_length=12)

    @field_validator('page', 'section')
    @classmethod
    def keyish(cls, v: str) -> str:
        if not v or len(v) > 60:
            raise ValueError('a page or section key must be 1–60 characters')
        return v


# ----------------------------------------------------------------- quality --
class QualityScores(Loose):
    page: str
    width: int
    musiq: Optional[float] = None    # pyiqa MUSIQ, ~0–100
    nima: Optional[float] = None     # pyiqa NIMA, ~1–10
    aesthetic: Optional[float] = None  # LAION aesthetic predictor on open_clip, ~1–10
    ocr_missing: List[str] = Field(default_factory=list)   # headlines/CTAs the OCR could not read back
    ocr_small: List[str] = Field(default_factory=list)     # text below legible size at phone width


class CritiqueItem(Loose):
    area: Literal['hierarchy', 'whitespace', 'alignment', 'brand', 'typography', 'colour', 'imagery', 'motion']
    score: float = Field(ge=0, le=10)
    problem: str = ''
    fix_css: str = ''                # a concrete CSS repair, when the problem has one
    selector: str = ''


class QualityReport(Loose):
    pages: List[QualityScores] = Field(default_factory=list)
    critique: List[CritiqueItem] = Field(default_factory=list)
    overall: Optional[float] = None
    passed: bool = False
    rounds: int = 0


# -------------------------------------------------------------------- reel --
class ReelShot(Strict):
    kind: Literal['title', 'image', 'product', 'quote', 'stat', 'cta', 'logo']
    text: str = ''
    sub: str = ''
    image: str = ''                  # path relative to the build's design folder
    seconds: float = Field(default=2.0, gt=0.3, le=12)
    motion: Literal['none', 'rise', 'zoom', 'pan', 'clip', 'fade'] = 'rise'


class ReelPlan(Strict):
    title: str
    aspect: Literal['9:16', '16:9', '1:1', '4:5'] = '9:16'
    fps: int = Field(default=30, ge=12, le=60)
    music: str = ''                  # path of a licensed track, or '' for silence
    beat_sync: bool = True
    captions: bool = True
    shots: List[ReelShot] = Field(min_length=1, max_length=40)


def schema(name: str) -> dict:
    """The JSON schema of a contract, to hand to a model as the shape to answer in."""
    return {
        'PaletteReport': PaletteReport, 'TypeFit': TypeFit, 'LayoutSolution': LayoutSolution,
        'SectionDecision': SectionDecision, 'QualityReport': QualityReport, 'ReelPlan': ReelPlan,
        'CritiqueItem': CritiqueItem,
    }[name].model_json_schema()


def validate(name: str, data):
    """Validate data against a contract; return (model_dump, None) or (None, error text)."""
    model = {
        'SectionDecision': SectionDecision, 'ReelPlan': ReelPlan, 'QualityReport': QualityReport,
        'CritiqueItem': CritiqueItem, 'PaletteReport': PaletteReport,
    }[name]
    try:
        return model.model_validate(data).model_dump(), None
    except Exception as e:                      # pydantic.ValidationError
        return None, str(e)[:2000]


OPS = {
    'contracts.schema': lambda args: schema(args['name']),
    'contracts.validate': lambda args: (lambda r: {'ok': r[1] is None, 'data': r[0], 'error': r[1]})(validate(args['name'], args.get('data'))),
}
