import { useEffect, useRef, useState } from 'react';
import { getAuthHeaders } from '../../../services/authApi';

const MAX_AGE_MS = 15000;
const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max ? value : null;
const flag = (value) => typeof value === 'boolean' ? value : null;

function metric(device, pattern, min, max) {
  const entry = device?.metrics?.find((item) => typeof item === 'string' && pattern.test(item));
  return inRange(parseFloat(entry), min, max);
}

export function robotConnection({ hardware, extra, robotId, piNav, checking, rosConnected, now = Date.now() }) {
  const valid = hardware && !hardware.unavailable && now - hardware.receivedAt <= MAX_AGE_MS;
  const data = valid ? hardware.data : null;
  const pi = data?.devices?.find((device) => device.id === 'pi5');
  const wifi = data?.devices?.find((device) => device.id === 'wifi');
  const adapter = robotId && data?.wifi_adapter?.profile === robotId
    && data.wifi_adapter.interface === wifi?.interface ? data.wifi_adapter : null;
  const mqtt = data?.mqtt;
  const sameRobot = robotId === 'RC-001' || mqtt?.robot_id === robotId;
  const online = sameRobot ? mqtt?.robot_online : mqtt?.robots?.[robotId]?.online;
  const mqttConnected = mqtt?.enabled === false ? null
    : mqtt?.broker_connected === false ? false : mqtt?.broker_connected ? flag(online) : null;
  const connected = pi?.connected && wifi?.connected;
  const ssid = connected ? wifi.ssid || null : null;
  const ap = connected ? wifi.bssid?.toLowerCase() : null;
  const recent = valid && pi?.connected && extra?.data && extra.target === hardware.target && now - extra.receivedAt <= MAX_AGE_MS
    && (!wifi?.interface || extra.data.interface === wifi.interface)
    && (!extra.data.ssid || extra.data.ssid === ssid) && (!ap || extra.data.bssid?.toLowerCase() === ap) ? extra.data : null;
  const details = connected && recent?.bssid && recent.ssid === ssid && !recent.switching ? recent : null;
  const dbm = connected ? inRange(details?.signal_dbm, -120, -1) ?? metric(wifi, /^-?\d+(?:\.\d+)?\s*dBm$/i, -120, 0) : null;
  const percent = connected ? inRange(details?.signal_percent, 0, 100) ?? metric(wifi, /^\d+(?:\.\d+)?%$/, 0, 100) : null;
  const weak = (details?.signal_dbm == null && wifi?.status === 'degraded') || (dbm != null && dbm <= -76) || (percent != null && percent < 35);
  const status = recent?.switching === true || adapter?.state === 'switching' ? 'switching'
    : !hardware ? 'loading' : !valid ? 'unavailable'
      : pi?.connected === false ? 'unreachable'
        : connected ? (weak ? 'weak' : 'online')
          : pi?.connected && wifi?.status === 'offline' ? 'offline' : 'unknown';
  const gateway = connected ? inRange(details?.gateway_rtt_ms, 0, 60000) : null;
  const ackRecent = mqttConnected && sameRobot && inRange(mqtt?.last_ack_age_sec, 0, 15) != null;
  const transportMs = pi?.connected && (data.transport === 'http' || (data.transport === 'mqtt' && ackRecent))
    ? inRange(pi.latency_ms, 0, 60000) : null;
  return {
    eco: robotId && data?.eco?.profile === robotId ? data.eco : null,
    adapter, iface: wifi?.interface, kind: wifi?.adapter_kind, band: connected ? wifi.band || details?.band : null,
    robotId, status, ssid, percent, dbm, speed: connected ? wifi.speed : null,
    bssid: connected ? ap || details?.bssid?.toLowerCase() || null : null,
    latencyMs: gateway ?? transportMs,
    latencySource: gateway != null ? 'gateway' : transportMs != null ? data.transport : null,
    packetLoss: connected ? inRange(details?.packet_loss_percent, 0, 100) : null,
    samples: details?.gateway_samples,
    limited: flag(details?.limited), smartRoaming: flag(details?.smart_roaming),
    roaming: details?.roaming, lastRoam: details?.last_roam,
    internet: flag(details?.internet), backend: flag(details?.backend), piMqtt: flag(details?.pi_mqtt), mqttConnected,
    rosConnected: piNav || checking ? null : flag(rosConnected),
    mode: checking ? null : piNav ? 'pi' : 'ros',
    receivedAt: hardware?.receivedAt,
  };
}

