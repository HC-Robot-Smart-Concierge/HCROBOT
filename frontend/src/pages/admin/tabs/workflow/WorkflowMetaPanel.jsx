import React from 'react';
import { useLanguage } from '../../../../context/LanguageContext';

export function WorkflowMetaPanel({ workflow, onWorkflowMetaChange }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  return (
    <div className="p-4 rounded-xl bg-white border border-stone-300 shadow-2xs space-y-3">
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
            className="w-full px-3 py-2 rounded-lg border border-stone-300 text-xs font-semibold focus:outline-none focus:border-stone-800 bg-stone-50/50 focus:bg-white"
          />
        </div>
        <div className="sm:self-end pb-0.5">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-stone-800 cursor-pointer px-3 py-2 rounded-lg border border-stone-300 bg-stone-50 hover:bg-stone-100 transition-colors">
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

      {/* Row 2: Workflow Description */}
      <div>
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
          className="w-full px-3 py-2 rounded-lg border border-stone-300 text-xs focus:outline-none focus:border-stone-800 bg-stone-50/50 focus:bg-white"
        />
      </div>

    </div>
  );
}
