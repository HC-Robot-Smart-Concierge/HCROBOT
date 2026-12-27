import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, XCircle, Play, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useAppDialog } from '../../../context/AppDialogContext';
import { checkWorkflowRun } from '../../../services/workflowApi';
import './workflow-preflight.css';

const icons = { ok: CheckCircle2, warning: AlertTriangle, block: XCircle };

export function WorkflowPreflight({ vi, active = true, task, disabled, issue, onStart, label }) {
  const ask = useAppDialog();
  const [attempt, retry] = useState(0);
  const [state, setState] = useState(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const text = (vn, en) => vi ? vn : en;
  const key = active && task ? JSON.stringify(task) : null;
  const current = useRef(null);
  const review = key && state?.key === key && state.attempt === attempt ? state : null;
  const passed = review?.ready === true && review.checks.every(item => ['ok', 'warning'].includes(item.level));
  const ready = passed && !issue && !disabled && !pending;
  current.current = ready ? review : null;

  useEffect(() => {
    if (!key) {
      setState(null);
      return;
    }
    let disposed = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const load = async () => {
      try {
        const data = await checkWorkflowRun(JSON.parse(key), controller.signal);
        if (!Array.isArray(data.checks) || !data.checks.length || data.checks.some(row => !row?.key || !row.message)) {
          throw new Error('Chưa có kết quả kiểm tra.');
        }
        if (!disposed) setState({ ...data, key, attempt });
      } catch (err) {
        if (!disposed) setState({ key, attempt, checks: [{ level: 'block', key: 'error',
          message: controller.signal.aborted ? 'Kiểm tra quá thời gian. Hãy thử lại.' : err.message }] });
      } finally {
        clearTimeout(timeout);
      }
    };
    load();
    return () => { disposed = true; clearTimeout(timeout); controller.abort(); };
  }, [key, attempt]);

  if (!task) return null;
  const cursor = review?.checkpoint;
  const problems = review?.checks.filter(item => item.level !== 'ok') || [];
  const blocked = !passed || issue;
  const savedAt = Number.isFinite(cursor?.at) ? new Date(cursor.at * 1000).toLocaleString(vi ? 'vi-VN' : 'en-US',
    { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const position = cursor && (cursor.type === 'ROUTE'
    ? text(`Vòng ${cursor.round + 1} · Vào lại điểm ${cursor.index + 1}/${cursor.total}`,
      `Lap ${cursor.round + 1} · Rejoin at point ${cursor.index + 1}/${cursor.total}`)
    : text(`Vòng ${cursor.round + 1} · Bước ${cursor.index + 1}/${cursor.total} · ${cursor.title}`,
      `Round ${cursor.round + 1} · Step ${cursor.index + 1}/${cursor.total} · ${cursor.title}`));
  const start = async resume => {
    if (!ready || submitting.current) return;
    submitting.current = true;
    try {
      if (cursor) {
        const message = resume ? `${task.robot_id} · ${position}\n` + text('Xác nhận khu vực quanh xe đã trống trước khi tiếp tục.',
          'Confirm the area around the robot is clear before resuming.')
          : text('Chạy lại từ đầu sẽ thay thế mốc hiện tại.', 'Starting over will replace this checkpoint.');
        if (!await ask(message, { title: resume ? text('Tiếp tục chuyến đi', 'Resume run') : text('Chạy lại từ đầu', 'Restart'),
          actionLabel: text('Xác nhận', 'Confirm'), tone: 'warning' })) return;
      }
      if (current.current !== review) return;
      setPending(true);
      await onStart(resume ? cursor.run_id : undefined, review.review_revision);
      retry(n => n + 1);
    } finally {
      setPending(false);
      submitting.current = false;
    }
  };
  const items = (rows) => rows.map(({ key: id, level, message }) => {
    const Icon = icons[level] || XCircle;
    return <li key={id} data-level={level}><Icon size={15} aria-hidden="true" />{message}</li>;
  });
  return <section className="wf-preflight">
    <div className="wf-preflight-title">
      <strong>{text('Kiểm tra trước khi chạy', 'Preflight')}</strong>
      <button type="button" onClick={() => retry(n => n + 1)} disabled={!review || pending}
        aria-label={text('Kiểm tra lại', 'Recheck')} title={text('Kiểm tra lại', 'Recheck')}>
        <RefreshCw size={15} />
      </button>
    </div>
    <div role="status" data-level={!review ? 'pending' : blocked ? 'block' : 'ok'}>
      {!review ? text('Đang kiểm tra…', 'Checking…') : blocked ? text('Chưa thể chạy', 'Not ready')
        : text('Sẵn sàng', 'Ready')}
    </div>
    {!!problems.length && <ul>{items(problems)}</ul>}
    {review?.checks.some(row => row.level === 'ok') && <details>
      <summary>{text('Đã đạt', 'Passed')} · {review.checks.length - problems.length}/{review.checks.length}</summary>
      <ul>{items(review.checks.filter(row => row.level === 'ok'))}</ul>
    </details>}
    {cursor && <div className="wf-recovery">
      <strong>{text('Đã lưu tiến trình', 'Saved checkpoint')}</strong>
      {savedAt && <small> · {savedAt}</small>}
      <p>{position}</p>
      {cursor.type === 'WAIT' && <p>{text('Bước chờ sẽ tính lại từ đầu.', 'The wait restarts in full.')}</p>}
    </div>}
    <div className="wf-launch-actions">
      {cursor && <button type="button" disabled={!ready} onClick={() => start(true)}>
        <Play size={14} />{text('Tiếp tục', 'Resume')}
      </button>}
      <button type="button" disabled={!ready} onClick={() => start(false)}>
        {cursor ? <><RotateCcw size={14} />{text('Chạy từ đầu', 'Start over')}</> : <><Play size={14} />{label}</>}
      </button>
    </div>
  </section>;
}

export function WorkflowLaunchDialog({ vi, workflow, onStart, onClose }) {
  const dialog = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  const robot = workflow.execution_config?.robot_id || 'RC-001';
  return <dialog className="wf-launch-dialog" ref={dialog} aria-label={workflow.name}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <div className="wf-preflight-title">
      <strong>{robot} · {workflow.name}</strong>
      <button type="button" disabled={busy} onClick={onClose} aria-label={vi ? 'Đóng' : 'Close'}><X size={17} /></button>
    </div>
    <WorkflowPreflight vi={vi} task={{ workflowId: workflow.id, robot_id: robot }} disabled={busy}
      label={vi ? 'Bắt đầu workflow' : 'Start workflow'}
      onStart={async (resumeFrom, revision) => {
        setBusy(true);
        setError('');
        try {
          await onStart(resumeFrom, revision);
          onClose();
        } catch (err) { setError(err.message); }
        finally { setBusy(false); }
      }} />
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </dialog>;
}
