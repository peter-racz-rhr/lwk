@echo off
cd /d "%~dp0"
title Fragle Studio
python server.py
if errorlevel 1 pause
