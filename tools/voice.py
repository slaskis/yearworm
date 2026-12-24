#!/usr/bin/env python3
"""Records the lines the game says, with open voice models: Kokoro for English
and Piper (by KBLab, the National Library of Sweden) for Swedish song titles.

Only lines without a recording are made, so this is quick after small changes.
    python3 tools/voice.py --check   # how many are missing (needs only node)
    python3 tools/voice.py           # record them: pip install kokoro-onnx piper-tts soundfile

To change the voice, set VOICE (af_heart, af_bella, am_michael, bm_george, ...).
"""
import hashlib, json, pathlib, re, subprocess, sys, urllib.request

VOICE = "af_heart"
SPEED = 1.08
SWEDISH = "sv_SE-nst-medium"

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "voice"
MODELS = pathlib.Path.home() / ".cache" / "kokoro"
URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
SWEDISH_URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-{SWEDISH}.tar.bz2"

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
    "Luckenbach": "Looken bock", "HUNTR/X": "Huntrix", "Auli'i": "Ow lee ee", "Cravalho": "Cra val yo", "B. J.": "B J", "Ray Parker Jr.": "Ray Parker Junior", "Wan'na": "Wanna",
    "AWESOME!!!": "Awesome", "Do-Re-Mi": "Doh Ray Mee", "Keala": "Kay ah la", "Gaitán": "Guy tahn", "Idina": "Ih deena", "JAY-Z": "Jay Zee", "Dr.": "Doctor", "Ms.": "Miz", "D.R.E.": "D R E", "RUN DMC": "Run D M C", "Anderson .Paak": "Anderson Pack", "Kleerup": "Clear up",
    "C.R.E.A.M.": "Cream", "B.I.G.": "B I G", "The Notorious": "The Notorious", "2Pac": "Two Pock", "O.P.P.": "O P P", "TLC": "T L C",
    "T.R.O.Y.": "Troy", "C.L.": "C L", "N.Y.": "New York", "GZA": "Jizza", "EPMD": "E P M D", "HUMBLE.": "Humble", "INDUSTRY BABY": "Industry Baby",
    "Wu-Tang": "Woo Tang", "SZA": "Sizza", "RAYE": "Ray", "FISHER": "Fisher", "D.A.N.C.E.": "D Eigh N C E", "B.O.T.A.": "Bota", "Y.M.C.A.": "Y M C A",
    "M/A/R/R/S": "Marrs", "deadmau5": "dead mouse", "2 U": "to you", "U2": "You Two", "ZZ Top": "Zee Zee Top", "T. Rex": "Tee Rex", "blink-182": "blink one eighty-two",
    "MGMT": "M G M T", "10cc": "ten C C", "LCD": "L C D", "KC": "K C", "The M.G.'s": "The M G's", "BTO": "B T O", "k.d. lang": "K D Lang", "NSYNC": "In Sync", "Boyz II Men": "Boyz To Men", "Soul II Soul": "Soul To Soul",
    "Sade": "Shah day", "Boney M.": "Boney Em", "Lipps Inc.": "Lips Inc", "Hank Williams Jr.": "Hank Williams Junior", "Tom T.": "Tom T", "C.W.": "C W",
    "José": "Ho zay", "Feliciano": "Feliss ee ahno", "Feliz Navidad": "Feleece Navidahd", "Bublé": "Boo blay", "Céline": "Selleen", "Sinéad": "Shin aid",
    "Monáe": "Mo nay", "Måns Zelmerlöw": "Mawns Selmer luv", "Röyksopp": "Roik sop", "Motörhead": "Motor head", "Robyn": "Robin", "Loreen": "Loreen",
    "Alanis": "Alannis", "Jamie xx": "Jamie Ex Ex", "808 State": "eight oh eight State", "4 Non": "Four Non", "99": "ninety-nine", "'69": "sixty-nine", "93": "ninety-three",
    "1234": "one two three four", "$1000000": "a million dollars", "12/24": "twelve twenty-four", "24K": "twenty-four karat", "50 Cent": "Fifty Cent",
    "greedy": "Greedy", "Icona": "Eekona", "Alvvays": "Always", "On & On": "On and On", "Itgehane": "It geh hah neh", "Mmm Mmm Mmm Mmm": "Hmm hmm hmm hmm",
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
    line = line.replace("&", "and").replace(" + ", " and ").replace("...", "").replace("*", "").replace(" / ", ", ")
    line = re.sub(r"\s*\(", ", ", line).replace(")", ",")
    line = re.sub(r"[,!?.]+,", ",", line).lstrip(", ")
    return re.sub(r"\b(19|20)\d\d\b", year, line)


