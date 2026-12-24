#!/usr/bin/env python3
"""Records the lines the game says, with the open Kokoro voice model.

Only lines without a recording are made, so this is quick after small changes.
    python3 tools/voice.py --check   # how many are missing (needs only node)
    python3 tools/voice.py           # record them: pip install kokoro-onnx soundfile

To change the voice, set VOICE (af_heart, af_bella, am_michael, bm_george, ...).
"""
import hashlib, json, pathlib, re, subprocess, sys, urllib.request

VOICE = "af_heart"
SPEED = 1.08

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "voice"
MODELS = pathlib.Path.home() / ".cache" / "kokoro"
URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"

# Spelled the way they sound. When a name comes out wrong, add it here: its
# recordings are redone because the spelling changed.
SOUNDS = {
    "ABBA": "Abba", "AC/DC": "Eigh C D C", "R.E.M.": "R E M", "PSY": "Sigh", "OutKast": "Out Cast",
    "P.T.A.": "P T A", "U.S.A.": "U S A", "Jeannie C.": "Jeannie C", "Johnny B.": "Johnny B", "Ben E.": "Ben E",
    "Avicii": "Uh vee chee", "Gotye": "Go tee yay", "Beyoncé": "Bee yon say", "Deana": "Deena",
    "Rednex": "Red necks", "good 4 u": "good for you", "TEXAS HOLD 'EM": "Texas Hold Em", "'Til": "Till",
    "Chattahoochee": "Chatta hoochie", "Lil Nas X": "Lil Nahz X", "Mr.": "Mister", "Achy": "Ake ee",
    "Live Like": "Liv Like", "Wichita": "Witcha taw", "Minogue": "Min ohg", "Eminem": "Em in em",
    "Hey Ya!": "Hey Yah", "Shaboozey": "Shuh boozy", "Rodrigo": "Rod reego", "Dasha": "Dah sha",
    "Luckenbach": "Looken bock",
}
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def two(n):
    return ONES[n] if n < 20 else TENS[n // 10] + ("-" + ONES[n % 10] if n % 10 else "")


def year(m):
    hi, lo = divmod(int(m[0]), 100)
    if hi == 20 and lo < 10:
        return "two thousand" + (" and " + ONES[lo] if lo else "")
    return two(hi) + " " + ("hundred" if lo == 0 else "oh " + ONES[lo] if lo < 10 else two(lo))


def spoken(line):
    for a, b in SOUNDS.items():
        line = re.sub(r"(?<!\w)" + re.escape(a) + r"(?!\w)", b, line)
    line = line.replace("&", "and").replace(" + ", " and ").replace("...", "")
    line = re.sub(r"\s*\(", ", ", line).replace(")", ",")
    line = re.sub(r"[,!?]+,", ",", line).lstrip(", ")
    return re.sub(r"\b(19|20)\d\d\b", year, line)


def file_for(line):
    return hashlib.sha256(f"{VOICE}|{SPEED}|{spoken(line)}".encode()).hexdigest()[:12] + ".mp3"


def save_index(lines):
    index = {l: file_for(l) for l in lines if (OUT / file_for(l)).exists()}
    (OUT / "lines.json").write_text(json.dumps(index, ensure_ascii=False, indent=0) + "\n")


def record(todo, lines):
    import numpy as np
    import soundfile as sf
    from kokoro_onnx import Kokoro

    MODELS.mkdir(parents=True, exist_ok=True)
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        if not (MODELS / name).exists():
            print("downloading", name, flush=True)
            urllib.request.urlretrieve(URL + name, MODELS / "part")
            (MODELS / "part").rename(MODELS / name)
    k = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    lang = "en-gb" if VOICE[0] == "b" else "en-us"
    for i, line in enumerate(todo):
        a, rate = k.create(spoken(line), voice=VOICE, speed=SPEED, lang=lang)
        loud = np.abs(a) > 0.01  # every clip equally loud, and no silence around it
        first, last = np.argmax(loud), len(a) - np.argmax(loud[::-1])
        a = a[max(0, first - rate // 50): last + rate // 25]
        a = a * min(0.12 / np.sqrt(np.mean(a**2)), 0.95 / np.max(np.abs(a)))
        a = np.concatenate([a, np.zeros(int(rate * (0.05 if line[-1].isalnum() else 0.16)))])
        tmp = OUT / "part.mp3"
        sf.write(tmp, a, rate, format="MP3", compression_level=0.75)
        tmp.rename(OUT / file_for(line))
        if i % 50 == 0:
            print(f"{i + 1}/{len(todo)} {line}", flush=True)
            save_index(lines)


def main():
    lines = json.loads(subprocess.check_output(["node", str(ROOT / "tools" / "lines.mjs")]))
    todo = [l for l in lines if not (OUT / file_for(l)).exists()]
    if "--check" in sys.argv:
        print(f"missing={len(todo)}")
        return
    if todo:
        record(todo, lines)
    save_index(lines)
    keep = {file_for(l) for l in lines}
    for f in OUT.glob("*.mp3"):
        if f.name not in keep:
            f.unlink()
    print(f"{len(lines)} lines, {len(todo)} new")


if __name__ == "__main__":
    main()
