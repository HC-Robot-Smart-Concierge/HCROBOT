import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowScheduleSettings } from '../WorkflowExecutionSettings';

describe('Physical workflow schedule configuration', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());

  const renderSchedule = (workflow) => renderToStaticMarkup(
    <LanguageProvider>
      <WorkflowScheduleSettings workflow={workflow} onChange={() => {}} />
    </LanguageProvider>,
  );

  it('renders schedule controls without an execution mode selector', () => {
    const html = renderSchedule({
      trigger_type: 'MANUAL', execution_config: { execution_mode: 'ROBOT' }, steps: [],
    });
    expect(html).not.toContain('Chế độ thực thi workflow');
    expect(html).toContain('Thêm lịch');
    expect(html).toContain('hiển thị theo giờ Việt Nam');
    expect(html).toContain('Workflow đang tắt');
  });

  it('shows active schedule preview heading when workflow is enabled', () => {
    const html = renderSchedule({
      is_active: true, execution_config: { execution_mode: 'ROBOT', schedules: [] },
    });
    expect(html).not.toContain('Workflow đang tắt');
    expect(html).toContain('Không có lịch đang bật');
  });

  it('supports typing and picking 24-hour time without AM/PM native time input', () => {
    const html = renderSchedule({
      is_active: true,
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'SCREEN',
        schedules: [{ time: '23:45', days: [6], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [],
    });
    expect(html).not.toContain('type="time"');
    expect(html).toContain('Giờ chạy');
    expect(html).not.toContain('(24h)');
    expect(html).toContain('aria-label="Giờ chạy lịch 1"');
    expect(html).toContain('aria-label="Chọn Giờ chạy lịch 1"');
    expect(html).toContain('value="23:45"');
  });

  it('renders English schedule controls when admin language is EN', () => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'EN' : null });
    const html = renderSchedule({
      is_active: false,
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'ROBOT',
        schedules: [{ time: '08:15', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [],
    });
    expect(html).toContain('Weekly schedule');
    expect(html).toContain('Add schedule');
    expect(html).toContain('Start time');
    expect(html).toContain('End time (optional)');
    expect(html).toContain('Workflow is inactive');
  });
});
