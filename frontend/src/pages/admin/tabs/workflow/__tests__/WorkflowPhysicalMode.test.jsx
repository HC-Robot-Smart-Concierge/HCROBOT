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
});
