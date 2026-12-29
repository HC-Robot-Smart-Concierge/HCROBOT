import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Cpu, Map as MapIcon, Navigation, RefreshCw, Search, Upload, Wifi, WifiOff } from 'lucide-react';
import { fetchRobotProfile, listRobotProfiles, piSyncRequest } from '../../../services/operationsApi';
import { Pi5SshTerminalModal } from '../../../components/admin/Pi5SshTerminalModal';
import PiConnectionTests from './PiConnectionTests';
import './pi-sync.css';

function ControllerPanel({ data, tx, busy, online, ready, act, onOpenMaps }) {
  const [profiles, setProfiles] = useState([]);
  const [selected, setSelected] = useState('');
  const [request, setRequest] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const dialog = useRef(null);
  const paired = Boolean(data?.profile);
  const confirmed = online && Boolean(data?.epoch) && ['pi', 'wsl'].includes(data?.controller);
  const active = confirmed && data.controller === 'pi';
  const changing = busy === '/controller' || data?.switching;
  const canSwitch = ready && confirmed && paired && !changing;
  const canBind = !paired && data?.can_pair && online && !busy && selected;
  const label = changing ? tx('Đang chuyển…', 'Switching…') : !confirmed ? tx('Chưa xác nhận', 'Unconfirmed')
    : active ? tx('Đang bật', 'On') : tx('Đã tắt · WSL', 'Off · WSL');

  useEffect(() => {
    if (!data || paired) return;
    const abort = new AbortController();
    listRobotProfiles({ signal: abort.signal }).then(items => {
      if (!abort.signal.aborted) setProfiles(Array.isArray(items) ? items : []);
    }).catch(() => { if (!abort.signal.aborted) setLoadError(true); });
    return () => abort.abort();
  }, [paired, !!data]);

  function ask(action) {
    setRequest({ action, epoch: data.epoch, profile: selected });
    dialog.current.showModal();
  }
  function accept() {
    dialog.current.close();
    if (request.action === 'pair') {
      act('/profile', { profile: request.profile, epoch: request.epoch }, tx('Đã liên kết hồ sơ robot.', 'Robot paired.'));
    } else {
      act('/controller', { controller: request.action, epoch: request.epoch }, request.action === 'pi'
        ? tx('Pi xác nhận đã nhận quyền tự hành.', 'The Pi confirmed autonomous control.')
        : tx('Pi đã nhường quyền điều khiển cho WSL.', 'The Pi confirmed WSL control.'));
    }
  }
  return <section className="ps-card ps-controller">
    <div className="ps-row">
      <h2><Navigation size={19}/>{tx('Pi tự hành', 'Pi autonomy')}</h2>
      <div className="ps-line">
        <span className={'ps-label ' + (active && !changing ? 'good' : 'muted')}>{label}</span>
        <button type="button" role="switch" className="ps-switch" aria-label={tx('Pi tự hành', 'Pi autonomy')}
          aria-checked={!!active} disabled={!canSwitch} onClick={() => ask(active ? 'wsl' : 'pi')}><span/></button>
      </div>
    </div>
    {online && data?.standby_route && <p role="status">
      {tx('Pi đã nhận tuyến dự phòng', 'Standby route confirmed')} · {data.standby_route}
    </p>}
    {online && active && data?.progress?.transferred && <p role="status">
      {tx('Pi tiếp quản tuyến', 'Pi took over the route')} · {data.mission} ·
      {' '}{tx('Điểm đích', 'Target point')} {data.progress.point_index + 1}/{data.route_points}
    </p>}
    {!paired && data ? <>
      <p>{tx('Chọn hồ sơ đúng với thiết bị MQTT ', 'Select the robot assigned to MQTT device ')}<b>{data.mqtt_id}</b>.</p>
      <div className="ps-line ps-pair">
        <select value={selected} aria-label={tx('Hồ sơ robot', 'Robot profile')} onChange={e => setSelected(e.target.value)}>
          <option value="">{tx('Chọn robot', 'Select robot')}</option>
          {profiles.map(robot => <option key={robot.id} value={robot.id}>{robot.name} · {robot.id}{robot.ip_address ? ' · ' + robot.ip_address : ''}</option>)}
        </select>
        <button type="button" className="ps-primary" disabled={!canBind} onClick={() => ask('pair')}>{tx('Liên kết', 'Pair robot')}</button>
      </div>
      {loadError && <p>{tx('Không tải được hồ sơ robot. Hãy mở lại tab.', 'Could not load robot profiles. Reopen this tab.')}</p>}
    </> : confirmed && <p>{active
      ? tx('Pi định vị, tìm đường và đi tiếp đến đích đã nhận nếu mất kết nối.', 'The Pi localizes and navigates to the accepted destination even if the network drops.')
      : tx('WSL điều hướng qua mạng. Pi vẫn giữ bản đồ và chờ lệnh chuyển chế độ.', 'WSL navigates over the network. The Pi retains its maps and stays on standby.')}</p>}
    <div className="ps-row ps-controller-help">
      <p>{!online ? tx('Cần kết nối với Pi để xác nhận và đổi chế độ.', 'Connect to the Pi to check or change mode.')
        : !confirmed ? tx('Cần cập nhật driver và gói Nav2 hỗ trợ chuyển chế độ.', 'Update the motor driver and Pi Nav2 kit to switch modes.')
          : changing ? tx('Đang chờ phản hồi từ bộ điều khiển motor.', 'Waiting for the motor controller.')
            : data.busy || (!data.ready && paired) || (!paired && !data.can_pair)
              ? tx('Chờ xe dừng, kết thúc nhiệm vụ và xác nhận trạng thái cảm biến.', 'Wait for the robot to stop, finish its task and report sensor status.')
              : tx('Chỉ chuyển khi xe đã dừng. Không tự chuyển khi mất Wi-Fi.', 'Switch only when stopped. Wi-Fi loss does not change modes.')}</p>
      {paired && confirmed && !active && <button type="button" onClick={onOpenMaps}>{tx('Mở bản đồ WSL', 'Open WSL map')}</button>}
    </div>
    <dialog ref={dialog} onClose={() => setRequest(null)} aria-labelledby="ps-controller-question">
      <h2 id="ps-controller-question">{request?.action === 'pair' ? tx('Liên kết robot?', 'Pair robot?')
        : request?.action === 'pi' ? tx('Bật Pi tự hành?', 'Enable Pi autonomy?') : tx('Chuyển về WSL?', 'Switch to WSL?')}</h2>
      {request?.action === 'pair' ? <p>{tx('Liên kết hồ sơ ', 'Pair profile ')}<b>{request.profile}</b>{tx(' với thiết bị ', ' with device ')}<b>{data?.mqtt_id}</b>?
        {' '}{tx('Bản đồ sẽ tự đồng bộ nếu công tắc đồng bộ đang bật.', 'Maps will sync if auto-sync is enabled.')}</p>
        : <p>{request?.action === 'pi'
          ? tx('Dừng phiên lái hoặc quét map bằng WSL trước. Pi sẽ nhận lệnh Tới Đích sau khi định vị trên đúng bản đồ.', 'Stop WSL driving or mapping first. The Pi accepts goals once localized on the correct map.')
          : tx('Pi sẽ ngừng nhận đích tự hành. Mở Bản đồ & Khu vực để chạy Nav2 trên WSL nếu chưa mở. WSL cần giữ kết nối với xe.', 'Pi goals will be disabled. Start WSL Nav2 from Maps & Zones if needed. Keep the robot connected.')}</p>}
      <div className="ps-line ps-actions">
        <button type="button" onClick={() => dialog.current.close()}>{tx('Hủy', 'Cancel')}</button>
        <button type="button" className="ps-primary" disabled={request?.epoch !== data?.epoch || (request?.action === 'pair' ? !canBind : !canSwitch)}
          onClick={accept}>{tx('Xác nhận', 'Confirm')}</button>
      </div>
    </dialog>
  </section>;
}

