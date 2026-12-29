import React, { useEffect, useRef, useState } from 'react';
import { Terminal, Activity, Timer } from 'lucide-react';
import { closeRobotSsh, fetchRobotSshStatus } from '../../../services/operationsApi';
import { pauseSsh } from '../../../components/admin/sshPause';

export default function PiConnectionTests({
  data, robotId = '', unreachable, tx, remaining, children, testing, onOpenSsh, onSshSessionChange, sshSyncTick = 0,
}) {
  const robot = robotId || data?.profile || 'RC-001';
  const [ssh, setSsh] = useState(null);
  const [closing, setClosing] = useState(false);
  const [message, setMessage] = useState('');
  const [events, setEvents] = useState([]);
  const [simulation, setSimulation] = useState(0);
  const [outcome, setOutcome] = useState('');
  const timerActive = useRef(false);
  const dialog = useRef(null);
  const previous = useRef({});
  const eventSeq = useRef(0);
  const live = !data || unreachable ? null : data.telemetry_live;
  const nav = !data || unreachable ? null : data.online;
  const emergencyStopped = live ? data?.emergency_stopped : null;
  const active = ssh?.robot === robot ? ssh.active : null;

  useEffect(() => {
    delete previous.current.SSH;
  }, [robot]);

  useEffect(() => {
    let stopped = false, timer;
    async function read() {
      let state = { robot, active: null, host: '' };
      try {
        const res = await fetchRobotSshStatus(robot);
        state = { robot, active: Boolean(res?.active), host: res?.host || '' };
        onSshSessionChange?.(state.active);
      } catch { /* Unknown */ }
      if (stopped) return;
      setSsh(state);
      timer = setTimeout(read, 3000);
    }
    if (testing && !closing) read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [robot, closing, testing, sshSyncTick]);

  useEffect(() => {
    const started = remaining > 0 && !timerActive.current;
    timerActive.current = remaining > 0;
    if (started) {
      setOutcome('armed');
    } else if (outcome === 'armed' && live === false) {
      setOutcome('lost');
    } else if (outcome === 'lost' && live === true) {
      setOutcome('restored');
    } else if (outcome === 'armed' && remaining === 0 && !unreachable) {
      setOutcome('unknown');
    }
  }, [remaining, live, outcome, unreachable]);

  useEffect(() => {
    if (!simulation) return;
    const timer = setTimeout(() => setSimulation(n => Math.max(0, n - 1)), 1000);
    return () => clearTimeout(timer);
  }, [simulation]);

  const simulating = simulation > 0;
  useEffect(() => {
    const prev = previous.current;
    const next = { SSH: active, MQTT: live, Nav2: nav, API: unreachable ? false : data ? true : null };
    if (simulating || prev.demo === false) next.demo = !simulating;
    const updated = { ...prev };
    const changed = [];
    for (const [name, value] of Object.entries(next)) {
      if (value == null) continue;
      if (prev[name] !== value) {
        changed.push({ name: name === 'demo' ? 'MQTT' : name, value, simulated: name === 'demo' });
        updated[name] = value;
      }
    }
    previous.current = updated;
    if (!changed.length) return;
    const time = new Date().toLocaleTimeString();
    setEvents(old => [
      ...changed.map(item => ({ id: ++eventSeq.current, time, ...item })),
      ...old,
    ].slice(0, 16));
  }, [active, live, nav, data, unreachable, simulating]);

  async function disconnect() {
    dialog.current?.close();
    setClosing(true);
    setMessage('');
    pauseSsh(robot, true);
    try {
      await closeRobotSsh(robot);
      const state = await fetchRobotSshStatus(robot);
      const stillOpen = Boolean(state?.active);
      setSsh({ robot, active: stillOpen, host: state?.host || '' });
      onSshSessionChange?.(stillOpen);
      setMessage(stillOpen ? tx('SSH vẫn đang mở.', 'SSH is still open.')
        : tx('Backend xác nhận phiên đã đóng. Mở SSH và bấm Kết nối lại để nối lại.', 'Session closed. Open SSH and choose Reconnect to start again.'));
    } catch (error) {
      setMessage(tx('Chưa xác nhận ngắt SSH. ', 'Disconnect not confirmed. ') + error.message);
    } finally { setClosing(false); }
  }

  function clearHistory() {
    setEvents([]);
    if (!remaining) setOutcome('');
  }

  const label = value => value == null ? tx('Chưa rõ', 'Unknown') : value ? tx('Có tín hiệu', 'Online') : tx('Mất tín hiệu', 'Offline');

  return <>
    <div className="ps-grid">
      <article className="ps-card">
        <div className="ps-row"><h2><Terminal size={18}/>SSH · {robot}</h2>
          <span className={'ps-label ' + (active ? 'good' : 'muted')}>{active == null ? label(null) : active ? tx('Đang mở', 'Open') : tx('Đã đóng', 'Closed')}</span>
        </div>
        <p>{tx('Ngắt phiên SSH của web để kiểm tra cảm biến có tiếp tục gửi dữ liệu. Phiên PowerShell riêng và Wi-Fi vẫn hoạt động.', 'Close the web SSH session and watch sensor updates. Separate shells and Wi-Fi stay connected.')}</p>
        <div className="ps-actions ps-line">
          {onOpenSsh && <button type="button" disabled={closing} onClick={() => onOpenSsh(robot, ssh?.host || '')}><Terminal size={15}/>{active ? tx('Mở lại SSH', 'Open SSH') : tx('Mở SSH', 'Open SSH')}</button>}
          <button type="button" disabled={!active || closing} onClick={() => dialog.current?.showModal()}>{tx('Ngắt SSH web', 'End web SSH')}</button>
        </div>
        {message && <p role="status">{message}</p>}
        <div className="ps-bottom">
          <div className="ps-row"><b>{tx('Dữ liệu cảm biến MQTT', 'MQTT sensors')}</b><span className={'ps-label ' + (live ? 'good' : 'muted')}>{label(live)}</span></div>
          <div className="ps-row"><b>Pi Nav2</b><span className={'ps-label ' + (nav ? 'good' : 'muted')}>{label(nav)}</span></div>
          <div className="ps-row"><b>{tx('Chốt dừng khẩn cấp', 'Emergency stop')}</b><span className={'ps-label ' + (emergencyStopped == null ? 'muted' : emergencyStopped ? 'warn' : 'good')}>
            {emergencyStopped == null ? tx('Chưa rõ', 'Unknown') : emergencyStopped ? tx('Đang kích hoạt', 'Engaged') : tx('Bình thường', 'Released')}
          </span></div>
        </div>
      </article>
      {children}
    </div>
    <section className="ps-card">
      <div className="ps-row"><h2><Activity size={18}/>{tx('Nhật ký kết nối', 'Connection history')}</h2>
        <div className="ps-line">
          <button type="button" disabled={!!remaining || !live || !!simulation} onClick={() => setSimulation(10)}><Timer size={15}/>{tx('Mô phỏng mất tín hiệu · 10 giây', 'Simulate signal loss · 10s')}</button>
          <button type="button" disabled={!events.length && (!outcome || !!remaining)} onClick={clearHistory}>{tx('Xóa nhật ký', 'Clear history')}</button>
        </div>
      </div>
      <p>{tx('Mô phỏng chỉ thay đổi nhật ký tại đây. Tín hiệu thật vẫn hiển thị ở trên. Nhật ký ghi các thay đổi khi mở trang.', 'Simulation affects this log only. Live readings remain above. Changes are recorded while this page is open.')}</p>
      {outcome && <p role="status" className="ps-note">{{
        armed: tx('Đã hẹn giờ. Đang theo dõi tín hiệu MQTT.', 'Timer armed. Monitoring MQTT.'),
        lost: tx('Đã mất dữ liệu cảm biến. Đang chờ phục hồi.', 'Sensor signal lost. Waiting for recovery.'),
        restored: tx('Đã nhận lại dữ liệu cảm biến sau gián đoạn.', 'Sensor updates resumed after interruption.'),
        unknown: tx('Hết giờ nhưng chưa ghi nhận gián đoạn MQTT. Kiểm tra đường mạng khác.', 'No MQTT outage observed. Check alternate links.'),
      }[outcome]}</p>}
      {simulation > 0 && <p role="status">{tx('Đang mô phỏng mất MQTT', 'Simulated MQTT outage')} · {simulation}s</p>}
      <ol className="ps-history">{events.map(({ id, name, time, value, simulated }) =>
        <li key={id}><time>{time}</time><b>{name} {simulated && tx('(mô phỏng)', '(simulation)')}</b>
          <span className={'ps-label ' + (value ? 'good' : 'warn')}>{label(value)}</span></li>)}</ol>
    </section>
    <dialog ref={dialog} aria-labelledby="ps-ssh-title">
      <h2 id="ps-ssh-title">{tx('Ngắt phiên SSH web?', 'End web SSH session?')}</h2>
      <p>{robot} · {tx('Các lệnh chạy trực tiếp trong phiên này có thể dừng. Chỉ ngắt khi xe đã đỗ.', 'Commands running in this shell may stop. Park the robot first.')}</p>
      <div className="ps-actions ps-line"><button type="button" onClick={() => dialog.current?.close()}>{tx('Hủy', 'Cancel')}</button>
        <button type="button" className="ps-primary" disabled={!active || closing} onClick={disconnect}>{tx('Ngắt SSH', 'End SSH')}</button></div>
    </dialog>
  </>;
}
