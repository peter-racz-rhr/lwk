"""Fragle Studio: a local app for making and managing Fragle Reels.

Run:  python server.py      (or double-click start.bat)  ->  http://127.0.0.1:8790
Everything stays on this computer. New ideas come from the Claude Code you're logged into.
"""
import json, mimetypes, urllib.request, os, re, shutil, subprocess, sys, threading, time, traceback, uuid, webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
from pipeline import ideas, installer, instagram, video  # noqa: E402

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
            "hook": re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", r.get("hook", ""))).strip(),
            "caption": r.get("caption", ""),
            "answer": r.get("answer", ""),
            "notes": [n for n in r.get("notes", []) if isinstance(n, list) and len(n) == 3],
            "posted": bool(r.get("posted")),
            "permalink": r.get("permalink"),
            "created": r.get("created", 0),
            "video": f"/library/{name}/video.mp4",
            "poster": f"/library/{name}/poster.jpg",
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


def update_reel(vid, **changes):
    rj = os.path.join(LIB, vid, "reel.json")
    with open(rj, encoding="utf-8") as f:
        r = json.load(f)
    r.update(changes)
    with open(rj, "w", encoding="utf-8") as f:
        json.dump(r, f, ensure_ascii=False, indent=1)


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
                hook2 = (p.get("hook2") or "").strip()
                say = [s for s in p.get("say") or [p["hook"]] if s.strip()][:2]
                cols = p.get("colors") or [None] * 3
                notes = []
                for k, n in enumerate(p["notes"]):
                    c = video.note_colour(n, cols[k] if k < len(cols) else None)
                    notes.append([n, c, video.text_on(c)])
                perfume = p["perfume"]
                vid = next_id(p.get("slug", "reel"))
                item["id"] = vid
                reel = {"id": vid, "hook": video.hook_html(p["hook"], hook2 or None), "hfs": video.hook_size(p["hook"], hook2 or None),
                        "fid": p["fid"], "notes": notes, "say": {"hook": say, "notes": p["notes"]},
                        "caption": full_caption(p.get("caption", "Can you guess it? ⬇️"), p.get("tags", [])),
                        "answer": f'{perfume["name"]} ({perfume["brand"]})', "posted": False, "created": time.time(), "idea": job["idea"]}

                def progress(step, pct=None, item=item):
                    item["step"], item["pct"] = step, pct
                video.build(reel, PORT, progress)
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


# ---------- instagram ----------
posting = {}  # video id -> {"step": ..., "error": ...}
post_lock = threading.Lock()


def ig_public():
    cfg = instagram.load()
    return {"connected": bool(cfg.get("token")), "username": cfg.get("username"), "auto": bool(cfg.get("auto")),
            "per_day": int(cfg.get("per_day", 1)), "next": instagram.next_slot(cfg) if cfg.get("auto") else None,
            "last_error": cfg.get("last_error")}


def publish(vid):
    """Posts one video. Runs one at a time."""
    with post_lock:
        rj = os.path.join(LIB, vid, "reel.json")
        with open(rj, encoding="utf-8") as f:
            r = json.load(f)
        if r.get("posted"):
            posting.pop(vid, None)
            return
        posting[vid] = {"step": "Starting", "error": None}
        try:
            def progress(step):
                posting[vid]["step"] = step
            media_id, link = instagram.publish_reel(os.path.join(LIB, vid, "video.mp4"), r.get("caption", ""), progress)
            update_reel(vid, posted=True, media_id=media_id, permalink=link, posted_at=time.time())
            posting.pop(vid, None)
            return True
        except Exception as e:
            traceback.print_exc()
            posting[vid] = {"step": "Failed", "error": str(e)}
            return False


def next_unposted():
    for v in list_videos():
        if not v["posted"] and v["id"] not in posting:
            return v["id"]
    return None


