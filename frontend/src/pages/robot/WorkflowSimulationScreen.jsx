import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { RobotFace } from '../../components/robot/RobotFace';
import { RobotAdPlayer } from '../../components/robot/RobotAdPlayer';
import { useLanguage } from '../../context/LanguageContext';
import { fetchActiveAdvertisements } from '../../services/advertisementApi';
import { useWorkflowPreviewRecommendations } from '../../hooks/useWorkflowPreviewRecommendations';
import { createSimulationSessionId, fetchSimulationScreen } from '../../services/workflowSimulationApi';
import { adPlaylist } from '../../utils/workflowParallelRun';
import { usesAdPlaylist } from '../../utils/workflowFlow';
import { recommendationSpeech, workflowFaceMode, workflowSpeechLanguage, workflowStepSpeech } from '../../utils/workflowSpeech';
import { KioskDisplayPreview } from '../admin/tabs/workflow/KioskDisplayPreview';

function RecommendationScreen({ step, english, items }) {
  const highlight = step.params?.highlight_item;

  const suggestions = items.length > 0 ? items : [highlight].filter(Boolean);
  return (
    <section className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-4 shadow-lg">
      <h1 className="text-lg font-bold">{english ? 'Suggested services' : 'Gợi ý dịch vụ'}</h1>
      <ul className="mt-3 space-y-2">
        {suggestions.map((item, index) => <li key={index} className="rounded-lg bg-stone-100 p-3">{item}</li>)}
        {!suggestions.length && <li>{english ? 'Explore hotel amenities at the front desk.' : 'Quý khách có thể hỏi lễ tân về các tiện ích khách sạn.'}</li>}
      </ul>
    </section>
  );
}

