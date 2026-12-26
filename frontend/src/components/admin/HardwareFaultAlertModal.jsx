import React from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  Cpu,
  Gauge,
  Network,
  Radar,
  Radio,
  RefreshCw,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';

const DEVICE_ICONS = {
  wifi: Wifi,
  pi5: Cpu,
  lidar: Radar,
  camera: Camera,
  esp32: Radio,
  motor: Gauge,
  mqtt: Activity,
  ros2: Network,
};

const FaultRow = ({ fault, isEn }) => {
  const Icon = DEVICE_ICONS[fault.id] || Cpu;
  const isCritical = fault.severity === 'critical';

  return (
    <div
      className={`p-3 rounded-xl border flex items-start gap-3 ${
        isCritical
          ? 'bg-[#FFF8F7] border-[#E8C5C2]'
          : 'bg-[#FFFDF5] border-[#E8D5A3]'
      }`}
    >
      <div
        className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
          isCritical
            ? 'bg-[#FBEAE8] border-[#E8C5C2] text-[#9C3B36]'
            : 'bg-[#FDF6E3] border-[#E8D5A3] text-[#86693F]'
        }`}
      >
        <Icon className="w-4 h-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-[#252823] truncate">{fault.name}</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 flex items-center gap-1 ${
              isCritical
                ? 'bg-[#FBEAE8] text-[#9C3B36] border-[#E8C5C2]'
                : 'bg-[#FDF6E3] text-[#7A5D18] border-[#E8D5A3]'
            }`}
          >
            {isCritical ? <XCircle className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
            {isCritical
              ? (isEn ? 'Disconnected' : 'Mất kết nối')
              : (isEn ? 'Warning' : 'Cảnh báo')}
          </span>
        </div>
        <p className="text-[11px] text-[#4E4A42] leading-snug">{fault.detail}</p>
        {fault.endpoint && (
          <p className="text-[10px] font-mono text-[#756D60] truncate">{fault.endpoint}</p>
        )}
      </div>
    </div>
  );
};

export function HardwareFaultBadge({
  faults = [],
  onOpenPopup,
  language = 'VI',
  className = 'absolute top-3 left-1/2 -translate-x-1/2 z-30',
}) {
  if (!Array.isArray(faults) || faults.length === 0) return null;
  const isEn = language === 'EN';

  return (
    <button
      type="button"
      onClick={onOpenPopup}
      className={`${className} flex items-center gap-2 px-3.5 py-1.5 rounded-full border shadow-md cursor-pointer transition-all hover:opacity-95 bg-[#FFF8F7] border-[#E8C5C2] text-[#9C3B36]`.trim()}
      title={isEn ? 'View faulty hardware details' : 'Xem chi tiết thiết bị đang lỗi'}
    >
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      <span className="text-xs font-bold whitespace-nowrap">
        {isEn
          ? `${faults.length} hardware issue(s) detected`
          : `Cảnh báo: ${faults.length} thiết bị đang lỗi`}
      </span>
    </button>
  );
}

export default function HardwareFaultAlertModal({
  faults = [],
  isOpen = false,
  hideBadge = false,
  refreshing = false,
  onClose,
  onOpenPopup,
  onRefresh,
  onOpenHardwarePanel,
  language = 'VI',
}) {
  if (!Array.isArray(faults) || faults.length === 0) return null;

  const isEn = language === 'EN';
  const criticalCount = faults.filter((f) => f.severity === 'critical').length;

  return (
    <>
      {!isOpen && !hideBadge && (
        <HardwareFaultBadge faults={faults} onOpenPopup={onOpenPopup} language={language} />
      )}

      {isOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#252823]/45 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hw-fault-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-[#D3BF9C] bg-[#FAF6EB] shadow-2xl overflow-hidden text-[#252823]">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 bg-white border-b border-[#D3BF9C]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-[#FBEAE8] border border-[#E8C5C2] text-[#9C3B36] flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 id="hw-fault-modal-title" className="text-sm font-bold text-[#252823] truncate">
                    {isEn ? 'Robot Hardware Alert' : 'Cảnh báo lỗi thiết bị Robot'}
                  </h3>
                  <p className="text-[11px] text-[#4E4A42]">
                    {isEn
                      ? `${faults.length} device(s) require attention (${criticalCount} offline)`
                      : `Phát hiện ${faults.length} thiết bị bất thường (${criticalCount} mất kết nối)`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={isEn ? 'Close' : 'Đóng'}
                className="p-1.5 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] hover:bg-[#F2ECE1] text-[#4E4A42] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 max-h-[55vh] overflow-y-auto space-y-2.5">
              {faults.map((fault) => (
                <FaultRow key={fault.id} fault={fault} isEn={isEn} />
              ))}
            </div>

            <div className="px-5 py-3 bg-white border-t border-[#D3BF9C] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D3BF9C] bg-[#FAF6EB] hover:bg-[#F2ECE1] text-xs font-semibold text-[#252823] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{isEn ? 'Check again' : 'Kiểm tra lại'}</span>
              </button>
              <div className="flex items-center gap-2">
                {onOpenHardwarePanel && (
                  <button
                    type="button"
                    onClick={onOpenHardwarePanel}
                    className="px-3 py-1.5 rounded-lg border border-[#D3BF9C] bg-white hover:bg-[#F2ECE1] text-xs font-semibold text-[#252823] cursor-pointer"
                  >
                    {isEn ? 'Inspect hardware' : 'Mở bảng phần cứng'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-lg bg-[#9E8055] hover:bg-[#86693F] text-[#FAF6EB] text-xs font-bold cursor-pointer"
                >
                  {isEn ? 'Acknowledge' : 'Đã hiểu'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
