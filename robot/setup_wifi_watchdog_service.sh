#!/bin/bash
# ============================================================
# Cài đặt Wi-Fi Internet Watchdog cho Raspberry Pi 5
# Tự động kiểm tra Internet mỗi 15s; mất mạng ~45s sẽ tự thử
# chuyển sang Wi-Fi đã lưu khác (theo độ ưu tiên cao nhất).
# ============================================================
set -e

SERVICE_FILE="/etc/systemd/system/hcrobot-wifi-watchdog.service"
ROBOT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_PATH="$ROBOT_DIR/scripts/wifi_watchdog.py"
case "${1:-}" in
    --smart-roaming) MODE=--smart-roaming ;;
    ""|--link-monitor) MODE=--link-monitor ;;
    *) echo "Usage: bash setup_wifi_watchdog_service.sh [--link-monitor|--smart-roaming]" >&2; exit 2 ;;
esac
for tool in nmcli iw ip ping; do
    command -v "$tool" >/dev/null || { echo "Thieu $tool" >&2; exit 1; }
done

if [ ! -f "$SCRIPT_PATH" ]; then
    echo "Khong tim thay $SCRIPT_PATH"
    exit 1
fi

cd "$ROBOT_DIR"
python3 -B -c 'from scripts.wifi_roaming import RoamingMonitor'

echo "==> Dang tao service systemd tai $SERVICE_FILE..."

sudo bash -c "cat << 'EOF' > $SERVICE_FILE
[Unit]
Description=HC-Robot Wi-Fi Internet Watchdog (Auto-failover to saved Wi-Fi)
After=NetworkManager.service network.target
Wants=NetworkManager.service

[Service]
Type=simple
User=root
WorkingDirectory=$ROBOT_DIR
Environment=PYTHONUNBUFFERED=1
EnvironmentFile=-/etc/hcrobot/wifi.env
ExecStart=/usr/bin/python3 $SCRIPT_PATH --interval 15 --fail-threshold 3 --cooldown 300 $MODE
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF"

echo "==> Reload systemd va bat hcrobot-wifi-watchdog.service..."
sudo systemctl daemon-reload
sudo systemctl enable hcrobot-wifi-watchdog.service
sudo systemctl restart hcrobot-wifi-watchdog.service

echo "============================================================"
echo "HOAN TAT! Wi-Fi Watchdog dang chay nen va tu bat khi khoi dong Pi 5."
echo "  - Che do     : $MODE"
echo "  - Trang thai : sudo systemctl status hcrobot-wifi-watchdog.service"
echo "  - Xem log    : journalctl -u hcrobot-wifi-watchdog.service -f"
echo "  - Tat service: sudo systemctl disable --now hcrobot-wifi-watchdog.service"
echo "============================================================"
