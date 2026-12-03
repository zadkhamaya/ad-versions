"""package.py — the handover package of a run (spec §8): approved versions renamed by the naming convention, manifest.json,
manifest.csv in the Meta bulk-import layout (columns from config/meta_columns.yaml), report.md, a plain index.html; and the
upload of that folder to R2 with a 7-day link."""
import csv
import html
import json
import mimetypes
import os
import re
import shutil
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import yaml

from media import naming, rulebook, voice

ROOT = Path(__file__).resolve().parent.parent
LINK_TTL_S = 7 * 24 * 3600
PLACEMENTS = {"9X16": "Reels/Stories", "1X1": "Feed", "16X9": "In-stream"}
FORMULA = "(gpu_minutes/60 × rate + voice + LLM) ÷ approved"
EXTRAS = ("manifest.csv", "manifest.json", "report.md")
_FORMULA = ("=", "+", "-", "@", "\t", "\r")


def _columns() -> list[dict]:
    return yaml.safe_load((ROOT / "config" / "meta_columns.yaml").read_text())["columns"]


def _cell(col: dict, run: dict, item: dict, name: str, fmt: str) -> str:
    src = col["source"]
    if src == "ad_set":
        val = f"{naming._part(run['campaign'])}_{fmt}"
    elif src == "ad_name":
        val = name.removesuffix(".mp4")
    elif src == "file":
        val = name
    elif src.startswith("run."):
        val = run.get(src[4:])
    elif src.startswith("item."):
        val = item.get(src[5:])
    else:
        raise ValueError(f"meta_columns.yaml: column {col['name']!r} has an unknown source {src!r}")
    val = str(val) if val not in (None, "") else str(col.get("default", ""))
    if val[:1] in _FORMULA:                  # a spreadsheet would run it as a formula
        raise ValueError(f"{name}: {col['name']} starts with {val[:1]!r}, which a spreadsheet reads as a formula")
    return val


def turnaround_min(run: dict) -> float:
    """Minutes from started_at to finished_at (ISO 8601, both with a time zone, finished not before started); ValueError otherwise."""
    start, end = (datetime.fromisoformat(run[k]) for k in ("started_at", "finished_at"))
    if start.utcoffset() is None or end.utcoffset() is None:
        raise ValueError("started_at and finished_at need a time zone (e.g. 2026-11-22T01:00:00Z)")
    if end < start:
        raise ValueError("finished_at is before started_at")
    return (end - start).total_seconds() / 60


JAKARTA = timezone(timedelta(hours=7))       # the report shows every time in one zone (Asia/Jakarta has no DST)


def _aware(run: dict, key: str) -> datetime:
    t = datetime.fromisoformat(run[key])
    if t.utcoffset() is None:
        raise ValueError(f"{key} needs a time zone (e.g. 2026-11-22T01:00:00Z)")
    return t


def machine_min(run: dict):
    """Minutes from started_at to review_ready_at (when the run waited for review), or None; it must lie between the two other times."""
    if not run.get("review_ready_at"):
        return None
    start, ready, end = _aware(run, "started_at"), _aware(run, "review_ready_at"), _aware(run, "finished_at")
    if not start <= ready <= end:
        raise ValueError("review_ready_at must lie between started_at and finished_at")
    return (ready - start).total_seconds() / 60


def _jakarta(iso: str) -> str:
    return datetime.fromisoformat(iso).astimezone(JAKARTA).isoformat(timespec="seconds")


def _money(x: float) -> str:
    """A cost per asset: cents from a cent up, three decimals below that, '< $0.001' for a tiny one, '$0.00' for none."""
    if x >= 0.01 or x == 0:
        return f"${x:.2f}"
    return f"${x:.3f}" if x >= 0.001 else "< $0.001"


def _one_line(text) -> str:
    """User text for report.md: one line, no markup."""
    return re.sub(r"\s+", " ", str(text)).strip().replace("<", "&lt;")


def _qa_line(qa, note="") -> str:
    """QA of an approved file: a pass (with the reviewer's note if there is one), or what it failed on and why it was approved anyway."""
    note = _one_line(note) if note else ""
    if not qa:
        return "no QA result" + (f"; note: {note}" if note else "")
    if qa.get("passed"):
        return "QA passed" + (f"; note: {note}" if note else "")
    return "approved over QA: " + _one_line("; ".join(qa.get("reasons") or ["no reason given"])) + f" \u2014 {note or 'no note'}"


