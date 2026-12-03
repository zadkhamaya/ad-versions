from pathlib import Path
from media.rulebook import load, hard_hits

RB = load(Path(__file__).resolve().parents[1] / "brand" / "rulebook.yaml")

def test_loads():
    assert RB.disclaimer and len(RB.shots) >= 4 and "cure" in RB.banned_words

def test_hits_whole_words_only():
    assert hard_hits("This will CURE your insomnia", RB) == ["cure"]
    assert hard_hits("A secure night", RB) == []
    assert hard_hits("Guaranteed results, doctor recommended", RB) == ["doctor recommended", "guaranteed"]

def test_hits_phrases_ending_in_a_symbol():
    # "100%" ends in a non-word character, where a plain \b never matches
    assert hard_hits("100% of people", RB) == ["100%"]
    assert hard_hits("a 1100%x thing", RB) == []


def test_the_spec_bans_are_in_the_list():
    for w in ("treat", "treats", "treatment", "before/after", "price", "prices", "$", "today only", "hurry", "act now", "last chance"):
        assert w in RB.banned_words, w
    assert hard_hits("Treat yourself to treatment", RB) == ["treat", "treatment"]
    assert hard_hits("Before/after photos, act now!", RB) == ["act now", "before/after"]
    assert hard_hits("Hurry, today only: last chance", RB) == ["hurry", "last chance", "today only"]
    assert hard_hits("Great prices", RB) == ["prices"]
    assert hard_hits("A retreat", RB) == []


def test_no_claim_or_shot_has_a_hard_hit():
    for text in RB.claims + RB.shots:
        assert hard_hits(text, RB) == [], text


def test_phrases_match_across_whitespace_and_hyphens():
    assert hard_hits("doctor\nrecommended", RB) == ["doctor recommended"]
    assert hard_hits("doctor   recommended", RB) == ["doctor recommended"]
    assert hard_hits("Clinically-proven", RB) == ["clinically proven"]
    assert hard_hits("clinically\t-\nproven", RB) == ["clinically proven"]
    assert hard_hits("risk free", RB) == ["risk-free"]
    assert hard_hits("doctorrecommended", RB) == []


def test_a_symbol_phrase_matches_inside_a_number():
    assert hard_hits("only $49 a month", RB) == ["$"]
    assert hard_hits("US$49", RB) == ["$"]
    assert hard_hits("49 dollars", RB) == []


def test_the_brand_is_restfield():
    assert RB.brand == "Restfield"


import textwrap
from media import rulebook

WEIGHT = textwrap.dedent("""
    brand: Testbrand
    category: weight health
    disclaimer: "A clinician assesses every request."
    claims: ["Talk to a clinician from home"]
    shots: ["steam rising from a pot on a stove, no people"]
    banned_words: [ozempic, glp-1, before and after]
    banned_media: ["scales or measuring tapes"]
    markets:
      DE:
        disclaimer: "Jede Anfrage wird ärztlich geprüft."
        banned: [abnehmspritze, ozempic]
      JA:
        disclaimer: "すべてのご相談は医療者が確認します。"
        banned: [痩せる注射, オゼンピック]
""")


def _rb(tmp_path):
    p = tmp_path / "rulebook.yaml"
    p.write_text(WEIGHT, encoding="utf-8")
    return rulebook.load(p)


def test_markets_loaded(tmp_path):
    rb = _rb(tmp_path)
    assert rb.markets["DE"]["banned"] == ("abnehmspritze", "ozempic")
    assert rb.category == "weight health"


def test_hits_use_the_market_list(tmp_path):
    rb = _rb(tmp_path)
    assert rulebook.hard_hits("Keine Abnehmspritze nötig", rb, "DE") == ["abnehmspritze"]
    assert rulebook.hard_hits("Keine Abnehmspritze nötig", rb, "EN") == []
    assert rulebook.hard_hits("Before-and-after", rb, "DE") == ["before and after"]   # the base list applies everywhere


def test_japanese_matches_inside_a_sentence(tmp_path):
    rb = _rb(tmp_path)
    assert rulebook.hard_hits("痩せる注射を使わずに", rb, "JA") == ["痩せる注射"]


