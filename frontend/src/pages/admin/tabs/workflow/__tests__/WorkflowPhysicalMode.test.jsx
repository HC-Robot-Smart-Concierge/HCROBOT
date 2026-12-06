import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkflowScheduleSettings } from '../WorkflowExecutionSettings';

describe('Physical workflow schedule configuration', () => {
  it('renders schedule controls without an execution mode selector', () => {
    const html = renderToStaticMarkup(<WorkflowScheduleSettings workflow={{
      trigger_type: 'MANUAL', execution_config: { execution_mode: 'ROBOT' }, steps: [],
    }} onChange={() => {}} />);
    expect(html).not.toContain('Chế độ thực thi workflow');
    expect(html).toContain('Thêm lịch');
    expect(html).toContain('hiển thị theo giờ Việt Nam');
    expect(html).toContain('Workflow đang tắt');
  });

  it('shows active schedule preview heading when workflow is enabled', () => {
    const html = renderToStaticMarkup(<WorkflowScheduleSettings workflow={{
      is_active: true, execution_config: { execution_mode: 'ROBOT', schedules: [] },
    }} onChange={() => {}} />);
    expect(html).not.toContain('Workflow đang tắt');
    expect(html).toContain('Không có lịch đang bật');
  });

  it('supports typing and picking 24-hour time without AM/PM native time input', () => {
    const html = renderToStaticMarkup(<WorkflowScheduleSettings workflow={{
      is_active: true,
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'SCREEN',
        schedules: [{ time: '23:45', days: [6], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [],
    }} onChange={() => {}} />);
    expect(html).not.toContain('type="time"');
    expect(html).toContain('Giờ chạy');
    expect(html).not.toContain('(24h)');
    expect(html).toContain('aria-label="Giờ chạy lịch 1"');
    expect(html).toContain('aria-label="Chọn Giờ chạy lịch 1"');
    expect(html).toContain('value="23:45"');
  });
});
