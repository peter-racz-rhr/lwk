"""Builds dist/Fragle Studio Setup.cmd: one file that installs and opens Fragle Studio on Windows."""
import sys, base64, io, os, subprocess, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
HEADER = (
    '@echo off\r\n'
    'set "FRAGLE_SELF=%~f0"\r\n'
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:FRAGLE_SELF); '
    "Invoke-Expression (($t -split ('#PS'+'-SCRIPT#'))[1])\"\r\n"
    'exit /b\r\n'
)


def main():
    update = "--update" in sys.argv  # small file for people who already have the videos
    files = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"], cwd=ROOT,
                           capture_output=True, text=True, check=True).stdout.split()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            if f.startswith(("installer/", "library/")) or f.endswith((".bat",)):
                continue
            z.write(os.path.join(ROOT, f), f)
        lib = os.path.join(ROOT, "library")  # the finished videos ship inside the installer
        for d, _, names in os.walk(lib):
            if update and not os.path.relpath(d, lib).startswith("_img"):
                continue
            for n in names:
                full = os.path.join(d, n)
                z.write(full, os.path.relpath(full, ROOT).replace(os.sep, "/"), zipfile.ZIP_STORED if n.endswith(".mp4") else zipfile.ZIP_DEFLATED)
        sha = subprocess.run(["git", "log", "-1", "--format=%H", "--", "."], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        z.writestr("VERSION", sha)  # lets the app's auto-updater know what it has
    b64 = base64.encodebytes(buf.getvalue()).decode().replace("\n", "\r\n")
    with open(os.path.join(HERE, "setup.ps1"), encoding="utf-8") as f:
        ps = f.read().replace("\r\n", "\n").replace("\n", "\r\n")
    out = HEADER + "#PS-SCRIPT#\r\n" + ps + "\r\n#PS-SCRIPT#\r\n#ZIP-DATA#\r\n" + b64 + "#ZIP-DATA#\r\n"
    os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
    dst = os.path.join(ROOT, "dist", "Fragle Studio Update.cmd" if update else "Fragle Studio Setup.cmd")
    with open(dst, "w", encoding="ascii", newline="") as f:
        f.write(out)
    print(dst, len(out) // 1024, "KB,", len(files), "files")


if __name__ == "__main__":
    main()
