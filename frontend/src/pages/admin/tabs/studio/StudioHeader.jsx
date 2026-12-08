import React from 'react';

export const StudioHeader = ({
  isWsConnected,
  notification,
  isPinMode,
  setIsPinMode,
  onAddKeepOutZone,
  isSimulating,
  onStartSimulation,
}) => {
  return (
    <div
      className="h-12 border-b px-4 shrink-0 flex items-center justify-between gap-3 text-xs"
      style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
    >
      {/* Left Title & Status */}
      <div className="flex items-center gap-2.5">
        <span className="font-black text-sm tracking-tight" style={{ color: '#252823' }}>
          LiDAR SLAM Map &amp; Step Workflow Studio
        </span>
        <span
          className="px-2 py-0.5 rounded text-[10px] font-mono font-bold border"
          style={{
            backgroundColor: isWsConnected ? '#252823' : '#FCFAF4',
            color: isWsConnected ? '#FFFFFF' : '#8A8173',
            borderColor: '#D3BF9C',
          }}
        >
          {isWsConnected ? 'RPLIDAR COM9 ONLINE' : 'SIMULATION MODE'}
        </span>
        {notification && (
          <span
            className="text-[11px] font-semibold text-emerald-700 animate-pulse pl-2 border-l"
            style={{ borderColor: '#D3BF9C' }}
          >
            {notification}
          </span>
        )}
      </div>

      {/* Right Quick Actions */}
      <div className="flex items-center gap-2">
        {/* Pin Waypoint Tool */}
        <button
          type="button"
          onClick={() => setIsPinMode(!isPinMode)}
          className="px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer"
          style={{
            backgroundColor: isPinMode ? '#252823' : '#FFFFFF',
            color: isPinMode ? '#FAF6EB' : '#252823',
            borderColor: isPinMode ? '#252823' : '#E2D8C8',
          }}
        >
          {isPinMode ? '● Click bản đồ để ghim...' : '+ Ghim Waypoint'}
        </button>

        {/* Add Keep-out zone */}
        <button
          type="button"
          onClick={onAddKeepOutZone}
          className="px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer"
          style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#DC2626' }}
          title="Thêm vùng cấm di chuyển"
        >
          + Vùng Cấm
        </button>

        {/* Test Run Workflow on Map */}
        <button
          type="button"
          disabled={isSimulating}
          onClick={onStartSimulation}
          className="px-3.5 py-1.5 rounded-lg text-xs font-bold transition-opacity cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: '#252823', color: '#FAF6EB' }}
        >
          {isSimulating ? 'Đang chạy mô phỏng...' : '▶ Chạy kịch bản trên Map'}
        </button>
      </div>
    </div>
  );
};
