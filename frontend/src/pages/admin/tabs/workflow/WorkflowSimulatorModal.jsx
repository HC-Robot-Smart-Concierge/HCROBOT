import React, { useState, useEffect, useRef } from 'react';
import { Play, Pause, SkipForward, Volume2, VolumeX, Square, Layers } from 'lucide-react';
import { RobotFace } from '../../../../components/robot/RobotFace';
import { AudioWave } from '../../../../components/robot/AudioWave';
import { useSpeechSynthesis } from '../../../../hooks/useSpeechSynthesis';
import { KioskDisplayPreview } from './KioskDisplayPreview';
import { isGuestWaitingAd, resolveNextStepIndex } from '../../../../utils/workflowFlow';
import { workflowFaceMode } from '../../../../utils/workflowSpeech';

export const WorkflowSimulatorModal = ({ workflow, isOpen, onClose }) => {
  if (!isOpen || !workflow) return null;

  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [isExecuting, setIsExecuting] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [execSpeed, setExecSpeed] = useState(1.0);
  const [isMuted, setIsMuted] = useState(false);
  const [executionLogs, setExecutionLogs] = useState([]);

  const { speak, cancel } = useSpeechSynthesis();
  const timerRef = useRef(null);

  const steps = workflow.steps || [];
  const activeStep = isExecuting && currentStepIndex < steps.length ? steps[currentStepIndex] : null;

  useEffect(() => {
    setCurrentStepIndex(0);
    setIsExecuting(true);
    setIsPaused(false);
    setExecutionLogs([`[KHỞI ĐỘNG] Chạy thử kịch bản: "${workflow.name}"`]);
    executeStep(0);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      cancel();
    };
  }, [workflow.id]);

  const executeStep = (index) => {
    if (index >= steps.length) {
      handleComplete();
      return;
    }

    const step = steps[index];
    setExecutionLogs((prev) => [
      ...prev,
      `[BƯỚC ${index + 1}/${steps.length}] ${step.type}: ${step.title || ''}`,
    ]);
    if (isGuestWaitingAd(step, steps)) {
      setExecutionLogs((prev) => [...prev, '[CHỜ KHÁCH] Phát tiếp cho tới khi có khách.']);
      return;
    }

    let stepDurationMs = 3500;
    if (step.type === 'MOVE') {
      const spd = Math.max(0.1, parseFloat(step.params?.speed) || 0.4);
      const timeout = parseInt(step.params?.timeout_sec || step.params?.timeout) || 30;
      // Tính toán thời gian thực tế: ~4m khoảng cách / vận tốc, tối đa bằng timeout
      const estimatedSec = Math.min(timeout, Math.max(3, Math.round(4.0 / spd)));
      stepDurationMs = estimatedSec * 1000;
    } else if (step.type === 'SHOW') {
      const showTimeout = parseInt(step.params?.timeout || step.params?.slide_duration_sec) || 5;
      stepDurationMs = showTimeout * 1000;
    } else if (step.type === 'COMMUNICATE') {
      const commTimeout = parseInt(step.params?.silence_timeout_sec || step.params?.timeout) || 6;
      stepDurationMs = Math.min(6000, commTimeout * 1000);
    } else if (step.type === 'LISTEN') {
      const listenTimeout = parseInt(step.params?.timeout || step.params?.timeout_sec) || 6;
      stepDurationMs = listenTimeout * 1000;
    } else if (step.type === 'FEEDBACK') {
      const feedbackTimeout = parseInt(step.params?.timeout_sec || step.params?.timeout) || 6;
      stepDurationMs = feedbackTimeout * 1000;
    } else if (step.type === 'CREATE_REQUEST') {
      const reqTimeout = parseInt(step.params?.timeout_sec || step.params?.timeout) || 4;
      stepDurationMs = reqTimeout * 1000;
    } else if (step.type === 'RECOMMEND') {
      const recTimeout = parseInt(step.params?.timeout_sec || step.params?.timeout) || 5;
      stepDurationMs = recTimeout * 1000;
    }

    stepDurationMs = Math.max(1000, stepDurationMs / execSpeed);

    if (!isMuted) {
      const voiceText =
        step.type === 'COMMUNICATE'
          ? (step.params?.initial_prompt || step.params?.speech_text || step.params?.text)
          : step.type === 'GREET'
          ? (step.params?.greeting_text || step.params?.text)
          : step.type === 'SPEAK'
          ? (step.params?.speech_text || step.params?.text)
          : null;

      const voiceSpeed = parseFloat(step.params?.voice_speed) || 1.0;

      if (voiceText && voiceText.trim()) {
        speak(voiceText, step.params?.language || 'vi-VN', null, null, null, voiceSpeed);
      }
    }

    timerRef.current = setTimeout(() => {
      const nextIdx = resolveNextStepIndex(steps, index);
      if (nextIdx >= 0) {
        setCurrentStepIndex(nextIdx);
        executeStep(nextIdx);
      } else {
        handleComplete();
      }
    }, stepDurationMs);
  };

  const handleNextStep = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    cancel();
    const nextIdx = resolveNextStepIndex(steps, currentStepIndex);
    if (nextIdx >= 0) {
      setCurrentStepIndex(nextIdx);
      executeStep(nextIdx);
    } else {
      handleComplete();
    }
  };

  const handleTogglePause = () => {
    setIsPaused(!isPaused);
  };

  const handleStop = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    cancel();
    setIsExecuting(false);
    setExecutionLogs((prev) => [...prev, '[DỪNG] Đã dừng giả lập kịch bản.']);
  };

  const handleComplete = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    cancel();
    setIsExecuting(false);
    setExecutionLogs((prev) => [...prev, '[HOÀN THÀNH] Đã hoàn tất toàn bộ chu trình!']);
  };

  const getRobotMode = () => {
    if (!isExecuting) return 'welcome';
    if (!activeStep) return 'welcome';
    if (activeStep.type === 'GREET') {
      const exp = activeStep.params?.face_expression || 'HAPPY_SMILE';
      if (exp === 'HAPPY_SMILE' || exp === 'WELCOME') return 'happy';
      if (exp === 'LOOK_UP') return 'look_up';
      if (exp === 'LOOK_LEFT') return 'look_left';
      if (exp === 'LOOK_RIGHT') return 'look_right';
      if (exp === 'LOOK_AROUND') return 'look_around';
      if (exp === 'LISTENING') return 'listening';
      return 'welcome';
    }
    if (activeStep.type === 'COMMUNICATE') return 'listening';
    if (activeStep.type === 'SPEAK') return workflowFaceMode(activeStep) || 'speaking';
    if (activeStep.type === 'LISTEN') return 'listening';
    if (activeStep.type === 'RECOMMEND') return 'processing';
    return 'welcome';
  };

  const speechText =
    activeStep?.type === 'COMMUNICATE'
      ? (activeStep.params?.initial_prompt || activeStep.params?.speech_text || activeStep.params?.text)
      : activeStep?.type === 'GREET'
      ? (activeStep.params?.greeting_text || activeStep.params?.text)
      : activeStep?.type === 'SPEAK'
      ? (activeStep.params?.speech_text || activeStep.params?.text)
      : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3 sm:p-6 overflow-y-auto select-none">
      <div className="max-w-5xl w-full rounded-2xl border shadow-2xl flex flex-col max-h-[92vh] overflow-hidden bg-[#252823] text-white border-stone-700">
        {/* Header */}
        <div className="px-5 py-3 border-b border-stone-700 flex items-center justify-between bg-[#27272A]">
          <div>
            <h3 className="font-extrabold text-sm text-stone-100 flex items-center gap-2 uppercase tracking-wide">
              <Layers className="w-4 h-4 text-stone-300" />
              <span>Giả Lập Thực Thi Robot: {workflow.name}</span>
            </h3>
            <span className="text-[10px] text-stone-500 font-mono">
              UNIT {workflow?.execution_config?.robot_id || 'ROBOT'} • {steps.length} Steps
            </span>
          </div>

          {/* Controls Bar */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTogglePause}
              className="px-2.5 py-1 rounded-lg text-xs font-bold bg-stone-700 hover:bg-stone-600 flex items-center gap-1 cursor-pointer"
            >
              {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>{isPaused ? 'Tiếp tục' : 'Tạm dừng'}</span>
            </button>
            <button
              type="button"
              onClick={handleNextStep}
              className="px-2.5 py-1 rounded-lg text-xs font-bold bg-stone-700 hover:bg-stone-600 flex items-center gap-1 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
              <span>{isGuestWaitingAd(activeStep, steps) ? 'Giả lập có khách' : 'Tiếp'}</span>
            </button>
            {/* Speed Selector */}
            <div className="flex items-center rounded-lg bg-stone-800 p-0.5 border border-stone-700">
              {[1.0, 2.0, 4.0].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setExecSpeed(spd)}
                  className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                    execSpeed === spd
                      ? 'bg-amber-500 text-stone-900 shadow-sm'
                      : 'text-stone-500 hover:text-white'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setIsMuted(!isMuted)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer ${
                isMuted ? 'bg-stone-800 text-stone-400 border border-stone-700' : 'bg-stone-600 text-white'
              }`}
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{isMuted ? 'MUTE' : 'TTS'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded-lg text-xs font-bold border border-stone-600 bg-[#9E8055] hover:bg-[#86693F] text-stone-200 cursor-pointer ml-2"
            >
              Đóng
            </button>
          </div>
        </div>

        {/* Split-Screen Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 overflow-hidden">
          {/* Left: Step Timeline & Execution Logs */}
          <div className="p-4 border-r border-stone-800 overflow-y-auto flex flex-col space-y-3 bg-[#1E1E24]">
            <h4 className="text-xs font-extrabold text-stone-300 uppercase tracking-wider">
              Tiến Trình Các Bước (Steps Timeline):
            </h4>
            <div className="space-y-1.5 flex-1">
              {steps.map((s, idx) => {
                const isActive = isExecuting && currentStepIndex === idx;
                const isDone = isExecuting && currentStepIndex > idx;
                return (
                  <div
                    key={s.step_id || idx}
                    className={`p-2.5 rounded-xl border text-xs flex items-center justify-between transition-all ${
                      isActive
                        ? 'bg-amber-500/20 border-amber-400 ring-2 ring-amber-400 text-amber-200 shadow-lg scale-[1.01]'
                        : isDone
                        ? 'bg-stone-800/60 border-stone-700 text-stone-500'
                        : 'bg-stone-800/30 border-stone-800 text-stone-500'
                    }`}
                  >
                    <div className="flex items-center gap-2 truncate">
                      <span className="w-5 h-5 rounded-full bg-stone-700 flex items-center justify-center text-[10px] font-bold">
                        {idx + 1}
                      </span>
                      <span className="font-extrabold uppercase">{s.type}</span>
                      <span className="truncate text-stone-300">{s.title}</span>
                    </div>
                    {isActive && (
                      <span className="text-[10px] font-bold text-amber-400 animate-pulse">
                        Đang chạy...
                      </span>
                    )}
                    {isDone && <span className="text-[10px] font-bold text-emerald-400">Xong</span>}
                  </div>
                );
              })}
            </div>

            {/* Logs Window */}
            <div className="p-3 rounded-xl bg-[#121214] border border-stone-800 font-mono text-[10px] space-y-1 max-h-36 overflow-y-auto text-stone-300">
              {executionLogs.map((log, idx) => (
                <div key={idx}>{log}</div>
              ))}
            </div>
          </div>

          {/* Right: Live Robot Stage & Kiosk Screen */}
          <div className="flex flex-col overflow-hidden bg-[#121214]">
            {/* Upper Robot Avatar */}
            <div className="p-4 flex flex-col items-center justify-center border-b border-stone-800 bg-[#1A1A1E]">
              {speechText && (
                <div className="mb-2 px-3 py-1.5 rounded-xl bg-white text-gray-900 text-xs font-bold shadow animate-in fade-in">
                  "{speechText}"
                </div>
              )}
              <RobotFace mode={getRobotMode()} compact={true} />
              {(activeStep?.type === 'COMMUNICATE' || activeStep?.type === 'SPEAK' || activeStep?.type === 'LISTEN') && (
                <div className="mt-1">
                  <AudioWave isActive={isExecuting} />
                </div>
              )}
            </div>

            {/* Lower Kiosk Preview */}
            <KioskDisplayPreview
              activeStep={activeStep}
              waitingForGuest={isGuestWaitingAd(activeStep, steps)}
              robotId={workflow?.execution_config?.robot_id || null}
              preview
            />
          </div>
        </div>
      </div>
    </div>
  );
};
