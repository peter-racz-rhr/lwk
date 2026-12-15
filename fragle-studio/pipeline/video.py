"""Turns a reel spec into a finished 1080x1920 Reel: voice, music, frames, encode.

The spec (saved as reel.json next to the video):
  id, hook (HTML, optional <span id="h2"> second line), hfs (hook font size), fid (perfume id), img,
  notes [[name, bg, text colour] x3], say {hook: [...], notes: [...]}, caption, answer, T (timings).
"""
import json, os, shutil, subprocess, sys, urllib.request
from html import escape


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HERE = os.path.join(ROOT, "pipeline")
LIB = os.path.join(ROOT, "library")
IMG = os.path.join(LIB, "_img")
WORK = os.path.join(ROOT, "work")
FPS = 30

# Note colours, Fragrantica-style. Unknown notes use the colour Claude suggests, then a neutral fallback.
PALETTE = {
    "grapefruit": "#f6a6a0", "ginger": "#d9b25a", "incense": "#8f8f8f", "lavender": "#a98bd6", "violet leaf": "#5f8f3a",
    "leather": "#6b4128", "aldehydes": "#e8eef7", "iris": "#8c7fc2", "sandalwood": "#c98d5a", "cinnamon": "#d0451b",
    "vanilla": "#fff2c4", "pink pepper": "#e8607e", "coffee": "#5a3a22", "apple": "#b8d84a", "sage": "#8fa98a",
    "tonka bean": "#c9a27a", "cardamom": "#9bbb6c", "vetiver": "#6f7b3c", "black currant": "#4b2a5a", "pineapple": "#f2d43a",
    "birch": "#8a7560", "coconut": "#f4efe4", "jasmine": "#f6f3d8", "almond": "#e3c9a0", "cotton candy": "#f7b6d2",
    "honey": "#f0b23a", "patchouli": "#7a5c3a", "bergamot": "#f3e22c", "black pepper": "#3a3a3a", "pear": "#d8e27a",
    "musk": "#e7dfe9", "lime": "#9ad23a", "sea notes": "#45c3e6", "white musk": "#f1eef3", "osmanthus": "#f2a54a",
    "tobacco leaf": "#8a5a2b", "tobacco": "#8a5a2b", "cacao": "#6b3f26", "dried fruits": "#a5482f", "kiwi": "#8cc63f",
    "white chocolate": "#f3ead6", "praline": "#b98652", "cedar": "#a0703f", "lemon": "#f7ec4a", "bamboo": "#9cc77a",
    "orange": "#f3a43a", "rose": "#e0507a", "tuberose": "#f5f0e6", "truffle": "#4a3b30", "orchid": "#c86bc0",
    "chocolate": "#5b3420", "cypress": "#3f6b4a", "cashmere wood": "#c7a98a", "lily-of-the-valley": "#eef5e0",
    "tea": "#a8b46a", "saffron": "#d8622a", "amberwood": "#c8822a", "fir resin": "#3f5a3a", "orange blossom": "#fbf1d8",
    "caramel": "#c07a2a", "benzoin": "#a8764a", "whipped cream": "#fbf6ee", "plum": "#6a2a55", "pepper": "#9bc94d",
    "amber": "#c86a1a", "mint": "#337d6c", "ambroxan": "#7b5a3c", "blood mandarin": "#f3e22c", "mandarin orange": "#f3a43a",
    "pomegranate": "#fb5b33", "mahogany": "#7b5a3c", "sea water": "#45c3e6", "neroli": "#f6e7b0", "ylang-ylang": "#f2d06b",
    "peach": "#f7b37e", "raspberry": "#d9365b", "cherry": "#b3182f", "strawberry": "#e8384f", "melon": "#c4e39a",
    "oud": "#4f3524", "agarwood (oud)": "#4f3524", "labdanum": "#8a5a3c", "oakmoss": "#5e6b3a", "geranium": "#e4738a",
    "juniper berries": "#4f6b8a", "rosemary": "#5f8a5a", "licorice": "#2f2a2a", "gardenia": "#f4f1e6", "freesia": "#f0d9e8",
    "magnolia": "#f6e6ee", "peony": "#f3a6c0", "litchi": "#f2c6c9", "lotus": "#f2a8c8", "violet": "#7b5ab0",
    "cucumber": "#b5d99c", "green apple": "#9bd45a", "rhubarb": "#d95d6f", "watermelon": "#f06b7a", "nutmeg": "#a0663a",
    "clove": "#6b3a2a", "pistachio": "#a8c27a", "hazelnut": "#a8774a", "rum": "#8a4a2a", "smoke": "#6f6f6f",
}


def text_on(hex_colour):
    h = hex_colour.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    lum = .2126 * r + .7152 * g + .0722 * b
    return "#141414" if lum > .5 else "#fff"


def note_colour(name, suggested=None):
    c = PALETTE.get(name.lower())
    if not c and suggested and len(suggested) == 7 and suggested.startswith("#"):
        c = suggested
    return c or "#b9a58f"


def hook_html(line1, line2=None):
    h = escape(line1)
    if line2:
        h += f'<br><span id="h2">{escape(line2)}</span>'
    return h


def hook_size(line1, line2=None):
    n = len(line1) + (len(line2) + 1 if line2 else 0)
    return 128 if n <= 36 else 116 if n <= 52 else 104