def swedish(line):
    """'Sommartider, by Gyllene Tider. 1982.' the way a Swede would read it."""
    line = line.replace(", by ", ", med ").replace("KAJ", "Kaj").replace("TV2", "teve två").replace("800°", "åttahundra grader").replace("(", ", ").replace(")", "").replace("!.", ".")
    small = "noll ett två tre fyra fem sex sju åtta nio tio elva tolv tretton fjorton femton sexton sjutton arton nitton".split()
    tens = "_ _ tjugo trettio fyrtio femtio sextio sjuttio åttio nittio".split()

    def words(m):
        hi, lo = divmod(int(m[0]), 100)
        low = "" if lo == 0 else small[lo] if lo < 20 else tens[lo // 10] + (small[lo % 10] if lo % 10 else "")
        return ("tjugohundra" if hi == 20 else "nittonhundra") + " " + low

    return re.sub(r"\b(19|20)\d\d\b", words, line).replace(" .", ".")


LANG = {}  # line -> "en" or "sv", filled in by main()


def file_for(line):
    if LANG.get(line) == "sv":
        return hashlib.sha256(f"{SWEDISH}|{swedish(line)}".encode()).hexdigest()[:12] + ".mp3"
    return hashlib.sha256(f"{VOICE}|{SPEED}|{spoken(line)}".encode()).hexdigest()[:12] + ".mp3"


def save_index(lines):
    index = {l: file_for(l) for l in lines if (OUT / file_for(l)).exists()}
    (OUT / "lines.json").write_text(json.dumps(index, ensure_ascii=False, indent=0) + "\n")


def kokoro():
    from kokoro_onnx import Kokoro

    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        if not (MODELS / name).exists():
            print("downloading", name, flush=True)
            urllib.request.urlretrieve(URL + name, MODELS / "part")
            (MODELS / "part").rename(MODELS / name)
    k = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    lang = "en-gb" if VOICE[0] == "b" else "en-us"
    return lambda line: k.create(spoken(line), voice=VOICE, speed=SPEED, lang=lang)


def piper():
    import tarfile

    import numpy as np
    from piper import PiperVoice

    model = MODELS / f"{SWEDISH}.onnx"
    if not model.exists():
        print("downloading", SWEDISH, flush=True)
        urllib.request.urlretrieve(SWEDISH_URL, MODELS / "part")
        with tarfile.open(MODELS / "part") as t:
            for name in (f"{SWEDISH}.onnx.json", f"{SWEDISH}.onnx"):
                (MODELS / name).write_bytes(t.extractfile(f"vits-piper-{SWEDISH}/{name}").read())
    v = PiperVoice.load(str(model))
    return lambda line: (np.concatenate([c.audio_float_array for c in v.synthesize(swedish(line))]), v.config.sample_rate)


def record(todo, lines):
    import numpy as np
    import soundfile as sf

    MODELS.mkdir(parents=True, exist_ok=True)
    voices = {}
    for i, line in enumerate(todo):
        lang = LANG[line]
        if lang not in voices:
            voices[lang] = piper() if lang == "sv" else kokoro()
        a, rate = voices[lang](line)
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
    LANG.update(json.loads(subprocess.check_output(["node", str(ROOT / "tools" / "lines.mjs")])))
    lines = list(LANG)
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
