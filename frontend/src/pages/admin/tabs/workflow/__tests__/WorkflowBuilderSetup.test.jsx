import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowBuilderModal } from '../WorkflowBuilderModal';

function renderBuilder(workflow) {
  return renderToStaticMarkup(
    <LanguageProvider>
      <WorkflowBuilderModal isOpen workflow={workflow} />
    </LanguageProvider>
  );
}

describe('Workflow builder selected-step layout', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('mounts only the initially selected step editor', () => {
    const workflow = { id: 'wf', name: 'Patrol', steps: [
      { step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Go around', params: {} },
      { step_id: 'speech', type: 'SPEAK', title: 'Announcement', params: { speech_text: 'SECOND_STEP_TEXT' } },
    ] };
    const html = renderBuilder(workflow);
    expect(html).toContain('Sơ đồ');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('Cấu hình bước 1');
    expect(html).toContain('Cấu hình tuyến trên map');
    expect(html).not.toContain('value="SECOND_STEP_TEXT"');
    expect(html).toContain('Cần hoàn thiện');
    expect(html).toContain('Lưu bản nháp và gán tuyến sau');
    expect(html).toContain('sang Physical Map');
  });
  it('renders the empty state without accessing a missing step', () => {
    const html = renderBuilder({ id: 'new', name: 'New', steps: [] });
    expect(html).toContain('Chọn một bước trên sơ đồ hoặc thêm bước mới.');
    expect(html).not.toContain('Cấu hình bước 1');
  });
  it('shows the nearest-charger note instead of the waypoint form', () => {
    const workflow = { id: 'wf', name: 'P', execution_config: { execution_mode: 'ROBOT' }, steps: [
      { step_id: 'go', type: 'MOVE', title: 'Về trạm sạc gần nhất', params: { target_type: 'CHARGER', target_value: 'NEAREST_CHARGER' } }] };
    const html = renderBuilder(workflow);
    expect(html).toContain('Trạm sạc gần nhất được chọn lúc chạy');
    expect(html).not.toContain('value="CURRENT"');
  });
});
