import React from 'react';
import { isPolygonZone } from './physicalMapZones';

const ZONE_STYLE_MAP = {
  KEEP_OUT: { label: 'Cấm vào', pill: 'border-[#E7C2BE] bg-[#FBEAE8] text-[#9B3B34]', active: 'border-[#9B3B34] bg-[#9B3B34] text-white' },
  SPEED_ZONE: { label: 'Tốc độ', pill: 'border-[#E8D49E] bg-[#FDF4DC] text-[#8C661A]', active: 'border-[#8C661A] bg-[#8C661A] text-white' },
  NO_STOP: { label: 'Cấm dừng', pill: 'border-[#E0BEC6] bg-[#F8ECEF] text-[#933E54]', active: 'border-[#933E54] bg-[#933E54] text-white' },
};

/**
 * Unified Points & Zones manager (replaces separate ADD, WAYPOINTS, and ZONES popups).
 * Styled in calm cream & pastel tones with minimal text and zero icon clutter.
 */
export function PhysicalMapItemsPanel({
  activeTab,
  onTabChange,
  // Waypoint / Endpoint controls
  endpoints,
  selectedEndpoint,
  isNavigating,
  navigatingEndpointId,
  isAddEndpointMode,
  addEndpointType,
  addEndpointName,
  onChangeAddEndpointType,
  guidePointName,
  onGuidePointNameChange,
  hasUnsavedEndpoints,
  isSavingEndpoints,
  onStartPointPlacement,
  onAddEndpoint,
  onSaveEndpoints,
  onNavigateToEndpoint,
  endpointNavigationLock,
  onDeleteEndpoint,
  getEndpointTemplateInfo,
  // Zone / Room controls
  zones,
  selectedZone,
  zoneDrawShape,
  zoneDrawType,
  newRoomName,
  onNewRoomNameChange,
  roomZoneType,
  zoneTemplates,
  zoneShapePicker,
  hasUnsavedMapZones,
  isZoneSpeedValid,
  isSavingZones,
  onToggleZoneDraw,
  onSaveZones,
  onSelectZone,
  onDeleteZone,
  zoneTemplate,
}) {
  const isWaypointsTab = activeTab !== 'ZONES';

  return (
    <div className="space-y-3 text-xs text-[#252823]">
      <div role="tablist" aria-label="Điểm mốc và Vùng" className="grid grid-cols-2 gap-1 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-1">
        <button
          type="button"
          role="tab"
          aria-selected={isWaypointsTab}
          onClick={() => onTabChange('WAYPOINTS')}
          className={`rounded-lg py-1.5 font-semibold transition-colors cursor-pointer ${
            isWaypointsTab ? 'bg-[#9E8055] text-[#FAF6EB]' : 'text-[#EDE7DD] hover:bg-white/60 hover:text-[#252823]'
          }`}
        >
          Điểm mốc ({endpoints.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isWaypointsTab}
          onClick={() => onTabChange('ZONES')}
          className={`rounded-lg py-1.5 font-semibold transition-colors cursor-pointer ${
            !isWaypointsTab ? 'bg-[#9E8055] text-[#FAF6EB]' : 'text-[#EDE7DD] hover:bg-white/60 hover:text-[#252823]'
          }`}
        >
          Vùng &amp; Phòng ({zones.length})
        </button>
      </div>

      {isWaypointsTab ? (
        <div className="space-y-2.5">
          <div className="rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onAddEndpoint('CHARGER')}
                  className="rounded-lg border border-[#BBDAC6] bg-[#E7F3EC] px-2.5 py-1.5 text-[11px] font-semibold text-[#2B6B46] hover:bg-[#D8ECDF] cursor-pointer"
                >
                  + Trạm sạc
                </button>
                <button
                  type="button"
                  onClick={() => onAddEndpoint('PARK')}
                  className="rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#252823] hover:bg-[#FAF6EB] cursor-pointer"
                >
                  + Điểm đỗ
                </button>
              </div>
              <button
                type="button"
                onClick={onSaveEndpoints}
                disabled={isSavingEndpoints || !hasUnsavedEndpoints}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                  hasUnsavedEndpoints
                    ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB] hover:bg-[#86693F]'
                    : 'border-[#D3BF9C] bg-white text-[#4E4A42] cursor-not-allowed'
                }`}
              >
                {isSavingEndpoints ? 'Đang lưu...' : 'Lưu'}
              </button>
            </div>

            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                const name = guidePointName.trim();
                if (!name) return;
                onStartPointPlacement('WAYPOINT', name);
                onGuidePointNameChange('');
              }}
            >
              <input
                type="text"
                placeholder="Đích dẫn khách (vd: Lễ tân, Thang máy)"
                value={guidePointName}
                onChange={(event) => onGuidePointNameChange(event.target.value)}
                maxLength={100}
                className="min-w-0 flex-1 rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 text-xs text-[#252823] placeholder:text-[#4E4A42] focus:border-[#9E8055] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!guidePointName.trim()}
                className="shrink-0 rounded-lg border border-[#C3D0E5] bg-[#EAEFF8] px-2.5 py-1.5 text-[11px] font-semibold text-[#355280] hover:bg-[#DCE5F4] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              >
                Ghim
              </button>
            </form>

            {isAddEndpointMode && (
              <label className="flex items-center justify-between gap-2 rounded-lg border border-[#C3D0E5] bg-[#EAEFF8] px-2.5 py-1.5 text-[11px] text-[#355280]">
                <span className="font-medium">Click map để đặt:</span>
                <select
                  aria-label="Loại điểm mốc cần ghim"
                  value={addEndpointType}
                  onChange={(e) => onChangeAddEndpointType(e.target.value)}
                  className="rounded border border-[#C3D0E5] bg-white px-1.5 py-0.5 text-[11px] text-[#252823] outline-none"
                >
                  <option value="CHARGER">Trạm sạc</option>
                  <option value="PARK">Điểm đỗ</option>
                  <option value="WAYPOINT">{addEndpointName || 'Đích dẫn khách'}</option>
                </select>
              </label>
            )}
          </div>

          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
            {endpoints.length === 0 && (
              <p className="rounded-lg border border-dashed border-[#D3BF9C] bg-white/60 py-4 text-center text-[11px] text-[#4E4A42]">
                Chưa có điểm mốc trên bản đồ này.
              </p>
            )}
            {endpoints.map((ep) => {
              const tmpl = getEndpointTemplateInfo(ep.type);
              const isSelected = selectedEndpoint?.id === ep.id;
              const isNavTarget = isNavigating && navigatingEndpointId === ep.id;
              return (
                <div
                  key={ep.id}
                  onClick={() => onNavigateToEndpoint(ep)}
                  title={endpointNavigationLock ? 'Bấm để xem điểm mốc' : 'Bấm để điều hướng tới điểm mốc'}
                  className={`flex items-center justify-between gap-2 rounded-xl border p-2 transition-colors cursor-pointer ${
                    isNavTarget
                      ? 'border-[#355280] bg-[#EAEFF8]'
                      : isSelected
                        ? 'border-[#9E8055] bg-[#F2ECE1]'
                        : 'border-[#D3BF9C] bg-white hover:bg-[#FAF6EB]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: tmpl.color || ep.color }} />
                    <div className="min-w-0">
                      <span className="block truncate font-semibold text-[#252823]">
                        {ep.name}
                        {isNavTarget && (
                          <span className="ml-1.5 rounded bg-[#355280] px-1.5 py-0.5 text-[9px] text-white">Đang tới</span>
                        )}
                      </span>
                      <span className="block font-mono text-[10px] text-[#4E4A42]">
                        ({Number(ep.x).toFixed(2)}, {Number(ep.y).toFixed(2)}) m
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={Boolean(endpointNavigationLock)}
                      title={endpointNavigationLock || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        onNavigateToEndpoint(ep);
                      }}
                      className={`rounded-md border px-2 py-1 text-[10px] font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        isNavTarget
                          ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB]'
                          : 'border-[#D3BF9C] bg-[#FAF6EB] text-[#252823] hover:bg-[#ECE5D9]'
                      }`}
                    >
                      Tới
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteEndpoint(ep.id);
                      }}
                      className="rounded-md border border-[#E7C2BE] bg-[#FBEAE8] px-2 py-1 text-[10px] font-semibold text-[#9B3B34] hover:bg-[#F5D6D2] cursor-pointer"
                    >
                      Xóa
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              {zoneShapePicker}
              <button
                type="button"
                onClick={onSaveZones}
                disabled={isSavingZones || !hasUnsavedMapZones || !isZoneSpeedValid}
                className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                  hasUnsavedMapZones
                    ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB] hover:bg-[#86693F]'
                    : 'border-[#D3BF9C] bg-white text-[#4E4A42] cursor-not-allowed'
                }`}
              >
                {isSavingZones ? 'Đang lưu...' : 'Lưu'}
              </button>
            </div>

            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                if (newRoomName.trim()) onToggleZoneDraw(roomZoneType);
              }}
            >
              <input
                type="text"
                placeholder="Tên phòng hoặc khu vực"
                value={newRoomName}
                maxLength={100}
                onChange={(event) => onNewRoomNameChange(event.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 text-xs text-[#252823] placeholder:text-[#4E4A42] focus:border-[#9E8055] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newRoomName.trim()}
                className="shrink-0 rounded-lg border border-[#C3D0E5] bg-[#EAEFF8] px-2.5 py-1.5 text-[11px] font-semibold text-[#355280] hover:bg-[#DCE5F4] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              >
                {zoneDrawType === roomZoneType ? 'Đang vẽ...' : 'Vẽ phòng'}
              </button>
            </form>

            <div className="grid grid-cols-3 gap-1.5">
              {zoneTemplates.map((template) => {
                const palette = ZONE_STYLE_MAP[template.type] || ZONE_STYLE_MAP.KEEP_OUT;
                const isDrawing = zoneDrawType === template.type;
                return (
                  <button
                    key={template.type}
                    type="button"
                    title={template.description}
                    onClick={() => onToggleZoneDraw(template.type)}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                      isDrawing ? palette.active : palette.pill
                    }`}
                  >
                    {isDrawing ? 'Đang vẽ...' : `+ ${palette.label}`}
                  </button>
                );
              })}
            </div>

            <p className="text-[10px] text-[#4E4A42]">
              {zoneDrawShape === 'polygon'
                ? 'Chấm các đỉnh trên bản đồ, bấm lại đỉnh đầu để khép hình.'
                : 'Nhấn giữ và kéo trên bản đồ để tạo vùng.'}
            </p>
          </div>

          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
            {zones.length === 0 && (
              <p className="rounded-lg border border-dashed border-[#D3BF9C] bg-white/60 py-4 text-center text-[11px] text-[#4E4A42]">
                Chưa có vùng nào trên bản đồ này.
              </p>
            )}
            {zones.map((zone) => {
              const isSelected = selectedZone?.id === zone.id;
              const isSpeed = zone.type === 'SPEED_ZONE';
              const color = zoneTemplate(zone.type).color;
              return (
                <div
                  key={zone.id}
                  onClick={() => onSelectZone(zone)}
                  className={`flex items-center justify-between gap-2 rounded-xl border p-2 transition-colors cursor-pointer ${
                    isSelected ? 'border-[#9E8055] bg-[#F2ECE1]' : 'border-[#D3BF9C] bg-white hover:bg-[#FAF6EB]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <div className="min-w-0">
                      <span className="block truncate font-semibold text-[#252823]">{zone.name}</span>
                      <span className="block font-mono text-[10px] text-[#4E4A42]">
                        {isPolygonZone(zone)
                          ? `Đa giác · ${zone.vertices.length} đỉnh`
                          : `${Number(zone.width).toFixed(1)}×${Number(zone.height).toFixed(1)}m`}
                        {isSpeed && ` · ${zone.speed_limit}m/s`}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectZone(zone);
                      }}
                      className="rounded-md border border-[#D3BF9C] bg-[#FAF6EB] px-2 py-1 text-[10px] font-semibold text-[#252823] hover:bg-[#ECE5D9] cursor-pointer"
                    >
                      Sửa
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteZone(zone.id);
                      }}
                      className="rounded-md border border-[#E7C2BE] bg-[#FBEAE8] px-2 py-1 text-[10px] font-semibold text-[#9B3B34] hover:bg-[#F5D6D2] cursor-pointer"
                    >
                      Xóa
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
