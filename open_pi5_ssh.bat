@echo off
setlocal
title Ket Noi SSH Raspberry Pi 5 - HC-Robot
color 0B
echo ========================================================
echo   DANG KET NOI SSH VAO RASPBERRY PI 5 (TAILSCALE VPN)...
echo   Host: 100.93.152.7 (User: phuc)
echo ========================================================
echo.
echo Neu dung mang Wi-Fi noi bo, co the sua IP thanh IP cuc bo.
echo Nhan Ctrl+C neu muon huy ket noi.
echo.
set "PI5_SSH_KEY=%USERPROFILE%\.ssh\hc_robot_pi5_ed25519"
if exist "%PI5_SSH_KEY%" (
    ssh -i "%PI5_SSH_KEY%" -o IdentitiesOnly=yes -o ConnectTimeout=8 phuc@100.93.152.7
) else (
    ssh -o ConnectTimeout=8 phuc@100.93.152.7
)
if errorlevel 255 (
    echo.
    echo [CANH BAO] Khong ket noi duoc qua Tailscale IP 100.93.152.7!
    echo Dang thu ket noi qua Hostname LAN: raspberrypi.local...
    ssh phuc@raspberrypi.local
)
pause
