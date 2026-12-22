"""Reveal-style Reels (the format that holds viewers best so far).

Hook -> three fast notes while the blurred bottle sharpens -> the answer, said with the name in its own
language -> "Play every day. The link is in the bio." Each Reel also gets one retention tactic
(answer-at-the-end badge, A-D options, fake-out, seamless loop, hard-level badge, short cut, pop-in notes).

build(reel, port, progress) renders library/<id>/video.mp4, poster.jpg and reel.json.
reel needs: id, hook, fid, notes [[name, bg, fg] x3], say_hook, reveal (spoken, with {fr:..}/{it:..} markup),
name, brand, tactic, and for some tactics: choices (3 wrong names), fake / fake_say.
"""
import json, os, re, shutil, subprocess, time, wave
import numpy as np
import soundfile as sf

from . import video

HERE, LIB, WORK, FPS = video.HERE, video.LIB, video.WORK, video.FPS
TACTICS = ["promise", "pick", "fakeout", "loop", "level", "short", "pop", "combo", "motion"]
CTA_LONG, CTA_SHORT = "Play every day. The link is in the bio.", "Link in bio."
LANGS = {"fr": "fr-fr", "it": "it", "es": "es", "de": "de"}
# Spellings espeak gets wrong, written by hand (IPA, as the voice model reads it).
FIX = {"jean paul gaultier": "ʒˈɑ̃ pˈɔl ɡotjˈe", "gaultier": "ɡotjˈe", "hermès": "ɛʁmˈɛs", "hermes": "ɛʁmˈɛs",
       "guerlain": "ɡɛʁlˈɛ̃", "givenchy": "ʒivɑ̃ʃˈi", "lancôme": "lɑ̃kˈom", "lancome": "lɑ̃kˈom"}
MARK = re.compile(r"\{([a-z]+):([^}]*)\}")


def plain(text):
    """'{fr:Sauvage}, by {fr:Dior}!' -> 'Sauvage, by Dior!'"""
    return MARK.sub(lambda m: m.group(2), text)


def _voice():
    from . import voice  # loaded late so the app opens before the voice model is set up
    return voice


def say(text, speed):
    """One Bella line. Parts marked {fr:...}/{it:...} are pronounced in that language, the rest in English."""
    v = _voice()
    if "{" not in text:
        return v.seg(text, speed)
    tok, out = v.kokoro().tokenizer, []
    for part in re.split(r"(\{[a-z]+:[^}]*\})", text):
        if not part:
            continue
        m = MARK.fullmatch(part)
        if m:
            lang, words = m.groups()
            fixed = FIX.get(words.strip().lower())
            out.append(fixed or (words if lang == "ipa" else tok.phonemize(words, LANGS.get(lang, "en-us"))))
        else:
            out.append(tok.phonemize(part, "en-us"))
    ph = re.sub(r"\s+", " ", " ".join(out))
    ph = re.sub(r" ([,.!?])", r"\1", ph).strip()
    return v.kokoro().create(ph, voice="af_bella", speed=speed, is_phonemes=True)[0]


def _trim(a, th=.01):
    idx = np.where(np.abs(a) > th)[0]
    return a[max(0, idx[0] - 240):idx[-1] + 1200] if len(idx) else a


def build_voice(lines, wav):
    """lines: [[key, kind, text, gap]], kind: say | fast | n (quick note) | nl (last quick note) | until."""
    v = _voice()
    SR, Z = v.SR, v.Z
    parts, T = [Z(.08)], {}
    for key, kind, text, gap in lines:
        T[key] = round(sum(len(p) for p in parts) / SR, 2)
        if kind == "until":  # silence until T[text] + gap
            parts.append(Z(max(0, T[text] + gap - T[key])))
            T[key + "_end"] = T[key]
            continue
        a = {"say": lambda: say(text, .95), "fast": lambda: say(text, 1.05),
             "n": lambda: _trim(v.seg(text + ",", 1.0)), "nl": lambda: _trim(v.seg(text + ".", 1.0))}[kind]()
        parts += [a, Z(gap)]
        T[key + "_end"] = round(T[key] + len(a) / SR, 2)
    audio = np.concatenate(parts)
    sf.write(wav, audio, SR)
    T["vo"] = round(len(audio) / SR, 2)
    return T


