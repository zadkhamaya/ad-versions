# Media service API

The media service (`media/server.py`, FastAPI) is what n8n calls over the private Docker network. JSON in, JSON out.
Every endpoint is below with one example. Paths in a request are always relative to the data root (`/data` in the
container) and must sit inside `runs/<run_id>/`; the only exception is a render's `music` and `logo`, which may also come
from `brand/` (read-only).

## Files and names

| What | Where |
|---|---|
| Run folder | `runs/<run_id>/` (`run_id`: letters, digits, `-`, `_`, 1 to 64 characters) |
| Finished version | `runs/<run_id>/renders/<version>.mp4`, e.g. `renders/H1_15S_9X16.mp4` |
| Version id | `<hook>_<length>S_<format>`: hook `H1`/`H2`, length `6`/`15`/`30`, format `9X16`/`1X1`/`16X9` (18 in all) |
| B-roll | `runs/<run_id>/broll/<clip>_<w>x<h>.mp4`: `<clip>_1344x768.mp4` (wide, for 16X9 and 1X1) and `<clip>_768x1344.mp4` (tall, for 9X16) |
| Cached voice-over | `runs/<run_id>/vo/<hash>.wav` (one per script; the 18 versions share 6) |
| Frames, sheets | `runs/<run_id>/frames/<clip>_<hash>_<tag>.jpg`; a sheet goes where `out` says |
| Reframe | `runs/<run_id>/reframe.json` (cached suggestions), `runs/<run_id>/reframe.jpg` (the `/reframe` sheet) |
| Package | `runs/<run_id>/package/` (the files renamed by the naming convention, `manifest.json`, `manifest.csv`, `report.md`, `index.html`) |
| Brand inputs | `brand/music.m4a` (the music bed) and `brand/logo.png` (optional) under the data root |

## Errors

