import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PowerOff, RefreshCw, Send, Square, Terminal, Trash2, X } from 'lucide-react';
import { buildRobotSshWsUrl } from '../../services/operationsApi';

const ANSI_REGEX = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\r/g;
const MAX_BUFFER_CHARS = 65536;

const QUICK_COMMANDS = [
  {
    id: 'run_main',
    labelVi: 'Chạy main.py',
    labelEn: 'Run main.py',
    cmd: 'cd ~/HCROBOT/robot && sudo python3 main.py',
  },
  {
    id: 'stop_main',
    labelVi: 'Dừng main.py',
    labelEn: 'Stop main.py',
    cmd: 'sudo pkill -f "python3 main.py" || true',
  },
  {
    id: 'identity',
    labelVi: 'IP & MAC Pi 5',
    labelEn: 'Pi 5 IP & MAC',
    cmd: 'hostname && hostname -I && for d in /sys/class/net/*; do n=$(basename "$d"); [ "$n" != "lo" ] && [ -r "$d/address" ] && echo "$n=$(cat "$d/address")"; done',
  },
  {
    id: 'settings_yaml',
    labelVi: 'Xem settings.yaml',
    labelEn: 'View settings.yaml',
    cmd: 'cat ~/HCROBOT/robot/settings.yaml',
  },
  {
    id: 'wifi',
    labelVi: 'Trạng thái Wi-Fi',
    labelEn: 'Wi-Fi Status',
    cmd: 'nmcli dev status && iw dev | grep -E "Interface|ssid"',
  },
  {
    id: 'powersave',
    labelVi: 'Tắt Wi-Fi PowerSave',
    labelEn: 'Disable Wi-Fi PowerSave',
    cmd: 'sudo bash -c \'printf "[connection]\\nwifi.powersave = 2\\n" > /etc/NetworkManager/conf.d/wifi-powersave-off.conf && systemctl reload NetworkManager\' && cat /etc/NetworkManager/conf.d/wifi-powersave-off.conf',
  },
  {
    id: 'procs',
    labelVi: 'Tiến trình Robot',
    labelEn: 'Robot Processes',
    cmd: 'ps aux | grep -E "lidar|camera|main.py|ros2" | grep -v grep',
  },
  {
    id: 'ports',
    labelVi: 'Cổng mạng',
    labelEn: 'Open Ports',
    cmd: 'ss -tuln | grep -E ":(22|8000|8080|9999)"',
  },
];

export const stripAnsiSequences = (raw) => String(raw || '').replace(ANSI_REGEX, '');