export default function WorkflowSimulationScreen() {
  const { sessionId } = useParams();
  const { language } = useLanguage();
  const [frame, setFrame] = useState(null);
  const [viewerId] = useState(createSimulationSessionId);
  const [unavailable, setUnavailable] = useState(false);
  const [ads, setAds] = useState([]);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundError, setSoundError] = useState(false);
  const spokenCue = useRef(null);
  const step = frame?.step;
  const usePlaylist = usesAdPlaylist(step);
  const english = language === 'EN';
  const voiceLanguage = workflowSpeechLanguage(step, language);
  const voiceCue = step ? `${sessionId}:${frame.cue}:${step.step_id}` : null;
  const suggestions = useWorkflowPreviewRecommendations(step, voiceCue, voiceLanguage);
  const voiceText = step?.type === 'RECOMMEND'
    ? (suggestions.ready ? recommendationSpeech(step, suggestions.items, voiceLanguage) : '')
    : workflowStepSpeech(step, voiceLanguage, { preview: true });

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    setFrame(null);
    setUnavailable(false);
    async function refresh() {
      try {
        const next = await fetchSimulationScreen(sessionId, viewerId, controller.signal);
        if (controller.signal.aborted) return;
        setFrame((current) => current && next && current.revision === next.revision ? current : next);
        setUnavailable(false);
      } catch {
        if (controller.signal.aborted) return;
        setFrame(null);
        setUnavailable(true);
      }
      timer = setTimeout(refresh, 800);
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionId, viewerId]);

  useEffect(() => {
    if (!usePlaylist) return undefined;
    let active = true;
    fetchActiveAdvertisements().then((items) => {
      if (active && Array.isArray(items)) setAds(items);
    }).catch(() => {});
    return () => { active = false; };
  }, [usePlaylist]);

  const speak = (text, lang) => {
    const synthesis = window.speechSynthesis;
    if (!synthesis || !window.SpeechSynthesisUtterance) {
      setSoundError(true);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    const voice = synthesis.getVoices().find((candidate) => candidate.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
    if (voice) utterance.voice = voice;
    utterance.onstart = () => setSoundError(false);
    utterance.onerror = (event) => {
      if (!['canceled', 'interrupted'].includes(event.error)) setSoundError(true);
    };
    synthesis.speak(utterance);
  };

  useEffect(() => {
    spokenCue.current = null;
    return () => window.speechSynthesis?.cancel();
  }, [voiceCue]);

  useEffect(() => {
    if (!soundEnabled) return;
    if (frame?.paused) window.speechSynthesis?.pause();
    else window.speechSynthesis?.resume();
  }, [frame?.paused, soundEnabled]);

  useEffect(() => {
    if (!soundEnabled || frame?.paused || !voiceCue || !voiceText || spokenCue.current === voiceCue) return;
    spokenCue.current = voiceCue;
    speak(voiceText, voiceLanguage);
  }, [soundEnabled, frame?.paused, voiceCue, voiceText, voiceLanguage]);

  const toggleSound = () => {
    if (soundEnabled && !soundError) {
      window.speechSynthesis?.cancel();
      spokenCue.current = null;
      setSoundEnabled(false);
      return;
    }
    setSoundError(false);
    setSoundEnabled(true);
    // Start an utterance inside the tap, before the next frame arrives.
    window.speechSynthesis?.resume();
    if (voiceText && voiceCue && !frame?.paused) {
      spokenCue.current = voiceCue;
      speak(voiceText, voiceLanguage);
    } else {
      speak(english ? 'Sound is on.' : 'Đã bật âm thanh.', english ? 'en-US' : 'vi-VN');
    }
  };

  const showingSpeech = step?.type === 'GREET' || step?.type === 'SPEAK';
  const customAd = usePlaylist && step?.params?.media_url ? adPlaylist(step, [])[0] : null;
  const waitingText = language === 'EN' ? 'Waiting for Simulator' : 'Đang chờ Simulator';
  const errorText = language === 'EN' ? 'Reconnecting to Simulator…' : 'Đang kết nối lại với Simulator…';

  return (
    <main className="grid h-[100dvh] place-items-center overflow-auto bg-[#F5F2EB] p-3 text-stone-950 sm:p-5">
      {soundError && <p role="status" className="fixed bottom-16 right-4 z-[60] max-w-60 rounded-xl bg-white px-3 py-2 text-sm shadow">
        {english ? 'This browser could not play the selected voice.' : 'Trình duyệt chưa phát được giọng nói cho ngôn ngữ này.'}
      </p>}
      <button type="button" className="fixed bottom-4 right-4 z-[60] rounded-full bg-stone-950/90 px-4 py-2 text-sm text-white"
        aria-pressed={soundEnabled && !soundError} onClick={toggleSound}>
        {soundError ? (english ? 'Retry sound' : 'Thử bật tiếng lại')
          : soundEnabled ? (english ? 'Mute voice' : 'Tắt giọng nói')
            : (english ? 'Enable voice' : 'Bật giọng nói')}
      </button>
      {usePlaylist ? (
        <RobotAdPlayer key={frame.cue} isOpen paused={frame.paused} ads={customAd ? [] : ads}
          pushedAd={customAd} language={english ? 'English' : 'Tiếng Việt'} />
      ) : step?.type === 'RECOMMEND' ? (
        <RecommendationScreen key={frame.cue} step={step} english={english} items={suggestions.items} />
      ) : !step || showingSpeech ? (
        <div className="grid max-w-xl justify-items-center gap-4 text-center">
          <RobotFace mode={workflowFaceMode(step) || (showingSpeech ? 'welcome' : 'sleeping')} size="mobile" />
          {showingSpeech && voiceText && <p className="text-lg font-semibold">{voiceText}</p>}
          {!step && <p role="status" className="text-sm text-stone-600">
            {unavailable ? errorText : frame
              ? (english ? 'Connected. Waiting for screen content.' : 'Đã kết nối. Đang chờ nội dung màn hình.')
              : waitingText}
          </p>}
        </div>
      ) : (
        <section inert="" className="w-full max-w-3xl">
          <KioskDisplayPreview key={frame.cue} activeStep={step} preview language={english ? 'English' : 'Tiếng Việt'} />
        </section>
      )}
    </main>
  );
}
