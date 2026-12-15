"""Posting Reels to Instagram through Meta's official API, straight from this computer (no hosting needed).

The token and account ID live only in instagram.json next to the app (never shown in the page, never sent anywhere but Meta).
Works with both token kinds Meta hands out: Instagram-login tokens (IG...) use graph.instagram.com,
Facebook/business tokens (EA...) use graph.facebook.com.
"""
import json, os, time, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = os.path.join(ROOT, "instagram.json")
VERSION = "v21.0"
# For tests only: point the app at a fake API.
OVERRIDE = os.environ.get("FRAGLE_IG_API")


class IGError(RuntimeError):
    pass


def load():
    try:
        with open(CONFIG, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return {}


def save(cfg):
    tmp = CONFIG + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=1)
    os.replace(tmp, CONFIG)


def _host(token):
    if OVERRIDE:
        return OVERRIDE.rstrip("/")
    return "https://graph.instagram.com" if token.startswith("IG") else "https://graph.facebook.com"


def _call(method, url, params=None, data=None, headers=None, timeout=60):
    if params:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read()).get("error", {})
            msg = err.get("error_user_msg") or err.get("message") or str(e)
        except (ValueError, AttributeError):
            msg = str(e)
        if e.code in (400, 401, 403) and "token" in msg.lower():
            msg = "Instagram didn't accept the token. It may have expired: make a new one and connect again. (" + msg + ")"
        raise IGError(msg)
    except urllib.error.URLError as e:
        raise IGError(f"Couldn't reach Instagram: {e.reason}")


def connect(token, account_id=""):
    """Checks the token, finds the Instagram account, and saves both. Returns the username."""
    token, account_id = token.strip(), str(account_id or "").strip()
    if len(token) < 20:
        raise IGError("That doesn't look like a token. Copy the whole long code from Meta.")
    host = f"{_host(token)}/{VERSION}"
    if not account_id:
        me = _call("GET", f"{host}/me", {"fields": "user_id,username", "access_token": token})
        account_id = str(me.get("user_id") or me.get("id") or "")
        if not account_id:
            raise IGError("Couldn't find the Instagram account for this token. Paste the account ID too.")
    info = _call("GET", f"{host}/{account_id}", {"fields": "username", "access_token": token})
    username = info.get("username")
    if not username:
        raise IGError("This token can't see that Instagram account. Check the account ID.")
    cfg = load()
    cfg.update(token=token, account_id=account_id, username=username, connected_at=time.time())
    cfg.setdefault("auto", False)
    cfg.setdefault("per_day", 1)
    save(cfg)
    return username


def disconnect():
    cfg = load()
    for k in ("token", "account_id", "username"):
        cfg.pop(k, None)
    cfg["auto"] = False
    save(cfg)


def publish_reel(video_path, caption, progress=lambda step: None):
    """Uploads the mp4 straight from disk and publishes it as a Reel. Returns (media_id, permalink)."""
    cfg = load()
    token, account = cfg.get("token"), cfg.get("account_id")
    if not token or not account:
        raise IGError("Instagram isn't connected yet.")
    host = f"{_host(token)}/{VERSION}"

    progress("Preparing")
    c = _call("POST", f"{host}/{account}/media", {"media_type": "REELS", "upload_type": "resumable", "caption": caption,
                                                 "share_to_feed": "true", "access_token": token})
    container, upload_uri = c.get("id"), c.get("uri")
    if not container or not upload_uri:
        raise IGError("Instagram didn't give an upload address. Try again later.")

    progress("Uploading")
    with open(video_path, "rb") as f:
        body = f.read()
    _call("POST", upload_uri, data=body, timeout=600,
          headers={"Authorization": f"OAuth {token}", "offset": "0", "file_size": str(len(body)), "Content-Type": "application/octet-stream"})

    progress("Instagram is processing")
    for _ in range(90):  # up to ~6 minutes
        s = _call("GET", f"{host}/{container}", {"fields": "status_code,status", "access_token": token})
        code = s.get("status_code")
        if code == "FINISHED":
            break
        if code in ("ERROR", "EXPIRED"):
            raise IGError("Instagram couldn't process the video: " + str(s.get("status") or code))
        time.sleep(4)
    else:
        raise IGError("Instagram took too long to process the video. Try again later.")

    progress("Publishing")
    p = _call("POST", f"{host}/{account}/media_publish", {"creation_id": container, "access_token": token})
    media_id = p.get("id")
    if not media_id:
        raise IGError("Instagram didn't confirm the post.")
    link = None
    try:
        link = _call("GET", f"{host}/{media_id}", {"fields": "permalink", "access_token": token}).get("permalink")
    except IGError:
        pass
    return media_id, link


# ---------- auto-posting ----------
SLOTS = {1: ["18:00"], 2: ["12:00", "19:00"], 3: ["10:00", "15:00", "20:00"]}


def due_slot(cfg, now=None):
    """Returns the slot key ("YYYY-MM-DD HH:MM") that should be posted now, or None."""
    if not cfg.get("auto") or not cfg.get("token"):
        return None
    now = now or time.localtime()
    today = time.strftime("%Y-%m-%d", now)
    hm = time.strftime("%H:%M", now)
    done = set(cfg.get("done_slots", []))
    for slot in SLOTS.get(int(cfg.get("per_day", 1)), SLOTS[1]):
        key = f"{today} {slot}"
        # post when the time has come, but don't catch up on slots more than 3 hours late
        if slot <= hm and key not in done and _minutes(hm) - _minutes(slot) <= 180:
            return key
    return None


def next_slot(cfg, now=None):
    now = now or time.time()
    for day in range(0, 3):
        t = time.localtime(now + day * 86400)
        date = time.strftime("%Y-%m-%d", t)
        for slot in SLOTS.get(int(cfg.get("per_day", 1)), SLOTS[1]):
            key = f"{date} {slot}"
            if key in set(cfg.get("done_slots", [])):
                continue
            if day == 0 and _minutes(slot) + 180 < _minutes(time.strftime("%H:%M", t)):
                continue
            return key
    return None


def _minutes(hm):
    h, m = hm.split(":")
    return int(h) * 60 + int(m)
