@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   Pykachu Go - Install ^& Dev Launcher
echo ==========================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm is not installed or not in PATH.
  pause
  exit /b 1
)

echo [1/2] Running npm install...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo [ERROR] npm install failed.
  pause
  exit /b 1
)

echo [2/2] Running npm run dev...
call npm run dev
if errorlevel 1 (
  echo [ERROR] npm run dev exited with an error.
  pause
  exit /b 1
)
