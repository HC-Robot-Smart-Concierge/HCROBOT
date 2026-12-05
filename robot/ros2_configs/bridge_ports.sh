#!/bin/bash
# Read only the numeric bridge settings. Do not execute the backend dotenv file.
_bridge_env="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/backend/.env"

_bridge_port_setting() {
    local key="$1" fallback="$2"
    if [[ ! -r "$_bridge_env" ]]; then
        printf '%s\n' "$fallback"
        return
    fi
    awk -v key="$key" -v fallback="$fallback" '
        $0 ~ ("^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=") {
            value = substr($0, index($0, "=") + 1)
            sub(/[[:space:]]*#.*/, "", value)
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
            gsub(/^["\047]|["\047]$/, "", value)
            found = 1
        }
        END { print (found ? value : fallback) }
    ' "$_bridge_env"
}

ROSBRIDGE_PORT="${ROSBRIDGE_PORT-$(_bridge_port_setting ROSBRIDGE_PORT 9090)}"
FOXGLOVE_PORT="${FOXGLOVE_PORT-$(_bridge_port_setting FOXGLOVE_PORT 8765)}"
if [[ ! "$ROSBRIDGE_PORT" =~ ^[0-9]{1,5}$ || ! "$FOXGLOVE_PORT" =~ ^[0-9]{1,5}$ ]] \
    || (( 10#$ROSBRIDGE_PORT < 1 || 10#$ROSBRIDGE_PORT > 65535 || 10#$FOXGLOVE_PORT < 1 || 10#$FOXGLOVE_PORT > 65535 )); then
    echo 'ROSBRIDGE_PORT and FOXGLOVE_PORT must be between 1 and 65535.' >&2
    return 1
fi
ROSBRIDGE_PORT=$((10#$ROSBRIDGE_PORT))
FOXGLOVE_PORT=$((10#$FOXGLOVE_PORT))
if [[ "$ROSBRIDGE_PORT" == "$FOXGLOVE_PORT" ]]; then
    echo 'ROSBRIDGE_PORT and FOXGLOVE_PORT must be different.' >&2
    return 1
fi
export ROSBRIDGE_PORT FOXGLOVE_PORT
unset _bridge_env
unset -f _bridge_port_setting
