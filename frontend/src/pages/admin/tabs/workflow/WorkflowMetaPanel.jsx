import React, { useEffect, useState } from 'react';
import { useLanguage } from '../../../../context/LanguageContext';
import { listRobotProfiles } from '../../../../services/operationsApi';
import { executionConfig } from '../../../../utils/workflowExecution';

export function WorkflowMetaPanel({ workflow, onWorkflowMetaChange }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const [fleetRobots, setFleetRobots] = useState([]);
  const config = executionConfig(workflow?.execution_config);
  const assignedRobotId = config.robot_id || 'RC-001';

  useEffect(() => {
    const controller = new AbortController();
    listRobotProfiles({ signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted && Array.isArray(list)) {
          setFleetRobots(list);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const hasAssignedInFleet = fleetRobots.some((r) => r.id === assignedRobotId);

  return (
    <div className="p-4 rounded-xl bg-white border border-[#D3BF9C] shadow-2xs space-y-3">
      {/* Row 1: Workflow Name & Active Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex-1">
          <label className="block text-[11px] font-bold text-stone-700 mb-1">
            {vi ? 'Tên Kịch Bản:' : 'Workflow Name:'}
          </label>
          <input
            type="text"
            value={workflow.name || ''}
            onChange={(e) => onWorkflowMetaChange('name', e.target.value)}
            placeholder={vi
              ? 'VD: Workflow 1: Đón tiếp và Chào mừng khách tại Cửa Sảnh...'
              : 'e.g. Workflow 1: Lobby Guest Welcome & Assistance...'}
            className="w-full px-3 py-2 rounded-lg border border-[#D3BF9C] text-xs font-semibold focus:outline-none focus:border-stone-800 bg-stone-50/50 focus:bg-white"
          />
        </div>
        <div className="sm:self-end pb-0.5">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-stone-800 cursor-pointer px-3 py-2 rounded-lg border border-[#D3BF9C] bg-stone-50 hover:bg-stone-100 transition-colors">
            <input
              type="checkbox"
              checked={workflow.is_active ?? true}
              onChange={(e) => onWorkflowMetaChange('is_active', e.target.checked)}
              className="w-4 h-4 rounded text-stone-900 cursor-pointer"
            />
            <span>{vi ? 'Kích hoạt kịch bản (Bật)' : 'Enable workflow (Active)'}</span>
          </label>
        </div>
      </div>

      {/* Row 2: Assigned Robot & Workflow Description */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="block text-[11px] font-bold text-stone-700 mb-1">
            {vi ? 'Robot thực thi:' : 'Assigned Robot:'}
          </label>
          <select
            aria-label={vi ? 'Robot thực thi' : 'Assigned Robot'}
            value={assignedRobotId}
            onChange={(e) => onWorkflowMetaChange('execution_config', { ...config, robot_id: e.target.value })}
            className="w-full px-3 py-2 rounded-lg border border-[#D3BF9C] text-xs font-semibold font-mono focus:outline-none focus:border-stone-800 bg-stone-50/50 focus:bg-white"
          >
            {!hasAssignedInFleet && (
              <option value={assignedRobotId}>{assignedRobotId}</option>
            )}
            {fleetRobots.map((robot) => (
              <option key={robot.id} value={robot.id}>
                {robot.is_online ? '●' : '○'} {robot.id} — {robot.name || robot.code || robot.id}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="block text-[11px] font-bold text-stone-700 mb-1">
            {vi ? 'Mô Tả Kịch Bản:' : 'Workflow Description:'}
          </label>
          <input
            type="text"
            value={workflow.description || ''}
            onChange={(e) => onWorkflowMetaChange('description', e.target.value)}
            placeholder={vi
              ? 'VD: Robot từ trạm chờ di chuyển ra Cửa chính đón khách mới vào sảnh, hướng dẫn tiện ích...'
              : 'e.g. Robot patrols the lobby, greets guests, and assists with hotel facilities...'}
            className="w-full px-3 py-2 rounded-lg border border-[#D3BF9C] text-xs focus:outline-none focus:border-stone-800 bg-stone-50/50 focus:bg-white"
          />
        </div>
      </div>

    </div>
  );
}
