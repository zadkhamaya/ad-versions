#!/usr/bin/env bash
# build-source.sh OUT.mp4 S1.mp4:IN:OUT S2.mp4:IN:OUT ... — trims each Pexels clip, retimes to 24 fps (frames dropped or repeated, no blends),
# scales/crops to 1920x1080, matches each clip's colour to the first (per-channel mean/spread, as media/match.py), concatenates.
# A spec may be a bare file (no :IN:OUT): used whole (e.g. a clip already trimmed).
# Env: PY=python with numpy (default python3); TRIM_ONLY=1 -> OUT is a directory, receives c01.mp4.. after trim/retime/scale, no grade.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
PY=${PY:-python3}
out=$1; shift
tmp=$(mktemp -d)
i=0
for spec in "$@"; do
  IFS=: read -r f a b <<<"$spec"
  i=$((i+1))
  seek=(); [ -n "${a:-}" ] && seek=(-ss "$a" -to "$b")
  ffmpeg -v error -y ${seek[@]+"${seek[@]}"} -i "$f" -an \
    -vf "fps=24,scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1" \
    -c:v libx264 -crf 14 -pix_fmt yuv420p "$tmp/c$(printf %02d $i).mp4"
done
if [ "${TRIM_ONLY:-0}" = 1 ]; then mkdir -p "$out"; cp "$tmp"/c*.mp4 "$out"/; rm -rf "$tmp"; exit 0; fi
"$PY" - "$tmp" "$i" "$root" <<'PY'
import sys, subprocess, pathlib
sys.path.insert(0, sys.argv[3])
from media import match
d, n = pathlib.Path(sys.argv[1]), int(sys.argv[2])
ref = match.stats(str(d / "c01.mp4"), 0.5, 2.0)
for k in range(2, n + 1):
    src = d / f"c{k:02d}.mp4"
    vf = match.transfer_filter(match.stats(str(src), 0.5, 2.0), ref, grain=0, sharpen=0)   # colour only; grain is the b-roll's job
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf", vf, "-c:v", "libx264", "-crf", "14",
                    "-pix_fmt", "yuv420p", str(d / f"g{k}.mp4")], check=True)
    (d / f"g{k}.mp4").replace(src)
PY
printf "file '%s'\n" "$tmp"/c*.mp4 > "$tmp/list.txt"
ffmpeg -v error -y -f concat -safe 0 -i "$tmp/list.txt" -c copy "$out"
rm -rf "$tmp"