def test_disclaimer_per_market(tmp_path):
    rb = _rb(tmp_path)
    assert rulebook.disclaimer_for(rb, "DE") == "Jede Anfrage wird ärztlich geprüft."
    assert rulebook.disclaimer_for(rb, "EN") == "A clinician assesses every request."


def test_brand_dir_from_env(monkeypatch):
    monkeypatch.setenv("BRAND_DIR", "brands/weight")
    assert rulebook.brand_dir().as_posix().endswith("brands/weight")
    monkeypatch.delenv("BRAND_DIR")
    assert rulebook.brand_dir().name == "brand"


def test_old_rulebook_defaults():
    assert RB.category == "sleep telehealth" and RB.markets == {}


def test_japanese_keeps_latin_words_whole(tmp_path):
    p = tmp_path / "rulebook.yaml"
    p.write_text(WEIGHT.replace("[ozempic,", "[fast, ozempic,"), encoding="utf-8")
    rb = rulebook.load(p)
    assert rulebook.hard_hits("breakfast のあとで", rb, "JA") == []
    assert rulebook.hard_hits("fast に痩せる注射を使わずに", rb, "JA") == ["fast", "痩せる注射"]


def test_german_plural_is_not_a_hit(tmp_path):
    # documented limit: German matches whole words only, so the plural "Abnehmspritzen" does not hit "abnehmspritze"
    rb = _rb(tmp_path)
    assert rulebook.hard_hits("Keine Abnehmspritzen nötig", rb, "DE") == []


def test_japanese_latin_word_against_japanese_text(tmp_path):
    p = tmp_path / "rulebook.yaml"
    p.write_text(WEIGHT.replace("[ozempic,", "[fast, ozempic,"), encoding="utf-8")
    rb = rulebook.load(p)
    assert rulebook.hard_hits("オゼンピックではなくOzempicで", rb, "JA") == ["ozempic", "オゼンピック"]
    assert rulebook.hard_hits("fastで", rb, "JA") == ["fast"]
    assert rulebook.hard_hits("breakfast", rb, "JA") == []


def test_weight_brand_rulebook():
    rb = load(Path(__file__).resolve().parents[1] / "brands" / "weight" / "rulebook.yaml")
    assert rb.brand == "Merra" and rb.category == "weight health"
    for m in ("DE", "JA", "ES"):
        assert rb.markets[m]["disclaimer"] and rb.markets[m]["banned"], m
    assert hard_hits("オゼンピックで", rb, "JA")
    assert hard_hits("Abnehmspritze", rb, "DE")
    assert hard_hits("inyección para adelgazar", rb, "ES")
    assert hard_hits("lose weight fast", rb, "EN")
    for text in rb.claims + rb.shots:
        assert hard_hits(text, rb, "EN") == [], text


def test_weight_disclaimers_pass_their_own_lists():
    rb = load(Path(__file__).resolve().parents[1] / "brands" / "weight" / "rulebook.yaml")
    assert hard_hits(rb.disclaimer, rb, "EN") == []
    for m in ("DE", "JA", "ES"):
        assert hard_hits(rb.markets[m]["disclaimer"], rb, m) == [], m
    assert hard_hits("lose 20 % in a month", rb, "EN")
    assert hard_hits("lose 20% in a month", rb, "EN")
    assert hard_hits("Abnehmspritzen", rb, "DE") and hard_hits("zehn Kilos", rb, "DE")


def test_weight_markets_say_clinician_never_doctor():
    # dry run 108: JA lines said 医師 and ES lines "médico" while their back-translations said "clinician"
    rb = rulebook.load(Path(__file__).resolve().parent.parent / "brands/weight/rulebook.yaml")
    assert rulebook.hard_hits("Talk to a doctor from home", rb, "EN") == ["doctor"]
    assert rulebook.hard_hits("Sprich mit einer Ärztin von zu Hause", rb, "DE") == ["ärztin"]
    assert rulebook.hard_hits("自宅から医師に相談", rb, "JA") == ["医師"]
    assert rulebook.hard_hits("Habla con un médico desde casa", rb, "ES") == ["médico"]
    assert rulebook.hard_hits("Start your plan today", rb, "EN") == ["today"]
    for lang in ("DE", "JA", "ES"):
        assert rulebook.hard_hits(rulebook.disclaimer_for(rb, lang), rb, lang) == []