def fetch_image(fid):
    """Downloads the bottle photo and makes the pixelated, blurred version shown in the video."""
    os.makedirs(IMG, exist_ok=True)
    jpg, px = os.path.join(IMG, f"{fid}.jpg"), os.path.join(IMG, f"px-{fid}.png")
    if not os.path.exists(jpg):
        req = urllib.request.Request(f"https://fimgs.net/mdimg/perfume/375x500.{fid}.jpg", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as r, open(jpg, "wb") as f:
            f.write(r.read())
    if not os.path.exists(px):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", jpg, "-vf", "scale=12:16:flags=area,scale=375:500:flags=neighbor", px], check=True)
    return f"/library/_img/px-{fid}.png"


def _node():
    return shutil.which("node") or "node"


def build(reel, port, progress=lambda step, pct=None: None):
    """Renders the reel into library/<id>/ and returns the saved reel dict."""
    vid = reel["id"]
    out_dir, work = os.path.join(LIB, vid), os.path.join(WORK, vid)
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(work, exist_ok=True)

    from . import voice  # loaded here so the app still opens before setup has finished
    progress("Recording voice")
    reel["img"] = fetch_image(reel["fid"])
    vo = os.path.join(work, "vo.wav")
    pop = reel.get("pop")  # optional picture that flies in after the hook: {"img": file path, "label": text, "emoji": fallback, "bg": colour}
    T = voice.make_voice(reel["say"], vo, pop=1.6 if pop else 0)
    reel["T"] = T

    progress("Composing")
    widths = [100, 84, 68]
    notes = "".join(f'<i id="n{k + 1}" style="background:{c};color:{tc};width:{widths[k]}%">{escape(n)}</i>' for k, (n, c, tc) in enumerate(reel["notes"]))
    bars = "".join(f'<i style="background:{c};width:{widths[k]}%"></i>' for k, (n, c, tc) in enumerate(reel["notes"]))
    pop_html = ""
    if pop:
        inner = f'<span class="em">{escape(pop.get("emoji", "✨"))}</span>'
        src = pop.get("img")
        if src and os.path.exists(src):
            ext = os.path.splitext(src)[1].lower() or ".jpg"
            shutil.copy(src, os.path.join(work, "pop" + ext))
            shutil.copy(src, os.path.join(out_dir, "pop" + ext))
            inner = f'<img src="pop{ext}" alt="">'
        bg = escape(pop.get("bg", "linear-gradient(160deg,#2a2a2a,#0b0b0b)"))
        pop_html = f'<div class="pop" id="pop"><div class="ph" style="background:{bg}">{inner}</div><div class="lb">{escape(pop.get("label", ""))}</div></div>'
    with open(os.path.join(HERE, "comp.tpl.html"), encoding="utf-8") as f:
        html = f.read()
    html = html.replace("__HOOK__", reel["hook"]).replace("__IMG__", reel["img"]).replace("__HFS__", str(reel.get("hfs", 128))) \
        .replace("__NOTES__", notes).replace("__BARS__", bars).replace("__T__", json.dumps(T)).replace("__POP__", pop_html)
    with open(os.path.join(work, "comp.html"), "w", encoding="utf-8") as f:
        f.write(html)
    tj = os.path.join(work, "t.json")
    with open(tj, "w") as f:
        json.dump(T, f)
    music = os.path.join(work, "music.wav")
    subprocess.run([sys.executable, os.path.join(HERE, "music.py"), tj, music], check=True)

    frames = os.path.join(work, "frames")
    shutil.rmtree(frames, ignore_errors=True)
    os.makedirs(frames)
    total = round(T["dur"] * FPS)
    url = f"http://127.0.0.1:{port}/work/{vid}/comp.html"
    log_path = os.path.join(work, "render.log")
    with open(log_path, "w", encoding="utf-8") as log_file:
        proc = subprocess.Popen([_node(), os.path.join(HERE, "render.js"), url, str(T["dur"]), frames], stdout=log_file, stderr=subprocess.STDOUT, cwd=ROOT)
        import time
        while proc.poll() is None:
            done = len(os.listdir(frames))
            progress("Rendering", round(100 * done / total))
            time.sleep(1)
    with open(log_path, encoding="utf-8", errors="replace") as f:
        log = f.read()
    if proc.returncode != 0:
        raise RuntimeError("Rendering failed: " + log[-400:])

    progress("Encoding")
    thumb = round(((T["pop"] + .8) if T.get("pop") else (T["hook"] + .6)) * FPS)
    shutil.copy(os.path.join(frames, f"f{thumb:04d}.png"), os.path.join(frames, "f0000.png"))
    poster_png = os.path.join(work, "poster.png")  # app cover: notes + bottle on screen (more colourful than the hook)
    cover = min(total - 1, round((T["n3"] + T["q"]) / 2 * FPS))
    shutil.copy(os.path.join(frames, f"f{cover:04d}.png"), poster_png)
    reel["poster_v"] = 2
    mp4 = os.path.join(out_dir, "video.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-framerate", str(FPS), "-i", os.path.join(frames, "f%04d.png"), "-i", music, "-i", vo, "-filter_complex",
                    f"[2:a]aresample=44100,apad=whole_dur={T['dur']},volume=1.0,asplit=2[vo][sc];[1:a][sc]sidechaincompress=threshold=0.02:ratio=8:attack=15:release=350[duck];"
                    "[duck][vo]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.8:level=disabled[a]",
                    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                    "-movflags", "+faststart", "-t", str(T["dur"]), mp4], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", poster_png, "-vf", "scale=540:-1", "-q:v", "3", os.path.join(out_dir, "poster.jpg")], check=True)
    shutil.rmtree(work, ignore_errors=True)

    reel.pop("say_preview", None)
    with open(os.path.join(out_dir, "reel.json"), "w", encoding="utf-8") as f:
        json.dump(reel, f, ensure_ascii=False, indent=1)
    return reel
