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


def _hosts(token):
    if OVERRIDE:
        return [OVERRIDE.rstrip("/")]
    ig, fb = "https://graph.instagram.com", "https://graph.facebook.com"
    return [ig, fb] if token.startswith("IG") else [fb, ig]


FB_HELP = ("This Facebook token can't find your Instagram account by itself. Paste the Instagram account ID "
           "(17841...) in the second box too. If it still fails, make a new token with Generate token on the "
           "Unified login page and tick play_fragle when Meta asks which accounts.")


def _find_account(host, token):
    """Every way Meta lets a token say which Instagram account it belongs to."""
    if "graph.facebook.com" in host:  # Facebook tokens reach Instagram through a linked Facebook Page
        try:
            r = _call("GET", f"{host}/me/accounts", {"fields": "instagram_business_account{id,username}", "access_token": token})
        except IGError:
            raise IGError(FB_HELP)
        for page in r.get("data", []):
            acct = page.get("instagram_business_account") or {}
            if acct.get("id"):
                return str(acct["id"]), acct.get("username")
        raise IGError(FB_HELP)
    last = None
    for fields in ("user_id,username", "id,username"):
        try:
            r = _call("GET", f"{host}/me", {"fields": fields, "access_token": token})
        except IGError as e:
            last = e
            continue
        if r.get("username"):
            return str(r.get("user_id") or r.get("id")), r["username"]
    raise last or IGError("Couldn't find the Instagram account for this token.")


def connect(token, account_id=""):
    """Checks the token, finds the Instagram account, and saves both. Returns the username."""
    token, account_id = "".join(token.split()), str(account_id or "").strip()
    if len(token) < 20:
        raise IGError("That doesn't look like a token. Copy the whole long code from Meta.")
    errors = []
    for base in _hosts(token):
        host = f"{base}/{VERSION}"
        try:
            acct, username = account_id, None
            if not acct:
                acct, username = _find_account(host, token)
            info = _call("GET", f"{host}/{acct}", {"fields": "username", "access_token": token})
            username = info.get("username") or username
            if not username:
                raise IGError("This token can't see that Instagram account. Check the account ID.")
        except IGError as e:
            errors.append(FB_HELP if "graph.facebook.com" in base and "IGAA" not in str(e) and str(e) != FB_HELP
                          and not token.startswith("IG") else str(e))
            continue
        cfg = load()
        cfg.update(token=token, account_id=acct, username=username, host=base, connected_at=time.time())
        cfg.setdefault("per_day", 2)
        save(cfg)
        return username
    raise IGError(errors[0] if errors else "Couldn't connect.")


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
    host = f"{cfg.get('host') or _host(token)}/{VERSION}"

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


# ---------- schedule defaults ----------
DEFAULT_TIMES = {1: ["18:00"], 2: ["12:00", "19:00"], 3: ["10:00", "15:00", "20:00"]}


def _metric(entry):
    if "total_value" in entry:
        return entry["total_value"].get("value")
    vals = entry.get("values") or []
    return vals[0].get("value") if vals else None


def fetch_stats():
    """Account numbers + recent posts with their engagement. Insights need an extra permission, so they're optional."""
    cfg = load()
    token, acct = cfg.get("token"), cfg.get("account_id")
    if not token or not acct:
        raise IGError("Instagram isn't connected yet.")
    host = f"{cfg.get('host') or _host(token)}/{VERSION}"
    account = _call("GET", f"{host}/{acct}", {"fields": "username,followers_count,follows_count,media_count,profile_picture_url",
                                              "access_token": token})
    media = _call("GET", f"{host}/{acct}/media", {"fields": "id,caption,media_type,media_product_type,permalink,timestamp,"
                                                            "like_count,comments_count,thumbnail_url", "limit": 50,
                                                  "access_token": token}).get("data", [])
    insights_error = None
    for m in media:
        got, err = False, None
        for metrics in ("views,reach,saved,shares,total_interactions", "reach,saved,shares,total_interactions"):
            try:
                r = _call("GET", f"{host}/{m['id']}/insights", {"metric": metrics, "access_token": token})
                for e in r.get("data", []):
                    m[e["name"]] = _metric(e)
                got = True
                break
            except IGError as e:
                err = str(e)
        if not got:
            insights_error = err
            break
    return {"account": account, "media": media, "insights_error": insights_error, "fetched_at": time.time()}
