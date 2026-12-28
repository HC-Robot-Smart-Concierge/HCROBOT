#!/usr/bin/env bash
# From the laptop, with the robot parked. Never deploy maps, credentials or motor configuration.
# bash robot/scripts/deploy_wifi.sh --package
# bash robot/scripts/deploy_wifi.sh <user>@<pi> [--link-monitor|--smart-roaming]
set -euo pipefail
robot_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$robot_dir"
files=(scripts/wifi_watchdog.py scripts/wifi_roaming.py scripts/pi_network_status.py scripts/wifi_heatmap.py scripts/wifi_adapter.py
       scripts/camera_stream.py scripts/lidar_service.py setup_wifi_watchdog_service.sh)
target="${1:---package}"
mode="${2:---smart-roaming}"
case "$mode" in --link-monitor|--smart-roaming) ;; *) echo "Unknown mode: $mode" >&2; exit 2 ;; esac
stage="$(mktemp -d)"
mkdir -p "$stage/scripts" ../output
for f in "${files[@]}"; do
    tr -d '\r' < "$f" > "$stage/$f"
done
cat > "$stage/install.sh" <<'INSTALL'
#!/usr/bin/env bash
# Run as the Pi installation owner, while parked. No automatic robot or motor service restart.
set -euo pipefail
cd "$(dirname "$0")"
dest="${HCROBOT_DIR:-$HOME/HCROBOT/robot}"
mode="${1:---smart-roaming}"
case "$mode" in --link-monitor|--smart-roaming) ;; *) exit 2 ;; esac
[[ -f "$dest/main.py" && -f "$dest/settings.yaml" && -d "$dest/scripts" ]] || {
    echo "Check HCROBOT_DIR. Expected the existing robot directory." >&2; exit 1;
}
sha256sum --quiet -c SHA256SUMS
for tool in python3 nmcli iw ip ping sudo; do
    command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
python3 -m py_compile scripts/*.py
python3 -B -c 'from scripts.wifi_roaming import RoamingMonitor; from scripts.wifi_heatmap import WifiHeatmap'
bash -n setup_wifi_watchdog_service.sh
backup="$(mktemp -d "$dest/wifi-backup.XXXXXXXX")"
mkdir "$backup/scripts"
if [[ -e /etc/systemd/system/hcrobot-wifi-watchdog.service ]]; then
    cp /etc/systemd/system/hcrobot-wifi-watchdog.service "$backup/"
fi
echo "Backup: $backup"
for f in scripts/*.py setup_wifi_watchdog_service.sh; do
    if [[ -e "$dest/$f" ]]; then cp -p "$dest/$f" "$backup/$f"; fi
    tmp="$(mktemp "$dest/$f.XXXXXX")"
    install -m 0644 "$f" "$tmp"
    mv "$tmp" "$dest/$f"
done
cd "$dest"
echo "Reload the existing robot and camera processes when parked. No motor service restarted."
echo "Heatmap collection also needs the updated ROS 2 bridge in the WSL or Pi navigation release."
bash setup_wifi_watchdog_service.sh "$mode"
systemctl is-active hcrobot-wifi-watchdog.service
INSTALL
out="$(cd ../output && pwd)/hc-pi-wifi-upgrade.tar.gz"
(cd "$stage" && bash -n install.sh && sha256sum "${files[@]}" install.sh > SHA256SUMS &&
    tar -czf "$out" "${files[@]}" install.sh SHA256SUMS)
echo "Package: $out"
if [[ "$target" == --package ]]; then exit 0; fi
[[ "$target" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || { echo "Expected user@pi-host" >&2; exit 2; }
remote="hc-wifi-$(date +%Y%m%d%H%M%S)-$RANDOM"
scp "$out" "$target:$remote.tar.gz"
ssh -t "$target" "mkdir -m 700 $remote && tar -xzf $remote.tar.gz -C $remote && bash $remote/install.sh $mode"
