import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';
import { PhysicalMapWorkflowRunControls } from './PhysicalMapWorkflowRunControls';

const workflow = { name: 'Tuần tra', is_active: false, execution_config: { execution_mode: 'SCREEN' } };
const render = (props = {}) => renderToStaticMarkup(
  <LanguageProvider>
    <PhysicalMapWorkflowRunControls workflow={workflow} {...props} />
  </LanguageProvider>,
);

describe('Physical Map workflow start controls', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('always shows start and activation controls for a saved screen-mode draft', () => {
    const html = render();
    expect(html).toContain('Bật workflow trên xe thật');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Bắt đầu workflow/);
  });
  it('allows starting an activated physical workflow', () => {
    const html = render({ workflow: { ...workflow, is_active: true, execution_config: { execution_mode: 'ROBOT' } } });
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('Bắt đầu workflow');
    expect(html).not.toContain('>Bật workflow trên xe thật');
  });
  it('blocks starting unsaved routes and explains incomplete step configuration', () => {
    const html = render({ needsSave: true, issue: 'Còn bước chưa có tuyến.' });
    expect(html).toContain('Lưu tuyến &amp; gán vào bước trước khi chạy');
    expect(html).toContain('Còn bước chưa có tuyến.');
    expect((html.match(/disabled=""/g) || []).length).toBe(2);
  });
  it('explains that activation also enables the existing schedule', () => {
    expect(render({ workflow: { ...workflow, trigger_type: 'SCHEDULE' } })).toContain('Lịch chạy có hiệu lực khi workflow đã bật');
  });
  it('keeps activation results visible next to the start control', () => {
    const html = render({ feedback: 'Không kích hoạt được workflow: lỗi kết nối' });
    expect(html).toContain('role="status"');
    expect(html).toContain('Không kích hoạt được workflow: lỗi kết nối');
  });
  it('allows activating and starting screen-only workflows without requiring ROBOT mode', () => {
    const inactive = render({ screenOnly: true });
    expect(inactive).toContain('Bật workflow trên màn hình');
    expect(inactive).toMatch(/<button[^>]*disabled=""[^>]*>Bắt đầu workflow/);

    const active = render({ screenOnly: true, workflow: { ...workflow, is_active: true, execution_config: { execution_mode: 'SCREEN' } } });
    expect(active).toContain('Đang bật cho màn hình robot.');
    expect(active).not.toContain('disabled=""');
    expect(active).toContain('Bắt đầu workflow');
  });
  it('renders English run controls when admin language is EN', () => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'EN' : null });
    const html = render({ screenOnly: true });
    expect(html).toContain('Run workflow');
    expect(html).toContain('Enable workflow on screen');
    expect(html).toContain('Start workflow');
  });
});
