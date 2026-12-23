"""Fragle Studio: a local app for making and managing Fragle Reels.

Run:  python server.py      (or double-click start.bat)  ->  http://127.0.0.1:8790
Everything stays on this computer. New ideas come from the Claude Code you're logged into.
"""
import hmac, html, io, json, zipfile, secrets, socket, random, mimetypes, urllib.request, os, re, shutil, subprocess, sys, threading, time, traceback, uuid, webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
from pipeline import cloud, ideas, installer, instagram, reveal, updater, video  # noqa: E402

if sys.platform.startswith("win"):
    # No black console windows popping up for ffmpeg/node while the app works.
    _Popen = subprocess.Popen

    class _QuietPopen(_Popen):
        def __init__(self, *a, **k):
            k["creationflags"] = k.get("creationflags", 0) | 0x08000000  # CREATE_NO_WINDOW
            super().__init__(*a, **k)
    subprocess.Popen = _QuietPopen
if sys.stdout is None:  # started from the desktop icon (pythonw): keep a log instead
    sys.stdout = sys.stderr = open(os.path.join(ROOT, "studio.log"), "a", encoding="utf-8", buffering=1)

PORT = int(os.environ.get("FRAGLE_STUDIO_PORT", "8790"))
LIB = os.path.join(ROOT, "library")
TRASH = os.path.join(ROOT, "trash")
BASE_TAGS = "#perfume #fragrance #perfumetok #fragrancetok #fragle #guessthescent #perfumecollection #fragrancecommunity"
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("font/woff2", ".woff2")

lock = threading.Lock()
jobs = []          # newest last
queue = []         # job ids waiting
wake = threading.Event()


# ---------- library ----------
def list_videos():
    out = []
    if not os.path.isdir(LIB):
        return out
    for name in os.listdir(LIB):
        d = os.path.join(LIB, name)
        rj = os.path.join(d, "reel.json")
        if name.startswith("_") or not os.path.isfile(rj) or not os.path.isfile(os.path.join(d, "video.mp4")):
            continue
        try:
            with open(rj, encoding="utf-8") as f:
                r = json.load(f)
        except (OSError, json.JSONDecodeError):
            continue
        out.append({
            "id": name,
            "hook": html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", r.get("hook", ""))).strip()),
            "caption": r.get("caption", ""),
            "answer": r.get("answer", ""),
            "notes": [n for n in r.get("notes", []) if isinstance(n, list) and len(n) == 3],
            "posted": bool(r.get("posted")),
            "permalink": r.get("permalink"),
            "media_id": r.get("media_id"),
            "scheduled_at": r.get("scheduled_at"),
            "posted_at": r.get("posted_at"),
            "post_error": r.get("post_error"),
            "created": r.get("created", 0),
            "video": f"/library/{name}/video.mp4",
            "poster": f"/library/{name}/poster.jpg?v={r.get('poster_v', 1)}",
        })
    out.sort(key=lambda v: v["id"])
    return out


def used_fids():
    used = set()
    for name in os.listdir(LIB) if os.path.isdir(LIB) else []:
        rj = os.path.join(LIB, name, "reel.json")
        if os.path.isfile(rj):
            try:
                with open(rj, encoding="utf-8") as f:
                    fid = json.load(f).get("fid")
                if fid:
                    used.add(int(fid))
            except (OSError, json.JSONDecodeError, ValueError):
                pass
    return used


def next_id(slug):
    nums = [int(m.group(1)) for n in os.listdir(LIB) if (m := re.match(r"(\d+)-", n))] if os.path.isdir(LIB) else []
    slug = re.sub(r"[^a-z0-9]+", "-", slug.lower()).strip("-")[:30] or "reel"
    return f"{(max(nums) + 1 if nums else 1):02d}-{slug}"


# ---------- undo ----------
# Changes made from the dashboard are recorded so they can be taken back. Changes within a few seconds
# of each other with the same label count as one step (a bulk change undoes in one go).
UNDO = os.path.join(ROOT, "work", "undo.json")
_rec = threading.local()
_undo_lock = threading.Lock()
_GONE = "__missing__"


