"""whisper.py — word timings and transcripts from faster-whisper (CPU, small model, int8), loaded once per process."""
import os
import threading

from faster_whisper import WhisperModel

LANG_CODES = {"EN": "en", "DE": "de", "JA": "ja", "ES": "es"}
_models = {}                  # model size -> loaded model
_lock = threading.Lock()      # two first requests at once must not load two models


def _size(language):
    return os.environ.get(f"WHISPER_MODEL_{language.upper()}", "small")


def _get(language="en"):
    size = _size(language)
    with _lock:
        if size not in _models:
            _models[size] = WhisperModel(size, device="cpu", compute_type="int8")
        return _models[size]


def words(wav, language="en") -> list[dict]:
    """[{"w", "start", "end"}] for every spoken word in the file, in order."""
    segments, _info = _get(language).transcribe(str(wav), language=language, word_timestamps=True)
    return [{"w": w.word.strip(), "start": float(w.start), "end": float(w.end)}
            for seg in segments for w in (seg.words or []) if w.word.strip()]


def text(path, hotwords=None, language="en") -> str:
    """The transcript of an audio or video file as one line. `hotwords`: words the model should expect (names), faster-whisper's own
    hint; never the script the transcript is compared with."""
    kw = {"hotwords": hotwords} if hotwords else {}
    segments, _info = _get(language).transcribe(str(path), language=language, **kw)
    return " ".join(seg.text.strip() for seg in segments if seg.text.strip())


def preload():
    """Load the model now (PRELOAD_WHISPER=1 at startup), so the first render does not pay the download/load inside its slot."""
    _get("en")
