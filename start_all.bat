@echo off
setlocal
title HC-Robot Master 1-Click Launcher

set MAP_NAME=MAP_MAIN
if not "%~1"=="" set MAP_NAME=%~1

echo ============================================================
echo      KHOI CHAY TOAN BO HE THONG HC-ROBOT (1-CLICK ALL)
echo ============================================================
echo.

echo [1/4] Khoi chay Backend FastAPI Server (Port 8000)...
start "HC-Robot [Backend :8000]" /D "%~dp0backend" cmd /k run.bat

echo [2/4] Khoi chay Frontend React App (Port 3000)...
start "HC-Robot [Frontend :3000]" cmd /k "cd /d %~dp0frontend && npm run dev"

if /i "%~1"=="--pi-nav" (
    echo Pi Nav2: chi chay Dashboard va Backend. Kiem tra PI_NAV_PROFILE trong backend\.env.
    goto open_dashboard
)

echo [3/4] Khoi chay ROS 2 Navigation map tinh ^(%MAP_NAME%^) va Rosbridge ^(Port 9090^)...
start "HC-Robot [Navigation Map Tinh :9090]" cmd /k "cd /d %~dp0 && wsl -d Ubuntu-24.04 bash robot/ros2_configs/start_wsl_navigation.sh %MAP_NAME%"

echo [4/4] Mo ket noi SSH vao Raspberry Pi 5...
start "HC-Robot [Raspberry Pi 5 SSH]" /D "%~dp0." cmd /k open_pi5_ssh.bat

echo.
echo ============================================================
echo [HOAN TAT] Da mo cac cua so khoi dong!
echo - Web Admin Navigation: https://localhost:3000/admin/portal
echo - Backend API Docs: http://localhost:8000/docs
echo - ROS 2 Rosbridge: ws://127.0.0.1:9090
echo - Static map: %MAP_NAME% ^(LaserScan khong sua map goc^)
echo - Quet map moi: dung quet_map_mot_lan.bat
echo - Raspberry Pi 5 SSH: phuc@100.93.152.7
echo ============================================================
echo.
:open_dashboard
timeout /t 3 >nul
start "" "https://localhost:3000/admin/portal"

