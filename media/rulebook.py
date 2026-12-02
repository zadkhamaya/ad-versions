"""rulebook.py — the brand rulebook (<brand dir>/rulebook.yaml) and the hard word check."""
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
_NO_SPACES = {"JA"}          # languages written without spaces: a banned phrase matches as a substring


def brand_dir() -> Path:
    """The brand folder: env BRAND_DIR (relative to the repo root), default brand/ (run 99's Restfield)."""
    return ROOT / (os.environ.get("BRAND_DIR") or "brand")


@dataclass(frozen=True)
class Rulebook:
    brand: str
    disclaimer: str
    claims: tuple
    shots: tuple
    banned_words: tuple
    banned_media: tuple
    look_fallback: str = ""
    tone: str = ""
    category: str = "sleep telehealth"
    markets: dict = field(default_factory=dict)


def load(path: Path) -> Rulebook:
    d = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    markets = {str(k).upper(): {"banned": tuple(str(w).lower() for w in (v or {}).get("banned", [])),
                                "disclaimer": (v or {}).get("disclaimer", "")}
               for k, v in (d.get("markets") or {}).items()}
    return Rulebook(d["brand"], d["disclaimer"], tuple(d["claims"]), tuple(d["shots"]),
                    tuple(str(w).lower() for w in d["banned_words"]), tuple(d["banned_media"]),
                    d.get("look_fallback", ""), d.get("tone", ""), d.get("category", "sleep telehealth"), markets)


def disclaimer_for(rb: Rulebook, lang: str) -> str:
    return (rb.markets.get(lang) or {}).get("disclaimer") or rb.disclaimer


def _pattern(phrase: str, ascii_bounds: bool = False) -> re.Pattern:
    """A banned phrase as a regex: its words joined by any run of spaces, line breaks or hyphens ("doctor\\nrecommended",
    "clinically-proven"); whole words only, the word boundary applied on a side only where the phrase has a word character
    ("$" must hit "$49", "100%" must not hit "1100%"). With ascii_bounds the boundary is an ASCII letter or digit only, so a Latin
    word written against Japanese text ("Ozempicで") still hits while "breakfast" does not hit "fast"."""
    wc = "A-Za-z0-9" if ascii_bounds else r"\w"
    body = r"[\s-]+".join(re.escape(w) for w in re.split(r"[\s-]+", phrase) if w)
    return re.compile((f"(?<![{wc}])" if re.match(r"\w", phrase) else "") + body + (f"(?![{wc}])" if re.search(r"\w$", phrase) else ""))


def hard_hits(text: str, rb: Rulebook, lang: str = "EN") -> list[str]:
    """Banned phrases found in text, lowercase, sorted: the base list plus the market's. Whole words only, except in a
    language written without spaces (Japanese), where a non-ASCII phrase matches anywhere (Latin-script words stay whole-word)."""
    low = text.lower()
    words = set(rb.banned_words) | set((rb.markets.get(lang) or {}).get("banned", ()))
    if lang in _NO_SPACES:
        return sorted(w for w in words if (w in low if not w.isascii() else _pattern(w, ascii_bounds=True).search(low)))
    return sorted(w for w in words if _pattern(w).search(low))
