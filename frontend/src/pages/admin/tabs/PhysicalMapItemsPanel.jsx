import React from 'react';
import { isPolygonZone } from './physicalMapZones';

const ZONE_STYLE_MAP = {
  KEEP_OUT: { label: 'Cấm vào', pill: 'border-[#E7C2BE] bg-[#FBEAE8] text-[#9B3B34]', active: 'border-[#9B3B34] bg-[#9B3B34] text-white' },
  SPEED_ZONE: { label: 'Tốc độ', pill: 'border-[#E8D49E] bg-[#FDF4DC] text-[#8C661A]', active: 'border-[#8C661A] bg-[#8C661A] text-white' },
  NO_STOP: { label: 'Cấm dừng', pill: 'border-[#E0BEC6] bg-[#F8ECEF] text-[#933E54]', active: 'border-[#933E54] bg-[#933E54] text-white' },
};

/**
 * Unified Waypoints & Zones manager (single-view, deduplicated).
 * - Rooms + their auto-linked stop waypoints are shown together as 1 card (delete room to remove both; waypoint itself is move-only).
 * - Standalone waypoints (Charger, Park, pinned points) and Safety zones (Keep-out, Speed, No-stop) are cleanly grouped below.
 */
export function PhysicalMapItemsPanel({
  // Waypoint / Endpoint controls
  endpoints,
  selectedEndpoint,
  isNavigating,
  navigatingEndpointId,
  isAddEndpointMode,
  addEndpointType,
  addEndpointName,
  onChangeAddEndpointType,
  onStartPointPlacement,
  onAddEndpoint,
  onSelectEndpoint,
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
  isZoneSpeedValid,
  onToggleZoneDraw,
  onSelectZone,
  onDeleteZone,
  zoneTemplate,
  // Room <-> Waypoint linkage + unified Save & Undo
  roomByWaypointId,
  waypointByRoomId,
  hasUnsavedItems = false,
  isSavingItems = false,
  onSaveAllItems = null,
  canUndo = false,
  undoCount = 0,
  onUndo = null,
}) {
  const rooms = zones.filter((zone) => zone.type === roomZoneType);
  const safetyZones = zones.filter((zone) => zone.type !== roomZoneType);
  const standaloneEndpoints = endpoints.filter((ep) => !roomByWaypointId?.has(ep.id));
  const totalCount = rooms.length + standaloneEndpoints.length + safetyZones.length;
  const trimmedName = (newRoomName || '').trim();

  return (
    <div className="space-y-2.5 text-xs text-[#252823]">
      {/* Unified Quick Creation & Save/Undo Box */}
      <div className="rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-2.5 space-y-2">
        {/* Row 1: Quick Chargers/Park + Undo & Unified Save */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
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
          <div className="flex items-center gap-1.5">
            {onUndo && (
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                title="Hoàn tác chỉnh sửa (Ctrl+Z)"
                className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                  canUndo
                    ? 'border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#FAF6EB] cursor-pointer'
                    : 'border-[#E2D5BE] bg-white/60 text-[#8A8378] cursor-not-allowed opacity-60'
                }`}
              >
                {undoCount > 0 ? `Hoàn tác (${undoCount})` : 'Hoàn tác'}
              </button>
            )}
            <button
              type="button"
              onClick={onSaveAllItems}
              disabled={isSavingItems || !hasUnsavedItems || !isZoneSpeedValid}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                hasUnsavedItems
                  ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB] hover:bg-[#86693F]'
                  : 'border-[#D3BF9C] bg-white text-[#4E4A42] cursor-not-allowed'
              }`}
            >
              {isSavingItems ? 'Đang lưu...' : 'Lưu'}
            </button>
          </div>
        </div>

        {/* Row 2: Single Name Input -> Draw Room OR Pin Standalone Waypoint */}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!trimmedName) return;
            onToggleZoneDraw(roomZoneType);
          }}
        >
          <input
            type="text"
            placeholder="Tên phòng hoặc đích dẫn khách..."
            value={newRoomName}
            maxLength={100}
            onChange={(event) => onNewRoomNameChange(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 text-xs text-[#252823] placeholder:text-[#4E4A42] focus:border-[#9E8055] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!trimmedName}
            title="Vẽ vùng phòng (tự tạo điểm dừng đi kèm)"
            className="shrink-0 rounded-lg border border-[#C6BCE6] bg-[#EFEBF9] px-2 py-1.5 text-[11px] font-semibold text-[#4D3B82] hover:bg-[#E3DCF5] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {zoneDrawType === roomZoneType ? 'Đang vẽ...' : 'Vẽ phòng'}
          </button>
          <button
            type="button"
            disabled={!trimmedName}
            title="Ghim điểm mốc độc lập trên bản đồ"
            onClick={() => {
              if (!trimmedName) return;
              onStartPointPlacement('WAYPOINT', trimmedName);
              onNewRoomNameChange('');
            }}
            className="shrink-0 rounded-lg border border-[#C3D0E5] bg-[#EAEFF8] px-2 py-1.5 text-[11px] font-semibold text-[#355280] hover:bg-[#DCE5F4] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            Ghim
          </button>
        </form>

        {/* Row 3: Compact Draw Shape Picker (above safety zones) */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          {zoneShapePicker}
          {zoneDrawType && (
            <span className="text-[10px] text-[#4E4A42] truncate">
              {zoneDrawShape === 'polygon' ? 'Chấm đỉnh, bấm đỉnh đầu để khép' : 'Kéo chuột để tạo vùng'}
            </span>
          )}
        </div>

        {/* Row 4: Safety Zone quick draw pills */}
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

      {/* Unified Deduplicated Items List (3 Clear Groups) */}
      <div className="space-y-3 max-h-[340px] overflow-y-auto pr-0.5">
        {totalCount === 0 && (
          <p className="rounded-lg border border-dashed border-[#D3BF9C] bg-white/60 py-4 text-center text-[11px] text-[#4E4A42]">
            Chưa có phòng, điểm mốc hay vùng nào trên bản đồ này.
          </p>
        )}

        {/* Group 1: Rooms + Linked Waypoints (1 merged card per room) */}
        {rooms.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#6D5636]">
                Phòng &amp; Điểm dừng ({rooms.length})
              </span>
              <span className="text-[10px] text-[#7A7162]">Điểm gắn phòng chỉ di chuyển</span>
            </div>
            {rooms.map((room) => {
              const linkedEp = waypointByRoomId?.get(room.id) || null;
              const isRoomSelected = selectedZone?.id === room.id;
              const isEpSelected = Boolean(linkedEp && selectedEndpoint?.id === linkedEp.id);
              const isNavTarget = Boolean(linkedEp && isNavigating && navigatingEndpointId === linkedEp.id);
              const color = zoneTemplate(room.type).color;
              return (
                <div
                  key={room.id}
                  onClick={() => onSelectZone(room)}
                  className={`flex items-center justify-between gap-2 rounded-xl border p-2 transition-colors cursor-pointer ${
                    isNavTarget
                      ? 'border-[#355280] bg-[#EAEFF8]'
                      : isRoomSelected || isEpSelected
                        ? 'border-[#9E8055] bg-[#F2ECE1]'
                        : 'border-[#D3BF9C] bg-white hover:bg-[#FAF6EB]'
                  }`}
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <div className="min-w-0">
                      <span className="block truncate font-semibold text-[#252823]">
                        {room.name}
                        {isNavTarget && (
                          <span className="ml-1.5 rounded bg-[#355280] px-1.5 py-0.5 text-[9px] text-white">Đang tới</span>
                        )}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="font-mono text-[10px] text-[#4E4A42]">
                          {isPolygonZone(room)
                            ? `${room.vertices.length} đỉnh`
                            : `${Number(room.width).toFixed(1)}×${Number(room.height).toFixed(1)}m`}
                        </span>
                        {linkedEp && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectEndpoint?.(linkedEp);
                            }}
                            title="Bấm để chọn & kéo di chuyển điểm dừng (không thể xóa lẻ)"
                            className={`rounded border px-1.5 py-0.2 font-mono text-[10px] cursor-pointer transition-colors ${
                              isEpSelected
                                ? 'border-[#155f55] bg-[#155f55] text-white'
                                : 'border-[#B8D8D1] bg-[#E8F5F2] text-[#155f55] hover:bg-[#D5ECE7]'
                            }`}
                          >
                            Điểm ({Number(linkedEp.x).toFixed(2)}, {Number(linkedEp.y).toFixed(2)})
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {linkedEp && (
                      <button
                        type="button"
                        disabled={Boolean(endpointNavigationLock)}
                        title={endpointNavigationLock || `Điều hướng tới ${room.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateToEndpoint(linkedEp);
                        }}
                        className={`rounded-md border px-2 py-1 text-[10px] font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          isNavTarget
                            ? 'border-[#9E8055] bg-[#9E8055] text-[#FAF6EB]'
                            : 'border-[#D3BF9C] bg-[#FAF6EB] text-[#252823] hover:bg-[#ECE5D9]'
                        }`}
                      >
                        Tới
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectZone(room);
                      }}
                      className="rounded-md border border-[#D3BF9C] bg-[#FAF6EB] px-2 py-1 text-[10px] font-semibold text-[#252823] hover:bg-[#ECE5D9] cursor-pointer"
                    >
                      Sửa
                    </button>
                    <button
                      type="button"
                      title="Xóa phòng (và điểm dừng đi kèm)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteZone(room.id);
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
        )}

        {/* Group 2: Standalone Waypoints (Charger, Park, manually pinned) */}
        {standaloneEndpoints.length > 0 && (
          <div className="space-y-1.5">
            <div className="px-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#6D5636]">
                Điểm mốc độc lập ({standaloneEndpoints.length})
              </span>
            </div>
            {standaloneEndpoints.map((ep) => {
              const tmpl = getEndpointTemplateInfo(ep.type);
              const isSelected = selectedEndpoint?.id === ep.id;
              const isNavTarget = isNavigating && navigatingEndpointId === ep.id;
              return (
                <div
                  key={ep.id}
                  onClick={() => onSelectEndpoint?.(ep)}
                  title="Bấm để chọn & di chuyển điểm mốc"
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
        )}

        {/* Group 3: Safety / Functional Zones (Keep-out, Speed, No-stop) */}
        {safetyZones.length > 0 && (
          <div className="space-y-1.5">
            <div className="px-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#6D5636]">
                Vùng an toàn ({safetyZones.length})
              </span>
            </div>
            {safetyZones.map((zone) => {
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
        )}
      </div>
    </div>
  );
}
