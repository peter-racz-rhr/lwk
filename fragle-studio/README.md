# Fragle Studio

A small app that runs on your own computer. It shows every Fragle Reel with its caption, and it makes new ones when you press **Generate**.

- New hooks come from **the Claude Code you're already logged into**. There's no API key and no extra cost beyond your Claude plan.
- The voice is Bella (Kokoro). It's free, runs offline and has no limits.
- Everything stays in this folder. Videos are saved in `library/`.

## First time (Windows)

1. Double-click **`Fragle Studio Setup.cmd`**. If Windows shows "Windows protected your PC", click **More info → Run anyway**.
2. Wait about 5-10 minutes. It installs everything it needs into its own folder (`%LOCALAPPDATA%\FragleStudio`), with no admin rights, and nothing else on your PC changes.
3. The app opens, and a **Fragle Studio** icon is added to your Desktop and Start menu.

To make *new* videos, the app also needs **Claude Code** installed and logged in once (run `claude` in a terminal).
Running the setup again updates the app and keeps your videos. To rebuild the setup file: `python installer/build.py`.

## Every day

Click the **Fragle Studio** icon. Your browser opens on `http://127.0.0.1:8790`. Press **Quit** (top right) to close it.

- **Generate.** Type an idea (for example: *gym bros*, *Christmas*, *exes again*), or leave it empty. Pick 1, 3, 5 or 10, then press Generate.
  - Claude writes the hooks first. Then each video renders, which takes about 1 to 2 minutes per video.
  - You can keep using the app while it works.
- **Click a video** to watch it, copy the caption, see the answer, download it, or mark it as posted.
- **To post / Posted** filters show what's still waiting.

## Folder layout

```
library/NN-name/   video.mp4, poster.jpg, reel.json (caption, answer, notes, posted)
pipeline/          voice, music and video rendering
ui/                the app's page
trash/             deleted videos end up here
```

## Troubleshooting

- **"Claude Code isn't installed"**: run `claude` in a terminal once and log in, then restart `start.bat`.
- **A video failed**: press Dismiss and generate again. Claude sometimes suggests a perfume or note that doesn't pass the fact checks, and those are skipped on purpose.
- **Port in use**: set `FRAGLE_STUDIO_PORT=8791` before `python server.py`.
