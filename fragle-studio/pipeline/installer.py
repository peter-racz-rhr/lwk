"""One-click setup from inside the app: ffmpeg, Node, Python packages, the renderer and the voice model.
Also finds tools that were installed after the app started (winget doesn't refresh PATH for running programs)."""
import glob, os, shutil, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WIN = sys.platform.startswith("win")
state = {"running": False, "step": "", "pct": None, "error": None, "done": False}


def refresh_path():
    """Adds known install folders of ffmpeg and Node to PATH so freshly installed tools work without a restart."""
    if not WIN:
        return
    local = os.environ.get("LOCALAPPDATA", "")
    extra = glob.glob(os.path.join(local, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg*", "*", "bin"))
    tools = os.path.join(os.path.dirname(ROOT), "tools")  # portable tools from "Fragle Studio Setup.cmd"
    extra = [os.path.join(tools, "node"), os.path.join(tools, "ffmpeg", "bin")] + extra
    extra += [os.path.join(local, "Microsoft", "WinGet", "Links"),
              os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "nodejs"),
              os.path.join(os.environ.get("APPDATA", ""), "npm")]
    parts = os.environ.get("PATH", "").split(os.pathsep)
    for p in reversed(extra):
        if os.path.isdir(p) and p not in parts:
            parts.insert(0, p)
    os.environ["PATH"] = os.pathsep.join(parts)


def _run(cmd, step):
    state["step"] = step
    exe = shutil.which(cmd[0]) or cmd[0]
    p = subprocess.run([exe] + cmd[1:], cwd=ROOT, capture_output=True, text=True, errors="replace")
    if p.returncode != 0:
        tail = (p.stderr or p.stdout or "").strip().splitlines()[-3:]
        raise RuntimeError(f"{step} failed: " + " ".join(tail)[:300])


def _winget(pkg, step):
    if not WIN:
        raise RuntimeError(f"{step}: please install it with your package manager.")
    if not shutil.which("winget"):
        raise RuntimeError("winget is missing. Update 'App Installer' from the Microsoft Store, then try again.")
    _run(["winget", "install", "-e", "--id", pkg, "--accept-source-agreements", "--accept-package-agreements", "--silent"], step)
    refresh_path()


def _models():
    out = os.path.join(ROOT, "models")
    os.makedirs(out, exist_ok=True)
    base = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
    for i, name in enumerate(["kokoro-v1.0.onnx", "voices-v1.0.bin"]):
        dst = os.path.join(out, name)
        if os.path.isfile(dst) and os.path.getsize(dst) > 1_000_000:
            continue
        state["step"] = "Downloading Bella's voice" + (" (2/2)" if i else " (1/2)")

        def hook(blocks, size, total):
            if total > 0:
                state["pct"] = min(100, blocks * size * 100 // total)
        urllib.request.urlretrieve(base + name, dst + ".part", hook)
        os.replace(dst + ".part", dst)
        state["pct"] = None


def has_python_packages():
    try:
        import kokoro_onnx, soundfile, numpy  # noqa: F401
        return True
    except ImportError:
        return False


def has_playwright():
    if not shutil.which("node"):
        return False
    try:
        return subprocess.run([shutil.which("node"), "-e", "require.resolve('playwright')"], cwd=ROOT, capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def run_setup():
    state.update(running=True, error=None, done=False, pct=None)
    try:
        refresh_path()
        if not shutil.which("ffmpeg"):
            _winget("Gyan.FFmpeg", "Installing ffmpeg")
        if not shutil.which("node"):
            _winget("OpenJS.NodeJS.LTS", "Installing Node.js")
        if not has_python_packages():
            _run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "-r", "requirements.txt"], "Installing voice packages")
        if not has_playwright():
            _run(["npm", "install", "--no-audit", "--no-fund"], "Installing the video renderer")
        _run(["npx", "playwright", "install", "chromium"], "Downloading the renderer's browser")
        _models()
        state.update(step="All set", done=True)
    except Exception as e:  # shown in the app
        state["error"] = str(e)
    finally:
        state["running"] = False
        state["pct"] = None


def make_shortcut():
    """Puts a 'Fragle Studio' icon on the Desktop and in the Start menu (Windows). Safe to call every start."""
    if not WIN:
        return
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    target = pyw if os.path.isfile(pyw) else sys.executable
    icon = os.path.join(ROOT, "ui", "fragle.ico")
    places = []
    try:
        desktop = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                                 capture_output=True, text=True, timeout=20).stdout.strip()
        if desktop:
            places.append(desktop)
    except (OSError, subprocess.SubprocessError):
        pass
    places.append(os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs"))
    for folder in places:
        lnk = os.path.join(folder, "Fragle Studio.lnk")
        if not os.path.isdir(folder) or os.path.isfile(lnk):
            continue
        ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{lnk}');$s.TargetPath='{t}';$s.Arguments='\"{srv}\"';"
              "$s.WorkingDirectory='{root}';$s.IconLocation='{icon}';$s.Description='Fragle Studio';$s.Save()").format(
            lnk=lnk.replace("'", "''"), t=target.replace("'", "''"), srv=os.path.join(ROOT, "server.py").replace("'", "''"),
            root=ROOT.replace("'", "''"), icon=icon.replace("'", "''"))
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, timeout=30)
