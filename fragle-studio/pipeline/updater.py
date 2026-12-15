"""Keeps Fragle Studio up to date from GitHub: downloads only the files that changed, then the app restarts itself."""
import hashlib, json, os, subprocess, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = {"repo": "peter-racz-rhr/lwk", "branch": "claude/fragrance-guessing-game-eysh3y", "folder": "fragle-studio"}
SKIP = ("library/", "installer/", "dist/", "models/", "work/", "trash/", "node_modules/")
VERSION_FILE = os.path.join(ROOT, "VERSION")

state = {"status": "idle", "version": None, "error": None, "checked_at": None, "files": 0}


def _cfg():
    try:
        with open(os.path.join(ROOT, "update.json"), encoding="utf-8") as f:
            return {**CFG, **json.load(f)}
    except (OSError, ValueError):
        return CFG


def enabled():
    if os.environ.get("FRAGLE_NO_UPDATE"):
        return False
    if os.path.exists(os.path.join(ROOT, "..", ".git")):  # a developer checkout: git handles it
        return False
    return _cfg().get("enabled", True)


def current():
    try:
        with open(VERSION_FILE, encoding="utf-8") as f:
            return f.read().strip() or None
    except OSError:
        return None


def _get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": "FragleStudio-updater", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _blob_sha(path):
    with open(path, "rb") as f:
        data = f.read()
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def check_and_apply():
    """Returns True when new files were written (the app should restart)."""
    c = _cfg()
    state.update(status="checking", error=None)
    try:
        api = f"https://api.github.com/repos/{c['repo']}"
        commits = json.loads(_get(f"{api}/commits?sha={c['branch']}&path={c['folder']}&per_page=1"))
        if not commits:
            raise RuntimeError("no versions found")
        sha = commits[0]["sha"]
        state["checked_at"] = time.time()
        if sha == current():
            state.update(status="idle", version=sha)
            return False
        state["status"] = "downloading"
        tree = json.loads(_get(f"{api}/git/trees/{sha}?recursive=1"))
        prefix = c["folder"].rstrip("/") + "/"
        changed = []
        for item in tree.get("tree", []):
            if item["type"] != "blob" or not item["path"].startswith(prefix):
                continue
            rel = item["path"][len(prefix):]
            if rel.startswith(SKIP) or rel.endswith(".bat"):
                continue
            local = os.path.join(ROOT, *rel.split("/"))
            if os.path.exists(local) and _blob_sha(local) == item["sha"]:
                continue
            changed.append((rel, local, item["path"]))
        reqs_before = _read(os.path.join(ROOT, "requirements.txt"))
        for rel, local, full in changed:  # download everything first, then swap in
            data = _get(f"https://raw.githubusercontent.com/{c['repo']}/{sha}/{full}", timeout=60)
            os.makedirs(os.path.dirname(local), exist_ok=True)
            with open(local + ".new", "wb") as f:
                f.write(data)
        for rel, local, full in changed:
            os.replace(local + ".new", local)
        if _read(os.path.join(ROOT, "requirements.txt")) != reqs_before:
            _install_requirements()
        with open(VERSION_FILE, "w", encoding="utf-8") as f:
            f.write(sha)
        state.update(status="ready" if changed else "idle", version=sha, files=len(changed))
        return bool(changed)
    except Exception as e:
        state.update(status="error", error=str(e))
        return False


def _read(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError:
        return b""


def _install_requirements():
    uv = os.path.join(ROOT, "..", "tools", "uv", "uv.exe")
    py = os.path.join(os.path.dirname(sys.executable), "python.exe" if os.name == "nt" else "python")
    if os.path.exists(uv):
        subprocess.run([uv, "pip", "install", "--python", py, "-r", os.path.join(ROOT, "requirements.txt")],
                       capture_output=True, timeout=900)
