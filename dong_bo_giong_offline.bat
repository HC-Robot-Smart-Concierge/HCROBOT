@echo off
chcp 65001 > nul
title HC-Robot - Đồng Bộ Giọng Nói Offline Vào Backend Folder
echo =====================================================================
echo Đang đồng bộ toàn bộ giọng nói kịch bản vào thư mục backend...
echo =====================================================================
cd /d "%~dp0"
if exist "backend\venv\Scripts\python.exe" (
    "backend\venv\Scripts\python.exe" "scripts\pre_cache_voices.py"
) else (
    python "scripts\pre_cache_voices.py"
)
echo.
pause
