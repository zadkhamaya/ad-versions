"""naming.py — version names by the convention in config/naming.yaml, and the 18-version matrix."""
import re
from pathlib import Path

import yaml

FORMATS = {"9X16": (1080, 1920), "1X1": (1080, 1080), "16X9": (1920, 1080)}
LENGTHS = (6, 15, 30)
HOOKS = ("H1", "H2")
LANGS = ("EN", "DE", "JA", "ES")
MARKETS = {"en-AU": "EN", "de-DE": "DE", "ja-JP": "JA", "es-ES": "ES"}
_VID = re.compile(r"(H\d)_(\d+)S_(9X16|1X1|16X9)(?:_([A-Z]{2}))?")
_CLEAN = re.compile(r"[^A-Z0-9]")


def _part(s: str) -> str:
    out = _CLEAN.sub("", s.upper())
    if not out:
        raise ValueError(f"empty name part: {s!r}")
    return out


def version_name(brand, campaign, hook, length_s, fmt, lang="EN", v=1) -> str:
    if hook not in HOOKS or length_s not in LENGTHS or fmt not in FORMATS or not 1 <= v <= 99:
        raise ValueError(f"bad version {hook} {length_s} {fmt} v{v}")
    return f"{_part(brand)}_{_part(campaign)}_{hook}_{length_s}S_{fmt}_{_part(lang)}_V{v:02d}.mp4"


def version_id(hook, length_s, fmt, lang="EN") -> str:
    """The short id the service and n8n use: H1_15S_9X16 (English) or H1_15S_9X16_DE."""
    return f"{hook}_{length_s}S_{fmt}" + ("" if lang == "EN" else f"_{lang}")


def _split(vid):
    m = _VID.fullmatch(str(vid))
    if not m or (m[1], int(m[2]), m[3]) not in matrix() or (m[4] is not None and m[4] not in LANGS[1:]):
        raise ValueError(f"version {vid!r}: not a known version (e.g. H1_15S_9X16 or H1_15S_9X16_DE)")
    return m[1], int(m[2]), m[3], m[4] or "EN"


def parse_version(vid: str) -> tuple[str, int, str]:
    """H1_15S_9X16[_DE] -> ("H1", 15, "9X16"); ValueError for anything outside the matrix or the languages."""
    return _split(vid)[:3]


def version_lang(vid: str) -> str:
    return _split(vid)[3]


def matrix():
    return [(h, l, f) for h in HOOKS for l in LENGTHS for f in FORMATS]


def load_markets(path) -> dict:
    return yaml.safe_load(Path(path).read_text(encoding="utf-8"))


def market_matrix(cfg: dict, markets) -> list[tuple[str, int, str, str]]:
    """(hook, length, format, lang) for the markets asked, English first in matrix() order, then each market in the order given."""
    out = []
    for mk in markets:
        if mk not in MARKETS:
            raise ValueError(f"unknown market {mk!r}; known: {', '.join(MARKETS)}")
        lang = MARKETS[mk]
        c = cfg[lang]
        out += [(h, l, f, lang) for h in HOOKS for l in LENGTHS for f in FORMATS
                if l in c["lengths"] and f in c["formats"]]
    return out