def _load_undo():
    try:
        with open(UNDO, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _save_undo(stack):
    os.makedirs(os.path.dirname(UNDO), exist_ok=True)
    with open(UNDO + ".tmp", "w", encoding="utf-8") as f:
        json.dump(stack[-30:], f, ensure_ascii=False)
    os.replace(UNDO + ".tmp", UNDO)


class undoable:
    """with undoable("Caption changed"): ... records the old values of every update_reel inside the block."""
    def __init__(self, label):
        self.label = label

    def __enter__(self):
        _rec.batch = {"label": self.label, "at": time.time(), "changes": [], "trash": []}
        return self

    def __exit__(self, *exc):
        b, _rec.batch = _rec.batch, None
        if exc[0] or not (b["changes"] or b["trash"]):
            return False
        with _undo_lock:
            stack = _load_undo()
            last = stack[-1] if stack else None
            if last and last["label"] == b["label"] and b["at"] - last.get("last", last["at"]) < 5:
                seen = {(c["vid"], k) for c in last["changes"] for k in c["old"]}
                for c in b["changes"]:
                    c["old"] = {k: v for k, v in c["old"].items() if (c["vid"], k) not in seen}
                last["changes"] += [c for c in b["changes"] if c["old"]]
                last["trash"] += b["trash"]
                last["last"] = b["at"]
            else:
                stack.append(b)
            _save_undo(stack)
        return False


def undo_last():
    with _undo_lock:
        stack = _load_undo()
        if not stack:
            return None
        b = stack.pop()
        for t in b["trash"]:
            if os.path.isdir(t["path"]) and not os.path.exists(os.path.join(LIB, t["vid"])):
                shutil.move(t["path"], os.path.join(LIB, t["vid"]))
        for c in reversed(b["changes"]):
            rj = os.path.join(LIB, c["vid"], "reel.json")
            try:
                with open(rj, encoding="utf-8") as f:
                    r = json.load(f)
            except (OSError, ValueError):
                continue
            for k, v in c["old"].items():
                if v == _GONE:
                    r.pop(k, None)
                else:
                    r[k] = v
            with open(rj, "w", encoding="utf-8") as f:
                json.dump(r, f, ensure_ascii=False, indent=1)
        cloud_info["dirty"] = True
        _save_undo(stack)
        return b["label"]


def undo_peek():
    stack = _load_undo()
    return {"label": stack[-1]["label"], "at": stack[-1].get("last", stack[-1]["at"])} if stack else None


def update_reel(vid, **changes):
    rj = os.path.join(LIB, vid, "reel.json")
    with open(rj, encoding="utf-8") as f:
        r = json.load(f)
    b = getattr(_rec, "batch", None)
    if b is not None:
        old = {k: r.get(k, _GONE) for k in changes if r.get(k, _GONE) != changes[k]}
        if old:
            b["changes"].append({"vid": vid, "old": old})
    r.update(changes)
    with open(rj, "w", encoding="utf-8") as f:
        json.dump(r, f, ensure_ascii=False, indent=1)
    if "scheduled_at" in changes or "caption" in changes:
        cloud_info["dirty"] = True  # tell the cloud poster soon


def full_caption(line, tags):
    seen, out = set(), []
    for t in [t if t.startswith("#") else "#" + t for t in tags[:2]] + BASE_TAGS.split():
        if t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return f"{line}\n\nThe daily fragrance guessing game is in the bio ☝️\n\n" + " ".join(out)


# ---------- checks ----------
def checks():
    def has(cmd):
        return shutil.which(cmd) is not None
    installer.refresh_path()
    models = all(os.path.isfile(os.path.join(ROOT, "models", f)) for f in ("kokoro-v1.0.onnx", "voices-v1.0.bin"))
    return {"claude": ideas.claude_path() is not None, "ffmpeg": has("ffmpeg"), "node": has("node"), "models": models,
            "playwright": has_playwright(), "packages": installer.has_python_packages()}


_pw = None


def has_playwright():
    global _pw
    if not _pw:  # checked until it's found, then remembered
        _pw = installer.has_playwright()
    return _pw


# ---------- jobs ----------
def new_job(idea, count):
    job = {"id": uuid.uuid4().hex[:8], "idea": idea, "count": count, "status": "queued", "message": "Waiting",
           "items": [], "error": None, "created": time.time()}
    with lock:
        jobs.append(job)
        queue.append(job["id"])
    wake.set()
    return job


def next_tactic():
    """Cycles through the retention tactics, carrying on from the last reveal video in the library."""
    n = 0
    for name in os.listdir(LIB) if os.path.isdir(LIB) else []:
        try:
            with open(os.path.join(LIB, name, "reel.json"), encoding="utf-8") as f:
                n += 1 if json.load(f).get("tactic") else 0
        except (OSError, ValueError):
            pass
    return reveal.TACTICS[n % len(reveal.TACTICS)]


def run_job(job):
    try:
        job["status"], job["message"] = "writing", "Claude is writing hooks"
        used = used_fids()
        raw = ideas.ask_claude(job["idea"], job["count"], used)
        picked = ideas.validate(raw, used)[: job["count"]]
        if not picked:
            raise RuntimeError("None of Claude's ideas passed the checks (real perfume, real notes, answer not given away). Try again.")
        job["items"] = [{"hook": p["hook"], "step": "Waiting", "pct": None, "status": "queued", "id": None} for p in picked]
        job["status"], job["message"] = "rendering", f"Making {len(picked)} video" + ("s" if len(picked) > 1 else "")
        for item, p in zip(job["items"], picked):
            item["status"] = "working"
            try:
                cols = p.get("colors") or [None] * 3
                notes = []
                for k, n in enumerate(p["notes"]):
                    c = video.note_colour(n, cols[k] if k < len(cols) else None)
                    notes.append([n, c, video.text_on(c)])
                perfume = p["perfume"]
                vid = next_id(p.get("slug", "reel"))
                item["id"] = vid
                reel = {"id": vid, "hook": p["hook"].strip(), "say_hook": (p.get("say_hook") or p["hook"]).strip(),
                        "fid": p["fid"], "notes": notes, "name": p["name"], "brand": perfume["brand"], "reveal": p["reveal"],
                        "choices": p["choices"], "fake": p["fake"], "fake_say": p["fake_say"], "tactic": next_tactic(),
                        "caption": full_caption(p.get("caption", "Did you get it before the reveal? 👇"), p.get("tags", [])),
                        "answer": f'{perfume["name"]} ({perfume["brand"]})', "posted": False, "created": time.time(), "idea": job["idea"]}

                def progress(step, pct=None, item=item):
                    item["step"], item["pct"] = step, pct
                reveal.build(reel, PORT, progress)
                item["status"], item["step"], item["pct"] = "done", "Done", 100
            except Exception as e:  # one failed video shouldn't stop the rest
                traceback.print_exc()
                item["status"], item["step"] = "error", str(e)[:200]
                if item.get("id"):
                    shutil.rmtree(os.path.join(LIB, item["id"]), ignore_errors=True)
        failed = sum(1 for i in job["items"] if i["status"] == "error")
        job["status"] = "done" if not failed else "partial"
        job["message"] = "Done" if not failed else f"{failed} of {len(job['items'])} failed"
    except Exception as e:
        traceback.print_exc()
        job["status"], job["error"], job["message"] = "error", str(e), str(e)


def worker():
    while True:
        wake.wait()
        with lock:
            jid = queue.pop(0) if queue else None
            if not queue:
                wake.clear()
        if jid:
            job = next(j for j in jobs if j["id"] == jid)
            run_job(job)


# ---------- instagram + schedule ----------
posting = {}  # video id -> {"step": ..., "error": ...}
post_lock = threading.Lock()
GAP = 20 * 60  # overdue posts (app was closed) go out at least 20 minutes apart


STATS = os.path.join(ROOT, "stats.json")
stats_state = {"refreshing": False, "error": None}


def load_stats():
    try:
        with open(STATS, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def refresh_stats():
    if stats_state["refreshing"] or not instagram.load().get("token"):
        return
    stats_state["refreshing"] = True
    try:
        new = instagram.fetch_stats()
        old = load_stats()
        hist = old.get("history", [])
        day = time.strftime("%Y-%m-%d")
        snap = {"date": day, "followers": new["account"].get("followers_count"), "media": new["account"].get("media_count")}
        hist = [h for h in hist if h.get("date") != day] + [snap]
        new["history"] = hist[-400:]
        with open(STATS + ".tmp", "w", encoding="utf-8") as f:
            json.dump(new, f)
        os.replace(STATS + ".tmp", STATS)
        stats_state["error"] = None
    except Exception as e:
        stats_state["error"] = str(e)
    finally:
        stats_state["refreshing"] = False


GAME_URL = "https://play.fragle.workers.dev"
game_counts = {"rows": [], "at": 0, "error": None}


def refresh_game_counts():
    """Daily totals from the game's bio-link counter: visits from /ig, games started and finished, per source."""
    try:
        req = urllib.request.Request(GAME_URL + "/api/counts?days=60", headers={"User-Agent": "FragleStudio/1.0"})  # Cloudflare blocks Python's default one
        with urllib.request.urlopen(req, timeout=10) as r:
            game_counts["rows"] = json.load(r).get("rows", [])
        game_counts["error"] = None
    except Exception as e:
        game_counts["error"] = str(e)
    game_counts["at"] = time.time()


def stats_loop():
    time.sleep(5)
    while True:
        refresh_game_counts()
        refresh_stats()
        time.sleep(30 * 60)


def ig_public():
    cfg = instagram.load()
    per = int(cfg.get("per_day", 2))
    return {"connected": bool(cfg.get("token")), "username": cfg.get("username"), "per_day": per,
            "times": cfg.get("times") or instagram.DEFAULT_TIMES.get(per, ["18:00"]), "last_post_at": cfg.get("last_post_at")}


def publish(vid):
    """Posts one video. Runs one at a time."""
    with post_lock:
        rj = os.path.join(LIB, vid, "reel.json")
        with open(rj, encoding="utf-8") as f:
            r = json.load(f)
        if r.get("posted"):
            posting.pop(vid, None)
            return True
        posting[vid] = {"step": "Starting", "error": None}
        if r.get("scheduled_at") and cloud.enabled():  # posting by hand: make sure the cloud won't post it as well
            update_reel(vid, scheduled_at=None)
            try:
                cloud_sync()
            except Exception:
                pass
        try:
            def progress(step):
                posting[vid]["step"] = step
            media_id, link = instagram.publish_reel(os.path.join(LIB, vid, "video.mp4"), r.get("caption", ""), progress)
            update_reel(vid, posted=True, media_id=media_id, permalink=link, posted_at=time.time(), post_error=None)
            cfg = instagram.load()
            cfg["last_post_at"] = time.time()
            instagram.save(cfg)
            posting.pop(vid, None)
            return True
        except Exception as e:
            traceback.print_exc()
            posting.pop(vid, None)
            update_reel(vid, post_error=str(e), scheduled_at=None)  # failed posts leave the schedule; retry from the dashboard
            return False


cloud_info = {"last_sync": None, "error": None, "status": {}, "progress": None}


def cloud_sync():
    def posted(vid, s):
        update_reel(vid, posted=True, media_id=s.get("media_id"), permalink=s.get("permalink"),
                    posted_at=s.get("posted_at") or time.time(), post_error=None)
        cfg = instagram.load()
        cfg["last_post_at"] = s.get("posted_at") or time.time()
        instagram.save(cfg)

    def failed(vid, err):
        update_reel(vid, post_error=err, scheduled_at=None)
    def progress(msg):
        cloud_info["progress"] = msg

    def phone_edit(vid, e):  # a change made on the phone page
        if not os.path.isdir(os.path.join(LIB, vid)):
            return
        with open(os.path.join(LIB, vid, "reel.json"), encoding="utf-8") as f:
            if json.load(f).get("posted"):
                return
        ch = {}
        if "at" in e:
            ch["scheduled_at"] = e["at"]
            ch["post_error"] = None
        if "caption" in e:
            ch["caption"] = e["caption"]
        if ch:
            update_reel(vid, **ch)
    try:
        if time.time() - cloud_info.get("deploy_try", 0) > 3600:  # a newer Worker came with an app update? (retry hourly)
            cloud_info["deploy_try"] = time.time()
            try:
                progress("Updating the cloud poster")
                cloud.redeploy_if_needed()
                cloud_info["deploy_error"] = None
            except Exception as e:
                cloud_info["deploy_error"] = str(e)
        try:
            cloud.ensure_phone_key()
        except Exception:
            pass
        progress("Checking for changes from your phone")
        cloud.pull_edits(phone_edit)
        cloud_info["status"] = cloud.sync(list_videos(), LIB, posted, failed, progress)
        cloud_info.update(last_sync=time.time(), error=None)
    finally:
        cloud_info["progress"] = None


def scheduler():
    """Posts each scheduled video when its time comes (while the app is open), or hands them to the cloud poster."""
    n = 0
    while True:
        n += 1
        try:
            cfg = instagram.load()
            if cloud.enabled():
                if n % 3 == 1 or cloud_info.get("dirty"):  # about once a minute, or right after a change
                    cloud_info["dirty"] = False
                    try:
                        cloud_sync()
                    except Exception as e:
                        cloud_info["error"] = str(e)
            elif cfg.get("token"):
                now = time.time()
                due = sorted((v for v in list_videos() if not v["posted"] and v["scheduled_at"] and v["scheduled_at"] <= now
                              and v["id"] not in posting), key=lambda v: v["scheduled_at"])
                last = cfg.get("last_post_at") or 0
                if due and (due[0]["scheduled_at"] > now - 120 or now - last >= GAP):
                    publish(due[0]["id"])
        except Exception:
            traceback.print_exc()
        time.sleep(20)


def parse_local(value):
    """'2026-12-16T19:00' in this computer's time zone -> epoch seconds."""
    return time.mktime(time.strptime(value[:16], "%Y-%m-%dT%H:%M"))


def fill_schedule(times, days, vary=False):
    """Puts every ready (not posted, not scheduled) video into the next free time slots, in order."""
    vids = [v for v in list_videos() if not v["posted"] and not v["scheduled_at"]]
    taken = {int(v["scheduled_at"] // 60) for v in list_videos() if v["scheduled_at"] and not v["posted"]}
    now = time.time()
    placed = 0
    day0 = time.localtime(now)
    for d in range(days):
        if placed >= len(vids):
            break
        for hm in sorted(times):
            t = time.mktime((day0.tm_year, day0.tm_mon, day0.tm_mday + d, int(hm[:2]), int(hm[3:5]), 0, 0, 0, -1))
            if vary:  # a few minutes either way, so posts don't land on the exact same minute every day
                t += random.randint(-12, 12) * 60
            if t <= now + 300 or int(t // 60) in taken:
                continue
            if placed >= len(vids):
                break
            update_reel(vids[placed]["id"], scheduled_at=t, post_error=None)
            taken.add(int(t // 60))
            placed += 1
    return placed


def refresh_posters():
    """Older videos got a plain black cover; re-cut a colourful one (notes + bottle on screen)."""
    for v in list_videos():
        rj = os.path.join(LIB, v["id"], "reel.json")
        try:
            with open(rj, encoding="utf-8") as f:
                r = json.load(f)
            if r.get("poster_v", 1) >= 2:
                continue
            T = r.get("T") or {}
            at = (T["n3"] + T["q"]) / 2 if "n3" in T and "q" in T else 7.5
            out = os.path.join(LIB, v["id"], "poster.jpg")
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{at:.2f}", "-i", os.path.join(LIB, v["id"], "video.mp4"),
                            "-frames:v", "1", "-vf", "scale=540:-1", "-q:v", "3", out], check=True, capture_output=True)
            update_reel(v["id"], poster_v=2)
        except Exception:
            traceback.print_exc()


# ---------- import ----------
IMPORT_FILES = ("reel.json", "video.mp4", "poster.jpg")
IMPORT_DIRS = [os.path.join(os.path.expanduser("~"), d) for d in ("Downloads", "Desktop")]


class _ZipSrc:
    """A .zip seen as a set of paths ("38-goth/reel.json") that can be opened."""
    def __init__(self, f):
        try:
            self.z = zipfile.ZipFile(f)
        except zipfile.BadZipFile:
            raise ValueError("That isn't a .zip file.")
        self.names = {n for n in self.z.namelist() if not n.startswith("__MACOSX")}

    def open(self, name):
        return self.z.open(name)

    def close(self):
        self.z.close()


class _DirSrc:
    """An unzipped folder, same shape as _ZipSrc. Looks three levels deep (Windows "Extract all" adds one)."""
    def __init__(self, root):
        self.root, self.names = root, set()
        base, seen = root.rstrip("\\/").count(os.sep), 0
        for d, subs, files in os.walk(root):
            seen += len(files) + len(subs)
            if d.count(os.sep) - base >= 3 or seen > 5000:  # not a Fragle folder: don't crawl it
                subs[:] = []
            for f in files:
                if f in IMPORT_FILES:
                    self.names.add(os.path.relpath(os.path.join(d, f), root).replace(os.sep, "/"))

    def open(self, name):
        return open(os.path.join(self.root, *name.split("/")), "rb")

    def close(self):
        pass


def _src_for(path):
    return _DirSrc(path) if os.path.isdir(path) else _ZipSrc(path)


def _video_folders(names):
    """(folder prefix, video id) for every folder that has both reel.json and video.mp4."""
    out = []
    for n in sorted(names):
        if not n.endswith("reel.json"):
            continue
        folder = n[:-len("reel.json")]
        vid = folder.rstrip("/").split("/")[-1]
        if folder + "video.mp4" in names and re.fullmatch(r"[\w-]{1,60}", vid) and not vid.startswith("_"):
            out.append((folder, vid))
    return out


def import_source(src):
    """Copies every new video in a zip or folder into the library. Videos already there are skipped."""
    folders = _video_folders(src.names)
    if not folders:
        raise ValueError("No Fragle videos in there (each needs a folder with reel.json and video.mp4).")
    added, skipped = [], []
    now = time.time()
    taken = [v["scheduled_at"] for v in list_videos() if v["scheduled_at"] and not v["posted"]]
    for folder, vid in folders:
        if os.path.exists(os.path.join(LIB, vid)):
            skipped.append(vid)
            continue
        try:
            with src.open(folder + "reel.json") as f:
                reel = json.loads(f.read().decode("utf-8"))
        except (ValueError, UnicodeDecodeError, OSError):
            skipped.append(vid)
            continue
        when = reel.get("scheduled_at") if not reel.get("posted") else None
        for k in ("posted", "posted_at", "scheduled_at", "media_id", "permalink", "post_error"):
            reel.pop(k, None)  # starts fresh here: ready to schedule
        # a planned time that comes with the video is kept if it's still ahead and doesn't clash with another post
        if isinstance(when, (int, float)) and when > now + 300 and all(abs(when - t) >= 20 * 60 for t in taken):
            reel["scheduled_at"] = when
            taken.append(when)
        reel["id"] = vid
        reel.setdefault("created", time.time())
        tmp = os.path.join(LIB, f"_import-{vid}")
        shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp)
        for f in IMPORT_FILES[1:]:
            if folder + f in src.names:
                with src.open(folder + f) as a, open(os.path.join(tmp, f), "wb") as b:
                    shutil.copyfileobj(a, b, 1024 * 1024)
        if not os.path.exists(os.path.join(tmp, "poster.jpg")):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "4", "-i", os.path.join(tmp, "video.mp4"), "-frames:v", "1",
                            "-vf", "scale=540:-1", "-q:v", "3", os.path.join(tmp, "poster.jpg")], capture_output=True)
        reel["poster_v"] = 2
        with open(os.path.join(tmp, "reel.json"), "w", encoding="utf-8") as f:
            json.dump(reel, f, ensure_ascii=False, indent=1)
        os.replace(tmp, os.path.join(LIB, vid))
        added.append(vid)
    return added, skipped


def scheduled_of(ids):
    ids = set(ids)
    return [v["id"] for v in list_videos() if v["id"] in ids and v["scheduled_at"] and not v["posted"]]


def import_zip(data):
    src = _ZipSrc(io.BytesIO(data))
    try:
        return import_source(src)
    finally:
        src.close()


def import_path(path):
    src = _src_for(path)
    try:
        return import_source(src)
    finally:
        src.close()


_scan_cache = {}  # path -> (mtime, video ids): a zip or folder is only opened again when it changes


def _videos_in(e):
    mt = e.stat().st_mtime
    hit = _scan_cache.get(e.path)
    if hit and hit[0] == mt:
        return hit[1]
    try:
        src = _src_for(e.path)
        try:
            vids = [v for _, v in _video_folders(src.names)]
        finally:
            src.close()
    except (OSError, ValueError, zipfile.BadZipFile):
        vids = []
    _scan_cache[e.path] = (mt, vids)
    return vids


def find_imports():
    """Zips and folders in Downloads and Desktop that hold videos not yet in the library, newest first."""
    have = set(os.listdir(LIB)) if os.path.isdir(LIB) else set()
    found, seen = [], set()
    for base in IMPORT_DIRS:
        try:
            entries = sorted((e for e in os.scandir(base) if not e.name.startswith(".")), key=lambda e: -e.stat().st_mtime)[:150]
        except OSError:
            continue
        for e in entries:
            try:
                is_zip = e.is_file() and e.name.lower().endswith(".zip") and e.stat().st_size < 4 * 1024 ** 3
                if not (is_zip or e.is_dir()):
                    continue
                vids = _videos_in(e)
            except OSError:
                continue
            new = [v for v in vids if v not in have]
            key = tuple(sorted(new))
            if not new or key in seen:  # the zip and the folder Windows unzipped it to: list once
                continue
            seen.add(key)
            found.append({"path": e.path, "name": e.name[:-4] if is_zip else e.name, "kind": "zip" if is_zip else "folder",
                          "where": os.path.basename(base), "new": len(new), "total": len(vids), "mtime": e.stat().st_mtime})
    found.sort(key=lambda x: -x["mtime"])
    return found[:8]


# ---------- phone access ----------
# A second listener on the home network, so the dashboard opens on a phone. Every request needs the
# secret key (from the QR code); the key is kept in a cookie on the phone after the first visit.
PHONE_PORT = PORT + 2
PHONE_FILE = os.path.join(ROOT, "phone.json")
phone = {"srv": None, "error": None}


def phone_cfg():
    try:
        with open(PHONE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def phone_save(cfg):
    with open(PHONE_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f)


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # picks the network card used for the home network; sends nothing
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def phone_start():
    if phone["srv"]:
        return
    try:
        srv = ThreadingHTTPServer(("0.0.0.0", PHONE_PORT), Handler)
    except OSError as e:
        phone["error"] = f"Couldn't open port {PHONE_PORT}: {e}"
        return
    srv.phone = True
    phone["srv"], phone["error"] = srv, None
    threading.Thread(target=srv.serve_forever, daemon=True).start()


def phone_stop():
    srv, phone["srv"] = phone["srv"], None
    if srv:
        srv.shutdown()
        srv.server_close()


def phone_public():
    cfg, ip = phone_cfg(), lan_ip()
    on = bool(cfg.get("on")) and phone["srv"] is not None
    return {"cloud_on": cloud.enabled(), "cloud_url": cloud.phone_url(), "cloud_error": cloud_info.get("deploy_error"), "on": on, "ip": ip, "port": PHONE_PORT, "error": phone["error"] if cfg.get("on") else None,
            "url": f"http://{ip}:{PHONE_PORT}/?k={cfg['token']}" if on and ip else None}


PHONE_LOCKED = """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fragle Studio</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0d0c;color:#ecebe6;font:16px system-ui;text-align:center;padding:24px">
<div><h1 style="font-weight:500">Fragle Studio</h1><p>Scan the QR code in Fragle Studio on your PC<br>(side menu &rarr; <b>Open on phone</b>).</p></div>"""


# ---------- http ----------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        if self.path.startswith("/ui/"):  # always fetch the newest app page (no stale copies after an update)
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def allowed_origin(self):
        # Only this page may change things (stops other websites from poking the local server).
        origin = self.headers.get("Origin")
        if self.is_phone():
            return origin in (None, f"http://{self.headers.get('Host', '')}")
        return origin in (None, f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}")

    def is_phone(self):
        return getattr(self.server, "phone", False)

    def phone_gate(self):
        """Phone listener only: True when the request carries the key. Otherwise answers it (login or locked page)."""
        token = phone_cfg().get("token") or ""
        cookies = dict(c.strip().split("=", 1) for c in (self.headers.get("Cookie") or "").split(";") if "=" in c)
        if token and hmac.compare_digest(cookies.get("fs", ""), token):
            return True
        u = urlparse(self.path)
        k = dict(q.split("=", 1) for q in u.query.split("&") if "=" in q).get("k", "")
        if token and u.path == "/" and hmac.compare_digest(k, token):
            self.send_response(302)
            self.send_header("Set-Cookie", f"fs={token}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax")
            self.send_header("Location", "/")
            self.end_headers()
            return False
        body = PHONE_LOCKED.encode()
        self.send_response(401)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return False

    def send_video(self, fpath):
        """Serves an mp4 with byte ranges (iPhone Safari won't play a video without them)."""
        size = os.path.getsize(fpath)
        start, end, code = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", (self.headers.get("Range") or "").strip())
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:
                start = max(0, size - int(m.group(2)))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            with open(fpath, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 16, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (ConnectionError, OSError):
            pass

    def do_GET(self):
        if self.is_phone() and not self.phone_gate():
            return
        path = urlparse(self.path).path
        if path == "/api/phone":
            return self.send_json(phone_public() if not self.is_phone() else {"error": "forbidden"}, 200 if not self.is_phone() else 403)
        mv = re.fullmatch(r"/library/([\w-]+)/video\.mp4", path)
        if mv and os.path.isfile(os.path.join(LIB, mv.group(1), "video.mp4")):
            return self.send_video(os.path.join(LIB, mv.group(1), "video.mp4"))
        if path == "/" or path == "/index.html":
            self.path = "/ui/index.html"
            return super().do_GET()
        if path == "/api/stats":
            if time.time() - game_counts["at"] > 600:
                game_counts["at"] = time.time()
                threading.Thread(target=refresh_game_counts, daemon=True).start()
            return self.send_json({**load_stats(), **stats_state, "game": game_counts})
        if path == "/api/import/scan":
            return self.send_json({"found": [] if self.is_phone() else [{k: f[k] for k in ("path", "name", "kind", "where", "new", "total")} for f in find_imports()]})
        if path == "/api/state":
            with lock:
                js = [dict(j) for j in jobs[-20:]]
            return self.send_json({"videos": list_videos(), "jobs": js, "checks": checks(), "setup": installer.state,
                                   "ig": ig_public(), "posting": posting, "now": time.time(), "undo": undo_peek(),
                                   "version": updater.current(), "update": updater.state,
                                   "cloud": {"on": cloud.enabled(), "url": cloud.load().get("url"), "setup": cloud.state,
                                             "last_sync": cloud_info["last_sync"], "error": cloud_info["error"], "progress": cloud_info["progress"],
                                             "uploaded": cloud_info["status"].get("uploaded", []),
                                             "last_run": cloud_info["status"].get("last_run")}})
        top = path.strip("/").split("/")[0]
        if top not in ("ui", "library", "pipeline", "work"):
            return self.send_error(404)
        if top == "pipeline" and not path.startswith("/pipeline/fonts/"):
            return self.send_error(404)
        return super().do_GET()

    def do_POST(self):
        if self.is_phone() and not self.phone_gate():
            return
        if not self.allowed_origin():
            return self.send_json({"error": "forbidden"}, 403)
        path = urlparse(self.path).path
        if self.is_phone() and (path in ("/api/quit", "/api/update", "/api/import/path") or path.startswith("/api/phone") or path.endswith("/reveal-folder")):
            return self.send_json({"error": "Do this on the PC."}, 403)
        if path == "/api/import/path":
            want = (self.body() or {}).get("path")
            if not any(f["path"] == want for f in find_imports()):  # only what the scan offered
                return self.send_json({"error": "That file isn't in Downloads or on the Desktop any more."}, 400)
            try:
                added, skipped = import_path(want)
            except (ValueError, OSError) as e:
                return self.send_json({"error": str(e)}, 400)
            return self.send_json({"ok": True, "added": added, "skipped": skipped, "scheduled": scheduled_of(added)})
        if path == "/api/import":
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 1500 * 1024 * 1024:
                return self.send_json({"error": "The file is empty or too big (1.5 GB max)."}, 400)
            data = self.rfile.read(n)
            try:
                added, skipped = import_zip(data)
            except ValueError as e:
                return self.send_json({"error": str(e)}, 400)
            return self.send_json({"ok": True, "added": added, "skipped": skipped, "scheduled": scheduled_of(added)})
        if path == "/api/phone/cloud-reset":
            try:
                cloud.reset_phone_key()
            except Exception as e:
                return self.send_json({"error": str(e)}, 400)
            return self.send_json(phone_public())
        if path in ("/api/phone/on", "/api/phone/off", "/api/phone/reset"):
            cfg = phone_cfg()
            if path == "/api/phone/off":
                cfg["on"] = False
                phone_stop()
            else:
                if path == "/api/phone/reset" or not cfg.get("token"):
                    cfg["token"] = secrets.token_urlsafe(18)
                cfg["on"] = True
                phone_start()
            phone_save(cfg)
            return self.send_json(phone_public())
        try:
            if path == "/api/generate":
                b = self.body()
                count = max(1, min(10, int(b.get("count", 3))))
                job = new_job(str(b.get("idea", ""))[:400], count)
                return self.send_json({"job": job})
            if path == "/api/setup":
                if not installer.state["running"]:
                    threading.Thread(target=installer.run_setup, daemon=True).start()
                    installer.state["running"] = True
                return self.send_json({"ok": True})
            if path == "/api/instagram/connect":
                b = self.body()
                try:
                    name = instagram.connect(str(b.get("token", "")), str(b.get("account_id", "")))
                except instagram.IGError as e:
                    return self.send_json({"error": str(e)}, 400)
                if cloud.enabled():  # the cloud poster needs the new token too
                    try:
                        cloud.push_config(instagram.load())
                    except Exception as e:
                        cloud_info["error"] = str(e)
                return self.send_json({"ok": True, "username": name})
            if path == "/api/instagram/disconnect":
                instagram.disconnect()
                return self.send_json({"ok": True})
            if path == "/api/undo":
                label = undo_last()
                return self.send_json({"ok": True, "undone": label} if label else {"error": "Nothing to undo."}, 200 if label else 400)
            if path == "/api/schedule/fill":
                b = self.body()
                times = [t for t in b.get("times", []) if re.fullmatch(r"\d\d:\d\d", str(t))][:6] or ["18:00"]
                with undoable("Filled the calendar"):
                    if b.get("replace"):
                        for v in list_videos():
                            if v["scheduled_at"] and not v["posted"] and v["id"] not in posting:
                                update_reel(v["id"], scheduled_at=None)
                    cfg = instagram.load()
                    cfg.update(times=times, per_day=len(times))
                    instagram.save(cfg)
                    n = fill_schedule(times, max(1, min(366, int(b.get("days", 14)))), bool(b.get("vary", True)))
                return self.send_json({"ok": True, "placed": n, "undo": "Filled the calendar"})
            if path == "/api/schedule/clear":
                ids = self.body().get("ids")  # None = everything upcoming
                n = 0
                with undoable("Cleared the calendar"):
                    for v in list_videos():
                        if v["scheduled_at"] and not v["posted"] and v["id"] not in posting and (ids is None or v["id"] in ids):
                            update_reel(v["id"], scheduled_at=None)
                            n += 1
                return self.send_json({"ok": True, "removed": n, "undo": "Cleared the calendar"})
            if path == "/api/cloud/setup":
                ig = instagram.load()
                if not ig.get("token"):
                    return self.send_json({"error": "Connect Instagram first."}, 400)
                if not cloud.state["running"]:
                    threading.Thread(target=cloud.setup, args=(ig,), daemon=True).start()
                return self.send_json({"ok": True})
            if path == "/api/cloud/sync":
                cloud_info["dirty"] = True
                return self.send_json({"ok": True})
            if path == "/api/cloud/off":
                cloud.turn_off()
                return self.send_json({"ok": True})
            if path == "/api/stats/refresh":
                refresh_game_counts()
                refresh_stats()
                return self.send_json({**load_stats(), **stats_state, "game": game_counts})
            if path == "/api/update":
                def run():
                    if updater.check_and_apply():
                        while busy():
                            time.sleep(30)
                        restart()
                threading.Thread(target=run, daemon=True).start()
                return self.send_json({"ok": True})
            if path == "/api/quit":
                self.send_json({"ok": True})
                threading.Timer(.3, lambda: os._exit(0)).start()
                return
            m = re.fullmatch(r"/api/videos/([\w-]+)/caption", path)
            if m and os.path.isdir(os.path.join(LIB, m.group(1))):
                cap = str(self.body().get("caption", "")).strip()
                if not cap:
                    return self.send_json({"error": "The caption can't be empty."}, 400)
                if len(cap) > 2200:
                    return self.send_json({"error": "Instagram allows 2,200 characters at most."}, 400)
                with undoable("Caption changed"):
                    update_reel(m.group(1), caption=cap)
                return self.send_json({"ok": True, "undo": "Caption changed"})
            m = re.fullmatch(r"/api/videos/([\w-]+)/publish", path)
            if m and os.path.isdir(os.path.join(LIB, m.group(1))):
                if not instagram.load().get("token"):
                    return self.send_json({"error": "Connect Instagram first."}, 400)
                posting[m.group(1)] = {"step": "Waiting", "error": None}
                threading.Thread(target=publish, args=(m.group(1),), daemon=True).start()
                return self.send_json({"ok": True})
            m = re.fullmatch(r"/api/videos/([\w-]+)/schedule", path)
            if m and os.path.isdir(os.path.join(LIB, m.group(1))):
                at = self.body().get("at")
                try:
                    when = parse_local(at) if at else None
                except ValueError:
                    return self.send_json({"error": "That date doesn't look right."}, 400)
                label = "Scheduled" if when else "Unscheduled"
                with undoable(label):
                    update_reel(m.group(1), scheduled_at=when, post_error=None)
                return self.send_json({"ok": True, "undo": label})
            m = re.fullmatch(r"/api/videos/([\w-]+)/(posted|delete|reveal-folder)", path)
            if m:
                vid, action = m.group(1), m.group(2)
                if not os.path.isdir(os.path.join(LIB, vid)):
                    return self.send_json({"error": "not found"}, 404)
                if action == "posted":
                    p = bool(self.body().get("posted"))
                    with undoable("Marked posted" if p else "Marked not posted"):
                        update_reel(vid, posted=p, posted_at=time.time() if p else None, scheduled_at=None)
                    return self.send_json({"ok": True, "undo": "Marked posted" if p else "Marked not posted"})
                elif action == "delete":
                    os.makedirs(TRASH, exist_ok=True)
                    dest = os.path.join(TRASH, f"{vid}-{int(time.time())}")
                    shutil.move(os.path.join(LIB, vid), dest)
                    with undoable("Deleted"):
                        _rec.batch["trash"].append({"vid": vid, "path": dest})
                    return self.send_json({"ok": True, "undo": "Deleted"})
                elif action == "reveal-folder":
                    folder = os.path.join(LIB, vid)
                    if sys.platform.startswith("win"):
                        os.startfile(folder)  # noqa
                    elif sys.platform == "darwin":
                        subprocess.Popen(["open", folder])
                    else:
                        subprocess.Popen(["xdg-open", folder])
                return self.send_json({"ok": True})
            m = re.fullmatch(r"/api/jobs/(\w+)/dismiss", path)
            if m:
                with lock:
                    jobs[:] = [j for j in jobs if j["id"] != m.group(1) or j["status"] in ("queued", "writing", "rendering")]
                return self.send_json({"ok": True})
        except Exception as e:
            traceback.print_exc()
            return self.send_json({"error": str(e)}, 500)
        return self.send_json({"error": "not found"}, 404)


SRV = None
RESTART = False


def busy():
    with lock:
        running = any(j["status"] in ("queued", "writing", "rendering") for j in jobs)
    soon = any(v["scheduled_at"] and not v["posted"] and abs(v["scheduled_at"] - time.time()) < 180 for v in list_videos())
    return running or bool(posting) or installer.state.get("running") or soon or bool(cloud_info.get("progress")) or cloud.state["running"]


def restart():
    """Stops serving; main() then starts a fresh copy of the app (with the new files) and this one ends."""
    global RESTART
    RESTART = True
    SRV.shutdown()


def auto_update():
    if not updater.enabled():
        return
    time.sleep(8)
    while True:
        if updater.check_and_apply():
            while busy():  # never restart in the middle of a render or a post
                time.sleep(60)
            restart()
        time.sleep(3 * 3600)


def main():
    os.makedirs(LIB, exist_ok=True)
    url = f"http://127.0.0.1:{PORT}"
    global SRV
    restarted = "--restarted" in sys.argv
    if not restarted:
        try:  # already running (icon clicked twice)? just show it
            urllib.request.urlopen(url + "/api/state", timeout=2)
            webbrowser.open(url)
            return
        except OSError:
            pass
    ThreadingHTTPServer.allow_reuse_address = not sys.platform.startswith("win")
    srv = None
    for _ in range(40 if restarted else 1):  # after an update the old copy may need a moment to let go of the port
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
            break
        except OSError:
            time.sleep(.5)
    if srv is None:  # already running (icon clicked twice): just show it
        if not restarted:
            webbrowser.open(url)
        return
    SRV = srv
    installer.refresh_path()
    threading.Thread(target=worker, daemon=True).start()
    threading.Thread(target=scheduler, daemon=True).start()
    threading.Thread(target=refresh_posters, daemon=True).start()
    threading.Thread(target=installer.make_shortcut, daemon=True).start()
    threading.Thread(target=auto_update, daemon=True).start()
    threading.Thread(target=stats_loop, daemon=True).start()
    if phone_cfg().get("on"):
        phone_start()
    print(f"Fragle Studio is running at {url}  (close this window to stop it)")
    if "--no-browser" not in sys.argv:
        threading.Timer(.8, lambda: webbrowser.open(url)).start()
    srv.serve_forever()
    if RESTART:
        phone_stop()
        srv.server_close()
        subprocess.Popen([sys.executable, os.path.join(ROOT, "server.py"), "--no-browser", "--restarted"], cwd=ROOT)


if __name__ == "__main__":
    main()