def _index(names: list[str], href=lambda n: n) -> str:
    rows = "\n".join(f'<li><a href="{html.escape(href(n), quote=True)}">{html.escape(n)}</a></li>' for n in names)
    return ('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n'
            '<title>Handover package</title>\n<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 16px}'
            'li{margin:.3rem 0;word-break:break-all}</style></head>\n'
            f"<body><h1>Handover package</h1>\n<ul>\n{rows}\n</ul></body></html>\n")


def _report(run: dict, rows: list[dict], rejected: list[dict], summary: dict, markets=None) -> str:
    cost = summary["cost_per_asset_usd"]
    span = f"({_jakarta(run['started_at'])} to {_jakarta(run['finished_at'])})"
    turn = (f"machine time to review-ready {summary['machine_min']:g} min; total including review {summary['turnaround_min']:g} min {span}"
            if summary.get("machine_min") is not None else f"{summary['turnaround_min']:g} min {span}")
    out = [f"# Run report: {run['brand']} {run['campaign']}", "",
           f"- Assets per shoot: {summary['assets']}",
           f"- Cost per asset: {'n/a (nothing approved)' if cost is None else _money(cost)}",
           f"  - {FORMULA}; GPU {run['gpu_minutes']:g} min at ${run['gpu_rate_usd_h']:g}/h, voice-over ${run['voice_usd']:.2f}, LLM ${run['llm_usd']:.2f}"]
    if run.get("mode"):
        out.append(f"- Mode: {_one_line(run['mode'])}")
    out += [f"- Turnaround: {turn}"]
    if markets:
        out += ["", "## By market", "",
                "The run shares one pod and one LLM bill; each market carries its share of the total cost by its share of the assets.", "",
                "| Market | Assets | Cost per asset |", "|---|---|---|"]
        out += [f"| {m['market']} | {m['assets']} | {_money(m['cost_per_asset_usd'])} |" for m in markets]
    out += ["", "## Approved", ""]
    out += [f"- {r.get('path', r['file'])} ({r['version']}), {_qa_line(r['qa'], r.get('note'))}; approved by {_one_line(r['approver']) or 'n/a'} at {_one_line(r['approved_at']) or 'n/a'}" for r in rows] or ["- none"]
    out += ["", "## Rejected", ""]
    out += [f"- {_one_line(x['version'])}: {_one_line(x.get('note') or 'no note')}" for x in rejected] or ["- none"]
    if run.get("review_note"):
        out += ["", "## Reviewer note", "", f"- {_one_line(run['review_note'])}"]
    return "\n".join(out) + "\n"


