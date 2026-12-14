@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبّت. سيُفتح موقع التحميل: اختر النسخة LTS ثم ثبّتها وأعد تشغيل هذا الملف.
  start https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo أول تشغيل: جارٍ تجهيز الملفات، قد يستغرق بضع دقائق...
  call npm install
)
start "" http://localhost:4711
node tools\license-generator\scripts\run.mjs dashboard
pause