def autoposter():
    while True:
        try:
            cfg = instagram.load()
            slot = instagram.due_slot(cfg)
            if slot:
                vid = next_unposted()
                cfg = instagram.load()
                cfg["done_slots"] = (cfg.get("done_slots", []) + [slot])[-60:]
                if vid:
                    ok = publish(vid)
                    cfg = instagram.load()
                    cfg["done_slots"] = (cfg.get("done_slots", []) + [slot])[-60:]
                    cfg["last_error"] = None if ok else (posting.get(vid) or {}).get("error")
                else:
                    cfg["last_error"] = "Nothing left to post. Generate more videos."
                instagram.save(cfg)
        except Exception:
            traceback.print_exc()
        time.sleep(30)


# ---------- http ----------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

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
        return origin in (None, f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/" or path == "/index.html":
            self.path = "/ui/index.html"
            return super().do_GET()
        if path == "/api/state":
            with lock:
                js = [dict(j) for j in jobs[-20:]]
            return self.send_json({"videos": list_videos(), "jobs": js, "checks": checks(), "setup": installer.state,
                                   "ig": ig_public(), "posting": posting})
        top = path.strip("/").split("/")[0]
        if top not in ("ui", "library", "pipeline", "work"):
            return self.send_error(404)
        if top == "pipeline" and not path.startswith("/pipeline/fonts/"):
            return self.send_error(404)
        return super().do_GET()

    def do_POST(self):
        if not self.allowed_origin():
            return self.send_json({"error": "forbidden"}, 403)
        path = urlparse(self.path).path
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
                return self.send_json({"ok": True, "username": name})
            if path == "/api/instagram/disconnect":
                instagram.disconnect()
                return self.send_json({"ok": True})
            if path == "/api/instagram/settings":
                b = self.body()
                cfg = instagram.load()
                if "auto" in b:
                    cfg["auto"] = bool(b["auto"])
                if "per_day" in b:
                    cfg["per_day"] = max(1, min(3, int(b["per_day"])))
                if cfg.get("auto"):  # don't fire a slot that passed before auto-post was switched on
                    today = time.strftime("%Y-%m-%d")
                    now = time.strftime("%H:%M")
                    for slot in instagram.SLOTS[cfg.get("per_day", 1)]:
                        if slot <= now:
                            cfg.setdefault("done_slots", []).append(f"{today} {slot}")
                instagram.save(cfg)
                return self.send_json({"ok": True})
            if path == "/api/quit":
                self.send_json({"ok": True})
                threading.Timer(.3, lambda: os._exit(0)).start()
                return
            m = re.fullmatch(r"/api/videos/([\w-]+)/publish", path)
            if m and os.path.isdir(os.path.join(LIB, m.group(1))):
                if not instagram.load().get("token"):
                    return self.send_json({"error": "Connect Instagram first."}, 400)
                posting[m.group(1)] = {"step": "Waiting", "error": None}
                threading.Thread(target=publish, args=(m.group(1),), daemon=True).start()
                return self.send_json({"ok": True})
            m = re.fullmatch(r"/api/videos/([\w-]+)/(posted|delete|reveal-folder)", path)
            if m:
                vid, action = m.group(1), m.group(2)
                if not os.path.isdir(os.path.join(LIB, vid)):
                    return self.send_json({"error": "not found"}, 404)
                if action == "posted":
                    update_reel(vid, posted=bool(self.body().get("posted")))
                elif action == "delete":
                    os.makedirs(TRASH, exist_ok=True)
                    shutil.move(os.path.join(LIB, vid), os.path.join(TRASH, f"{vid}-{int(time.time())}"))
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


def main():
    os.makedirs(LIB, exist_ok=True)
    url = f"http://127.0.0.1:{PORT}"
    try:  # already running (icon clicked twice)? just show it
        urllib.request.urlopen(url + "/api/state", timeout=2)
        webbrowser.open(url)
        return
    except OSError:
        pass
    ThreadingHTTPServer.allow_reuse_address = not sys.platform.startswith("win")
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:  # already running (icon clicked twice): just show it
        webbrowser.open(url)
        return
    installer.refresh_path()
    threading.Thread(target=worker, daemon=True).start()
    threading.Thread(target=autoposter, daemon=True).start()
    threading.Thread(target=installer.make_shortcut, daemon=True).start()
    print(f"Fragle Studio is running at {url}  (close this window to stop it)")
    if "--no-browser" not in sys.argv:
        threading.Timer(.8, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
