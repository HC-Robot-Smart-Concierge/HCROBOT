import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminPortal } from './AdminPortal';
import AdminRuntimeErrorsView from './tabs/AdminRuntimeErrorsView';
import { clearAdminErrorLogs, recordAdminError } from '../../services/adminErrorLogger';
import { summarizeRuntimeIssues, updateRuntimeIssues, useAdminBackendErrorBridge } from '../../services/useAdminBackendErrorBridge';

vi.mock('../../context/LanguageContext', () => ({ useLanguage: () => ({ language: 'VI', t: (key) => key }) }));
vi.mock('../../services/useAdminBackendErrorBridge', async (original) => ({
  ...await original(), useAdminBackendErrorBridge: vi.fn(),
}));

const trace = {
  robot_id: 'RC-001', overall_status: 'degraded', missing_fields: ['sonar.front'],
  diagnosis: { has_issue: true, error_source: 'sensor_missing' },
  events: [{ id: 15, status: 'error', summary: 'Previous disconnect' }],
};
const issues = () => updateRuntimeIssues(new Map(), trace, { issues: [] }, 'VI');

afterEach(() => {
  vi.unstubAllGlobals();
  clearAdminErrorLogs();
});

describe('Admin runtime issues', () => {
  it('keeps past events in the log only and clears the notice on recovery', () => {
    const active = issues();
    expect(active.size).toBe(2);
    expect(summarizeRuntimeIssues(active)).toMatchObject({ level: 'WARNING', totalActive: 1 });
    const recovered = updateRuntimeIssues(active, { events: trace.events }, null);
    expect(summarizeRuntimeIssues(recovered)).toBeNull();
  });

  it('retains dismissal across polls and network gaps, but reports new faults or escalation', () => {
    const active = issues();
    for (const item of active.values()) item.dismissed = true;
    const again = updateRuntimeIssues(active, trace, null);
    expect(summarizeRuntimeIssues(again)).toBeNull();
    const escalation = updateRuntimeIssues(again, { ...trace, overall_status: 'error' }, null);
    expect(summarizeRuntimeIssues(escalation).level).toBe('ERROR');
    const ros = updateRuntimeIssues(issues(), null, { issues: [{ message: 'ROS unavailable' }] });
    expect(summarizeRuntimeIssues(ros)).toMatchObject({ message: 'ROS unavailable', totalActive: 2 });
    expect(summarizeRuntimeIssues(updateRuntimeIssues(ros, null, { issues: [] })).totalActive).toBe(1);
  });

  it.each([false, true])('only renders the notice in the sidebar, collapsed = %s', (collapsed) => {
    vi.stubGlobal('window', { location: { search: '?tab=Manage+Robot&robot_view=physical_map' },
      matchMedia: () => ({ matches: collapsed }) });
    useAdminBackendErrorBridge.mockReturnValue({ activeBanner: summarizeRuntimeIssues(issues()) });
    const html = renderToStaticMarkup(createElement(AdminPortal));
    const sidebar = html.split('<aside')[1].split('</aside>')[0];
    expect(sidebar).toContain('Mở nhật ký hệ thống');
    expect(sidebar).toContain('Thiếu dữ liệu siêu âm trước');
    expect(sidebar.includes('Ẩn các cảnh báo hiện tại')).toBe(!collapsed);
    expect(html.split('<main')[1]).not.toContain('Thiếu dữ liệu');
  });

  it('groups identical log entries and keeps the technical details collapsed', () => {
    const item = summarizeRuntimeIssues(issues());
    recordAdminError({ ...item, persistToBackend: false });
    recordAdminError({ ...item, persistToBackend: false });
    const html = renderToStaticMarkup(createElement(AdminRuntimeErrorsView));
    expect(html).toContain('×2');
    expect(html).toContain('sonar.front');
    expect(html).toContain('Chi tiết kỹ thuật');
    expect(html).not.toContain('<details open');
  });
});