def music(T, spec, path):
    """Low drone, booms on the hook and the reveal, a bell (or pop) per note, ticks before the answer, chimes."""
    dur = T["dur"]; n = int(dur * 44100); t = np.arange(n) / 44100; rng = np.random.default_rng(5)
    hz = lambda m: 440 * 2 ** ((m - 69) / 12)
    out = np.zeros(n)

    def add(sig, at, g):
        i = int(at * 44100); j = min(n, i + len(sig))
        if 0 <= i < n:
            out[i:j] += sig[:j - i] * g

    env = np.clip(t / .3, 0, 1) * np.clip((dur - t) / .6, 0, 1)
    out += (.5 * np.sin(2 * np.pi * hz(38) * t) + .3 * np.sin(2 * np.pi * hz(45) * t) + .25 * np.sin(2 * np.pi * hz(26) * t)) * env * .22

    def boom(d=1.4):
        k = int(d * 44100); tt = np.arange(k) / 44100; f = 36 + 59 * np.exp(-tt * 9)
        return np.sin(2 * np.pi * np.cumsum(f) / 44100) * np.exp(-tt * 2.6)

    def bell(m, d=1.5):
        k = int(d * 44100); tt = np.arange(k) / 44100
        return (np.sin(2 * np.pi * hz(m) * tt) + .3 * np.sin(4 * np.pi * hz(m) * tt)) * np.exp(-tt * 2.4)

    for at in spec.get("booms", []):
        add(boom(), T[at], 1)
    for at, m in spec.get("bells", []):
        add(bell(m), T[at], .14)
    a, b = spec.get("tick", [None, None])
    if a:
        for k in np.arange(T[a], T[b], .25):
            m = int(.04 * 44100); x = rng.standard_normal(m) * np.exp(-np.arange(m) / 44100 * 140); add(x, k, .05)
    for at in spec.get("pops", []):
        k = int(.12 * 44100); tt = np.arange(k) / 44100
        add(np.sin(2 * np.pi * (900 - 2500 * tt) * tt) * np.exp(-tt * 38) + rng.standard_normal(k) * np.exp(-tt * 120) * .3, T[at], .5)
    for at in spec.get("buzz", []):
        k = int(.5 * 44100); tt = np.arange(k) / 44100
        add((np.sign(np.sin(2 * np.pi * 98 * tt)) * .6 + np.sign(np.sin(2 * np.pi * 104 * tt)) * .4) * np.clip((.5 - tt) / .05, 0, 1), T[at], .32)
    for at in spec.get("chimes", []):
        for d, m in ((0, 74), (.09, 78), (.18, 81), (.27, 86)):
            add(bell(m, 1.8), T[at] + d, .16)
    out = out / max(1e-9, np.max(np.abs(out))) * .8
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(44100)
        w.writeframes((out * 32767).astype("<i2").tobytes())


def plan(reel):
    """The template config + voice lines for the reel's tactic."""
    tac = reel.get("tactic") or "motion"
    names = [n for n, _, _ in reel["notes"]]
    short = tac in ("short", "combo")
    rev = reel["reveal"]
    voice = [["hook", "fast", reel.get("say_hook") or reel["hook"], .08 if short else .15],
             ["a1", "n", names[0], .06 if short else .12], ["a2", "n", names[1], .06 if short else .12],
             ["a3", "nl", names[2], .45 if short else .7]]
    cfg = {"hook": reel["hook"], "unblur": True, "cta": "play", "motion": True,
           "rounds": [{"img": f"/library/_img/{reel['fid']}.jpg", "notes": reel["notes"], "name": reel["name"], "brand": reel["brand"],
                       "keys": ["a1", "a2", "a3"], "rev": "rev"}]}
    mus = {"booms": ["hook", "rev"], "bells": [["a1", 74], ["a2", 77], ["a3", 81]], "tick": ["a3_end", "rev"], "chimes": ["rev"]}
    tail = .6 if short else .8
    if tac in ("pick", "combo") and len(reel.get("choices") or []) >= 3:
        k = reel["fid"] % 4
        opts = list(reel["choices"][:3]); opts.insert(k, reel["name"])
        voice[3][3] = .2 if short else .25
        voice += [["opt", "fast", "A, B, C, or D?", .1], ["wait", "until", "opt_end", 1.2 if short else 1.6]]
        rev = f"It's {'ABCD'[k]}! " + rev
        cfg["opts"] = {"list": opts, "correct": k, "at": "opt"}
        mus["tick"] = ["opt_end", "rev"]
    elif tac == "fakeout" and reel.get("fake"):
        voice[3][3] = .3
        voice += [["fk", "say", f"Obviously, it's {reel.get('fake_say') or reel['fake']}.", .15], ["wr", "fast", "Wrong!", .2]]
        rev = "It's " + rev
        cfg["fake"] = {"name": reel["fake"], "at": "fk", "wrong": "wr", "rev": "rev"}
        mus["buzz"] = ["wr"]; mus["tick"] = ["a3_end", "fk"]
    if tac in ("promise", "combo"):
        cfg["badge"] = {"text": "Answer at the end 👀", "from": 0, "to": "rev"}
    if tac == "level":
        cfg["badge"] = {"text": "LEVEL: IMPOSSIBLE 💀", "from": 0, "to": "rev", "danger": True}
    if tac == "pop":
        cfg["pop"] = True; mus["pops"] = ["a1", "a2", "a3"]; mus["bells"] = []
    voice += [["rev", "say", rev, .25], ["play", "say", CTA_SHORT if short else CTA_LONG, .1]]
    if tac == "loop":
        cfg["loop"] = "play_end"; tail = 1.5
    return cfg, voice, mus, tail