export function usePiSyncControl({ enabled = true, language = 'VI', robotId = '' } = {}) {
  const tx = useCallback((vi, en) => language === 'EN' ? en : vi, [language]);
  const [data, setData] = useState(null);
  const [unreachable, setUnreachable] = useState(false);
  const [busy, setBusy] = useState('');
  const [duration, setDuration] = useState(60);
  const [remaining, setRemaining] = useState(0);
  const [notice, setNotice] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [supervised, setSupervised] = useState(false);
  const dialog = useRef(null);
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const result = await piSyncRequest();
      if (id !== sequence.current) return;
      setData(result);
      setUnreachable(false);
      setRemaining(Math.max(0, Math.ceil(result.restore_at - result.now)));
    } catch {
      if (id === sequence.current) setUnreachable(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer;
    let disposed = false;
    async function poll() {
      await refresh();
      if (!disposed) timer = setTimeout(poll, 3500);
    }
    poll();
    const clock = setInterval(() => setRemaining(value => Math.max(0, value - 1)), 1000);
    return () => { disposed = true; sequence.current++; clearTimeout(timer); clearInterval(clock); };
  }, [enabled, refresh]);

  useEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);

  const online = !!data?.online && !unreachable;
  const configured = !!data?.profile;
  const mismatchLock = Boolean(robotId && configured && data.profile !== robotId);
  const ready = online && data.ready && !busy;
  const tools = online ? data.network_tools : null;
  const missingTimer = tools?.['systemd-run'] !== true || tools?.nmcli !== true;
  const canPause = !mismatchLock && configured && online && data.controller === 'pi' && !data.switching
    && data.supported && !busy && !remaining && data.radio === true && !missingTimer
    && (ready || data.mission === 'RUNNING');
  const canEnableWifi = !mismatchLock && configured && online && !busy && Boolean(data?.telemetry_live)
    && data?.radio != null && (!data.radio || remaining > 0);
  const pauseLockReason = !remaining && !canPause && !busy ? (
    mismatchLock ? tx(`Pi Nav2 đang liên kết với ${data.profile}.`, `Pi Nav2 is paired with ${data.profile}.`)
      : !online ? tx('Chưa nhận tín hiệu Pi Nav2. Kiểm tra hc-pi-nav và MQTT trên Pi.', 'No Pi Nav2 signal. Check hc-pi-nav and MQTT.')
      : !data.supported ? tx('Pi đang chạy bản chưa hỗ trợ đồng bộ và kiểm thử. Hãy cập nhật gói điều hướng.', 'Update the Pi navigation kit to enable sync and testing.')
      : !configured ? tx('Liên kết robot tại Điều hướng & bản đồ.', 'Pair the robot in Navigation & maps.')
      : data.controller !== 'pi' || data.switching ? tx('Cần Pi giữ quyền lái. Không ngắt Wi-Fi khi WSL điều khiển.', 'Pi must own control. Wi-Fi pause is locked under WSL.')
      : !data.telemetry_live || !tools ? tx('Chưa nhận dữ liệu điều khiển Wi-Fi từ dịch vụ phần cứng trên Pi.', 'No Wi-Fi control telemetry from the Pi hardware service.')
      : missingTimer ? tx('Thiếu công cụ nmcli hoặc systemd-run trên Pi.', 'Missing nmcli or systemd-run on Pi.')
      : data.radio !== true ? tx('Wi-Fi trên Pi đang tắt.', 'Pi Wi-Fi is currently off.')
      : tx('Chờ xe dừng hẳn hoặc hoàn tất đổi bản đồ trước khi ngắt Wi-Fi.', 'Wait for map switch or startup to finish before pausing Wi-Fi.')
  ) : '';

  const act = useCallback(async (path, body, message) => {
    if (busy) return;
    setBusy(body.name || path);
    setNotice(null);
    try {
      await piSyncRequest(path, body);
      if (path === '/wifi') setRemaining(body.seconds ? body.seconds + 2 : 0);
      setNotice({ message, at: Date.now() });
    } catch (error) {
      setNotice({ error: true, message: error.message || tx('Chưa nhận phản hồi từ Pi.', 'No response from Pi.'), at: Date.now() });
    } finally {
      await refresh();
      setBusy('');
    }
  }, [busy, refresh, tx]);

  const radio = useCallback(seconds => act('/wifi', { seconds, supervised: !!seconds && supervised },
    seconds ? tx('Pi đã đặt lịch bật lại Wi-Fi.', 'Wi-Fi recovery timer armed.') : tx('Pi đã bật Wi-Fi.', 'Wi-Fi enabled.')),
  [act, supervised, tx]);

  function approve() {
    if (confirm?.wifi) {
      if (!supervised || !canPause) return;
      radio(duration);
    } else if (confirm) {
      if (!ready) return;
      act('/map', { name: confirm.name, version: confirm.version, action: 'activate' },
        tx('Pi đã nhận yêu cầu. Đợi Nav2 khởi động lại và định vị.', 'Waiting for Nav2 to restart and localize.'));
    }
    dialog.current?.close();
  }

  return {
    data, unreachable, busy, duration, setDuration, remaining, notice, confirm, setConfirm,
    supervised, setSupervised, dialog, refresh, act, radio, approve,
    online, configured, mismatchLock, ready, tools, missingTimer, canPause, canEnableWifi, pauseLockReason,
    tone: online ? 'good' : 'muted',
    status: unreachable ? tx('Mất kết nối máy chủ', 'Server unreachable')
      : !data ? tx('Đang tải', 'Loading') : !configured ? tx('Chưa cấu hình', 'Not configured')
        : online ? tx('Đã kết nối', 'Connected') : tx('Pi ngoại tuyến', 'Pi offline'),
  };
}