const loadCmdHistory = (robotId) => {
  try {
    const raw = sessionStorage.getItem(`pi5_ssh_cmd_history_${robotId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(-40) : [];
  } catch {
    return [];
  }
};

const saveCmdHistory = (robotId, items) => {
  try {
    sessionStorage.setItem(`pi5_ssh_cmd_history_${robotId}`, JSON.stringify(items.slice(-40)));
  } catch {
    // ignore storage quota errors
  }
};

export const Pi5SshTerminalModal = ({
  isOpen,
  onClose,
  onSessionChange,
  robotId = 'RC-001',
  host = '',
  isEN = false,
}) => {
  const [targetHost, setTargetHost] = useState(host || '100.93.152.7');
  const [sshUser, setSshUser] = useState('phuc');
  const [sshPassword, setSshPassword] = useState('');
  const [output, setOutput] = useState('');
  const [statusText, setStatusText] = useState('');
  const [connected, setConnected] = useState(false);
  const [commandInput, setCommandInput] = useState('');
  const [history, setHistory] = useState(() => loadCmdHistory(robotId));
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [connectSeq, setConnectSeq] = useState(0);

  const wsRef = useRef(null);
  const outputRef = useRef(null);
  const inputRef = useRef(null);
  const hasServerMsgRef = useRef(false);
  const forceNewRef = useRef(false);
  const credsRef = useRef({ host: targetHost, user: sshUser, password: sshPassword });

  useEffect(() => {
    if (host) setTargetHost(host);
  }, [host]);

  useEffect(() => {
    setHistory(loadCmdHistory(robotId));
  }, [robotId]);

  useEffect(() => {
    credsRef.current = { host: targetHost, user: sshUser, password: sshPassword };
  }, [targetHost, sshUser, sshPassword]);

  const appendOutput = useCallback((chunk) => {
    const cleaned = stripAnsiSequences(chunk);
    if (!cleaned) return;
    setOutput((prev) => {
      const next = prev + cleaned;
      return next.length > MAX_BUFFER_CHARS ? next.slice(next.length - MAX_BUFFER_CHARS) : next;
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    const activeCreds = credsRef.current;
    const forceNew = forceNewRef.current;
    forceNewRef.current = false;

    hasServerMsgRef.current = false;
    setConnected(false);
    setStatusText(
      isEN
        ? `Connecting SSH to ${activeCreds.user}@${activeCreds.host}...`
        : `Đang kết nối / nối lại phiên SSH tới ${activeCreds.user}@${activeCreds.host}...`
    );
    if (forceNew) setOutput('');

    let ws = null;
    try {
      const wsUrl = buildRobotSshWsUrl({ robotId, host: activeCreds.host });
      ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: 'connect',
          host: activeCreds.host,
          user: activeCreds.user,
          password: activeCreds.password || '',
          force_new: forceNew,
        }));
      };

      ws.onmessage = (event) => {
        hasServerMsgRef.current = true;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'history') {
            setOutput(stripAnsiSequences(msg.data || ''));
          } else if (msg.type === 'output') {
            appendOutput(msg.data);
          } else if (msg.type === 'status') {
            const isConn = Boolean(msg.connected);
            setConnected(isConn);
            setStatusText(msg.message || '');
            if (onSessionChange) onSessionChange(isConn);
          } else if (msg.type === 'error') {
            setConnected(false);
            setStatusText(msg.message || 'SSH error');
            appendOutput(`\n[ERROR] ${msg.message || 'SSH connection failed'}\n`);
            if (onSessionChange) onSessionChange(false);
          }
        } catch {
          appendOutput(event.data);
        }
      };

      ws.onerror = () => {
        setConnected(false);
        if (!hasServerMsgRef.current) {
          setStatusText(
            isEN
              ? 'Cannot reach Backend WebSocket SSH (verify Backend :8000 is running).'
              : 'Không thể kết nối Backend WebSocket SSH (kiểm tra Backend :8000 đang chạy).'
          );
        }
      };

      ws.onclose = (event) => {
        setConnected(false);
        if (!hasServerMsgRef.current && event.code && event.code !== 1000) {
          setStatusText(
            isEN
              ? `SSH WebSocket closed (code ${event.code}${event.reason ? `: ${event.reason}` : ''}).`
              : `WebSocket SSH đã đóng (mã ${event.code}${event.reason ? `: ${event.reason}` : ''}).`
          );
        }
      };
    } catch (err) {
      setStatusText(err.message || 'SSH init failed');
    }

    return () => {
      // Detach socket only; persistent SSH session keeps running on Backend.
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'close' }));
        } catch {
          // ignore close send failure
        }
      }
      if (ws) ws.close();
      wsRef.current = null;
    };
  }, [isOpen, robotId, connectSeq, isEN, appendOutput, onSessionChange]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  useEffect(() => {
    if (isOpen && connected && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen, connected]);

  const sendRawInput = useCallback((data) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify({ type: 'input', data }));
    return true;
  }, []);

  const handleRunCommand = (cmdText) => {
    const line = String(cmdText || '');
    if (!sendRawInput(`${line}\n`)) return;
    if (line.trim()) {
      setHistory((prev) => {
        const next = [...prev.slice(-39), line];
        saveCmdHistory(robotId, next);
        return next;
      });
    }
    setHistoryIdx(-1);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    handleRunCommand(commandInput);
    setCommandInput('');
  };

  const handleReconnectSubmit = (e) => {
    e.preventDefault();
    credsRef.current = { host: targetHost, user: sshUser, password: sshPassword };
    forceNewRef.current = false;
    setConnectSeq((n) => n + 1);
  };

  const handleForceNewSession = () => {
    credsRef.current = { host: targetHost, user: sshUser, password: sshPassword };
    forceNewRef.current = true;
    setConnectSeq((n) => n + 1);
  };

  const handleDisconnectSession = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'disconnect' }));
    }
    setConnected(false);
    setStatusText(isEN ? 'SSH session terminated.' : 'Đã ngắt phiên SSH.');
    if (onSessionChange) onSessionChange(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      const nextIdx = historyIdx < 0 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx < 0) return;
      const nextIdx = historyIdx + 1;
      if (nextIdx >= history.length) {
        setHistoryIdx(-1);
        setCommandInput('');
      } else {
        setHistoryIdx(nextIdx);
        setCommandInput(history[nextIdx]);
      }
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c' && !commandInput) {
      e.preventDefault();
      sendRawInput('\x03');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#252823]/40 backdrop-blur-[1px] p-4">
      <div
        className="w-full max-w-4xl rounded-xl border bg-white text-[#252823] shadow-xl overflow-hidden flex flex-col"
        style={{ borderColor: '#D3BF9C', height: '82vh', maxHeight: '760px' }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ backgroundColor: '#FAF6EB', borderColor: '#E0D0B4' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 bg-white"
              style={{ borderColor: '#D3BF9C' }}
            >
              <Terminal className="w-4 h-4 text-[#9E8055]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold tracking-wide text-[#252823] truncate">
                  {`Web SSH Terminal — ${robotId}`}
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    connected
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                      : 'bg-amber-50 text-amber-800 border-amber-300'
                  }`}
                >
                  {connected ? (isEN ? 'Active (Persistent)' : 'Đang chạy nền') : 'Disconnected'}
                </span>
              </div>
              <p className="text-[11px] text-[#4E4A42] truncate">{statusText || `${sshUser}@${targetHost}`}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => sendRawInput('\x03')}
              disabled={!connected}
              className="px-2.5 py-1.5 rounded-lg border bg-white text-[11px] font-semibold text-amber-800 hover:bg-[#F2ECE1] disabled:opacity-40 cursor-pointer flex items-center gap-1"
              style={{ borderColor: '#D3BF9C' }}
              title="Ctrl+C"
            >
              <Square className="w-3 h-3" />
              Ctrl+C
            </button>
            <button
              type="button"
              onClick={handleDisconnectSession}
              disabled={!connected}
              className="px-2.5 py-1.5 rounded-lg border bg-white text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40 cursor-pointer flex items-center gap-1"
              style={{ borderColor: '#D3BF9C' }}
              title={isEN ? 'Terminate SSH session' : 'Ngắt hẳn phiên SSH đang chạy nền'}
            >
              <PowerOff className="w-3 h-3" />
              {isEN ? 'End SSH' : 'Ngắt SSH'}
            </button>
            <button
              type="button"
              onClick={() => setOutput('')}
              className="p-1.5 rounded-lg border bg-white text-[#4E4A42] hover:bg-[#F2ECE1] hover:text-[#252823] cursor-pointer"
              style={{ borderColor: '#D3BF9C' }}
              title={isEN ? 'Clear screen' : 'Xóa màn hình'}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleForceNewSession}
              className="p-1.5 rounded-lg border bg-white text-[#4E4A42] hover:bg-[#F2ECE1] hover:text-[#252823] cursor-pointer"
              style={{ borderColor: '#D3BF9C' }}
              title={isEN ? 'Start fresh SSH session' : 'Mở phiên SSH mới tinh'}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg border bg-white text-[#4E4A42] hover:bg-[#F2ECE1] hover:text-[#252823] cursor-pointer"
              style={{ borderColor: '#D3BF9C' }}
              title={isEN ? 'Minimize / Close window (keeps SSH running)' : 'Đóng cửa sổ (giữ phiên SSH tiếp tục chạy nền)'}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form
          onSubmit={handleReconnectSubmit}
          className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b bg-white text-xs"
          style={{ borderColor: '#E0D0B4' }}
        >
          <input
            type="text"
            value={sshUser}
            onChange={(e) => setSshUser(e.target.value)}
            placeholder="user"
            className="w-24 px-2.5 py-1.5 rounded-lg border bg-[#FAF6EB] font-mono text-xs text-[#252823] focus:outline-none focus:bg-white"
            style={{ borderColor: '#D3BF9C' }}
            title="SSH User"
          />
          <span className="text-[#4E4A42] font-mono font-bold">@</span>
          <input
            type="text"
            value={targetHost}
            onChange={(e) => setTargetHost(e.target.value)}
            placeholder="100.93.152.7"
            className="w-36 px-2.5 py-1.5 rounded-lg border bg-[#FAF6EB] font-mono text-xs text-[#252823] focus:outline-none focus:bg-white"
            style={{ borderColor: '#D3BF9C' }}
            title="Pi 5 IP"
          />
          <input
            type="password"
            value={sshPassword}
            onChange={(e) => setSshPassword(e.target.value)}
            placeholder={isEN ? 'Password (optional if SSH key set)' : 'Mật khẩu Pi (bỏ trống nếu dùng SSH key)'}
            className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg border bg-white font-mono text-xs text-[#252823] placeholder-[#8E877B] focus:outline-none"
            style={{ borderColor: '#D3BF9C' }}
          />
          <button
            type="submit"
            className="px-3.5 py-1.5 rounded-lg bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold cursor-pointer"
          >
            {isEN ? 'Connect' : 'Kết nối'}
          </button>
        </form>

        <div
          className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b"
          style={{ backgroundColor: '#F2ECE1', borderColor: '#E0D0B4' }}
        >
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42] mr-1">
            {isEN ? 'Quick commands:' : 'Lệnh nhanh:'}
          </span>
          {QUICK_COMMANDS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={!connected}
              onClick={() => handleRunCommand(item.cmd)}
              className="px-2.5 py-1 rounded-lg border bg-white text-[11px] font-semibold text-[#252823] hover:bg-[#FAF6EB] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{ borderColor: '#D3BF9C' }}
            >
              {isEN ? item.labelEn : item.labelVi}
            </button>
          ))}
        </div>

        <pre
          ref={outputRef}
          className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words bg-[#FAF8F3] text-[#252823] select-text"
        >
          {output || (isEN ? 'Waiting for SSH output...' : 'Đang chờ phản hồi từ Raspberry Pi 5...')}
        </pre>

        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 px-4 py-2.5 border-t"
          style={{ backgroundColor: '#FAF6EB', borderColor: '#E0D0B4' }}
        >
          <span className="font-mono text-xs font-bold text-[#9E8055] select-none">$</span>
          <input
            ref={inputRef}
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!connected}
            placeholder={isEN ? 'Type Linux command and press Enter...' : 'Nhập lệnh Linux rồi nhấn Enter...'}
            className="flex-1 px-2.5 py-1.5 rounded-lg border bg-white font-mono text-xs text-[#252823] placeholder-[#8E877B] focus:outline-none disabled:opacity-50"
            style={{ borderColor: '#D3BF9C' }}
          />
          <button
            type="submit"
            disabled={!connected}
            className="px-3.5 py-1.5 rounded-lg bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1"
          >
            <Send className="w-3.5 h-3.5" />
            {isEN ? 'Run' : 'Gửi'}
          </button>
        </form>
      </div>
    </div>
  );
};
