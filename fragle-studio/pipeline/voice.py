"""Bella voiceover (the approved recipe). Kokoro TTS runs locally: free, no limits, no account.

make_voice(say, out_wav) -> timings dict T (seconds) used by the video template.
say = {"hook": ["First sentence.", "Optional second line."], "notes": ["note one", "note two", "note three"]}
"""
import os, subprocess, tempfile
import numpy as np
import soundfile as sf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "models")
SR = 24000
_kokoro = None
_rubberband = None


def kokoro():
    global _kokoro
    if _kokoro is None:
        from kokoro_onnx import Kokoro
        _kokoro = Kokoro(os.path.join(MODELS, "kokoro-v1.0.onnx"), os.path.join(MODELS, "voices-v1.0.bin"))
    return _kokoro


def has_rubberband():
    """The question lift and the note stretch need ffmpeg's rubberband filter (in the 'full' ffmpeg builds)."""
    global _rubberband
    if _rubberband is None:
        try:
            out = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True).stdout
            _rubberband = " rubberband " in out
        except OSError:
            _rubberband = False
    return _rubberband


def seg(text, speed):
    return kokoro().create(text, voice="af_bella", speed=speed, lang="en-us")[0]


def Z(s):
    return np.zeros(int(s * SR))


def env(a):
    n = int(.01 * SR)
    return np.array([np.sqrt(np.mean(a[i:i + n] ** 2)) for i in range(0, len(a) - n, n)])


def _ffmpeg_af(audio, af):
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = os.path.join(tmp, "in.wav"), os.path.join(tmp, "out.wav")
        sf.write(src, audio, SR)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-af", af, "-ar", str(SR), "-ac", "1", dst], check=True)
        out, _ = sf.read(dst)
    return out


def _after_carrier(e):
    """Index (10 ms frames) where the pause after "Hmm." ends: the first quiet run of 80 ms+ followed by speech."""
    i, n = 10, len(e)
    while i < n:
        if e[i] < .004:
            k = i
            while k < n and e[k] < .004:
                k += 1
            if k - i >= 8 and k < n and max(e[k:]) > .03:
                return k - 1
            i = k
        i += 1
    return None


def note(text, last=False):
    # Each note is a calm list item: "Hmm. <note>," with "Hmm." cut off, so Bella doesn't announce every word.
    a = seg("Hmm. " + text + ("." if last else ","), .85)
    e = env(a)
    j = _after_carrier(e)
    if j is None:  # couldn't find the gap after "Hmm.", so say the note on its own instead
        return seg(text + ("." if last else ","), .85)
    b = a[max(0, int((j - 2) * .01 * SR)):].copy()
    f = int(.01 * SR)
    b[:f] *= np.linspace(0, 1, f)
    # Multi-word notes come out rushed, so slow them (no pitch change) to ~0.45 s of speech per word.
    ev = env(b)
    voiced = np.where(ev > .01)[0]
    if len(voiced) and has_rubberband():
        spoken = (voiced[-1] - voiced[0]) * .01
        want = .45 * len(text.split())
        if .15 < spoken < want:
            b = _ffmpeg_af(b, f"rubberband=tempo={spoken / want:.3f}:pitchq=quality:formant=preserved:smoothing=on")
    return b


def question():
    # "Can you guess it?" with one smooth +25% lift on "it" (the "s" of "guess" ends at 0.61 s).
    q = seg("Can you guess it?", .85)
    if not has_rubberband():
        return q
    up = _ffmpeg_af(q, "rubberband=pitch=1.25:pitchq=quality:formant=preserved")
    up = np.pad(up, (0, max(0, len(q) - len(up))))[:len(q)]
    m = np.clip((np.arange(len(q)) / SR - .605) / .02, 0, 1)
    return q * (1 - m) + up * m


def make_voice(say, out_wav, pop=0):
    """pop: extra seconds of silence after the hook, for a picture flying in (T["pop"] = when it lands)."""
    parts, T = [], {}

    def add(key, audio, gap):
        if key:
            T[key] = round(sum(len(p) for p in parts) / SR, 2)
        parts.extend([audio, Z(gap)])

    parts.append(Z(.25))
    hooks = say["hook"]
    for i, h in enumerate(hooks):
        last = i == len(hooks) - 1
        add("hook" if i == 0 else "hook2", seg(h, .88 if i == 0 else .95), .35 if not last else .6 + pop)
        if last and pop:
            T["pop"] = round((sum(len(p) for p in parts) - int(SR * (.6 + pop))) / SR + .1, 2)
    for i, n in enumerate(say["notes"]):
        add(f"n{i + 1}", note(n, i == 2), .5 if i < 2 else .9)
    add("q", question(), .35)
    add("bub", seg("Drop your guess in the comments!", 1.0), .8)
    add("play", seg("Play every day.", .95), .35)
    add("bio", seg("The link is in the bio.", .95), 0)
    audio = np.concatenate(parts)
    sf.write(out_wav, audio, SR)
    T["dur"] = round(len(audio) / SR + .85, 2)
    return T