export default function AdminPiSyncTab({
  language,
  onOpenMaps,
  embedded = false,
  robotId = '',
  syncControl = null,
  sshSyncTick: externalSshTick = 0,
  onOpenSsh: externalOpenSsh = null,
  onSshSessionChange = null,
}) {
  const tx = (vi, en) => language === 'EN' ? en : vi;
  const [testing, setTesting] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(false);
  const [sshModal, setSshModal] = useState(null);
  const [profileHost, setProfileHost] = useState('');
  const [localSshTick, setLocalSshTick] = useState(0);
  const openingSsh = useRef(false);

  const internalControl = usePiSyncControl({ enabled: !syncControl, language, robotId });
  const control = syncControl || internalControl;
  const {
    data, unreachable, busy, duration, setDuration, remaining, notice, confirm, setConfirm,
    supervised, setSupervised, dialog, refresh, act, radio, approve,
    online, configured, ready, tools, canPause, canEnableWifi, pauseLockReason, tone, status,
  } = control;

  const rows = data?.maps || [];
  const stored = rows.filter(row => row.active || row.stored).length;
  const visible = rows.filter(row => (!filter || !(row.active || row.stored))
    && row.name.toLowerCase().includes(query.toLowerCase()));
  const sshSyncTick = externalSshTick + localSshTick;

  async function openSsh(targetRobotId, activeHost) {
    if (externalOpenSsh) {
      externalOpenSsh(targetRobotId, activeHost);
      return;
    }
    if (openingSsh.current) return;
    let resolvedHost = activeHost || profileHost || '';
    if (!resolvedHost) {
      openingSsh.current = true;
      try {
        const profile = await fetchRobotProfile(targetRobotId);
        resolvedHost = profile?.ip_address || '';
        if (resolvedHost) setProfileHost(resolvedHost);
      } catch {
        // Fall back to default target host in modal.
      } finally {
        openingSsh.current = false;
      }
    }
    setSshModal({ robotId: targetRobotId, host: resolvedHost });
  }

  return <>
  <div className={embedded ? 'pisync ps-embedded' : 'pisync'}>
    <header className="ps-row">
      <div>
        <h1>{embedded ? tx('Kiểm thử & Đồng bộ Pi 5', 'Pi 5 testing & sync') : tx('Kiểm thử Pi 5', 'Pi 5 testing')}</h1>
        <p>{tx('Theo dõi SSH, MQTT, ngắt mạng tạm thời và đồng bộ bản đồ tự hành.', 'Monitor SSH, MQTT, temporary disconnects and navigation map sync.')}</p>
      </div>
      <div className="ps-line">
        <span className={'ps-label ' + tone}><i />{testing ? 'Pi Nav2 · ' : ''}{status}</span>
        {!embedded && <button type="button" onClick={refresh} aria-label={tx('Làm mới', 'Refresh')}><RefreshCw size={15}/></button>}
      </div>
    </header>
    <nav className="ps-line ps-tabs">
      <button type="button" aria-pressed={testing} onClick={() => setTesting(true)}>{tx('Sự cố kết nối', 'Connection failures')}</button>
      <button type="button" aria-pressed={!testing} onClick={() => setTesting(false)}>{tx('Điều hướng & bản đồ', 'Navigation & maps')}</button>
    </nav>
    {!testing && <ControllerPanel data={data} tx={tx} busy={busy} online={online} ready={ready} act={act} onOpenMaps={onOpenMaps}/>}
    {(unreachable || (online && !data.supported)) && <div className="ps-note warn" role="alert">
      <AlertTriangle size={17}/>
      {unreachable ? tx('Không đọc được trạng thái. Kiểm tra backend và đăng nhập Admin.', 'Check backend and admin login.')
        : tx('Pi đang chạy bản chưa hỗ trợ đồng bộ. Hãy cập nhật gói điều hướng.', 'Update the navigation kit on the Pi to enable sync.')}
    </div>}
    {notice && <div role="status" className={'ps-note ' + (notice.error ? 'warn' : '')}>
      {notice.error ? <AlertTriangle size={17}/> : <Check size={17}/>}{notice.message}
    </div>}
    <div hidden={!testing}>
      <PiConnectionTests
        data={data}
        robotId={robotId}
        tx={tx}
        unreachable={unreachable}
        remaining={remaining}
        testing={testing}
        sshSyncTick={sshSyncTick}
        onOpenSsh={openSsh}
        onSshSessionChange={onSshSessionChange}
      >
      <article className="ps-card">
        <div className="ps-row"><h2><Wifi size={19}/>{tx('Ngắt Wi-Fi thật', 'Disconnect Wi-Fi')}</h2>
          <span className={'ps-label ' + (online && data?.radio ? 'good' : 'muted')}>
            {!online || data?.radio == null ? tx('Chưa rõ', 'Unknown') : data.radio ? tx('Đang bật', 'On') : tx('Đã tắt', 'Off')}
          </span>
        </div>
        <p>{tx('Tắt Wi-Fi thật sẽ ngắt SSH và MQTT nếu chúng dùng Wi-Fi. Pi đặt lịch bật lại trước khi ngắt. Kết nối lại có thể mất thêm thời gian.', 'This turns Wi-Fi off and disconnects SSH and MQTT over Wi-Fi. The Pi schedules recovery first. Reconnecting may take longer.')}</p>
        <details>
          <summary>{tx('Công cụ mạng trên Pi', 'Network tools on Pi')}</summary>
          <p>{tx('Chỉ đọc thông tin Pi gửi khi dịch vụ khởi động. Mở mục này không đổi cấu hình mạng.', 'Read-only inventory from service startup. Opening this section leaves networking unchanged.')}</p>
          {['nmcli', 'systemd-run', 'tc'].map(name => <div className="ps-row" key={name}>
            <code>{name}</code>
            <span className={'ps-label ' + (tools?.[name] === true ? 'good' : 'muted')}>
              {tools?.[name] == null ? tx('Chưa có dữ liệu', 'Unknown') : tools[name] ? tx('Đã tìm thấy', 'Found') : tx('Không tìm thấy', 'Missing')}
            </span>
          </div>)}
          <p>{tx('Hẹn giờ cần nmcli và systemd-run. Danh sách chưa kiểm tra quyền thực thi lệnh quản trị. Tab này chưa hỗ trợ giới hạn băng thông bằng tc.', 'Timed tests require nmcli and systemd-run. Admin privileges are unverified. Bandwidth limiting via tc is not available here yet.')}</p>
        </details>
        {pauseLockReason && <p className="ps-note warn" role="status">{pauseLockReason}</p>}
        <div className="ps-line ps-actions">
          <select aria-label={tx('Thời gian tắt Wi-Fi', 'Pause duration')} value={duration} disabled={!!remaining || !!busy}
            onChange={e => setDuration(Number(e.target.value))}>
            {[30, 60, 120].map(n => <option key={n} value={n}>{n} {tx('giây', 'seconds')}</option>)}
          </select>
          <button type="button" disabled={!canPause} onClick={() => { setSupervised(false); setConfirm({ wifi: true }); }}><WifiOff size={15}/>{tx('Tắt Wi-Fi', 'Pause Wi-Fi')}</button>
          <button type="button" disabled={!canEnableWifi}
            onClick={() => radio(0)}><Wifi size={15}/>{tx('Bật Wi-Fi', 'Enable Wi-Fi')}</button>
        </div>
        <div className="ps-bottom"><p>{remaining ? tx('Dự kiến bật lại sau ', 'Scheduled recovery in ') + remaining + 's'
          : data?.radio_error ? tx('Kiểm tra NetworkManager trên Pi.', 'Check NetworkManager on Pi.')
          : tx('Khi mất mạng, lệnh Dừng từ Dashboard không tới được xe.', 'Dashboard stop commands cannot reach an offline robot.')}</p></div>
      </article>
      </PiConnectionTests>
    </div>
    {!testing && <>
    <section className="ps-controller">
      <article className="ps-card">
        <div className="ps-row"><h2><Cpu size={19}/>{data?.profile || 'Raspberry Pi 5'}</h2>
          <span className={'ps-label ' + tone}>{!online ? tx('Chưa xác nhận', 'Unconfirmed')
            : data.activating ? tx('Đang đổi map', 'Switching map') : data.busy ? tx('Có nhiệm vụ', 'On mission')
              : data.ready ? tx('Đã dừng', 'Stopped') : tx('Chưa sẵn sàng', 'Not ready')}</span>
        </div>
        <p>{online ? tx('Bản đồ đang dùng', 'Active map') : tx('Bản đồ ghi nhận lần cuối', 'Last known map')}</p>
        <strong className="ps-name">{data?.active || '—'}</strong>
        <span className="ps-version" title={data?.version}>{data?.version?.slice(0, 12) || '—'}</span>
        <div className="ps-row ps-bottom">
          <div><b>{tx('Tự động đồng bộ', 'Auto-sync')}</b><p>{tx('Gửi map mới và các lớp vùng khi xe dừng.', 'Send new maps and masks while stopped.')}</p></div>
          <button type="button" className="ps-switch" role="switch" aria-label={tx('Tự động đồng bộ', 'Auto-sync')} aria-checked={!!data?.auto}
            disabled={!!busy || !configured || unreachable} onClick={() => act('/auto', { auto: !data.auto },
              data.auto ? tx('Đã tạm dừng đồng bộ.', 'Auto-sync paused.') : tx('Đã bật đồng bộ.', 'Auto-sync enabled.'))}><span/></button>
        </div>
      </article>
    </section>
    <section className="ps-card">
      <div className="ps-row"><h2><MapIcon size={18}/>{tx('Kho bản đồ', 'Map library')}</h2>
        <b>{stored}/{rows.length} {tx('map có trên Pi', 'maps on Pi')}</b>
      </div>
      <p>{tx('Map lưu trên Pi chỉ được dùng sau khi bạn chọn kích hoạt. Bản đồ chính và hai lớp vùng được kiểm tra cùng nhau.', 'Activate a saved map to use it. Both masks and the base map are verified together.')}</p>
      <div className="ps-row ps-tools">
        <label className="ps-search"><Search size={15}/><input value={query} placeholder={tx('Tìm tên map', 'Find a map')} onChange={e => setQuery(e.target.value)}/></label>
        <label className="ps-line"><input type="checkbox" checked={filter} onChange={e => setFilter(e.target.checked)}/>{tx('Chưa đồng bộ', 'Pending only')}</label>
      </div>
      <div className="ps-table"><table>
        <thead><tr><th>{tx('Bản đồ', 'Map')}</th><th>{tx('Phiên bản', 'Version')}</th><th>{tx('Trạng thái', 'State')}</th><th>{tx('Thao tác', 'Actions')}</th></tr></thead>
        <tbody>{visible.map(row => <tr key={row.name}>
          <td><b>{row.name}</b></td><td className="ps-version" title={row.version}>{row.version?.slice(0, 10) || '—'}</td>
          <td>
            <span className={'ps-label ' + (row.error ? 'bad' : row.active || row.stored ? 'good' : 'muted')}>
              {row.sending || busy === row.name ? tx('Đang gửi', 'Sending') : row.error ? tx('Cần kiểm tra', 'Check')
                : row.active ? tx('Đang dùng', 'Active') : row.stored ? tx('Đã lưu trên Pi', 'Stored')
                  : !row.version ? tx('Chờ tạo lớp vùng', 'Waiting for masks') : tx('Chờ đồng bộ', 'Pending')}
            </span>
            {row.error && <p>{row.error}</p>}
          </td>
          <td><div className="ps-line">
            <button type="button" disabled={!ready} onClick={() => act('/map', { action: 'send', name: row.name, version: row.version },
              tx('Pi đã xác nhận lưu map ', 'Map saved on Pi • ') + row.name)}><Upload size={14}/>{row.stored ? tx('Gửi lại', 'Resend') : tx('Gửi', 'Send')}</button>
            <button type="button" className="ps-primary" disabled={!ready || !row.stored || row.active} onClick={() => setConfirm(row)}>{tx('Kích hoạt', 'Activate')}</button>
          </div></td>
        </tr>)}</tbody>
      </table></div>
      {!visible.length && <p className="ps-empty">{!data ? status : tx('Không có bản đồ phù hợp.', 'No matching maps.')}</p>}
    </section>
    </>}
    <dialog ref={dialog} onClose={() => setConfirm(null)} aria-labelledby="ps-question">
      <h2 id="ps-question">{confirm?.wifi ? tx('Tạm tắt Wi-Fi của Pi?', 'Pause Pi Wi-Fi?') : tx('Đổi bản đồ tự hành?', 'Switch navigation map?')}</h2>
      {confirm?.wifi ? <>
        <p>{tx('Wi-Fi sẽ tắt trong ', 'Wi-Fi will pause for ') + duration + tx(' giây. Robot có thể vẫn di chuyển. Khi mất liên lạc bạn không thể dừng xe từ Dashboard.', ' seconds. The robot may keep moving. Remote stop will not work offline.')}</p>
        <label className="ps-line">
          <span>{tx('Thời gian tắt:', 'Pause duration:')}</span>
          <select aria-label={tx('Chọn thời gian tắt Wi-Fi', 'Select Wi-Fi pause duration')} value={duration} disabled={!!remaining || !!busy}
            onChange={e => setDuration(Number(e.target.value))}>
            {[30, 60, 120].map(n => <option key={n} value={n}>{n} {tx('giây', 'seconds')}</option>)}
          </select>
        </label>
        <label className="ps-line"><input type="checkbox" checked={supervised} onChange={e => setSupervised(e.target.checked)}/>
          {tx('Có người giám sát cạnh xe và có thể dừng motor tại chỗ.', 'An observer is at the robot with a local motor cutoff.')}</label>
      </> : <p>{tx('Nav2 sẽ khởi động lại và định vị trên ', 'Nav2 will restart and localize on ')}<b>{confirm?.name}</b>. {tx('Xác nhận xe đang ở đúng khu vực này.', 'Confirm the robot is in this area.')}</p>}
      <div className="ps-line ps-actions">
        <button type="button" onClick={() => dialog.current.close()}>{tx('Hủy', 'Cancel')}</button>
        <button type="button" className="ps-primary" disabled={confirm?.wifi ? !supervised || !canPause : !ready}
          onClick={approve}>{confirm?.wifi ? tx('Tắt có hẹn giờ', 'Pause with timer') : tx('Kích hoạt', 'Activate')}</button>
      </div>
    </dialog>
  </div>
  {!externalOpenSsh && <Pi5SshTerminalModal
    isOpen={Boolean(sshModal)}
    onClose={() => { setSshModal(null); setLocalSshTick(t => t + 1); }}
    onSessionChange={() => setLocalSshTick(t => t + 1)}
    robotId={sshModal?.robotId || data?.profile || robotId || 'RC-001'}
    host={sshModal?.host || profileHost || ''}
    isEN={language === 'EN'}
  />}
  </>;
}