export function connectionEvent(previous, next) {
  if (!previous || previous.robotId !== next.robotId) return null;
  const linked = (item) => ['online', 'weak'].includes(item.status);
  if (!linked(next)) return null;
  if (linked(previous) && previous.iface && next.iface && previous.iface !== next.iface) return 'adapter';
  if (linked(previous) && previous.ssid && next.ssid && previous.ssid !== next.ssid) return 'network';
  if (linked(previous) && previous.ssid && previous.ssid === next.ssid
      && previous.bssid && next.bssid && previous.bssid !== next.bssid) return 'roamed';
  if (['unreachable', 'unavailable', 'offline', 'switching'].includes(previous.status)) return 'recovered';
  if (previous.internet === false && next.internet === true) return 'internet';
  if (previous.status === 'weak' && next.status === 'online') return 'stronger';
  return null;
}

export function useRobotConnection({ hardware, pi5Ip, robotId, piNav, checking, rosConnected }) {
  const [extra, setExtra] = useState(null);
  const [event, setEvent] = useState(null);
  const [roamedAt, setRoamedAt] = useState(null);
  const previous = useRef(null);
  const target = hardware?.target;
  const reachable = !hardware?.unavailable && hardware?.data?.devices?.some((item) => item.id === 'pi5' && item.connected);

  useEffect(() => {
    setExtra(null);
    if (!reachable || !pi5Ip) return;
    let disposed = false;
    let timer;
    let controller;
    const poll = async () => {
      let delay = 5000;
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      try {
        const query = new URLSearchParams({ target_ip: pi5Ip });
        const response = await fetch(`/api/v1/operations/robot/pi5/system/network_status?${query}`, {
          headers: getAuthHeaders(), signal: controller.signal, cache: 'no-store',
        });
        // Older Pi images still report Wi-Fi strength via hardware-status.
        if (response.status === 404) return;
        if (!response.ok) throw new Error('Network details unavailable');
        const data = await response.json();
        if (data?.limited && !data.switching) delay = 8000;
        if (!disposed && data) setExtra({ data, target, receivedAt: Date.now() });
      } catch {
        if (!disposed) setExtra(null);
      } finally {
        clearTimeout(timeout);
      }
      if (!disposed) timer = setTimeout(poll, delay);
    };
    poll();
    return () => {
      disposed = true;
      controller?.abort();
      clearTimeout(timer);
    };
  }, [pi5Ip, target, reachable]);

  const connection = robotConnection({ hardware, extra, robotId, piNav, checking, rosConnected });
  if (!pi5Ip) connection.status = 'unknown';
  const { status, ssid, bssid, internet, iface } = connection;
  useEffect(() => {
    const next = { robotId, status, ssid, bssid, internet, iface };
    const change = connectionEvent(previous.current, next);
    if (change === 'roamed') setRoamedAt(Date.now());
    else if (previous.current?.robotId !== robotId || previous.current?.ssid !== ssid || previous.current?.iface !== iface) setRoamedAt(null);
    previous.current = next;
    if (change) setEvent({ robotId, change });
    else if (!['online', 'weak'].includes(status)) setEvent(null);
  }, [robotId, status, ssid, bssid, internet, iface]);
  useEffect(() => {
    if (!event) return;
    const timer = setTimeout(() => setEvent(null), 6500);
    return () => clearTimeout(timer);
  }, [event]);
  return { ...connection, roamedAt, event: event?.robotId === robotId ? event.change : null };
}
