@echo off
rem Studio setup for Windows (native).  setup.cmd  or  setup.cmd --check
rem On WSL, macOS or Linux use ./setup.sh instead.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Studio needs Node.js 22.12 or newer, and "node" was not found on your PATH.
  echo   Install it with:  winget install OpenJS.NodeJS.LTS   or download from https://nodejs.org
  echo Then open a new terminal and run setup.cmd again.
  exit /b 1
)
node scripts\setup.mjs %*