| Status | Body | When |
|---|---|---|
| 400 | `{"detail": "path ... is outside runs/"}` | a path outside the run, absolute, or from another run |
| 404 | `{"detail": "no such file: ..."}` | an input file does not exist |
| 409 | `{"detail": "a package for run ... is already being built"}` | a second `/package` for a run that is still building one |
| 422 | `{"detail": ...}` | a bad request (`detail` is a string, or FastAPI's list of `{type, loc, msg}`), or a refusal before any work: beats too short for the edit, a disclaimer that cannot fit the end card, a file without audio |
| 500 | `{"error": "<Type>: <message>"}` | any failure while working. No traceback, no absolute paths. `/render` also sends `"log"` (what it had done), `/package` sends `"folder"` |

The service stays up after a 500. n8n's error branch reads `error`.

## Timeouts

One render at a time by default (`MAX_RENDERS=1`): a second request waits inside the service for the first. Measured on a
2-vCPU box (see `docs/measured.md`) a 6 s version takes about 16 s, a 15 s one about 85 s, a 30 s 16:9 one about 160 s, so
18 versions take about 26 minutes in a row. Set n8n's `/render` timeout to at least 15 minutes, and send renders one at a
time (or raise the timeout to the length of the queue). `/transcribe` takes the same slot. The other endpoints answer in
seconds; `/health` never waits.

## POST /render

Renders one version and writes `renders/<version>.mp4` (a failed or refused render removes any older file of that name).
Fields: `run_id`, `version`, `source` (the clip), `beats` (`name` S1 to S6, `start`, `end` in seconds, `role`, `face`, `x`:
see "Crop position" below), `broll` (`{"slot1": {"wide": path, "tall": path}}`; a missing slot drops that cutaway),
`vo_text` (the approved voice-over script, also what the captions show), `disclaimer` (burned into the end card), `music`,
optional `logo` and `brand`, and optional `voice`: `"runpod"` (default, the RunPod voice job) or `"stub"` (a stand-in for dry
runs: ffmpeg's `flite` filter reads the script, 48 kHz mono; needs no RunPod or R2 environment; Whisper hears it word for word).
The voice cache key includes the mode, the model and its params, so a stub voice is never reused for a real run (or the other way
round), nor a voice made by another model.

**The real voice is VoxCPM2** (the voice endpoint in `VOICE_EN_ENDPOINT` serves it; a speak job with another model name fails). The job
is `model: "voxcpm2"` with exactly `{"seed": 42, "cfg_value": 1.6, "inference_timesteps": 10}`: the worker takes those three
(seed int, cfg_value 1.0 to 3.0, inference_timesteps 1 to 50) and refuses an unknown param. The script is cleaned before the job,
because VoxCPM2 silently skips words inside brackets anywhere in a line and reads a leading `(...)` as a style note (it speaks that
note aloud when it clones from a sample). So **`vo_text` may not contain a bracket character** (`( ) （ ） [ ] { } 【 】 < >`): `/render`
answers 422 with a message saying so, and `POST /lint` with `voice` flags it (below), so the workflow's rewrite-once-then-drop path
handles an LLM line that has one. The cleaning stays as a defence behind that: a leading round or full-width pair is dropped with its
contents (nested ones too), any other pair becomes commas around its words, stray brackets are removed, spaces are collapsed, and a
script that is empty after this fails the version.
`logo` is optional (a PNG; the brand name is drawn as text without it): the workflow passes `brand/logo.png`, the Restfield wordmark
made by `brand/make-logo.sh`.

```json
{"run_id": "r1", "version": "H1_15S_9X16", "source": "runs/r1/source.mp4",
 "beats": [{"name": "S1", "start": 0.2, "end": 4.8, "role": "opener-H1", "face": "centre"}],
 "broll": {"slot1": {"wide": "runs/r1/broll/A_1344x768.mp4", "tall": "runs/r1/broll/A_768x1344.mp4"}},
 "vo_text": "Sleep better tonight.", "disclaimer": "A clinician assesses every request.",
 "music": "brand/music.m4a", "logo": "brand/logo.png"}
```

Answer: `{"file": "runs/r1/renders/H1_15S_9X16.mp4", "log": {...}}`. The log:

- `reasons`: strings for problems that do not stop the render and should fail QA: `b-roll colour`,
  `voice-over X.X s, longer than the Y.Y s before the end card`, `captions from transcript (script alignment failed)`,
  `crop split action in S4 (9X16)` (a beat with `face: "auto"` whose action sits in two places the crop window cannot hold together),
  `crop review in S4 (9X16)` (an auto beat whose window holds under 90 % of the movement and faces: look at it).
- `reframe` (only when a beat had `face: "auto"` and its crop window can move): `{"S4": {"9X16": {"x", "coverage", "faces", "split", "span"}}}`,
  the suggestion that was used for each such beat and format (fields as in `POST /reframe`).
- `voice` (`runpod` or `stub`), `vo_s`, `vo_cached` (true when the voice came from this run's cache), `vo_execution_ms` (the voice job's GPU time, only
  when a job ran and RunPod reported it), `caption_wer` (script against what Whisper heard).
- `segments`, `broll_match` (colour distance before and after the grade), `endcard`, `finish` (loudness measured,
  limiter, room tone: `mixed` or `skipped: ...`, the ffmpeg commands).

### Crop position

A 16:9 source cut to 9:16 (a 608 px band of 1920) or 1:1 (1080 px) needs a window position per beat. Each beat has:

- `face`: `"left"`, `"centre"` (or `"center"`), `"right"`, `"auto"`, or a number from 0 to 1: the window's centre as a
  fraction of the source width. A number that would push the window out of the frame is clamped to the edge; the offset is rounded to
  an even pixel (4:2:0). Default `"centre"`.
- `x`: optional `{"9X16": 0.21, "1X1": 0.4}`, a centre per format; it wins over `face` for that format (even over `"auto"`).
- `"auto"` has the service look at the beat for the format (`media/reframe.py`): motion that survives a blur (film grain is not
  motion) plus detected faces (seen in at least a quarter of the samples, and counted twice as much as all the motion), and the
  window goes where it covers the most, centred on that weight. **Auto follows movement and faces, not meaning: set `x` for a beat whose point is something still.** The
  suggestion is cached in `runs/<run_id>/reframe.json` by source file, beat (name and span) and format, so the other versions
  of a run, and `POST /reframe`, do not read the frames again.

A 16:9 output from a 16:9 source ignores all of it. Anything outside 0 to 1, or an `x` key other than `9X16`/`1X1`, is a 422.

## POST /reframe

Suggested crop windows for the beats of a source clip, and a sheet to look at them. It reads about a dozen frames per beat
(about 3 s a beat on a 1080p clip on the dev box, once; cached after that). It does not take a render slot.
Fields: `run_id`, `source`, `beats` (1 to 12, each `name`, `start`, `end`, as in `/render`; names must differ; a beat's `face` other
than `"auto"`, or its `x`, is a position that was given), `formats` (`["9X16", "1X1"]` by default, or one of them).

```json
{"run_id": "r1", "source": "runs/r1/source.mp4",
 "beats": [{"name": "S1", "start": 0.2, "end": 4.8}, {"name": "S4", "start": 15.2, "end": 19.8, "x": {"9X16": 0.2}}],
 "formats": ["9X16", "1X1"]}
```

Answer: `{"beats": {"S1": {"9X16": {...}, "1X1": {...}}, "S4": {...}}, "sheet": "runs/r1/reframe.jpg"}`. A suggestion is
`{"x": 0.47, "coverage": 0.99, "faces": [0.49], "split": false, "review": false, "span": [0.46, 0.53]}`:

- `x`: where the window's centre should be (fraction of the width); the number to send as `face` or `x`.
- `coverage`: the share of the motion and faces the window holds (1.0 for a still shot with no face, which is also `x` 0.5).
- `faces`: the x centres of the faces found.
- `split`: true when the action sits in two clusters with a gap between them (at least 25 % of it on each side of a gap of
  10 % of the width holding under 3 %) and the window covers under 85 %. `/render` adds the reason `crop split action in S4 (9X16)`.
- `review`: true when `coverage` is under 0.90: the window misses part of the movement or faces, so look at the sheet. `/render` adds
  the reason `crop review in S4 (9X16)`. Auto follows movement and faces, not meaning: set `x` for a beat whose point is something still.
- `span`: the 10 to 90 % range of the action, as fractions of the width.

A position that was given comes back as `{"x": 0.5, "set": true}` (the window's centre as it will be cropped). The sheet has one
row per beat, 640 px wide: the beat's middle frame, the 9:16 window outlined in yellow and the 1:1 window in cyan, the beat name,
a label per box (`9X16 x0.17`, or `9X16 set 0.50`), `SPLIT` in red on a split beat and `REVIEW` in orange on a beat to review. Beats must end inside the clip (422).

## POST /check

Technical QA of a finished file. Give `version` (`H1_15S_9X16`), or `length_s` and `fmt` (both together with a version must agree).

```json
{"file": "runs/r1/renders/H1_15S_9X16.mp4", "version": "H1_15S_9X16"}
```

Answer: `{"passed": true, "reasons": [], "measured": {"length_s": 15.0, "size": "1080x1920", "fps": "24/1", "lufs": -14.0, "tp": -4.2, ...}}`.
Each failing check adds one short reason (length, size, frame rate, pixel format, codecs, loudness, true peak).

## POST /transcribe

Whisper transcript of an audio or video file, and the banned words found in it (the rulebook's list). With `script` (the
approved voice-over text) it is the final-audio check; `version` is optional and only checked for validity. Optional `hotwords` (1 to
300 characters): names the model should expect (brand, product), handed to faster-whisper's `hotwords`. Never put the script
there: the check must stay independent of what it checks. With hotwords, a run of transcript words whose letters, joined, spell a
hotword (comma or line separated list, case and punctuation ignored) counts as that one word before the word error rate is
computed ("rest field helps" against "Restfield helps" gives 0): Whisper splits a made-up name. Without hotwords it stays an error.

```json
{"file": "runs/r1/renders/H1_15S_9X16.mp4", "script": "Sleep better tonight.", "version": "H1_15S_9X16"}
```

Answer: `{"text": "sleep better tonight", "banned": [], "wer": 0.0, "passed": true, "reasons": []}`. `wer` is the word error
rate (numbers, contractions and punctuation do not count); `passed` is `wer` at most 0.15 and no banned word. Without
`script` the answer is `{"text": ..., "banned": [...]}`. A file without an audio stream is a 422. `script` must be left out when there is none: an empty string is a 422.

## POST /frames

Stills from a video: `n` evenly spaced frames (1 to 12), or `at`: a list of seconds, or `"last"`.

```json
{"file": "runs/r1/renders/H1_15S_9X16.mp4", "n": 3}
```

Answer: `{"files": ["runs/r1/frames/H1_15S_9X16_3fa2b1_n1.jpg", ...]}`. The name carries a short hash of the input path, so
two clips with the same name in different folders do not overwrite each other.

## POST /sheet

A contact sheet (6 x 3 JPEG, one frame per file, labelled with the file name) of up to 18 files. A file that is missing or
unreadable (a failed render) gets a "no frame" cell instead of failing the sheet. Optional `status`: one entry per file,
`"pass"`, `"fail"` or `null`; a marked cell gets a green or red outline and a PASS or FAIL badge (a "no frame" cell too).

```json
{"files": ["runs/r1/renders/H1_6S_1X1.mp4", "runs/r1/renders/H1_15S_9X16.mp4"], "out": "runs/r1/sheet.jpg"}
```

Answer: `{"file": "runs/r1/sheet.jpg"}`.

## POST /package

Builds the handover package from the approved versions and, with `upload` true (the default), uploads it to R2 and returns a
7-day link. `upload: false` builds the folder only (the dry run). Each approved item's `file` must be
`runs/<run_id>/renders/<version>.mp4` (its name must equal its `version`). `v` (1 to 99, default 1) is the V number in the
renamed file; n8n raises it when the same name is rendered again. `run.disclaimer` is the text burned into the end card and
goes into the manifest; when absent the rulebook's is used. Optional `run` fields for the report: `mode` (one line: what was
stand-in, or "live"), `review_ready_at` (tz-aware, between the two times: when the run reached its review; gives the "machine time to
review-ready" line next to the total), `review_note` (the reviewer's general note), and `link` / `cta` for the Meta CSV. An
approved item may carry `note` (the reviewer's note: on a version that failed QA it is the reason it was approved anyway, and the
report prints "approved over QA: <reasons> — <note>"). The report shows its times in Asia/Jakarta (+07:00) and the cost per asset
with three decimals below a cent; the JSON keeps four (`cost_per_asset_usd`, plus `machine_min` when given). `qa` per approved version is `{"passed", "reasons"}` as merged
below.

```json
{"run_id": "r1", "upload": false,
 "run": {"brand": "Restfield", "campaign": "SleepLaunch", "started_at": "2026-11-22T01:00:00Z", "finished_at": "2026-11-22T01:45:00Z",
         "gpu_minutes": 30, "gpu_rate_usd_h": 0.8, "voice_usd": 0.1, "llm_usd": 0.1,
         "disclaimer": "A clinician assesses every request.", "link": "https://example.com", "cta": "Learn More"},
 "approved": [{"version": "H1_6S_1X1", "file": "runs/r1/renders/H1_6S_1X1.mp4", "hook_text": "...", "script": "...", "v": 1,
               "qa": {"passed": true, "reasons": []}, "approver": "name", "approved_at": "2026-11-22T01:40:00Z"}],
 "rejected": [{"version": "H1_30S_16X9", "note": "voice clipped the last word"}]}
```

Answer: `{"folder": "runs/r1/package", "files": ["RESTFIELD_SLEEPLAUNCH_H1_6S_1X1_EN_V01.mp4"], "report": {"assets": 1, "cost_per_asset_usd": 0.3, "turnaround_min": 45}, "link": "https://..."}`
(`link` only with `upload`). Both timestamps need a time zone and `finished_at` must not be before `started_at`. A second
`/package` for the same run while one is building or uploading is a 409 (the lock is held through the upload).

### How `qa` is merged for each version

`qa.reasons` is the concatenation of the reasons of the three checks, `qa.passed` is true only when that list is empty:

1. the `/render` log's `reasons`,
2. `/check`'s `reasons` (a `passed: false` with no reason is not possible: every failing check adds one),
3. `/transcribe`'s `reasons` for the final-audio check (when it ran with `script`),
4. n8n's own check of the end card: the disclaimer read back from the last frame (`/frames` `at: "last"` and a vision model) compared with the
   rulebook's text, ignoring case, spacing and punctuation.

A version that fails with no reason of its own is given one (n8n adds "QA failed with no reason given"), so a failure is never silent.

## POST /run

Creates `runs/<run_id>/` and `runs/<run_id>/broll/` (safe to repeat). n8n's file nodes write only into a folder that already
exists, so the first step of a run asks for it here before the source clip is written.

```json
{"run_id": "r1"}
```

Answer: `{"folder": "runs/r1"}`. A `run_id` outside letters, digits, `-`, `_` (1 to 64 characters) is a 422.

## GET /rulebook, GET /edit, POST /lint

- `GET /rulebook` returns the brand rulebook: `brand`, `disclaimer`, `claims`, `shots`, `banned_words`, `banned_media`,
  `look_fallback`, `tone`, `category`, `markets` (per language: `banned`, `disclaimer`) and `brand_dir`, the `BRAND_DIR` it was
  read from (`brand` when unset). n8n pastes these into the script prompts, and stops a run whose form Brand folder is not
  `brand_dir` or whose ticked market has no disclaimer.
- `GET /edit` returns `config/edit.yaml`: `endcard_s`, `cutaway_s`, `broll_match` and, per hook, the beats and b-roll slots of
  each length. JSON keys are strings, so the lengths come as `"6"`, `"15"`, `"30"`.
- `POST /lint` checks texts against the banned words (whole words, a phrase matches across spaces, line breaks and hyphens):
  `{"texts": ["This will cure you", "A calm night"]}` gives `{"hits": [["cure"], []]}`, one list per text. With `voice`, one boolean per
  text (a different length is a 422), a text flagged `true` is a spoken line, and any bracket character in it, `( ) ( ) [ ] { } 【 】 < >`
  (full-width too), adds the hit `brackets`: `{"texts": ["Sleep (really) better"], "voice": [true]}` gives `{"hits": [["brackets"]]}`.

## GET /markets

The version matrix per market, from `config/markets.yaml`: `{"EN": {"lengths": [6, 15, 30], "formats": ["9X16", "1X1", "16X9"]},
"DE": {"lengths": [15], "formats": ["9X16", "1X1"]}, ...}`. n8n builds the render plan from it. A version id outside this matrix
(`H1_6S_9X16_DE`) is a 422 on `/render`, `/fit`, `/transcribe` and `/package`.

## POST /fit

Voices one line before any render and says whether it fits its slot. The voice-over is cached per run, so `/render` reuses it.

```json
{"run_id": "r1", "version": "H1_15S_9X16_DE", "vo_text": "Hallo zusammen.", "voice": "runpod"}
```

Answer: `{"version", "vo_s", "budget_s", "ratio", "verdict", "cached", "readback"}`. `budget_s` is the length minus the end card;
`ratio` = `vo_s / budget_s`; `verdict` is `fits` (ratio at most 1.0), `tempo` (at most 1.08: `/render` speeds the voice up, never past
1.08) or `long`. With the real voice, Whisper reads the line back in the version's language (the brand name as hotword) and checks it
against `vo_text` with the `/transcribe` rule; on a miss the line is voiced once more with another seed. `readback` is `ok`, `retake`
(the second take passed and is the one `/render` uses), `miss` (both failed; n8n drops the line) or `skipped` (stand-in voice, or
Whisper failed). `vo_text` with a bracket is a 422.

## GET /health

`{"ok": true}`. It answers even while renders are queued.