def build(run: dict, approved: list[dict], rejected: list[dict], out_dir: Path) -> dict:
    """Build the package and return {"folder", "files", "report": {...}}. The renders are copied, never moved. The folder is built
    beside out_dir and renamed into place, so out_dir holds this build's files only (a retry replaces the last build) and a failed
    build leaves the old one. Each item's `v` (default 1) is its V number: the files of one build are unique (one per version), and each build starts over."""
    out_dir = Path(out_dir)
    out_dir.parent.mkdir(parents=True, exist_ok=True)
    versions = [a["version"] for a in approved]
    dup = sorted({v for v in versions if versions.count(v) > 1})
    if dup:
        raise ValueError(f"duplicate approved version(s): {', '.join(dup)}")
    summary_min = round(turnaround_min(run), 1)
    ready_min = machine_min(run)
    groups = {}
    for a in approved:
        groups.setdefault(naming.version_lang(a["version"]), []).append(a)
    multi = len(groups) > 1
    rb = None
    lang_market = {v: k for k, v in naming.MARKETS.items()}

    def disclaimer_of(lang):
        nonlocal rb
        if lang == "EN" and run.get("disclaimer"):
            return run["disclaimer"]                  # the one burned into the end card
        if rb is None:
            rb = rulebook.load(rulebook.brand_dir() / "rulebook.yaml")
        return rulebook.disclaimer_for(rb, lang)

    tmp = Path(tempfile.mkdtemp(prefix=f".{out_dir.name}.tmp-", dir=out_dir.parent))
    try:
        cols = _columns()
        rows, per_lang = [], {}
        for lang in (groups or {run.get("lang", "EN"): []}):
            folder = tmp / lang if multi else tmp
            folder.mkdir(exist_ok=True)
            disclaimer = disclaimer_of(lang)
            lrows = []
            for a in groups.get(lang, []):
                hook, length_s, fmt = naming.parse_version(a["version"])
                if a.get("length_s") not in (None, length_s) or a.get("fmt") not in (None, fmt):
                    raise ValueError(f"{a['version']}: length_s/fmt {a.get('length_s')}/{a.get('fmt')} disagree with the version")
                name = naming.version_name(run["brand"], run["campaign"], hook, length_s, fmt, lang, a.get("v", 1))
                shutil.copy2(a["file"], folder / name)
                lrows.append({"version": a["version"], "file": name, "hook": a["hook_text"], "script": a["script"], "length_s": length_s,
                              "format": fmt, "placement": PLACEMENTS[fmt], "synthetic_media": "yes", "market": lang_market[lang], "language": lang,
                              "script_back_translation": a.get("back_translation", ""), "disclaimer": disclaimer,
                              "qa": a.get("qa"), "note": a.get("note", ""), "approver": a.get("approver", ""),
                              "approved_at": a.get("approved_at", ""), "path": f"{lang}/{name}" if multi else name, "_item": a})
            with (folder / "manifest.csv").open("w", encoding="utf-8", newline="") as f:
                w = csv.writer(f, quoting=csv.QUOTE_MINIMAL)
                w.writerow([c["name"] for c in cols])
                for r in lrows:
                    w.writerow([_cell(c, run, r["_item"], r["file"], r["format"]) for c in cols])
            (folder / "manifest.json").write_text(
                json.dumps({"brand": run["brand"], "campaign": run["campaign"],
                            "files": [{k: v for k, v in r.items() if k not in ("_item", "path")} for r in lrows]}, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8")
            rows += lrows
            per_lang[lang] = lrows
        total = run["gpu_minutes"] / 60 * run["gpu_rate_usd_h"] + run["voice_usd"] + run["llm_usd"]
        summary = {"assets": len(rows), "cost_per_asset_usd": round(total / len(rows), 4) if rows else None, "turnaround_min": summary_min}
        if ready_min is not None:
            summary["machine_min"] = round(ready_min, 1)
        markets = None
        if multi:                     # the run shares one pod and one LLM bill: a market's share of it is its share of the assets
            markets = [{"lang": lang, "market": lang_market[lang], "assets": len(lr),
                        "cost_per_asset_usd": round(total * (len(lr) / len(rows)) / len(lr), 4)} for lang, lr in per_lang.items()]
            summary["markets"] = {m["lang"]: {"assets": m["assets"], "cost_per_asset_usd": m["cost_per_asset_usd"]} for m in markets}
        (tmp / "report.md").write_text(_report(run, rows, rejected, summary, markets), encoding="utf-8")
        listing = [r["path"] for r in rows]
        if multi:
            listing += [f"{lang}/{x}" for lang in per_lang for x in ("manifest.csv", "manifest.json")] + ["report.md"]
        else:
            listing += list(EXTRAS)
        (tmp / "index.html").write_text(_index(listing), encoding="utf-8")
        if out_dir.exists():
            shutil.rmtree(out_dir)
        os.replace(tmp, out_dir)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return {"folder": str(out_dir), "files": [r["path"] for r in rows], "report": summary}


def s3_client_from_env():
    return voice.r2_from_env().client


def upload(out_dir: Path, bucket: str, prefix: str, client=None) -> str:
    """Upload the files of the package (its videos per manifest.json, and the manifests and report) to bucket/prefix/ and return a 7-day presigned link to index.html.
    A presigned URL signs one object, so the uploaded index.html is written after the others, with their signed URLs."""
    out_dir = Path(out_dir)
    client = client or s3_client_from_env()
    prefix = prefix.strip("/")
    key = lambda n: f"{prefix}/{n}" if prefix else n

    def ctype(n):
        return mimetypes.guess_type(n)[0] or "application/octet-stream"

    # only this build's own files (manifest.json lists the videos), never whatever else sits in the folder
    if (out_dir / "manifest.json").exists():
        names = [f["file"] for f in json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))["files"]] + list(EXTRAS)
    else:                                            # one folder per market: their manifests list the videos
        names = ["report.md"]
        for d in sorted(p for p in out_dir.iterdir() if p.is_dir() and (p / "manifest.json").exists()):
            names += [f"{d.name}/{f['file']}" for f in json.loads((d / "manifest.json").read_text(encoding="utf-8"))["files"]]
            names += [f"{d.name}/manifest.csv", f"{d.name}/manifest.json"]
    urls = {}
    for n in names:
        client.upload_file(str(out_dir / n), bucket, key(n), ExtraArgs={"ContentType": ctype(n)})
        urls[n] = client.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key(n)}, ExpiresIn=LINK_TTL_S)
    with tempfile.TemporaryDirectory() as tmp:
        index = Path(tmp) / "index.html"
        index.write_text(_index(names, href=urls.__getitem__), encoding="utf-8")
        client.upload_file(str(index), bucket, key("index.html"), ExtraArgs={"ContentType": "text/html; charset=utf-8"})
    return client.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key("index.html")}, ExpiresIn=LINK_TTL_S)
