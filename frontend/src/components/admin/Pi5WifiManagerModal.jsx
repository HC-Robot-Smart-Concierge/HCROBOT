import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  addRobotWifiProfile,
  connectRobotWifi,
  deleteRobotWifiProfile,
  fetchRobotWifiNetworks,
  updateRobotWifiPriority,
} from '../../services/operationsApi';

function signalBadgeClass(signal) {
  if (signal == null) return 'bg-stone-100 text-stone-500 border-stone-200';
  if (signal >= 70) return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (signal >= 45) return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-rose-50 text-rose-800 border-rose-200';
}

export const Pi5WifiManagerModal = ({
  isOpen,
  onClose,
  robotId = 'RC-001',
  host = '',
  currentSsid = '',
  isEN = false,
  onWifiChanged = () => {},
}) => {
  const [activeTab, setActiveTab] = useState('available');
  const [wifiData, setWifiData] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  // Priority edit mode & drafts keyed by connection name
  const [isEditingPriorities, setIsEditingPriorities] = useState(false);
  const [priorityDrafts, setPriorityDrafts] = useState({});
  const [isSavingPriorities, setIsSavingPriorities] = useState(false);

  // Connect confirmation panel state
  const [connectingTarget, setConnectingTarget] = useState(null);
  const [wifiPassword, setWifiPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [makeHighestPriority, setMakeHighestPriority] = useState(true);
  const [isSubmittingSwitch, setIsSubmittingSwitch] = useState(false);

  // Add remote Wi-Fi profile form state (pre-save without dropping current Wi-Fi)
  const [isAddWifiOpen, setIsAddWifiOpen] = useState(false);
  const [addSsid, setAddSsid] = useState('');
  const [addSecurity, setAddSecurity] = useState('wpa-psk');
  const [addPassword, setAddPassword] = useState('');
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [addPriority, setAddPriority] = useState('100');
  const [addHidden, setAddHidden] = useState(false);
  const [isAddingWifi, setIsAddingWifi] = useState(false);

  // Delete saved Wi-Fi confirmation state
  const [confirmDeleteProfile, setConfirmDeleteProfile] = useState(null);
  const [isDeletingProfile, setIsDeletingProfile] = useState(false);

  // Detached switch polling state
  const [switchStatus, setSwitchStatus] = useState(null);
  const pollTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  const loadWifi = useCallback(async ({ rescan = true, silent = false } = {}) => {
    if (!silent) {
      setIsLoading(true);
      setErrorMsg('');
    }
    try {
      const res = await fetchRobotWifiNetworks(robotId, { rescan });
      if (!isMountedRef.current) return null;
      setWifiData(res);
      const nextDrafts = {};
      for (const item of res?.saved_networks || []) {
        nextDrafts[item.name] = String(item.priority ?? 0);
      }
      setPriorityDrafts(nextDrafts);
      return res;
    } catch (err) {
      if (!isMountedRef.current) return null;
      if (!silent) {
        setErrorMsg(
          err?.message ||
            (isEN ? 'Unable to scan Wi-Fi on Pi 5.' : 'Không thể đọc danh sách Wi-Fi từ Pi 5.')
        );
      }
      return null;
    } finally {
      if (isMountedRef.current && !silent) setIsLoading(false);
    }
  }, [robotId, isEN]);

  useEffect(() => {
    if (!isOpen) {
      stopPolling();
      setConnectingTarget(null);
      setIsEditingPriorities(false);
      setIsAddWifiOpen(false);
      setConfirmDeleteProfile(null);
      setAddSsid('');
      setAddPassword('');
      setShowAddPassword(false);
      setAddSecurity('wpa-psk');
      setAddHidden(false);
      setWifiPassword('');
      setShowPassword(false);
      setShowChangePassword(false);
      setNoticeMsg('');
      setErrorMsg('');
      return;
    }
    loadWifi({ rescan: true });
  }, [isOpen, loadWifi, stopPolling]);

  const savedNetworks = useMemo(() => wifiData?.saved_networks || [], [wifiData]);
  const availableNetworks = useMemo(() => wifiData?.available_networks || [], [wifiData]);
  const maxSavedPriority = useMemo(
    () => savedNetworks.reduce((acc, item) => Math.max(acc, Number(item.priority) || 0), 0),
    [savedNetworks]
  );
  const suggestedHighestPriority = Math.min(999, Math.max(maxSavedPriority + 10, 100));

  const openConnectPanel = (network) => {
    setIsAddWifiOpen(false);
    setConfirmDeleteProfile(null);
    setConnectingTarget({
      ssid: network.ssid,
      connection_name: network.connection_name || network.name || null,
      saved: Boolean(network.saved || network.uuid),
      security: network.security || '',
      priority: network.priority ?? null,
    });
    setWifiPassword('');
    setShowPassword(false);
    setShowChangePassword(false);
    setMakeHighestPriority(true);
    setErrorMsg('');
    setNoticeMsg('');
  };

  const dirtyPriorityProfiles = useMemo(
    () =>
      savedNetworks.filter((p) => {
        const draftVal = priorityDrafts[p.name];
        if (draftVal === undefined) return false;
        return String(p.priority ?? 0) !== String(draftVal).trim();
      }),
    [savedNetworks, priorityDrafts]
  );

  const handleOpenAddWifi = () => {
    setConnectingTarget(null);
    setIsEditingPriorities(false);
    setConfirmDeleteProfile(null);
    setErrorMsg('');
    setNoticeMsg('');
    setAddSsid('');
    setAddSecurity('wpa-psk');
    setAddPassword('');
    setShowAddPassword(false);
    setAddPriority(String(suggestedHighestPriority));
    setAddHidden(false);
    setIsAddWifiOpen(true);
  };

  const duplicateSavedWifi = useMemo(() => {
    const target = addSsid.trim().toLowerCase();
    if (!target) return null;
    return (
      savedNetworks.find(
        (p) =>
          String(p.ssid || '').trim().toLowerCase() === target ||
          String(p.name || '').trim().toLowerCase() === target
      ) || null
    );
  }, [addSsid, savedNetworks]);

  const handleSubmitAddWifi = async (e) => {
    e.preventDefault();
    const cleanSsid = addSsid.trim();
    if (!cleanSsid) {
      setErrorMsg(isEN ? 'Please enter the Wi-Fi name (SSID).' : 'Vui lòng nhập tên mạng Wi-Fi (SSID).');
      return;
    }
    if (duplicateSavedWifi) {
      setErrorMsg(
        isEN
          ? `Wi-Fi "${cleanSsid}" is already saved on Pi 5 (Profile: ${duplicateSavedWifi.name}).`
          : `Mạng Wi-Fi "${cleanSsid}" đã được lưu sẵn trên Pi 5 (Profile: ${duplicateSavedWifi.name}).`
      );
      return;
    }
    if (addSecurity === 'wpa-psk' && (addPassword.length < 8 || addPassword.length > 63)) {
      setErrorMsg(
        isEN
          ? 'WPA2/WPA3 password must be between 8 and 63 characters.'
          : 'Mật khẩu Wi-Fi WPA2/WPA3 phải có từ 8 đến 63 ký tự.'
      );
      return;
    }
    const parsedPriority = Number.parseInt(String(addPriority).trim(), 10);
    if (!Number.isFinite(parsedPriority) || parsedPriority < -999 || parsedPriority > 999) {
      setErrorMsg(
        isEN ? 'Priority must be an integer between -999 and 999.' : 'Độ ưu tiên phải là số nguyên từ -999 đến 999.'
      );
      return;
    }

    setIsAddingWifi(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      await addRobotWifiProfile(robotId, {
        ssid: cleanSsid,
        security: addSecurity,
        password: addSecurity === 'wpa-psk' ? addPassword : null,
        priority: parsedPriority,
        autoconnect: true,
        hidden: addHidden,
      });
      setIsAddWifiOpen(false);
      setAddSsid('');
      setAddPassword('');
      setActiveTab('saved');
      setNoticeMsg(
        isEN
          ? `Saved Wi-Fi "${cleanSsid}" (Priority ${parsedPriority}) on Pi 5. It will auto-connect when in range.`
          : `Đã lưu sẵn Wi-Fi "${cleanSsid}" (Ưu tiên ${parsedPriority}) trên Pi 5. Robot sẽ tự kết nối khi tới vùng phủ sóng.`
      );
      await loadWifi({ rescan: false, silent: true });
    } catch (err) {
      setErrorMsg(err?.message || (isEN ? 'Failed to save Wi-Fi profile.' : 'Không thể lưu profile Wi-Fi mới lên Pi 5.'));
    } finally {
      if (isMountedRef.current) setIsAddingWifi(false);
    }
  };

  const handleStartEditPriorities = () => {
    setIsAddWifiOpen(false);
    setConfirmDeleteProfile(null);
    const freshDrafts = {};
    for (const item of savedNetworks) {
      freshDrafts[item.name] = String(item.priority ?? 0);
    }
    setPriorityDrafts(freshDrafts);
    setConnectingTarget(null);
    setErrorMsg('');
    setNoticeMsg('');
    setIsEditingPriorities(true);
  };

  const handleCancelEditPriorities = () => {
    const freshDrafts = {};
    for (const item of savedNetworks) {
      freshDrafts[item.name] = String(item.priority ?? 0);
    }
    setPriorityDrafts(freshDrafts);
    setErrorMsg('');
    setIsEditingPriorities(false);
  };

  const handleSaveAllPriorities = async () => {
    if (dirtyPriorityProfiles.length === 0) {
      setIsEditingPriorities(false);
      return;
    }
    const updates = [];
    for (const profile of dirtyPriorityProfiles) {
      const raw = priorityDrafts[profile.name];
      const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
      if (!Number.isFinite(parsed) || parsed < -999 || parsed > 999) {
        setErrorMsg(
          isEN
            ? `Priority for "${profile.ssid}" must be an integer between -999 and 999.`
            : `Độ ưu tiên của "${profile.ssid}" phải là số nguyên từ -999 đến 999.`
        );
        return;
      }
      updates.push({ profile, priority: parsed });
    }

    setIsSavingPriorities(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      for (const { profile, priority } of updates) {
        await updateRobotWifiPriority(robotId, {
          connection_name: profile.name,
          priority,
          autoconnect: profile.autoconnect !== false,
        });
      }
      const summary = updates.map(({ profile, priority }) => `${profile.ssid}=${priority}`).join(', ');
      setNoticeMsg(
        isEN ? `Saved Wi-Fi priority: ${summary}.` : `Đã lưu độ ưu tiên Wi-Fi: ${summary}.`
      );
      setIsEditingPriorities(false);
      await loadWifi({ rescan: false, silent: true });
    } catch (err) {
      setErrorMsg(err?.message || (isEN ? 'Failed to update priority.' : 'Lỗi cập nhật độ ưu tiên Wi-Fi.'));
    } finally {
      if (isMountedRef.current) setIsSavingPriorities(false);
    }
  };

  const handleRequestDeleteProfile = (profile) => {
    setConnectingTarget(null);
    setIsAddWifiOpen(false);
    setIsEditingPriorities(false);
    setErrorMsg('');
    setNoticeMsg('');
    setConfirmDeleteProfile(profile);
  };

  const handleConfirmDeleteProfile = async () => {
    if (!confirmDeleteProfile) return;
    setIsDeletingProfile(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      await deleteRobotWifiProfile(robotId, {
        connectionName: confirmDeleteProfile.name,
        uuid: confirmDeleteProfile.uuid || '',
      });
      const deletedLabel =
        confirmDeleteProfile.name !== confirmDeleteProfile.ssid
          ? `${confirmDeleteProfile.ssid} (${confirmDeleteProfile.name})`
          : confirmDeleteProfile.ssid;
      setConfirmDeleteProfile(null);
      setNoticeMsg(
        isEN
          ? `Deleted saved Wi-Fi "${deletedLabel}" from Pi 5.`
          : `Đã xóa mạng Wi-Fi đã lưu "${deletedLabel}" khỏi Pi 5.`
      );
      await loadWifi({ rescan: false, silent: true });
    } catch (err) {
      setErrorMsg(
        err?.message || (isEN ? 'Failed to delete saved Wi-Fi.' : 'Không thể xóa profile Wi-Fi trên Pi 5.')
      );
    } finally {
      if (isMountedRef.current) setIsDeletingProfile(false);
    }
  };

  const handleConfirmSwitch = async (e) => {
    e.preventDefault();
    if (!connectingTarget) return;

    const isOpenNet = (connectingTarget.security || '').toLowerCase() === 'open' || connectingTarget.security === '--';
    if (!connectingTarget.saved && !isOpenNet && !wifiPassword.trim()) {
      setErrorMsg(isEN ? 'Please enter the Wi-Fi password.' : 'Vui lòng nhập mật khẩu cho mạng Wi-Fi mới.');
      return;
    }

    setIsSubmittingSwitch(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const shouldSendPassword = (!connectingTarget.saved || showChangePassword) && Boolean(wifiPassword.trim());
      const res = await connectRobotWifi(robotId, {
        ssid: connectingTarget.ssid,
        connection_name: connectingTarget.connection_name || undefined,
        password: shouldSendPassword ? wifiPassword : null,
        make_highest_priority: makeHighestPriority,
        auto_rollback: true,
        rollback_timeout_sec: 40,
      });

      const targetSsid = res.target_ssid || connectingTarget.ssid;
      const prevSsid = res.prev_ssid || wifiData?.active_ssid || currentSsid;
      setConnectingTarget(null);
      setWifiPassword('');
      setShowChangePassword(false);
      setSwitchStatus({
        state: 'switching',
        targetSsid,
        prevSsid,
        newPriority: res.new_priority,
        autoRollback: res.auto_rollback,
        message: isEN
          ? `Switching Pi 5 from "${prevSsid || 'current'}" to "${targetSsid}" (priority ${res.new_priority}). Waiting for Pi 5 to reconnect...`
          : `Đang chuyển Pi 5 từ "${prevSsid || 'mạng cũ'}" sang "${targetSsid}" (độ ưu tiên ${res.new_priority}). Đang chờ Pi 5 kết nối lại...`,
      });

      // Poll until Pi 5 comes back online on the new Wi-Fi or rolls back
      stopPolling();
      const startedAt = Date.now();
      pollTimerRef.current = setInterval(async () => {
        if (!isMountedRef.current) {
          stopPolling();
          return;
        }
        const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
        if (elapsedSec > 60) {
          stopPolling();
          setSwitchStatus((prev) =>
            prev
              ? {
                  ...prev,
                  state: 'timeout',
                  message: isEN
                    ? 'Pi 5 has not responded yet. Click Rescan in a few seconds to check.'
                    : 'Pi 5 chưa phản hồi lại sau 60 giây. Hãy bấm "Quét lại" sau ít giây để kiểm tra.',
                }
              : null
          );
          return;
        }
        const refreshed = await loadWifi({ rescan: false, silent: true });
        if (!refreshed) return;

        const ls = refreshed.last_switch || {};
        if (refreshed.active_ssid === targetSsid || ls.state === 'connected') {
          stopPolling();
          setSwitchStatus({
            state: 'connected',
            targetSsid,
            prevSsid,
            newPriority: res.new_priority,
            message: isEN
              ? `Connected to "${targetSsid}" (priority ${res.new_priority}) and verified online.`
              : `Đã chuyển sang Wi-Fi "${targetSsid}" (ưu tiên ${res.new_priority}) và kết nối lại thành công.`,
          });
          onWifiChanged(refreshed);
        } else if (ls.state === 'rolled_back' || ls.state === 'failed') {
          stopPolling();
          setSwitchStatus({
            state: ls.state,
            targetSsid,
            prevSsid,
            message:
              ls.message ||
              (isEN
                ? `Could not stay online on "${targetSsid}". Rolled back to "${prevSsid}".`
                : `Không thể vào mạng trên "${targetSsid}". Đã tự động quay lại "${prevSsid}".`),
          });
          onWifiChanged(refreshed);
        }
      }, 4500);
    } catch (err) {
      setErrorMsg(err?.message || (isEN ? 'Failed to switch Wi-Fi.' : 'Không thể gửi lệnh chuyển Wi-Fi tới Pi 5.'));
    } finally {
      if (isMountedRef.current) setIsSubmittingSwitch(false);
    }
  };

  if (!isOpen) return null;

  const activeSsid = wifiData?.active_ssid || currentSsid || '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: '#FCF9F2', borderColor: '#D3BF9C', color: '#252823' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: '#E0D0B4', backgroundColor: '#F5EFE2' }}
        >
          <div className="min-w-0">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Wifi className="w-4 h-4 text-[#86693F]" />
              <span>
                {isEN ? `Pi 5 Wi-Fi Manager — ${robotId}` : `Quản lý Wi-Fi Pi 5 — ${robotId}`}
              </span>
            </h3>
            <p className="text-[11px] text-[#4E4A42] mt-0.5 truncate">
              {host || '—'}
              {wifiData?.interface ? ` · ${wifiData.interface}` : ''}
              {activeSsid
                ? ` · ${isEN ? 'Connected' : 'Đang dùng'}: ${activeSsid}${
                    wifiData?.active_signal != null ? ` (${wifiData.active_signal}%)` : ''
                  }`
                : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadWifi({ rescan: true })}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-[#EFE6D4] disabled:opacity-50"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? (isEN ? 'Scanning...' : 'Đang quét...') : (isEN ? 'Rescan' : 'Quét lại')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border hover:bg-[#EFE6D4] cursor-pointer"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Status Banners */}
        <div className="px-5 pt-3 space-y-2">
          {switchStatus && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2.5 ${
                switchStatus.state === 'connected'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : switchStatus.state === 'rolled_back' || switchStatus.state === 'failed'
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-sky-50 border-sky-300 text-sky-900'
              }`}
            >
              {switchStatus.state === 'connected' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
              ) : switchStatus.state === 'switching' ? (
                <RefreshCw className="w-4 h-4 shrink-0 mt-0.5 animate-spin text-sky-700" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{switchStatus.message}</p>
                {switchStatus.state === 'switching' && (
                  <p className="text-[11px] opacity-80 mt-0.5">
                    {isEN
                      ? 'Network may drop briefly for 5–15 seconds while Tailscale reconnects.'
                      : 'Kết nối có thể gián đoạn 5–15 giây trong lúc Pi 5 chuyển mạng và Tailscale nối lại.'}
                  </p>
                )}
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {noticeMsg && !errorMsg && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{noticeMsg}</span>
            </div>
          )}

          {/* Inline Delete Saved Wi-Fi Confirmation Box */}
          {activeTab === 'saved' && confirmDeleteProfile && (
            <div className="rounded-xl border border-rose-300 bg-rose-50/90 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-900">
              <div className="min-w-0">
                <p className="font-bold">
                  {isEN
                    ? `Delete saved Wi-Fi "${confirmDeleteProfile.ssid}"?`
                    : `Xóa Wi-Fi đã lưu "${confirmDeleteProfile.ssid}"?`}
                </p>
                <p className="text-[11px] text-rose-800 mt-0.5">
                  {isEN
                    ? `Profile "${confirmDeleteProfile.name}" (Priority ${confirmDeleteProfile.priority ?? 0}) will be permanently removed from Pi 5 NetworkManager.`
                    : `Profile "${confirmDeleteProfile.name}" (Ưu tiên ${confirmDeleteProfile.priority ?? 0}) sẽ bị xóa khỏi NetworkManager trên Pi 5.`}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteProfile(null)}
                  disabled={isDeletingProfile}
                  className="px-3 py-1.5 rounded-lg border border-rose-300 bg-white text-xs font-semibold text-stone-700 cursor-pointer hover:bg-stone-50 disabled:opacity-50"
                >
                  {isEN ? 'Cancel' : 'Hủy'}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteProfile}
                  disabled={isDeletingProfile}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {isDeletingProfile
                    ? isEN
                      ? 'Deleting...'
                      : 'Đang xóa...'
                    : isEN
                    ? 'Delete'
                    : 'Xóa Wi-Fi'}
                </button>
              </div>
            </div>
          )}

          {/* Inline Add Remote Wi-Fi Profile Form */}
          {activeTab === 'saved' && isAddWifiOpen && (
            <form
              onSubmit={handleSubmitAddWifi}
              className="rounded-xl border p-3.5 space-y-3"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#9E8055' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold">
                    {isEN ? 'Pre-save Wi-Fi Network on Pi 5' : 'Thêm sẵn mạng Wi-Fi mới trên Pi 5'}
                  </div>
                  <p className="text-[11px] text-[#4E4A42] mt-0.5">
                    {isEN
                      ? 'Saves the profile without disconnecting your current Wi-Fi. Pi 5 will auto-connect when you arrive at that location.'
                      : 'Lưu sẵn profile vào Pi 5 mà không làm ngắt Wi-Fi hiện tại. Khi mang robot tới nơi có sóng, Pi 5 sẽ tự kết nối theo độ ưu tiên.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAddWifiOpen(false)}
                  className="text-xs text-[#4E4A42] hover:underline cursor-pointer shrink-0"
                >
                  {isEN ? 'Cancel' : 'Hủy'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                    {isEN ? 'Wi-Fi Name (SSID)' : 'Tên mạng Wi-Fi (SSID)'} *
                  </label>
                  <input
                    type="text"
                    value={addSsid}
                    onChange={(e) => {
                      setAddSsid(e.target.value);
                      if (errorMsg) setErrorMsg('');
                    }}
                    placeholder={isEN ? 'e.g. Hotel_Lobby_5G' : 'VD: Hotel_Lobby_5G'}
                    className={`w-full px-3 py-1.5 rounded-lg border text-xs bg-white ${
                      duplicateSavedWifi ? 'border-rose-400 bg-rose-50/40' : ''
                    }`}
                    style={duplicateSavedWifi ? undefined : { borderColor: '#D3BF9C' }}
                    autoFocus
                  />
                  {duplicateSavedWifi && (
                    <p className="text-[11px] text-rose-700 font-semibold mt-1">
                      {isEN
                        ? `This Wi-Fi is already saved on Pi 5 (Profile: ${duplicateSavedWifi.name}).`
                        : `Mạng Wi-Fi này đã được lưu sẵn trên Pi 5 (Profile: ${duplicateSavedWifi.name}).`}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                    {isEN ? 'Priority' : 'Độ ưu tiên'}
                  </label>
                  <input
                    type="number"
                    min={-999}
                    max={999}
                    value={addPriority}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => setAddPriority(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border text-xs font-mono font-bold bg-white"
                    style={{ borderColor: '#D3BF9C' }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <div>
                  <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                    {isEN ? 'Security' : 'Bảo mật'}
                  </label>
                  <select
                    value={addSecurity}
                    onChange={(e) => setAddSecurity(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-white cursor-pointer"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    <option value="wpa-psk">WPA2 / WPA3</option>
                    <option value="open">{isEN ? 'Open (No password)' : 'Mở (Không mật khẩu)'}</option>
                  </select>
                </div>

                {addSecurity === 'wpa-psk' && (
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                      {isEN ? 'Wi-Fi Password (8–63 chars)' : 'Mật khẩu Wi-Fi (8–63 ký tự)'} *
                    </label>
                    <div className="relative">
                      <input
                        type={showAddPassword ? 'text' : 'password'}
                        value={addPassword}
                        onChange={(e) => setAddPassword(e.target.value)}
                        placeholder={isEN ? 'Enter Wi-Fi password...' : 'Nhập mật khẩu Wi-Fi...'}
                        className="w-full pr-9 px-3 py-1.5 rounded-lg border text-xs bg-white"
                        style={{ borderColor: '#D3BF9C' }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowAddPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4E4A42] cursor-pointer"
                        tabIndex={-1}
                      >
                        {showAddPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                <label className="flex items-center gap-2 text-xs text-[#4E4A42] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={addHidden}
                    onChange={(e) => setAddHidden(e.target.checked)}
                    className="accent-[#9E8055]"
                  />
                  <span>{isEN ? 'Hidden network (SSID not broadcast)' : 'Mạng ẩn (Hidden SSID)'}</span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddWifiOpen(false)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#EFE6D4]"
                    style={{ borderColor: '#D3BF9C' }}
                  >
                    {isEN ? 'Cancel' : 'Hủy'}
                  </button>
                  <button
                    type="submit"
                    disabled={isAddingWifi || Boolean(duplicateSavedWifi)}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ backgroundColor: '#86693F' }}
                  >
                    {isAddingWifi
                      ? isEN
                        ? 'Saving...'
                        : 'Đang lưu...'
                      : isEN
                      ? 'Save Wi-Fi'
                      : 'Lưu Wi-Fi'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Inline Connect / Switch Confirmation Box */}
          {connectingTarget && (
            <form
              onSubmit={handleConfirmSwitch}
              className="rounded-xl border p-3.5 space-y-3"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#9E8055' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold">
                  {isEN ? `Connect to "${connectingTarget.ssid}"` : `Kết nối tới Wi-Fi "${connectingTarget.ssid}"`}
                  {connectingTarget.saved && (
                    <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                      {isEN ? 'Saved profile' : 'Đã lưu sẵn'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setConnectingTarget(null)}
                  className="text-xs text-[#4E4A42] hover:underline cursor-pointer"
                >
                  {isEN ? 'Cancel' : 'Hủy'}
                </button>
              </div>

              {(() => {
                const isOpenNet = (connectingTarget.security || '').toLowerCase() === 'open' || connectingTarget.security === '--';
                const isEnterprise = /802\.1x/i.test(connectingTarget.security || '');
                if (connectingTarget.saved) {
                  return (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#4E4A42]">
                        <span>
                          {isEnterprise
                            ? isEN
                              ? 'Will use the saved 802.1X profile stored on Pi 5.'
                              : 'Sẽ dùng cấu hình 802.1X đã lưu sẵn trên Pi 5.'
                            : isEN
                            ? 'Will use the password already saved on Pi 5.'
                            : 'Sẽ dùng mật khẩu đã lưu sẵn trên Pi 5.'}
                        </span>
                        {!isEnterprise && !isOpenNet && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowChangePassword((prev) => {
                                if (prev) setWifiPassword('');
                                return !prev;
                              });
                            }}
                            className="font-semibold text-[#86693F] hover:underline cursor-pointer shrink-0"
                          >
                            {showChangePassword
                              ? isEN
                                ? 'Keep saved password'
                                : 'Giữ mật khẩu cũ'
                              : isEN
                              ? 'Change password'
                              : 'Đổi mật khẩu'}
                          </button>
                        )}
                      </div>
                      {!isEnterprise && !isOpenNet && showChangePassword && (
                        <div>
                          <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                            {isEN ? 'New Wi-Fi Password' : 'Mật khẩu Wi-Fi mới'}
                          </label>
                          <div className="relative">
                            <input
                              type={showPassword ? 'text' : 'password'}
                              value={wifiPassword}
                              onChange={(e) => setWifiPassword(e.target.value)}
                              placeholder={isEN ? 'Enter new password...' : 'Nhập mật khẩu mới...'}
                              className="w-full pr-9 px-3 py-1.5 rounded-lg border text-xs bg-white"
                              style={{ borderColor: '#D3BF9C' }}
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((v) => !v)}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4E4A42] cursor-pointer"
                              tabIndex={-1}
                            >
                              {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                }
                if (isOpenNet) return null;
                return (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#4E4A42] mb-1">
                      {isEN ? 'Wi-Fi Password' : 'Mật khẩu Wi-Fi'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={wifiPassword}
                        onChange={(e) => setWifiPassword(e.target.value)}
                        placeholder={isEN ? 'Enter password...' : 'Nhập mật khẩu Wi-Fi...'}
                        className="w-full pr-9 px-3 py-1.5 rounded-lg border text-xs bg-white"
                        style={{ borderColor: '#D3BF9C' }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#4E4A42] cursor-pointer"
                        tabIndex={-1}
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-1.5 text-xs">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={makeHighestPriority}
                    onChange={(e) => setMakeHighestPriority(e.target.checked)}
                    className="mt-0.5 accent-[#9E8055]"
                  />
                  <span>
                    <strong>
                      {isEN
                        ? `Promote to highest priority (${suggestedHighestPriority})`
                        : `Tự nâng lên độ ưu tiên cao nhất (${suggestedHighestPriority})`}
                    </strong>{' '}
                    <span className="text-[#4E4A42]">
                      {isEN
                        ? '— prevents Pi 5 from auto-switching back to the previous network on reconnect or reboot.'
                        : '— tránh việc Pi 5 tự nhảy ngược về mạng cũ có priority cao hơn khi tự kết nối lại hoặc khởi động lại.'}
                    </span>
                  </span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setConnectingTarget(null)}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[#EFE6D4]"
                  style={{ borderColor: '#D3BF9C' }}
                >
                  {isEN ? 'Cancel' : 'Hủy'}
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingSwitch}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: '#86693F' }}
                >
                  {isSubmittingSwitch
                    ? isEN
                      ? 'Sending...'
                      : 'Đang gửi lệnh...'
                    : isEN
                    ? 'Switch Wi-Fi now'
                    : 'Xác nhận chuyển Wi-Fi'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b flex items-center justify-between gap-2 text-xs flex-wrap" style={{ borderColor: '#E0D0B4' }}>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab('available');
                setIsEditingPriorities(false);
                setIsAddWifiOpen(false);
                setConfirmDeleteProfile(null);
              }}
              className={`px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'available'
                  ? 'border-[#86693F] text-[#252823]'
                  : 'border-transparent text-[#4E4A42] hover:text-[#252823]'
              }`}
            >
              {isEN ? 'Nearby Wi-Fi Networks' : 'Tất cả Wi-Fi xung quanh'} ({availableNetworks.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('saved')}
              className={`px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === 'saved'
                  ? 'border-[#86693F] text-[#252823]'
                  : 'border-transparent text-[#4E4A42] hover:text-[#252823]'
              }`}
            >
              {isEN ? 'Saved Wi-Fi & Priority' : 'Wi-Fi đã lưu & Độ ưu tiên'} ({savedNetworks.length})
            </button>
          </div>

          {activeTab === 'saved' && (
            <div className="flex items-center gap-2 pb-1.5">
              {!isEditingPriorities ? (
                <>
                  <button
                    type="button"
                    onClick={handleOpenAddWifi}
                    disabled={isLoading && !wifiData}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer hover:opacity-95 disabled:opacity-50"
                    style={{ backgroundColor: '#86693F' }}
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isEN ? 'Add Wi-Fi' : 'Thêm Wi-Fi'}</span>
                  </button>
                  {savedNetworks.length > 0 && (
                    <button
                      type="button"
                      onClick={handleStartEditPriorities}
                      className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-[#EFE6D4]"
                      style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{isEN ? 'Edit Priority' : 'Sửa độ ưu tiên'}</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleCancelEditPriorities}
                    disabled={isSavingPriorities}
                    className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer hover:bg-[#EFE6D4] disabled:opacity-50"
                    style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C' }}
                  >
                    {isEN ? 'Cancel' : 'Hủy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveAllPriorities}
                    disabled={isSavingPriorities || dirtyPriorityProfiles.length === 0}
                    className="px-3 py-1 rounded-lg text-[11px] font-semibold text-white cursor-pointer disabled:opacity-40"
                    style={{ backgroundColor: '#86693F' }}
                  >
                    {isSavingPriorities
                      ? isEN
                        ? 'Saving...'
                        : 'Đang lưu...'
                      : isEN
                      ? `Save${dirtyPriorityProfiles.length > 0 ? ` (${dirtyPriorityProfiles.length})` : ''}`
                      : `Lưu${dirtyPriorityProfiles.length > 0 ? ` (${dirtyPriorityProfiles.length})` : ''}`}
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-2.5 text-xs">
          {isLoading && !wifiData ? (
            <div className="py-10 text-center text-[#4E4A42] flex flex-col items-center gap-2">
              <RefreshCw className="w-5 h-5 animate-spin text-[#86693F]" />
              <span>{isEN ? 'Reading Wi-Fi profiles from Pi 5 via SSH...' : 'Đang quét danh sách Wi-Fi trên Pi 5 qua SSH...'}</span>
            </div>
          ) : activeTab === 'saved' ? (
            savedNetworks.length === 0 ? (
              <div className="py-8 text-center text-[#4E4A42] flex flex-col items-center gap-2">
                <WifiOff className="w-5 h-5 opacity-60" />
                <span>{isEN ? 'No saved Wi-Fi profiles found on Pi 5.' : 'Chưa có profile Wi-Fi nào được lưu trên Pi 5.'}</span>
              </div>
            ) : (
              savedNetworks.map((profile) => {
                const draftVal = priorityDrafts[profile.name] ?? String(profile.priority ?? 0);
                const isDirty = String(profile.priority ?? 0) !== String(draftVal).trim();
                return (
                  <div
                    key={profile.uuid || profile.name}
                    className={`rounded-xl border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                      profile.active ? 'bg-emerald-50/60 border-emerald-300' : 'bg-[#FAF6EB] border-[#E0D0B4]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Wifi className={`w-3.5 h-3.5 shrink-0 ${profile.active ? 'text-emerald-700' : 'text-[#86693F]'}`} />
                        <span className="font-bold text-sm truncate">{profile.ssid}</span>
                        {profile.active && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            {isEN ? 'Connected' : 'Đang kết nối'}
                          </span>
                        )}
                        {profile.in_range ? (
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${signalBadgeClass(profile.signal)}`}>
                            {profile.signal}%
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-stone-100 text-stone-500 border border-stone-200">
                            {isEN ? 'Out of range' : 'Ngoài vùng phủ'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#4E4A42]">
                        {isEN ? 'Profile' : 'Tên profile'}: <code className="font-mono">{profile.name}</code>
                        {' · '}
                        {isEN ? 'Autoconnect' : 'Tự kết nối'}:{' '}
                        <strong>{profile.autoconnect ? (isEN ? 'ON' : 'BẬT') : (isEN ? 'OFF' : 'TẮT')}</strong>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {!isEditingPriorities ? (
                        <span
                          className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-[#4E4A42] bg-[#FCF9F2]"
                          style={{ borderColor: '#E0D0B4' }}
                        >
                          {isEN ? 'Priority' : 'Ưu tiên'}:{' '}
                          <strong className="font-mono text-[#252823]">{profile.priority ?? 0}</strong>
                        </span>
                      ) : (
                        <div
                          className="flex items-center gap-1.5 bg-white border rounded-lg px-2 py-1"
                          style={{ borderColor: isDirty ? '#86693F' : '#D3BF9C' }}
                        >
                          <span className="text-[10px] font-bold uppercase text-[#4E4A42]">
                            {isEN ? 'Priority' : 'Ưu tiên'}
                          </span>
                          <input
                            type="number"
                            min={-999}
                            max={999}
                            value={draftVal}
                            onWheel={(e) => e.currentTarget.blur()}
                            onChange={(e) =>
                              setPriorityDrafts((prev) => ({ ...prev, [profile.name]: e.target.value }))
                            }
                            className="w-16 text-center font-mono font-bold text-xs border-l pl-1.5 focus:outline-none"
                            style={{ borderColor: '#E0D0B4' }}
                          />
                        </div>
                      )}

                      {!profile.active && !isEditingPriorities && (
                        <>
                          <button
                            type="button"
                            onClick={() => openConnectPanel({ ...profile, saved: true })}
                            disabled={!profile.in_range}
                            title={
                              !profile.in_range
                                ? isEN
                                  ? 'Network is currently out of range'
                                  : 'Mạng này hiện không nằm trong vùng phủ sóng'
                                : ''
                            }
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{ backgroundColor: '#252823' }}
                          >
                            {isEN ? 'Connect' : 'Kết nối'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRequestDeleteProfile(profile)}
                            title={isEN ? 'Delete saved Wi-Fi' : 'Xóa Wi-Fi đã lưu'}
                            aria-label={isEN ? `Delete ${profile.ssid}` : `Xóa ${profile.ssid}`}
                            className="p-1.5 rounded-lg border text-rose-700 hover:bg-rose-50 cursor-pointer"
                            style={{ backgroundColor: '#FCF9F2', borderColor: '#E0D0B4' }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )
          ) : availableNetworks.length === 0 ? (
            <div className="py-8 text-center text-[#4E4A42] flex flex-col items-center gap-2">
              <WifiOff className="w-5 h-5 opacity-60" />
              <span>{isEN ? 'No nearby Wi-Fi networks detected.' : 'Không quét thấy mạng Wi-Fi nào xung quanh.'}</span>
            </div>
          ) : (
            availableNetworks.map((net) => (
              <div
                key={net.ssid}
                className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                  net.in_use ? 'bg-emerald-50/60 border-emerald-300' : 'bg-[#FAF6EB] border-[#E0D0B4]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Wifi className={`w-3.5 h-3.5 shrink-0 ${net.in_use ? 'text-emerald-700' : 'text-[#86693F]'}`} />
                    <span className="font-bold text-sm truncate">{net.ssid}</span>
                    {net.in_use && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                        {isEN ? 'Connected' : 'Đang kết nối'}
                      </span>
                    )}
                    {net.saved && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EFE6D4] text-[#4E4A42] border border-[#D3BF9C]">
                        {isEN ? `Saved · Priority ${net.priority ?? 0}` : `Đã lưu · Ưu tiên ${net.priority ?? 0}`}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#4E4A42]">
                    <span className={`px-1.5 py-0.5 rounded font-mono border ${signalBadgeClass(net.signal)}`}>
                      {net.signal}%
                    </span>
                    <span className="flex items-center gap-1">
                      {net.security && net.security !== 'Open' && net.security !== '--' && <Lock className="w-3 h-3" />}
                      {net.security || 'Open'}
                    </span>
                    {net.freq && <span>· {net.freq}</span>}
                  </div>
                </div>

                <div className="shrink-0">
                  {!net.in_use && (
                    <button
                      type="button"
                      onClick={() => openConnectPanel(net)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
                      style={{ backgroundColor: '#252823' }}
                    >
                      {isEN ? 'Connect' : 'Kết nối'}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
