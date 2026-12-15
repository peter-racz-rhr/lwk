@echo off
cd /d "%~dp0"
title Fragle Studio setup
echo.
echo  Fragle Studio setup. This takes a few minutes, once.
echo.

set PY=
set NEW=
py -3 --version >nul 2>nul && set PY=py -3
if not defined PY python --version >nul 2>nul && set PY=python
if not defined PY (
  echo  Installing Python...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  set NEW=1
)
where node >nul 2>nul || (
  echo  Installing Node.js...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set NEW=1
)
where ffmpeg >nul 2>nul || (
  echo  Installing ffmpeg...
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  set NEW=1
)
if defined NEW (
  echo.
  echo  Python, Node or ffmpeg was just installed. Close this window and double-click setup.bat again.
  pause
  exit /b
)

echo  Installing Python packages...
%PY% -m pip install --upgrade -r requirements.txt || goto :fail
echo  Installing the video renderer...
call npm install || goto :fail
call npx playwright install chromium || goto :fail
echo  Downloading the voice model...
%PY% pipeline\setup_models.py || goto :fail

where claude >nul 2>nul || (
  echo.
  echo  Claude Code wasn't found. Install it from https://claude.com/claude-code
  echo  then open a terminal, run:  claude   and log in once.
)
echo.
echo  All set. Double-click start.bat to open Fragle Studio.
pause
exit /b

:fail
echo.
echo  Something failed above. Take a screenshot and send it to Claude.
pause
