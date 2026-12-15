@echo off
cd /d "%~dp0"
title Fragle Studio
set PY=
py -3 --version >nul 2>nul && set PY=py -3
if not defined PY python --version >nul 2>nul && set PY=python
if not defined PY (
  echo.
  echo  Python isn't installed yet. Double-click setup.bat first, then start.bat again.
  echo.
  pause
  exit /b
)
echo.
echo  Starting Fragle Studio... your browser will open in a moment.
echo  Keep this window open while you use it. Close it to stop.
echo.
%PY% server.py
echo.
echo  Fragle Studio stopped. If you see an error above, take a screenshot and send it to Claude.
pause
