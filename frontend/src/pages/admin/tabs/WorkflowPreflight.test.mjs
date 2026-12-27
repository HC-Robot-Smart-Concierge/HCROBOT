import { createElement, useState } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowPreflight } from './WorkflowPreflight';
import { PhysicalMapRoutePlanner } from './PhysicalMapRoutePlanner';

const { check, ask, list } = vi.hoisted(() => ({ check: vi.fn(), ask: vi.fn(), list: vi.fn() }));
vi.mock('../../../services/workflowApi', async original => ({
  ...await original(), checkWorkflowRun: check, fetchWorkflows: list,
}));
vi.mock('../../../context/AppDialogContext', () => ({ useAppDialog: () => ask }));
vi.mock('../../../context/LanguageContext', () => ({ useLanguage: () => ({ language: 'VI' }) }));

const task = { workflowId: 'tour', robot_id: 'RC-001', map_id: 'lab' };
const start = vi.fn();
const review = {
  ready: true, review_revision: 'revision',
  checks: [{ key: 'map', level: 'ok', message: 'Bản đồ lab' }, { key: 'wifi', level: 'warning', message: 'Wi-Fi -81 dBm' }],
};
const checkpoint = { run_id: 'previous', index: 2, round: 1, title: 'Chờ', type: 'WAIT', total: 4 };
const component = props => createElement(WorkflowPreflight, { vi: true, label: 'Chạy', task, onStart: start, ...props });
let tree;
const buttons = () => tree.root.findAllByType('button');
const markup = () => JSON.stringify(tree.toJSON());
afterEach(() => {
  act(() => tree?.unmount());
  vi.resetAllMocks();
});

describe('Workflow preflight', () => {
  it('opens the interrupted Pi route from the library and resumes the saved lap after confirmation', async () => {
    const route = { id: 'lobby', name: 'Sảnh', execution_config: { route: { map_id: 'lab',
      points: [0, 1, 0].map((x, i) => ({ id: String(i), name: String(i), x, y: 0, yaw: 0 })) } } };
    const interruptedPi = { mission_id: 'previous', target: { route_id: route.id, repeat_count: 3 } };
    list.mockResolvedValue([route]);
    check.mockResolvedValue({ ...review, checkpoint: { ...checkpoint, type: 'ROUTE', index: 1, total: 3 } });
    ask.mockResolvedValue(true);
    function Library() {
      const [draft, setDraft] = useState(null);
      return createElement(PhysicalMapRoutePlanner, { mapId: 'lab', robotId: 'RC-001', endpoints: [],
        onPiRoute: start, draft, onDraftChange: setDraft, interruptedPi });
    }
    await act(async () => { tree = create(createElement(Library)); });
    expect(check).not.toHaveBeenCalled();
    const click = name => buttons().find(button => button.children.includes(name)).props.onClick();
    await act(async () => click('Xem mốc khôi phục'));
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ route_id: 'lobby', repeat_count: 3 }), expect.anything());
    expect(markup()).toContain('Vào lại điểm 2/3');
    expect(start).not.toHaveBeenCalled();
    await act(async () => click('Tiếp tục'));
    expect(start).toHaveBeenCalledWith(route, 3, 'previous');
  });

  it('does not probe hidden views, disables on errors and allows warnings after recheck', async () => {
    check.mockRejectedValueOnce(new Error('Mất mạng')).mockResolvedValue(review);
    await act(async () => { tree = create(component({ active: false })); });
    expect(check).not.toHaveBeenCalled();
    await act(async () => tree.update(component()));
    expect(markup()).toContain('Mất mạng');
    expect(buttons()[1].props.disabled).toBe(true);
    await act(async () => buttons()[0].props.onClick());
    expect(markup()).toContain('Wi-Fi -81 dBm');
    expect(buttons()[1].props.disabled).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await act(async () => buttons()[1].props.onClick());
    expect(start).toHaveBeenCalledWith(undefined, 'revision');
    expect(ask).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation and submits the server checkpoint once', async () => {
    check.mockResolvedValue({ ...review, checkpoint });
    ask.mockResolvedValueOnce(false).mockResolvedValue(true);
    await act(async () => { tree = create(component()); });
    expect(markup()).toContain('Bước 3/4');
    expect(markup()).toContain('Bước chờ sẽ tính lại');
    await act(async () => buttons()[1].props.onClick());
    expect(start).not.toHaveBeenCalled();
    await act(async () => { await Promise.all([buttons()[1].props.onClick(), buttons()[1].props.onClick()]); });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith('previous', 'revision');
    await act(async () => buttons()[2].props.onClick());
    expect(ask).toHaveBeenLastCalledWith(expect.stringContaining('thay thế'), expect.anything());
    expect(start).toHaveBeenLastCalledWith(undefined, 'revision');
  });

  it('drops a pending approval and stale results after switching maps', async () => {
    let resolveCheck, approve;
    check.mockResolvedValueOnce({ ...review, checkpoint })
      .mockImplementationOnce(() => new Promise(resolve => { resolveCheck = resolve; }))
      .mockResolvedValue({ ready: true, checks: [{ key: 'motion', level: 'block', message: 'Xe đang chạy' }] });
    ask.mockImplementation(() => new Promise(resolve => { approve = resolve; }));
    await act(async () => { tree = create(component()); });
    const pending = buttons()[1].props.onClick();
    await act(async () => tree.update(component({ task: { ...task, map_id: 'hall' } })));
    expect(buttons()[1].props.disabled).toBe(true);
    await act(async () => tree.update(component({ task: { ...task, map_id: 'other' } })));
    await act(async () => { resolveCheck(review); approve(true); await pending; });
    expect(start).not.toHaveBeenCalled();
    expect(markup()).toContain('Xe đang chạy');
    expect(buttons()[1].props.disabled).toBe(true);
    expect(check.mock.calls[1][1].aborted).toBe(true);
  });
});