def build(reel, port, progress=lambda step, pct=None: None):
    vid = reel["id"]
    out_dir, work = os.path.join(LIB, vid), os.path.join(WORK, vid)
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(work, exist_ok=True)
    progress("Recording voice")
    video.fetch_image(reel["fid"])
    reel["img"] = f"/library/_img/px-{reel['fid']}.png"
    cfg, lines, mus, tail = plan(reel)
    vo = os.path.join(work, "vo.wav")
    T = build_voice(lines, vo)
    T["dur"] = round(T["vo"] + tail, 2)

    progress("Composing")
    with open(os.path.join(HERE, "reveal.tpl.html"), encoding="utf-8") as f:
        html = f.read().replace("__CFG__", json.dumps(cfg, ensure_ascii=False)).replace("__T__", json.dumps(T))
    with open(os.path.join(work, "comp.html"), "w", encoding="utf-8") as f:
        f.write(html)
    mpath = os.path.join(work, "music.wav")
    music(T, mus, mpath)

    frames = os.path.join(work, "frames")
    shutil.rmtree(frames, ignore_errors=True)
    os.makedirs(frames)
    total = round(T["dur"] * FPS)
    log_path = os.path.join(work, "render.log")
    with open(log_path, "w", encoding="utf-8") as log_file:
        proc = subprocess.Popen([shutil.which("node") or "node", os.path.join(HERE, "render.js"), f"http://127.0.0.1:{port}/work/{vid}/comp.html",
                                 str(T["dur"]), frames], stdout=log_file, stderr=subprocess.STDOUT, cwd=os.path.dirname(HERE))
        while proc.poll() is None:
            progress("Rendering", round(100 * len(os.listdir(frames)) / total))
            time.sleep(1)
    with open(log_path, encoding="utf-8", errors="replace") as f:
        log = f.read()
    if proc.returncode != 0:
        raise RuntimeError("Rendering failed: " + log[-400:])

    progress("Encoding")
    # first frame = hook + blurred bottle already on screen; app cover = all three notes showing
    shutil.copy(os.path.join(frames, f"f{round(.5 * FPS):04d}.png"), os.path.join(frames, "f0000.png"))
    cover = os.path.join(frames, f"f{min(total - 1, round((T['a3'] + .4) * FPS)):04d}.png")  # third note fully in, nothing fading yet
    mp4 = os.path.join(out_dir, "video.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-framerate", str(FPS), "-i", os.path.join(frames, "f%04d.png"), "-i", mpath, "-i", vo, "-filter_complex",
                    f"[2:a]aresample=44100,apad=whole_dur={T['dur']},asplit=2[vo][sc];[1:a][sc]sidechaincompress=threshold=0.02:ratio=8:attack=15:release=350[duck];"
                    "[duck][vo]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.8:level=disabled[a]",
                    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                    "-movflags", "+faststart", "-t", str(T["dur"]), mp4], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", cover, "-vf", "scale=540:-1", "-q:v", "3", os.path.join(out_dir, "poster.jpg")], check=True)
    shutil.rmtree(work, ignore_errors=True)

    reel.update({"T": T, "style": "reveal", "poster_v": 2})
    with open(os.path.join(out_dir, "reel.json"), "w", encoding="utf-8") as f:
        json.dump(reel, f, ensure_ascii=False, indent=1)
    return reel
