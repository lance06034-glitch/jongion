@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Jongion
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js 24 이상이 필요합니다. https://nodejs.org 에서 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo   처음 실행이라 필요한 파일을 받습니다. 몇 분 걸릴 수 있습니다.
  call npm install --no-fund --no-audit
)
if not exist dist\index.html call npm run build
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep 2; Start-Process 'http://localhost:5180'"
node --disable-warning=ExperimentalWarning server/index.ts
pause
