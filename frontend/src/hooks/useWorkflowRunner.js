import { useState, useEffect, useRef, useCallback } from 'react';
import { trackScreenSchedule } from '../services/workflowApi';
import { guestRequestPhase, submitSystemWorkflowRequest } from '../utils/workflowGuestRequest';
import { isFeedbackWorkflowStep, submitWorkflowFeedback } from '../utils/workflowFeedback';
import { guestTalkEndIntent } from '../utils/workflowParallelRun';
import { chargingFarewell, feedbackSpeech, isGuestConversationStep, recommendationSpeech, workflowSpeechLanguage, workflowSpeechRate, workflowStepSpeech } from '../utils/workflowSpeech';
import {
  OUTCOME,
  canAdvanceWorkflowStep,
  getChoiceTimeoutSec,
  isCancelSpeech,
  matchChoiceFromSpeech,
  reachesWiredEnd,
  resolveNextStepIndex,
} from '../utils/workflowFlow';

/**
 * Custom Hook điều phối chu trình Workflow trực tiếp trên màn hình Robot
 * Màn hình robot cung cấp micro và giọng đọc qua dịch vụ TTS.
 * Bước kế tiếp được chọn bởi resolveNextStepIndex, giống bộ chạy trong Studio.
 */
export function useWorkflowRunner({
  speak,
  stopSpeaking,
  startListening,
  stopListening,
  transcript = '',
  resetTranscript = () => {},
  isListening = false,
  sessionId = null,
  roomNumber = null,
  preferredLanguage = 'vi-VN',
  // Bước COMMUNICATE do luồng hội thoại AI của màn hình xử lý; bộ chạy chỉ đợi nextStep()
  isExternalTalkStep = () => false,
  isWaitingForGuest = () => false,
  waitForSpeechEnd = () => false,
  beforeFeedbackAdvance = () => false,
  shouldAnnounceFeedbackPrompt = () => true,
  canRunFeedback = () => true,
  onWorkflowEnd,
}) {
  const [activeWorkflow, setActiveWorkflow] = useState(null);
  const [isWorkflowRunning, setIsWorkflowRunning] = useState(false);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  // Tăng mỗi lần vào bước, để bước nhảy về chính nó vẫn chạy lại
  const [stepRun, setStepRun] = useState(0);
  const [guestRequest, setGuestRequest] = useState({});
  const [systemRequestState, setSystemRequestState] = useState(null);
  const [feedbackState, setFeedbackState] = useState(null);
  const timerRef = useRef(null);
  const speechEndDebounceRef = useRef(null);
  const savedFeedbackFromShowRef = useRef(null);
  const feedbackSubmittingRef = useRef(false);
  const feedbackEndingRunRef = useRef(null);
  const feedbackSpokenRunRef = useRef(null);
  const hadFeedbackRef = useRef(false);
  const hadConversationRef = useRef(false);
  const recommendationSpokenRunRef = useRef(null);
  const finishScreenScheduleRef = useRef(null);

  const [silenceRemaining, setSilenceRemaining] = useState(30);
  const [choiceRemaining, setChoiceRemaining] = useState(null);
  const silenceIntervalRef = useRef(null);

  const steps = activeWorkflow?.steps || [];
  const activeStep = isWorkflowRunning && currentStepIndex < steps.length ? steps[currentStepIndex] : null;
  const waitingForGuest = Boolean(activeStep && isWaitingForGuest(activeWorkflow, activeStep));

  const flowRef = useRef(null);
  flowRef.current = {
    steps, index: currentStepIndex, stepRun, sessionId, roomNumber, activeStep, isWorkflowRunning,
    workflowId: activeWorkflow?.id,
    executionMode: activeWorkflow?.execution_config?.execution_mode || 'SCREEN',
    waitingForGuest, preferredLanguage, speak,
  };

  const cleanupTimers = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (speechEndDebounceRef.current) clearTimeout(speechEndDebounceRef.current);
    if (silenceIntervalRef.current) clearInterval(silenceIntervalRef.current);
  };

  const finishScreenSchedule = useCallback((reason) => {
    const finish = finishScreenScheduleRef.current;
    finishScreenScheduleRef.current = null;
    finish?.(reason === 'END_SCHEDULE' || reason === 'COMPLETED' ? reason : 'CANCELLED');
  }, []);

  useEffect(() => () => finishScreenSchedule(), [finishScreenSchedule]);

  const startWorkflow = (wf, startIndex = 0) => {
    if (!wf?.steps?.length || wf.execution_config?.ui_start_disconnected) return;
    finishScreenSchedule();
    if (wf.screenScheduleSlot) finishScreenScheduleRef.current = trackScreenSchedule(wf.screenScheduleSlot);
    cleanupTimers();
    if (stopSpeaking) stopSpeaking();
    if (stopListening) stopListening();

    setGuestRequest({});
    setSystemRequestState(null);
    setFeedbackState(null);
    savedFeedbackFromShowRef.current = null;
    feedbackSubmittingRef.current = false;
    feedbackEndingRunRef.current = null;
    feedbackSpokenRunRef.current = null;
    hadFeedbackRef.current = false;
    hadConversationRef.current = false;
    setActiveWorkflow(wf);
    setCurrentStepIndex(Number.isInteger(startIndex) && wf.steps[startIndex] ? startIndex : 0);
    setStepRun((n) => n + 1);
    setIsWorkflowRunning(true);
  };

  const stopWorkflow = (reason) => {
    finishScreenSchedule(reason);
    cleanupTimers();
    if (stopSpeaking) stopSpeaking();
    if (stopListening) stopListening();
    setIsWorkflowRunning(false);
    setActiveWorkflow(null);
    setCurrentStepIndex(0);
    setSilenceRemaining(30);
    setChoiceRemaining(null);
    setSystemRequestState(null);
    setFeedbackState(null);
    savedFeedbackFromShowRef.current = null;
    feedbackSubmittingRef.current = false;
    feedbackEndingRunRef.current = null;
    feedbackSpokenRunRef.current = null;
    hadFeedbackRef.current = false;
    hadConversationRef.current = false;
  };

  const finishStep = (outcome = { type: OUTCOME.DONE }) => {
    const { steps: list, index, stepRun: run, activeStep: step, isWorkflowRunning: running, workflowId } = flowRef.current;
    if (!running || feedbackEndingRunRef.current === run || !canAdvanceWorkflowStep(flowRef.current.waitingForGuest, outcome)) return;
    cleanupTimers();
    if (stopSpeaking) stopSpeaking();
    if (stopListening) stopListening();

    const nextIdx = resolveNextStepIndex(list, index, outcome);
    if (isGuestConversationStep(step) && !guestRequestPhase(workflowId, step)) hadConversationRef.current = true;
    if (isFeedbackWorkflowStep(step)) hadFeedbackRef.current = true;
    const feedbackJustThanked = isFeedbackWorkflowStep(step) && feedbackSpokenRunRef.current === run;
    const advance = () => {
      if (!flowRef.current.isWorkflowRunning || flowRef.current.stepRun !== run) return;
      if (nextIdx >= 0) {
        setCurrentStepIndex(nextIdx);
        setStepRun((n) => n + 1);
      } else {
        const hadFeedback = hadFeedbackRef.current;
        finishScreenSchedule('COMPLETED');
        onWorkflowEnd?.(workflowId, list, index, outcome, { hadFeedback });
        stopWorkflow();
      }
    };
    if (feedbackJustThanked) {
      advance();
      return;
    }
    if (
      nextIdx < 0 &&
      hadConversationRef.current &&
      flowRef.current.executionMode === 'ROBOT' &&
      flowRef.current.speak &&
      reachesWiredEnd(list, index, outcome)
    ) {
      feedbackEndingRunRef.current = run;
      if (isFeedbackWorkflowStep(step)) {
        setFeedbackState((state) => state?.stepRun === run ? { ...state, status: 'closing' } : state);
      }
      const language = workflowSpeechLanguage(null, flowRef.current.preferredLanguage);
      let finished = false;
      const complete = () => {
        if (finished || !flowRef.current.isWorkflowRunning || flowRef.current.stepRun !== run) return;
        finished = true;
        clearTimeout(timerRef.current);
        advance();
      };
      timerRef.current = setTimeout(complete, 26000);
      flowRef.current.speak(chargingFarewell(language), language, complete);
      return;
    }
    if (isFeedbackWorkflowStep(step)) {
      let finished = false;
      const safeAdvance = () => {
        if (finished || !flowRef.current.isWorkflowRunning || flowRef.current.stepRun !== run) return;
        finished = true;
        clearTimeout(timerRef.current);
        advance();
      };
      if (beforeFeedbackAdvance(step, list[nextIdx], safeAdvance, workflowId)) {
        feedbackEndingRunRef.current = run;
        setFeedbackState((state) => state?.stepRun === run ? { ...state, status: 'closing' } : state);
        timerRef.current = setTimeout(safeAdvance, 10000);
        return;
      }
    }
    advance();
  };

  const nextStep = (outcome) => finishStep(
    [OUTCOME.SKIP_FEEDBACK, OUTCOME.GUEST_DETECTED].includes(outcome?.type) ? outcome : { type: OUTCOME.DONE },
  );
  const skipFeedback = () => {
    if (isFeedbackWorkflowStep(flowRef.current.activeStep) && !feedbackSubmittingRef.current) nextStep();
  };
  const chooseOption = (optionId) => finishStep({ type: OUTCOME.CHOSEN, optionId });
  const cancelChoice = () => finishStep({ type: OUTCOME.CANCEL });

  const speakThenAdvance = (text, run, minimumMs = 1000) => {
    const flow = flowRef.current;
    if (!flow.isWorkflowRunning || flow.stepRun !== run) return;
    clearTimeout(timerRef.current);
    const finish = () => {
      if (flowRef.current.isWorkflowRunning && flowRef.current.stepRun === run) {
        finishStep({ type: OUTCOME.DONE });
      }
    };
    timerRef.current = setTimeout(finish, flow.speak ? 26000 : minimumMs);
    if (!flow.speak) return;
    flow.speak(text, workflowSpeechLanguage(flow.activeStep, flow.preferredLanguage), () => {
      if (!flowRef.current.isWorkflowRunning || flowRef.current.stepRun !== run) return;
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(finish, minimumMs);
    });
  };

  const narrateRecommendations = useCallback((items, run) => {
    const flow = flowRef.current;
    if (flow.activeStep?.type !== 'RECOMMEND' || flow.stepRun !== run || recommendationSpokenRunRef.current === run) return;
    recommendationSpokenRunRef.current = run;
    const text = recommendationSpeech(flow.activeStep, items, workflowSpeechLanguage(flow.activeStep, flow.preferredLanguage));
    speakThenAdvance(text, run, 1800);
  }, []);

  const submitWorkflowStepFeedback = useCallback(async ({ rating, comment = '' } = {}) => {
    const {
      isWorkflowRunning: running,
      activeStep: currentStep,
      stepRun: targetRun,
      sessionId: currentSessionId,
      roomNumber: currentRoomNumber,
    } = flowRef.current;

    if (!running || !currentStep || !isFeedbackWorkflowStep(currentStep)) return null;
    if (feedbackSubmittingRef.current || feedbackEndingRunRef.current === targetRun) return null;

    feedbackSubmittingRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    setFeedbackState({ stepRun: targetRun, status: 'submitting', rating, record: null, error: null });

    try {
      const record = await submitWorkflowFeedback({
        step: currentStep,
        rating,
        comment,
        sessionId: currentSessionId,
        roomNumber: currentRoomNumber,
      });

      if (currentStep.type === 'SHOW') {
        savedFeedbackFromShowRef.current = { rating, record };
      }

      if (flowRef.current.isWorkflowRunning && flowRef.current.stepRun === targetRun) {
        hadFeedbackRef.current = true;
        feedbackSpokenRunRef.current = targetRun;
        setFeedbackState({ stepRun: targetRun, status: 'saved', rating, record, error: null });
        const language = workflowSpeechLanguage(currentStep, flowRef.current.preferredLanguage);
        speakThenAdvance(feedbackSpeech(currentStep, language, true), targetRun, 1400);
      }
      return record;
    } catch (err) {
      if (flowRef.current.isWorkflowRunning && flowRef.current.stepRun === targetRun) {
        setFeedbackState({
          stepRun: targetRun,
          status: 'error',
          rating,
          record: null,
          error: err?.message || 'Không thể lưu đánh giá lên máy chủ',
        });
        timerRef.current = setTimeout(() => {
          if (flowRef.current.isWorkflowRunning && flowRef.current.stepRun === targetRun) {
            finishStep({ type: OUTCOME.DONE });
          }
        }, 12000);
      }
      return null;
    } finally {
      feedbackSubmittingRef.current = false;
    }
  }, []);

  // Tự động nhận diện khi người dùng nói xong trong bước LISTEN (kế thừa) hoặc phát hiện từ khóa tạm biệt trong COMMUNICATE
  useEffect(() => {
    if (!isWorkflowRunning || !activeStep || !transcript || !transcript.trim()) return;
    if (guestRequestPhase(activeWorkflow.id, activeStep)) return;
    if (isExternalTalkStep(activeWorkflow, activeStep)) return;

    // Trong bước COMMUNICATE: Khách nói -> Reset Silence Timer về 30s
    if (activeStep.type === 'COMMUNICATE') {
      const timeoutSec = activeStep.params?.silence_timeout_sec || activeStep.params?.timeout || 30;
      setSilenceRemaining(timeoutSec);

      // Dùng chung logic nhận diện kết thúc / yêu cầu đánh giá với luồng hội thoại AI
      const endIntent = guestTalkEndIntent(transcript);
      if (endIntent) {
        if (speechEndDebounceRef.current) clearTimeout(speechEndDebounceRef.current);
        speechEndDebounceRef.current = setTimeout(() => {
          nextStep();
        }, 1200);
      }
    } else if (activeStep.type === 'CHOICE') {
      // Khách nói tên lựa chọn -> rẽ nhánh; nói hủy -> nhánh hủy
      const optionId = matchChoiceFromSpeech(activeStep, transcript);
      const outcome = optionId
        ? { type: OUTCOME.CHOSEN, optionId }
        : isCancelSpeech(transcript)
        ? { type: OUTCOME.CANCEL }
        : null;
      if (outcome) {
        if (speechEndDebounceRef.current) clearTimeout(speechEndDebounceRef.current);
        speechEndDebounceRef.current = setTimeout(() => finishStep(outcome), 900);
      }
    } else if (activeStep.type === 'LISTEN') {
      // Trong bước LISTEN cũ: ngưng nói 2.2s -> chuyển bước
      if (speechEndDebounceRef.current) clearTimeout(speechEndDebounceRef.current);
      speechEndDebounceRef.current = setTimeout(() => {
        nextStep();
      }, 2200);
    }

    return () => {
      if (speechEndDebounceRef.current) clearTimeout(speechEndDebounceRef.current);
    };
  }, [transcript, isWorkflowRunning, activeStep?.type]);

  // Điều phối chu trình từng bước
  useEffect(() => {
    if (!isWorkflowRunning || !activeStep) return;

    let cancelled = false;
    cleanupTimers();
    setSystemRequestState(null);
    feedbackSubmittingRef.current = false;

    const isFeedbackStep = isFeedbackWorkflowStep(activeStep);
    if (isFeedbackStep && !canRunFeedback(activeStep, activeWorkflow)) {
      finishStep({ type: OUTCOME.DONE });
      return;
    }
    if (!isFeedbackStep) {
      savedFeedbackFromShowRef.current = null;
      setFeedbackState(null);
    }

    if (guestRequestPhase(activeWorkflow.id, activeStep)) return;
    if (isExternalTalkStep(activeWorkflow, activeStep)) return;
    if (waitingForGuest) {
      hadConversationRef.current = false;
      const text = activeStep.params?.speech_text || activeStep.params?.text;
      if (text?.trim() && speak) speak(text, workflowSpeechLanguage(activeStep, preferredLanguage));
      return;
    }

    let durationMs = 5000;
    const isCommunicate = activeStep.type === 'COMMUNICATE';
    const isChoice = activeStep.type === 'CHOICE';
    setChoiceRemaining(null);

    if (isCommunicate || isChoice) {
      const timeoutSec = isChoice
        ? getChoiceTimeoutSec(activeStep)
        : activeStep.params?.silence_timeout_sec || activeStep.params?.timeout || 30;
      if (isChoice) setChoiceRemaining(timeoutSec);
      else setSilenceRemaining(timeoutSec);

      // Kích hoạt Micro thu âm trực tiếp
      if (resetTranscript) resetTranscript();
      if (startListening) {
        startListening(activeStep.params?.language || 'vi-VN');
      }

      // Đếm ngược mỗi 1 giây; hết giờ -> COMMUNICATE sang bước kế, CHOICE theo nhánh hết giờ
      let remaining = timeoutSec;
      silenceIntervalRef.current = setInterval(() => {
        remaining -= 1;
        if (isChoice) setChoiceRemaining(Math.max(0, remaining));
        else setSilenceRemaining(Math.max(0, remaining));

        if (remaining <= 0) {
          clearInterval(silenceIntervalRef.current);
          finishStep({ type: isChoice ? OUTCOME.TIMEOUT : OUTCOME.DONE });
        }
      }, 1000);

      // Không dùng timer tĩnh durationMs vì các bước này được điều khiển bởi đếm ngược
      durationMs = null;
    } else if (activeStep.type === 'WAIT') {
      durationMs = Math.max(1, Number(activeStep.params?.duration_sec) || 5) * 1000;
    } else if (activeStep.type === 'MOVE') {
      const moveTimeout = activeStep.params?.timeout || activeStep.params?.timeout_sec || 6;
      durationMs = Math.max(4000, moveTimeout * 1000);
    } else if (isFeedbackStep) {
      const alreadySavedFromShow = activeStep.type === 'FEEDBACK' ? savedFeedbackFromShowRef.current : null;
      if (alreadySavedFromShow) {
        // SHOW UI_RATING immediately before FEEDBACK (e.g. wf-05-feedback): reuse saved rating instead of double-posting.
        savedFeedbackFromShowRef.current = null;
        setFeedbackState({
          stepRun,
          status: 'saved',
          rating: alreadySavedFromShow.rating,
          record: alreadySavedFromShow.record,
          error: null,
        });
        durationMs = 1200;
      } else {
        setFeedbackState({ stepRun, status: 'idle', rating: null, record: null, error: null });
        const feedbackTimeout = activeStep.params?.timeout || activeStep.params?.timeout_sec || (activeStep.type === 'FEEDBACK' ? 15 : 10);
        durationMs = Math.max(5000, Number(feedbackTimeout) * 1000);
      }
    } else if (activeStep.type === 'SHOW') {
      const showTimeout = activeStep.params?.timeout || activeStep.params?.slide_duration_sec || 10;
      durationMs = Math.max(3000, showTimeout * 1000);
    } else if (activeStep.type === 'LISTEN') {
      const listenTimeout = activeStep.params?.timeout || activeStep.params?.timeout_sec || 15;
      durationMs = Math.max(5000, listenTimeout * 1000);

      // Kích hoạt Micro máy tính
      if (stopSpeaking) stopSpeaking();
      if (resetTranscript) resetTranscript();
      if (startListening) {
        startListening(activeStep.params?.language || 'vi-VN');
      }
    } else if (activeStep.type === 'CREATE_REQUEST') {
      // System/automated CREATE_REQUEST (e.g. ROBOT_CHARGING) persists to the backend before advancing.
      durationMs = null;
      setSystemRequestState({ status: 'submitting', ticket: null, error: null });
      submitSystemWorkflowRequest(activeStep)
        .then((ticket) => {
          if (cancelled) return;
          setSystemRequestState({ status: 'sent', ticket, error: null });
          timerRef.current = setTimeout(() => {
            if (!cancelled) finishStep({ type: OUTCOME.DONE });
          }, 3500);
        })
        .catch((err) => {
          if (cancelled) return;
          setSystemRequestState({
            status: 'error',
            ticket: null,
            error: err?.message || 'Không gửi được yêu cầu lên máy chủ',
          });
          timerRef.current = setTimeout(() => {
            if (!cancelled) finishStep({ type: OUTCOME.DONE });
          }, 4500);
        });
    } else if (activeStep.type === 'RECOMMEND') {
      durationMs = 6000;
    }

    const language = workflowSpeechLanguage(activeStep, preferredLanguage);
    const voiceText = isFeedbackStep
      ? (durationMs !== 1200 && shouldAnnounceFeedbackPrompt(activeStep, activeWorkflow) ? feedbackSpeech(activeStep, language) : '')
      : activeStep.type === 'RECOMMEND' ? '' : workflowStepSpeech(activeStep, language);

    const voiceSpeed = workflowSpeechRate(activeStep.params);

    if (voiceText && voiceText.trim() && speak) {
      const advanceAfterSpeech = activeStep.type === 'SPEAK' && waitForSpeechEnd(activeWorkflow, activeStep);
      const keepScreenForSpeech = !isFeedbackStep && ['GREET', 'SPEAK', 'SHOW'].includes(activeStep.type);
      let onSpeechEnd = null;
      if (advanceAfterSpeech || keepScreenForSpeech) {
        const timeToKeepScreen = advanceAfterSpeech ? 0 : Number(durationMs) || 0;
        const startedAt = Date.now();
        const finish = () => {
          if (!cancelled && flowRef.current.stepRun === stepRun) finishStep({ type: OUTCOME.DONE });
        };
        durationMs = null;
        timerRef.current = setTimeout(finish, Math.max(timeToKeepScreen, 26000));
        onSpeechEnd = () => {
          if (cancelled || flowRef.current.stepRun !== stepRun) return;
          clearTimeout(timerRef.current);
          timerRef.current = setTimeout(finish, Math.max(0, timeToKeepScreen - (Date.now() - startedAt)));
        };
      }
      speak(voiceText, language, onSpeechEnd, null, null, voiceSpeed);
    }

    if (durationMs !== null) {
      timerRef.current = setTimeout(() => finishStep({ type: OUTCOME.DONE }), durationMs);
    }

    return () => {
      cancelled = true;
      cleanupTimers();
      if ((activeStep?.type === 'LISTEN' || activeStep?.type === 'COMMUNICATE' || activeStep?.type === 'CHOICE') && stopListening) {
        stopListening();
      }
    };
  }, [isWorkflowRunning, currentStepIndex, activeWorkflow?.id, stepRun, waitingForGuest]);

  return {
    stepRun, guestRequest, setGuestRequest, systemRequestState,
    feedbackState, submitWorkflowStepFeedback, skipFeedback, narrateRecommendations,
    activeWorkflow,
    isWorkflowRunning,
    currentStepIndex,
    activeStep,
    totalSteps: steps.length,
    silenceRemaining,
    choiceRemaining,
    startWorkflow,
    stopWorkflow,
    nextStep,
    chooseOption,
    cancelChoice,
  };
}
