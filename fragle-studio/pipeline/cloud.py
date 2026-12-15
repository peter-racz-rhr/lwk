"""Cloud posting: a Cloudflare Worker on the user's own account posts scheduled Reels even when this PC is off.

setup() deploys it with wrangler (Cloudflare's tool; the user logs in once in the browser),
sync() keeps the Worker's copy of the schedule and videos up to date and reads back what was posted.
"""
import hashlib, html, json, os, re, secrets, shutil, subprocess, sys, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.path.join(ROOT, "cloud.json")
SRC = os.path.join(ROOT, "cloud", "worker.js")
SRC_FILES = ("worker.js", "mobile.html")  # the phone page is bundled into the Worker
WORK = os.path.join(ROOT, "work", "cloud")
WRANGLER = "wrangler@3.114.17"
NAME = "fragle-poster"

state = {"running": False, "step": None, "error": None}


def load():
    try:
        with open(CFG, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save(cfg):
    with open(CFG + ".tmp", "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=1)
    os.replace(CFG + ".tmp", CFG)


def enabled():
    c = load()
    return bool(c.get("url") and c.get("key"))


# ---------- talking to the Worker ----------
def call(method, path, body=None, raw=None, timeout=60):
    c = load()
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(c["url"].rstrip("/") + path, data=data, method=method, headers={
        "Authorization": f"Bearer {c['key']}", "Content-Type": "application/octet-stream" if raw is not None else "application/json",
        "User-Agent": "FragleStudio"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error")
        except ValueError:
            msg = None
        raise RuntimeError(msg or f"The cloud poster answered {e.code}")


def push_config(ig_cfg):
    """Gives the Worker the Instagram token (it posts as you)."""
    host = ig_cfg.get("host") or ("https://graph.instagram.com" if str(ig_cfg.get("token", "")).startswith("IG") else "https://graph.facebook.com")
    call("POST", "/api/config", {"token": ig_cfg.get("token"), "account": ig_cfg.get("account_id"), "host": host,
                                 "base": load()["url"].rstrip("/")})


# ---------- one-time setup ----------
def _npx():
    for name in ("npx.cmd", "npx"):
        p = shutil.which(name)
        if p:
            return p
    raise RuntimeError("Node.js wasn't found. Run the Fragle Studio installer again, then try once more.")


def _run(args, timeout=600, stdin=None):
    env = dict(os.environ, WRANGLER_SEND_METRICS="false", NO_COLOR="1")
    acct = load().get("account_id")
    if acct:
        env["CLOUDFLARE_ACCOUNT_ID"] = acct
    p = subprocess.run([_npx(), "--yes", WRANGLER, *args], cwd=WORK, input=stdin, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=timeout, env=env)
    out = (p.stdout or "") + "\n" + (p.stderr or "")
    with open(os.path.join(WORK, "setup.log"), "a", encoding="utf-8") as f:
        f.write(f"\n$ wrangler {' '.join(a for a in args)}\n{out}\n")
    return p.returncode, out


def _toml(kv_id):
    return (f'name = "{NAME}"\nmain = "worker.js"\ncompatibility_date = "2024-11-01"\nworkers_dev = true\n\n'
            f'[[kv_namespaces]]\nbinding = "FRAGLE"\nid = "{kv_id}"\n\n[triggers]\ncrons = ["*/5 * * * *"]\n\n'
            '[[rules]]\ntype = "Text"\nglobs = ["**/*.html"]\nfallthrough = true\n')


def _src_hash():
    h = hashlib.sha1()
    for name in SRC_FILES:
        with open(os.path.join(ROOT, "cloud", name), "rb") as f:
            h.update(f.read())
    return h.hexdigest()


def _copy_src():
    os.makedirs(WORK, exist_ok=True)
    for name in SRC_FILES:
        shutil.copyfile(os.path.join(ROOT, "cloud", name), os.path.join(WORK, name))


def setup(ig_cfg):
    """Runs in a thread. Each step updates `state` for the dashboard."""
    state.update(running=True, error=None, step="Getting Cloudflare's tool")
    try:
        _copy_src()
        code, out = _run(["whoami"], timeout=300)
        if code != 0 or "not authenticated" in out.lower() or "You are not" in out:
            state["step"] = "Log in to Cloudflare in the browser window, then press Allow"
            code, out = _run(["login"], timeout=600)
            if code != 0:
                raise RuntimeError("Cloudflare login didn't finish. Try again and press Allow in the browser.")
        ids = list(dict.fromkeys(re.findall(r"\b([0-9a-f]{32})\b", out)))
        if len(ids) > 1 and not load().get("account_id"):  # several Cloudflare accounts: use the first one
            c = load(); c["account_id"] = ids[0]; save(c)
        state["step"] = "Making storage for your videos"
        kv_id = load().get("kv_id")
        if not kv_id:
            code, out = _run(["kv", "namespace", "create", "FRAGLE"])
            m = re.search(r'"?id"?\s*[=:]\s*"([0-9a-f]{32})"', out)
            if not m:  # already exists from an earlier try: find it
                code, out = _run(["kv", "namespace", "list"])
                try:
                    items = json.loads(out[out.index("["):out.rindex("]") + 1])
                    m2 = next((i for i in items if i.get("title", "").endswith("FRAGLE")), None)
                    kv_id = m2 and m2["id"]
                except ValueError:
                    kv_id = None
            else:
                kv_id = m.group(1)
            if not kv_id:
                raise RuntimeError("Couldn't make storage on Cloudflare. " + _last_error(out))
            c = load(); c["kv_id"] = kv_id; save(c)
        with open(os.path.join(WORK, "wrangler.toml"), "w", encoding="utf-8") as f:
            f.write(_toml(kv_id))
        state["step"] = "Putting the poster online"
        code, out = _run(["deploy"])
        m = re.search(r"https://[\w.-]+\.workers\.dev", out)
        if code != 0 or not m:
            raise RuntimeError("Couldn't put the poster online. " + _last_error(out))
        url = m.group(0)
        state["step"] = "Locking it so only this app can use it"
        key = load().get("key") or secrets.token_urlsafe(32)
        code, out = _run(["secret", "put", "APP_KEY"], stdin=key + "\n")
        if code != 0:
            raise RuntimeError("Couldn't lock the poster. " + _last_error(out))
        c = load(); c.update(url=url, key=key, plan_hash=None, uploaded={}, since=time.time(), worker_hash=_src_hash(), mkey_pushed=False); save(c)
        state["step"] = "Checking it works"
        for _ in range(10):  # the secret takes a few seconds to reach the Worker
            try:
                call("GET", "/api/ping")
                break
            except Exception:
                time.sleep(3)
        else:
            raise RuntimeError("The poster is online but doesn't answer yet. Try again in a minute.")
        push_config(ig_cfg)
        state.update(step=None)
    except Exception as e:
        state["error"] = str(e)
    finally:
        state["running"] = False


def _last_error(out):
    lines = [l.strip() for l in out.splitlines() if l.strip() and ("ERROR" in l or "✘" in l or "error" in l.lower())]
    return (lines[-1][:300] if lines else "See work/cloud/setup.log.").replace("✘", "").strip()


def turn_off():
    c = load()
    for k in ("url", "key", "plan_hash", "uploaded"):
        c.pop(k, None)
    save(c)


def redeploy_if_needed():
    """After an app update brings a newer Worker (e.g. the phone page), puts it online. Uses the saved Cloudflare login."""
    c = load()
    if not enabled() or not c.get("kv_id") or c.get("worker_hash") == _src_hash():
        return False
    _copy_src()
    with open(os.path.join(WORK, "wrangler.toml"), "w", encoding="utf-8") as f:
        f.write(_toml(c["kv_id"]))
    code, out = _run(["deploy"], timeout=600)
    if code != 0:
        raise RuntimeError("Couldn't update the cloud poster. " + _last_error(out))
    c = load(); c["worker_hash"] = _src_hash(); save(c)
    return True


def ensure_phone_key():
    """The phone page's own key (not the app's key), handed to the Worker once."""
    c = load()
    if not c.get("mkey"):
        c["mkey"] = secrets.token_urlsafe(24); c["mkey_pushed"] = False; save(c)
    if not c.get("mkey_pushed"):
        call("POST", "/api/config", {"mkey": c["mkey"]})
        c = load(); c["mkey_pushed"] = True; save(c)


def reset_phone_key():
    c = load(); c["mkey"] = secrets.token_urlsafe(24); c["mkey_pushed"] = False; save(c)
    ensure_phone_key()


def phone_url():
    c = load()
    if enabled() and c.get("mkey") and c.get("mkey_pushed") and c.get("worker_hash") == _src_hash():
        return f"{c['url'].rstrip('/')}/m#k={c['mkey']}"
    return None


def pull_edits(apply):
    """Takes changes made on the phone (new time, removed, caption) and applies them to the app's videos first."""
    edits = call("GET", "/api/edits")
    done = {}
    for vid, e in (edits or {}).items():
        try:
            apply(vid, e)
        except Exception:
            continue
        done[vid] = e.get("ts", 0)
    if done:
        call("POST", "/api/edits/clear", {"done": done})
    return len(done)


def _plain(hook):
    return html.unescape(re.sub(r"<[^>]+>", " ", hook or "")).replace("  ", " ").strip()


# ---------- keeping it in sync ----------
def _fingerprint(path):
    st = os.stat(path)
    return f"{st.st_size}-{int(st.st_mtime)}"


def sync(videos, lib, on_posted, on_failed, progress=lambda msg: None):
    """videos: the app's list. Uploads what's scheduled, sends the plan, applies results. Returns a status dict."""
    c = load()
    uploaded = c.setdefault("uploaded", {})
    plan = {}
    todo = [v for v in videos if not v["posted"] and v["scheduled_at"]]
    need = [v for v in todo if (uploaded.get(v["id"]) or {}).get("fp") != _fingerprint(os.path.join(lib, v["id"], "video.mp4"))]
    done_n = 0
    for v in todo:
        path = os.path.join(lib, v["id"], "video.mp4")
        fp = _fingerprint(path)
        u = uploaded.get(v["id"])
        if not u or u.get("fp") != fp:
            done_n += 1
            progress(f"Uploading video {done_n} of {len(need)}")
            with open(path, "rb") as f:
                call("PUT", f"/api/video/{v['id']}", raw=f.read(), timeout=300)
            u = uploaded[v["id"]] = {"fp": fp, "vk": secrets.token_hex(12)}
            save(c)
        poster = os.path.join(lib, v["id"], "poster.jpg")
        if not u.get("poster") and os.path.isfile(poster):  # cover picture for the phone page
            try:
                with open(poster, "rb") as f:
                    call("PUT", f"/api/poster/{v['id']}", raw=f.read())
                u["poster"] = True
                save(c)
            except Exception:
                pass
        with open(os.path.join(lib, v["id"], "reel.json"), encoding="utf-8") as f:
            r = json.load(f)
        plan[v["id"]] = {"at": int(v["scheduled_at"]), "caption": r.get("caption", ""), "vk": u["vk"], "hook": _plain(r.get("hook")),
                         "answer": r.get("answer", ""), "notes": [n[0] if isinstance(n, list) else n for n in r.get("notes", [])][:3]}
    progress("Sending the schedule")
    h = hashlib.sha1(json.dumps(plan, sort_keys=True).encode()).hexdigest()
    if h != c.get("plan_hash"):
        call("POST", "/api/plan", {"items": plan})
        c["plan_hash"] = h
    for vid in [k for k in uploaded if k not in plan]:  # unscheduled or posted: free the space
        try:
            call("DELETE", f"/api/video/{vid}")
        except Exception:
            pass
        uploaded.pop(vid, None)
    save(c)
    st = call("GET", "/api/status")
    by_id = {v["id"]: v for v in videos}
    for vid, s in (st.get("state") or {}).items():
        if vid.startswith("_") or vid not in by_id:
            continue
        v = by_id[vid]
        if s.get("state") == "posted" and not v["posted"]:
            on_posted(vid, s)
        elif s.get("state") == "failed" and not v["posted"] and v["scheduled_at"] and int(v["scheduled_at"]) == s.get("at"):
            on_failed(vid, s.get("error") or "Instagram didn't take it")
    processing = [k for k, s in (st.get("state") or {}).items() if not k.startswith("_") and s.get("state") == "processing"]
    return {"last_run": (st.get("state") or {}).get("_last_run"), "uploaded": list(plan), "processing": processing,
            "configured": st.get("configured")}
