import React, { useState, useEffect } from 'react';
import { ChevronUp, ChevronDown, Trash2, Megaphone, Film, Image as ImageIcon, Navigation, Plus, CornerDownRight, Square, Volume2 } from 'lucide-react';
import { displayStepTitle, STEP_SCRATCH_THEMES } from './workflowConstants';
import { STANDARD_LOBBY_WAYPOINTS } from './workflowSimulatorUtils';
import { fetchActiveAdvertisements } from '../../../../services/advertisementApi';
import { FLOW_END, getChoiceOptions, isGuestAdMode, isGuestWaitingAd } from '../../../../utils/workflowFlow';
import { ESCORT_HANDLE, isOutputDisconnected } from '../../../../utils/workflowGraph';
import { LINK_UNWIRED } from '../../../../utils/workflowLinks';
import { useLanguage } from '../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../context/RobotControlLanguage';
import { workflowStepLabel } from '../../../../utils/workflowExecution';
import { routeBindingForMap } from '../../../../utils/physicalMapRoute';
import { ESCORT_SPEECH_DEFAULTS, WORKFLOW_FACE_EXPRESSIONS, escortSpeechDraft, workflowSpeechLanguage, workflowSpeechRate, workflowStepSpeech } from '../../../../utils/workflowSpeech';
import { useSpeechSynthesis } from '../../../../hooks/useSpeechSynthesis';

const FLOW_SELECT_CLASS =
  'bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs max-w-[260px]';
const FLOW_INPUT_CLASS =
  'bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs';
const LEGACY_WAYFINDING_SCREENS = new Set(['MAP_WAYFINDING', 'SHOW_QR_NAVIGATION', 'UI_QR_MAP', 'MAP']);

// Chon buoc dich cho lien ket re nhanh: '' = buoc ke tiep theo thu tu, FLOW_END = ket thuc phien
export const FlowTargetSelect = ({ value, onChange, targets, sequentialLabel = null, allowUnwired = true }) => {
  const rc = useRobotControlText();
  const isDangling = Boolean(value) && ![FLOW_END, LINK_UNWIRED].includes(value) && !targets.some((t) => t.value === value);
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} className={FLOW_SELECT_CLASS}>
      {sequentialLabel && <option value="">{sequentialLabel}</option>}
      {allowUnwired && <option value={LINK_UNWIRED}>{rc('Not connected')}</option>}
      {targets.map((t) => (
        <option key={t.value} value={t.value}>
          {t.label}
        </option>
      ))}
      <option value={FLOW_END}>{rc('End session')}</option>
      {isDangling && <option value={value}>{rc('The target step was deleted')}</option>}
    </select>
  );
};

function SavedRouteSettings({ step, routes, vi }) {
  const params = step.params || {};
  const maps = new Set(Object.keys(params.route_bindings || {}));
  if (params.route_id) {
    maps.add(params.map_id || routes.find((route) => route.id === params.route_id)?.execution_config?.route?.map_id);
  }
  const bindings = Array.from(maps, (mapId) => ({ ...routeBindingForMap(step, routes, mapId), mapId }))
    .filter((binding) => binding.route_id);
  if (!bindings.length) return <p>{vi ? 'Chưa gán tuyến.' : 'No route assigned.'}</p>;

  return <dl className="w-full space-y-2">
    {bindings.map(({ mapId, route_id, repeat_count, repeat_forever }) => (
      <div key={mapId ?? route_id} className="rounded-lg border border-[#E0D0B4] bg-stone-50 px-3 py-2 break-words">
        <dt className="font-bold text-stone-900">{routes.find((route) => route.id === route_id)?.name || route_id}</dt>
        <dd>{mapId || (vi ? 'Chưa xác định bản đồ' : 'Map unavailable')} · {repeat_forever === true
          ? (vi ? 'Lặp vô hạn' : 'Continuous laps')
          : (vi ? `${repeat_count ?? 1} vòng` : `${repeat_count ?? 1} lap(s)`)}</dd>
      </div>
    ))}
  </dl>;
}

function WorkflowVoicePreview({ step, vi }) {
  const { speak, cancel, prime, isSpeechActive, speechError, viVoice, enVoice } = useSpeechSynthesis({ syncVoiceSettings: true });
  const lang = workflowSpeechLanguage(step);
  const text = workflowStepSpeech(step, lang).trim();
  const speed = workflowSpeechRate(step.params);
  useEffect(() => cancel, [cancel, text, lang, speed]);
  if (!text) return null;
  const play = () => {
    if (isSpeechActive) return cancel();
    prime();
    void speak(text, { language: lang, rate: speed });
  };
  const Icon = isSpeechActive ? Square : Volume2;
  return <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#E0D0B4] pt-3 text-xs">
    <button type="button" onClick={play}
      className="inline-flex items-center gap-1.5 rounded-lg border border-[#D3BF9C] bg-white px-3 py-2 font-semibold text-stone-900 hover:bg-stone-50">
      <Icon className="h-4 w-4" aria-hidden="true" />
      {isSpeechActive ? (vi ? 'Dừng nghe' : 'Stop') : (vi ? 'Nghe thử' : 'Preview voice')}
    </button>
    <span className="text-stone-600">VieNeuTTS · {/^en/i.test(lang) ? enVoice : viVoice}</span>
    {speechError && <p role="alert" className="w-full text-rose-800">{speechError}</p>}
  </div>;
}

function StepTextInput({ readOnly, ...props }) {
  if (!readOnly) return <input type="text" {...props} />;
  return <span className="min-w-0 max-w-full select-text whitespace-pre-wrap break-words rounded-lg border border-[#D3BF9C] bg-stone-50 px-2.5 py-1 text-stone-900">
    {(props.value ?? props.defaultValue) || '—'}
  </span>;
}

export const WorkflowStepBlock = ({
  step,
  index,
  totalSteps,
  allSteps = [],
  waypoints = [],
  routes = [],
  readOnly = false,
  allowGuestWait = false,
  onParamChange,
  linkFields = [],
  onLinkChange = () => { },
  onMoveUp,
  onMoveDown,
  onRemove,
  guestContent,
}) => {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const isGuest = Boolean(guestContent);
  const theme = STEP_SCRATCH_THEMES[step.type] || STEP_SCRATCH_THEMES.MOVE;
  const Icon = theme.icon;
  const params = step.params || {};
  const waitsForGuest = allowGuestWait && isGuestWaitingAd(step, allSteps);
  const batteryScreen = (params.screen_mode || params.content_id || params.screen_type) === 'LOW_BATTERY';
  const legacyWayfinding = [params.screen_mode, params.content_id, params.screen_type]
    .some((mode) => LEGACY_WAYFINDING_SCREENS.has(mode));

  const [availableAds, setAvailableAds] = useState([]);

  useEffect(() => {
    if (isGuest || readOnly) return;
    let isMounted = true;
    fetchActiveAdvertisements()
      .then((data) => {
        if (isMounted && Array.isArray(data)) {
          setAvailableAds(data);
        }
      })
      .catch(() => { });
    return () => {
      isMounted = false;
    };
  }, [isGuest, readOnly]);

  const effectiveWaypoints =
    Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : STANDARD_LOBBY_WAYPOINTS;
  const fromWaypoint = params.from_waypoint || 'CURRENT';
  const targetWaypoint = params.target_value || params.target_waypoint_id || (readOnly ? '' : 'FRONT_DESK');
  const hasSavedCoordinates = params.target_x != null && params.target_y != null;

  const handleFieldChange = (key, value) => {
    onParamChange(index, key, value);
  };

  const flowTargets = allSteps
    .map((s, i) => ({ value: s.step_id, label: `${rc('Step')} ${i + 1} · ${(s.title || workflowStepLabel(s.type, language)).replace(/^\d+\.\s*/, '')}` }))
    .filter((t) => t.value && t.value !== step.step_id);

  const choiceOptions = step.type === 'CHOICE' ? getChoiceOptions(step) : [];
  const choiceLink = (handle, target) => target === FLOW_END && isOutputDisconnected(step, handle) ? LINK_UNWIRED : target;
  const setChoiceOptions = (next) => handleFieldChange('options', next);
  const updateChoiceOption = (i, patch) =>
    setChoiceOptions(choiceOptions.map((o, idx) => (idx === i ? { ...o, ...patch } : o)));

  const linkControls = linkFields.map((field) => (
    <label key={field.key} className={field.condition
      ? 'block space-y-1.5 border-t border-[#E0D0B4] pt-2.5'
      : 'flex flex-wrap items-center gap-2 mt-2.5 pt-2 border-t border-dashed border-[#E0D0B4] text-xs text-stone-600'}>
      <span className="flex items-center gap-2 font-semibold text-stone-700">
        <CornerDownRight className="w-3.5 h-3.5 shrink-0 text-stone-500" />
        {field.label === 'Sau bước này' ? rc('After this step') : field.label}
      </span>
      {field.condition && <span className="block leading-relaxed text-stone-600">{field.condition}</span>}
      {field.condition && <span className="block font-medium text-stone-700">{vi ? 'Bước đích' : 'Target step'}</span>}
      <select
        aria-label={field.condition ? `${vi ? 'Bước đích' : 'Target step'} · ${field.label}` : undefined}
        value={field.value}
        onChange={(e) => onLinkChange(field.key, e.target.value)}
        className={field.condition ? `${FLOW_SELECT_CLASS} w-full` : FLOW_SELECT_CLASS}
      >
        {field.options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
        ))}
      </select>
    </label>
  ));

  return (
    <div className="relative group select-none transition-all duration-200">
      {/* Main Block Container - Minimalist White Card with Subtle Left Accent */}
      <div
        className="rounded-xl p-3.5 bg-white text-stone-900 shadow-2xs border border-[#D3BF9C] hover:border-stone-400 transition-all border-l-4"
        style={{ borderLeftColor: theme.accent || '#334155' }}
      >
        {/* Block Header */}
        <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#E0D0B4]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-5 h-5 rounded-full bg-stone-800 text-white flex items-center justify-center text-[10px] font-mono font-bold shrink-0">
              {index + 1}
            </span>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-stone-100 text-stone-800 border border-[#D3BF9C] flex items-center gap-1 shrink-0">
              <Icon className="w-3 h-3 text-stone-700" />
              <span>{workflowStepLabel(step.type, language)}</span>
            </span>
            <span className="text-xs font-bold text-stone-800 truncate" title={displayStepTitle(step, language)}>
              {displayStepTitle(step, language)}
            </span>
          </div>

          {!readOnly && <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity shrink-0">
            <button
              type="button"
              onClick={() => onMoveUp(index)}
              disabled={index === 0}
              className="p-1 rounded-md text-stone-500 hover:text-stone-900 hover:bg-stone-100 disabled:opacity-20 cursor-pointer transition-colors"
              title={rc('Move earlier')}
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onMoveDown(index)}
              disabled={index === totalSteps - 1}
              className="p-1 rounded-md text-stone-500 hover:text-stone-900 hover:bg-stone-100 disabled:opacity-20 cursor-pointer transition-colors"
              title={rc('Move later')}
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onRemove(index)}
              className="p-1 rounded-md text-stone-500 hover:text-red-600 hover:bg-red-50 cursor-pointer transition-colors"
              title={rc('Delete step')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>}
        </div>

        {/* Inline Parameter Inputs */}
        {isGuest ? guestContent(flowTargets) : <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-stone-600 leading-relaxed">
          {step.type === 'WAIT' && <label className="space-y-1"><span className="block font-bold">{language === 'VI' ? 'Thời gian chờ (giây)' : 'Wait duration (seconds)'}</span><input aria-label={language === 'VI' ? 'Thời gian chờ' : 'Wait duration'} type="number" min="1" max="3600" value={params.duration_sec ?? 5} onChange={(e) => handleFieldChange('duration_sec', Number(e.target.value))} className={FLOW_INPUT_CLASS} /></label>}
          {step.type === 'FOLLOW_ROUTE' && (readOnly ? <SavedRouteSettings step={step} routes={routes} vi={vi} /> : <p className="text-stone-500">
            {language === 'VI'
              ? 'Lưu workflow rồi vào Khu vực của robot → Thư viện workflow để chọn tuyến và số vòng cho từng map.'
              : 'Save the workflow, then open Robot Area → Workflow Library to assign a route and lap count for each map.'}
          </p>)}
          {step.type === 'MOVE' && (
            <>
              <span className="font-semibold text-stone-700">{language === 'VI' ? 'Từ' : 'From'}</span>
              <select
                value={fromWaypoint}
                onChange={(e) => {
                  const id = e.target.value;
                  handleFieldChange('from_waypoint', id);
                  const wp = effectiveWaypoints.find((w) => w.id === id || w.key === id);
                  handleFieldChange(
                    'from_waypoint_name',
                    id === 'CURRENT' ? 'Vị trí hiện tại của Robot' : (wp?.name || id)
                  );
                }}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs min-w-[200px] max-w-[300px]"
              >
                <option value="CURRENT">{language === 'VI' ? 'Vị trí hiện tại của Robot' : 'Current robot position'}</option>
                {readOnly && fromWaypoint !== 'CURRENT' && !effectiveWaypoints.some((wp) => (wp.id || wp.key) === fromWaypoint)
                  && <option value={fromWaypoint}>{params.from_waypoint_name || fromWaypoint}</option>}
                {effectiveWaypoints.map((wp) => (
                  <option key={wp.id || wp.key} value={wp.id || wp.key}>
                    {wp.name}
                  </option>
                ))}
              </select>

              <span className="font-semibold text-stone-700">{vi ? 'Đến' : 'To'}</span>
              <select
                value={targetWaypoint}
                onChange={(e) => {
                  const id = e.target.value;
                  handleFieldChange('target_value', id);
                  handleFieldChange('target_waypoint_id', id);
                  const wp = effectiveWaypoints.find((w) => w.id === id || w.key === id);
                  if (wp) {
                    handleFieldChange('waypoint_name', wp.name);
                    if (wp.x !== undefined) handleFieldChange('target_x', wp.x);
                    if (wp.y !== undefined) handleFieldChange('target_y', wp.y);
                  }
                }}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs min-w-[260px] max-w-[380px]"
              >
                {readOnly && !effectiveWaypoints.some((wp) => (wp.id || wp.key) === targetWaypoint) && (
                  <option value={targetWaypoint}>{params.waypoint_name || targetWaypoint || (vi ? 'Chưa chọn điểm mốc' : 'No waypoint selected')}</option>
                )}
                {effectiveWaypoints.map((wp) => (
                  <option key={wp.id || wp.key} value={wp.id || wp.key}>
                    {wp.name}
                  </option>
                ))}
              </select>
              {readOnly && hasSavedCoordinates && <p className="w-full break-words">
                {params.map_id && <>{params.map_id} · </>}X {params.target_x} m · Y {params.target_y} m
              </p>}

              <div className="inline-flex items-center gap-1">
                <span>{vi ? 'vận tốc' : 'speed'}</span>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1.5"
                  value={params.speed ?? 0.35}
                  onChange={(e) => handleFieldChange('speed', parseFloat(e.target.value) || 0.35)}
                  className="w-16 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
                />
                <span>m/s</span>
                <span className="text-[10px] text-stone-500 font-mono">
                  (~{Math.min(100, Math.round(((params.speed ?? 0.35) / 0.005)))}%)
                </span>
              </div>

              <div className="inline-flex items-center gap-1">
                <span>timeout</span>
                <input
                  type="number"
                  min="5"
                  max="120"
                  value={params.timeout_sec ?? 30}
                  onChange={(e) => handleFieldChange('timeout_sec', parseInt(e.target.value) || 30)}
                  className="w-14 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
                />
                <span>{vi ? 'giây' : 'sec'}</span>
              </div>

              <div className="w-full flex items-center gap-2 pt-1.5 mt-1 border-t border-[#E0D0B4]">
                <span className="font-semibold text-indigo-700 text-xs shrink-0 flex items-center gap-1">
                  <Megaphone className="w-3.5 h-3.5" />
                  {vi ? 'Loa quảng cáo:' : 'Broadcast speech:'}
                </span>
                <StepTextInput
                  readOnly={readOnly}
                  placeholder={vi ? 'Nhập nội dung phát loa khi di chuyển (tùy chọn)...' : 'Optional voice announcement while moving...'}
                  value={params.broadcast_speech || ''}
                  onChange={(e) => handleFieldChange('broadcast_speech', e.target.value)}
                  className="flex-1 bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-medium border border-[#D3BF9C] focus:outline-none focus:border-indigo-600 focus:bg-white shadow-2xs"
                />
              </div>

              <div className="w-full flex flex-wrap items-center gap-2 pt-1.5 border-t border-[#E0D0B4]">
                <span className="font-semibold text-rose-700 text-xs shrink-0 flex items-center gap-1">
                  <Film className="w-3.5 h-3.5" />
                  {vi ? 'Chiếu màn hình khi đi:' : 'Screen while moving:'}
                </span>
                <select
                  value={params.screen_mode || (params.show_media_on_move ? 'PROMO_VIDEO' : 'OFF')}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'OFF') {
                      handleFieldChange('show_media_on_move', false);
                      handleFieldChange('screen_mode', '');
                      handleFieldChange('media_type', '');
                    } else {
                      handleFieldChange('show_media_on_move', true);
                      handleFieldChange('screen_mode', val);
                      handleFieldChange('media_type', val === 'PROMO_VIDEO' ? 'VIDEO' : 'IMAGE');
                    }
                  }}
                  className="bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-rose-600 focus:bg-white cursor-pointer shadow-2xs"
                >
                  <option value="OFF">{vi ? 'Tắt (Hiện bản đồ di chuyển)' : 'Off (Show navigation map)'}</option>
                  <option value="PROMO_VIDEO">{vi ? 'Chiếu Video quảng cáo' : 'Play promotional video'}</option>
                  <option value="PROMO_IMAGE">{vi ? 'Chiếu Hình ảnh Poster' : 'Show poster image'}</option>
                  <option value="PROMO_SLIDE">{vi ? 'Chiếu Slide Ưu Đãi Mùa Hè' : 'Show promo slide'}</option>
                  <option value="MAP_WAYFINDING">{vi ? 'Chiếu Chỉ đường & Mã QR di động' : 'Show wayfinding & QR code'}</option>
                  <option value="DINING_MENU">{vi ? 'Chiếu Menu ẩm thực nhà hàng' : 'Show dining menu'}</option>
                  <option value="SERVICES_GRID">{vi ? 'Chiếu Cơ sở vật chất & Dịch vụ' : 'Show facilities & services'}</option>
                </select>

                {(params.screen_mode === 'PROMO_VIDEO' || params.screen_mode === 'PROMO_IMAGE' || params.show_media_on_move) && (
                  <>
                    <StepTextInput
                      readOnly={readOnly}
                      list={`ad-media-list-${index}`}
                      placeholder={vi ? 'URL video clip mp4 hoặc ảnh poster (chọn từ danh sách)...' : 'MP4 video or poster image URL (select from list)...'}
                      value={params.media_url || ''}
                      onChange={(e) => handleFieldChange('media_url', e.target.value)}
                      className="flex-1 min-w-[200px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-medium border border-[#D3BF9C] focus:outline-none focus:border-rose-600 focus:bg-white shadow-2xs"
                    />
                    <datalist id={`ad-media-list-${index}`}>
                      {availableAds.map((ad) => (
                        <option key={ad.id} value={ad.media_url}>
                          [{ad.media_type}] {ad.title}
                        </option>
                      ))}
                    </datalist>
                  </>
                )}
              </div>
            </>
          )}

          {step.type === 'GREET' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Chào câu' : 'Greeting'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.greeting_text || (readOnly ? params.text : '') || ''}
                onChange={(e) => handleFieldChange('greeting_text', e.target.value)}
                placeholder={vi ? 'Câu chào đón...' : 'Greeting text...'}
                className="flex-1 min-w-[220px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span>{vi ? 'biểu cảm' : 'expression'}</span>
              <select
                value={params.face_expression || 'HAPPY_SMILE'}
                onChange={(e) => handleFieldChange('face_expression', e.target.value)}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                <option value="HAPPY_SMILE">{vi ? 'Mỉm cười (Happy)' : 'Happy Smile'}</option>
                <option value="LOOK_UP">{vi ? 'Đánh mắt lên (Look Up)' : 'Look Up'}</option>
                <option value="LOOK_LEFT">{vi ? 'Liếc sang trái (Look Left)' : 'Look Left'}</option>
                <option value="LOOK_RIGHT">{vi ? 'Liếc sang phải (Look Right)' : 'Look Right'}</option>
                <option value="LOOK_AROUND">{vi ? 'Đảo mắt sinh động (Look Around)' : 'Look Around'}</option>
                <option value="WELCOME">{vi ? 'Chào đón (Welcome)' : 'Welcome'}</option>
                <option value="LISTENING">{vi ? 'Lắng nghe (Listening)' : 'Listening'}</option>
              </select>
            </>
          )}

          {step.type === 'COMMUNICATE' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Câu mở đầu AI' : 'AI opening prompt'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.initial_prompt || params.speech_text || params.text || ''}
                onChange={(e) => {
                  handleFieldChange('initial_prompt', e.target.value);
                  handleFieldChange('speech_text', e.target.value);
                }}
                placeholder={vi ? 'Dạ em chào quý khách, em có thể hỗ trợ gì ạ?...' : 'Hello! How may I assist you today?...'}
                className="flex-1 min-w-[260px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span className="font-semibold text-stone-700">{vi ? 'Kênh nhận' : 'Input'}</span>
              <select
                value={params.input_source || 'BOTH'}
                onChange={(e) => handleFieldChange('input_source', e.target.value)}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 cursor-pointer shadow-2xs"
              >
                <option value="BOTH">{vi ? 'Mic & Cảm ứng' : 'Voice & Touch'}</option>
                <option value="VOICE">{vi ? 'Chỉ Mic giọng nói' : 'Voice only'}</option>
                <option value="TOUCH">{vi ? 'Chỉ Cảm ứng' : 'Touch only'}</option>
              </select>
              <span>{vi ? 'ngắt sau' : 'end after'}</span>
              <input
                type="number"
                min="5"
                max="120"
                value={params.silence_timeout_sec || params.timeout || 30}
                onChange={(e) => {
                  const num = parseInt(e.target.value) || 30;
                  handleFieldChange('silence_timeout_sec', num);
                  handleFieldChange('timeout', num);
                }}
                className="w-14 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span>{vi ? 'giây im lặng' : 'sec of silence'}</span>
              {linkFields.length > 0 && (
                <section className="w-full space-y-2.5 rounded-lg border border-[#E0D0B4] bg-stone-50 p-3 text-xs">
                  <h5 className="font-bold text-stone-900">{vi ? 'Đầu ra' : 'Outputs'}</h5>
                  <p className="leading-relaxed text-stone-600">
                    {vi ? 'Hệ thống định sẵn điều kiện kích hoạt.' : 'The system defines when each output triggers.'}
                    {!readOnly && (vi
                      ? ' Chọn bước đích bên dưới hoặc nối dây trên sơ đồ.'
                      : ' Choose a target below or connect it on the diagram.')}
                  </p>
                  {linkControls}
                </section>
              )}
              {linkFields.some(({ key }) => key === ESCORT_HANDLE) && (
                <fieldset className="grid w-full gap-2 rounded-lg border border-[#D3BF9C] p-2">
                  <legend className="px-1 font-bold text-stone-800">{vi ? 'Dẫn đường' : 'Escort guest'}</legend>
                  <p>{vi ? 'Nhập lời thoại tiếng Việt. Robot tự dịch và dùng giọng Anh khi dẫn khách bằng tiếng Anh.'
                    : 'Enter the lines in Vietnamese. The robot translates them and uses an English voice for English escorts.'}</p>
                  {[
                    ['escort_departure_text', vi ? 'Lời mời trước khi đi' : 'Invitation before moving'],
                    ['escort_arrival_text', vi ? 'Lời báo đến nơi' : 'Arrival message'],
                    ['escort_goodbye_text', vi ? 'Lời tạm biệt' : 'Farewell'],
                  ].map(([key, label]) => (
                    <label key={key} className="grid gap-1">{label}
                      <input className={`${FLOW_INPUT_CLASS} w-full`} maxLength={160}
                        lang="vi" value={escortSpeechDraft(params, key, 'vi')}
                        placeholder={ESCORT_SPEECH_DEFAULTS[key].vi}
                        onChange={(e) => handleFieldChange(`${key}_vi`, e.target.value)} />
                    </label>
                  ))}
                  <p>{vi ? 'Dùng {destination} để chèn tên nơi đến.' : 'Use {destination} to insert the destination name.'}</p>
                  <label className="flex flex-wrap items-center gap-2">
                    {vi ? 'Chờ khách phản hồi sau khi đến nơi (giây)' : 'Wait for guest response after arrival (seconds)'}
                    <input type="number" min="0" max="60" step="1" className={`${FLOW_INPUT_CLASS} w-16`}
                      value={params.escort_arrival_wait_sec ?? 10}
                      onChange={(e) => {
                        const seconds = e.target.valueAsNumber;
                        handleFieldChange('escort_arrival_wait_sec', Number.isFinite(seconds)
                          ? Math.max(0, Math.min(60, Math.trunc(seconds))) : null);
                      }} />
                  </label>
                  <p>{vi ? 'Tính từ lúc robot hỏi xong. Đặt 0 để chào khách và quay lại tuyến ngay.'
                    : 'Starts after the arrival question. Set to 0 to say goodbye and return directly.'}</p>
                </fieldset>
              )}
            </>
          )}

          {step.type === 'SPEAK' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Phát loa đọc' : 'Speak text'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.speech_text || params.text || ''}
                onChange={(e) => {
                  handleFieldChange('speech_text', e.target.value);
                  handleFieldChange('text', e.target.value);
                }}
                placeholder={vi ? 'Nội dung robot sẽ phát âm thanh...' : 'Text for the robot to speak...'}
                className="flex-1 min-w-[260px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span>{vi ? 'tốc độ' : 'speed'}</span>
              <select
                value={params.voice_speed ?? 1.0}
                onChange={(e) => handleFieldChange('voice_speed', parseFloat(e.target.value))}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                <option value="0.85">0.85x</option>
                <option value="1.0">1.0x</option>
                <option value="1.15">1.15x</option>
              </select>
              <label className="flex items-center gap-2">
                {vi ? 'Biểu cảm' : 'Expression'}
                <select className={FLOW_SELECT_CLASS} value={params.face_expression || ''}
                  onChange={(e) => handleFieldChange('face_expression', e.target.value)}>
                  <option value="">{vi ? 'Tự động' : 'Automatic'}</option>
                  {Object.entries(WORKFLOW_FACE_EXPRESSIONS).map(([id, { label }]) =>
                    <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            </>
          )}

          {step.type === 'SHOW' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Màn hình' : 'Screen'}</span>
              <select
                value={legacyWayfinding ? '' : params.screen_mode || params.content_id || params.screen_type || 'SERVICES_GRID'}
                onChange={(e) => {
                  const val = e.target.value;
                  handleFieldChange('screen_mode', val);
                  handleFieldChange('content_id', val);
                  if (LEGACY_WAYFINDING_SCREENS.has(params.screen_type)) handleFieldChange('screen_type', '');
                  if (val === 'PROMO_VIDEO') handleFieldChange('media_type', 'VIDEO');
                  else if (val === 'PROMO_IMAGE') handleFieldChange('media_type', 'IMAGE');
                }}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                {legacyWayfinding && <option value="" disabled>{vi ? 'Chọn một màn hình khác' : 'Select another screen'}</option>}
                <option value="DINING_MENU">{vi ? 'Menu nhà hàng ẩm thực' : 'Restaurant Dining Menu'}</option>
                <option value="SERVICES_GRID">{vi ? 'Cơ sở vật chất & Tiện ích khách sạn' : 'Hotel Facilities & Services'}</option>
                <option value="ACTIVE_ADS">{vi ? 'Danh sách quảng cáo đang bật' : 'Active Ads Playlist'}</option>
                <option value="PROMO_VIDEO">{vi ? 'Video quảng cáo' : 'Promotional Video'}</option>
                <option value="PROMO_IMAGE">{vi ? 'Hình ảnh / Poster quảng cáo' : 'Promotional Poster Image'}</option>
                <option value="PROMO_SUMMER">{vi ? 'Chiếu Slide Ưu Đãi Mùa Hè' : 'Summer Promo Slides'}</option>
                <option value="LANGUAGE_SELECTOR">{vi ? 'Chọn ngôn ngữ' : 'Language Selector'}</option>
                <option value="UI_SERVICE_FORM">{vi ? 'Biểu mẫu Phục vụ phòng (Room Service)' : 'Room Service Form'}</option>
                <option value="UI_CONFIRMATION">{vi ? 'Xác nhận dịch vụ' : 'Service Confirmation'}</option>
                <option value="UI_WAITING_STAFF">{vi ? 'Kết nối Lễ tân khẩn cấp' : 'Emergency Reception Call'}</option>
                <option value="FEEDBACK">{vi ? 'Đánh giá mức độ hài lòng' : 'Satisfaction Feedback'}</option>
                <option value="LOW_BATTERY">{vi ? 'Pin yếu / hết pin' : 'Low / Critical Battery'}</option>
              </select>


              {!legacyWayfinding && allowGuestWait && isGuestAdMode(params.screen_mode || params.content_id) && (
                <label className="basis-full flex items-center gap-2 text-xs font-semibold text-stone-700">
                  <input type="checkbox" checked={waitsForGuest}
                    onChange={(e) => handleFieldChange('wait_for_guest', e.target.checked)} />
                  {vi ? 'Phát hoài đến khi camera Pi phát hiện khách' : 'Loop until the Pi camera detects a guest'}
                </label>
              )}

              {!legacyWayfinding && !batteryScreen && <><span>banner</span>
                <StepTextInput
                  readOnly={readOnly}
                  value={params.display_banner || ''}
                  onChange={(e) => handleFieldChange('display_banner', e.target.value)}
                  placeholder={vi ? 'Tiêu đề banner...' : 'Banner title...'}
                  className="flex-1 min-w-[180px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
                /></>}
              {!legacyWayfinding && !waitsForGuest && <>
                <span>{vi ? 'thời lượng' : 'duration'}</span>
                <input
                  type="number"
                  min="3"
                  max="60"
                  value={params.timeout || params.slide_duration_sec || 10}
                  onChange={(e) => {
                    const num = parseInt(e.target.value) || 10;
                    handleFieldChange('slide_duration_sec', num);
                    handleFieldChange('timeout', num);
                  }}
                  className="w-14 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
                />
                <span>{vi ? 'giây' : 'sec'}</span>
              </>}

              {params.screen_mode === 'ACTIVE_ADS' && !params.media_url && !['IMAGE', 'VIDEO'].includes(params.media_type) &&
                <label className="w-full space-y-1.5">
                  <span className="font-semibold text-stone-700">{vi ? 'Lời thuyết minh' : 'Voice-over'}</span>
                  <StepTextInput readOnly={readOnly} value={params.speech_text || ''}
                    onChange={(e) => handleFieldChange('speech_text', e.target.value)}
                    placeholder={vi ? 'Để trống để đọc banner' : 'Leave blank to read the banner'}
                    className={`w-full ${FLOW_INPUT_CLASS}`} />
                </label>}
              {!legacyWayfinding && (batteryScreen || params.screen_mode === 'PROMO_VIDEO' ||
                params.screen_mode === 'PROMO_IMAGE' ||
                params.media_type === 'VIDEO' ||
                params.media_type === 'IMAGE' ||
                Boolean(params.media_url)) && (
                  <div className="w-full flex flex-wrap items-center gap-2 pt-1.5 mt-1 border-t border-[#E0D0B4]">
                    <span className="font-semibold text-rose-700 text-xs shrink-0 flex items-center gap-1">
                      <Film className="w-3.5 h-3.5" />
                      {vi ? 'URL Media:' : 'Media URL:'}
                    </span>
                    {batteryScreen && <label className="flex items-center gap-1">
                      {vi ? 'Loại media' : 'Media type'}
                      <select className={FLOW_SELECT_CLASS} value={params.media_type === 'VIDEO' ? 'VIDEO' : 'IMAGE'}
                        onChange={(e) => handleFieldChange('media_type', e.target.value)}>
                        <option value="IMAGE">{vi ? 'Ảnh' : 'Image'}</option>
                        <option value="VIDEO">Video</option>
                      </select>
                    </label>}
                    <StepTextInput
                      readOnly={readOnly}
                      list={`ad-media-list-show-${index}`}
                      placeholder={vi ? 'URL file video .mp4 hoặc ảnh poster (chọn từ danh sách)...' : 'MP4 video or poster image URL (select from list)...'}
                      value={params.media_url || ''}
                      onChange={(e) => handleFieldChange('media_url', e.target.value)}
                      className="flex-1 min-w-[240px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-medium border border-[#D3BF9C] focus:outline-none focus:border-rose-600 focus:bg-white shadow-2xs"
                    />
                    <datalist id={`ad-media-list-show-${index}`}>
                      {availableAds.map((ad) => (
                        <option key={ad.id} value={ad.media_url}>
                          [{ad.media_type}] {ad.title}
                        </option>
                      ))}
                    </datalist>
                    <span className="font-semibold text-stone-700 text-xs shrink-0">
                      {vi ? 'Thuyết minh:' : 'Voice-over:'}
                    </span>
                    <StepTextInput
                      readOnly={readOnly}
                      placeholder={vi ? 'Phát giọng nói kèm theo khi chiếu (tùy chọn)...' : 'Optional voice-over while displaying...'}
                      value={params.speech_text || ''}
                      onChange={(e) => handleFieldChange('speech_text', e.target.value)}
                      className="flex-1 min-w-[180px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-medium border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
                    />
                  </div>
                )}
            </>
          )}

          {step.type === 'LISTEN' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Lắng nghe qua' : 'Listen via'}</span>
              <select
                value={params.input_mode || params.input_source || 'VOICE_AND_TOUCH'}
                onChange={(e) => {
                  handleFieldChange('input_mode', e.target.value);
                  handleFieldChange('input_source', e.target.value);
                }}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                <option value="VOICE_AND_TOUCH">{vi ? 'Mic & Cảm ứng' : 'Voice & Touch'}</option>
                <option value="TOUCH_ONLY">{vi ? 'Chỉ cảm ứng' : 'Touch only'}</option>
                <option value="BOTH">{vi ? 'Cả hai (Both)' : 'Both'}</option>
              </select>
              <span>{vi ? 'chờ' : 'wait'}</span>
              <input
                type="number"
                min="5"
                max="60"
                value={params.timeout || params.timeout_sec || 15}
                onChange={(e) => {
                  const num = parseInt(e.target.value) || 15;
                  handleFieldChange('timeout_sec', num);
                  handleFieldChange('timeout', num);
                }}
                className="w-14 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span>{vi ? 'giây' : 'sec'}</span>
              <span>{vi ? 'gợi ý' : 'hint'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.prompt_hint || ''}
                onChange={(e) => handleFieldChange('prompt_hint', e.target.value)}
                placeholder={vi ? 'Câu nhắc khách hàng...' : 'Prompt hint for guest...'}
                className="flex-1 min-w-[200px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
            </>
          )}

          {step.type === 'RECOMMEND' && (
            <>
              <label className="basis-full flex items-center gap-2 text-xs font-semibold text-stone-700">
                <input type="checkbox" checked={params.ai_suggestion !== false}
                  onChange={(e) => handleFieldChange('ai_suggestion', e.target.checked)} />
                {vi ? 'Tự gợi ý theo nhóm tuổi và giới tính' : 'Auto-suggest by age group and gender'}
              </label>
              {params.ai_suggestion === false && <>
                <span className="font-semibold text-stone-700">{vi ? 'Gợi ý mục' : 'Category'}</span>
                <select
                  value={params.recommend_category || params.category || 'DINING_AND_SPA'}
                  onChange={(e) => {
                    handleFieldChange('recommend_category', e.target.value);
                    handleFieldChange('category', e.target.value);
                  }}
                  className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
                >
                  <option value="DINING_AND_SPA">{vi ? 'Ẩm thực & Spa' : 'Dining & Spa'}</option>
                  <option value="DINING">{vi ? 'Ẩm thực (Dining)' : 'Dining'}</option>
                  <option value="CITY_TOUR">{vi ? 'Điểm tham quan' : 'Attractions'}</option>
                </select>
              </>}
              <span>{params.ai_suggestion === false ? (vi ? 'Món/dịch vụ' : 'Item / service') : (vi ? 'Gợi ý dự phòng' : 'Fallback suggestion')}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.highlight_item || ''}
                onChange={(e) => handleFieldChange('highlight_item', e.target.value)}
                placeholder={vi ? 'Tên món hoặc tiện ích...' : 'Item or amenity name...'}
                className="flex-1 min-w-[200px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
            </>
          )}

          {step.type === 'CREATE_REQUEST' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Bộ phận' : 'Department'}</span>
              <select
                value={
                  params.target_department === 'Housekeeping'
                    ? 'Room_Service'
                    : params.target_department || (params.service_type === 'CALL_STAFF' ? 'Front_Desk' : 'Room_Service')
                }
                onChange={(e) => handleFieldChange('target_department', e.target.value)}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                <option value="Room_Service">{vi ? 'Phục Vụ Phòng (Room Service)' : 'Room Service'}</option>
                <option value="Food_and_Beverage">{vi ? 'Nhà Hàng & Bếp (Kitchen)' : 'Restaurant & Kitchen'}</option>
                <option value="Front_Desk">{vi ? 'Lễ Tân (Front Desk)' : 'Front Desk'}</option>
                <option value="Reception">{vi ? 'Tiếp Tân Sảnh (Reception)' : 'Reception'}</option>
                <option value="Bell_Services">{vi ? 'Hành Lý & Đồ Thất Lạc (Bellman)' : 'Bell Services'}</option>
                <option value="Maintenance">{vi ? 'Kỹ Thuật & Bảo Trì (Maintenance)' : 'Maintenance'}</option>
                <option value="Taxi">{vi ? 'Đặt Xe Taxi (Concierge)' : 'Taxi Booking'}</option>
                <option value="Concierge">{vi ? 'Trợ Lý Concierge' : 'Concierge'}</option>
              </select>
              <span>{vi ? 'phòng / vị trí' : 'room / location'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.room_number || ''}
                onChange={(e) => handleFieldChange('room_number', e.target.value)}
                placeholder={vi ? 'Hỏi khách / PIN' : 'Ask guest / PIN'}
                className="w-28 bg-stone-50 hover:bg-white text-stone-900 px-2 py-1 rounded-lg text-xs font-bold text-center border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
              <span>{vi ? 'ghi chú' : 'note'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.note || ''}
                onChange={(e) => handleFieldChange('note', e.target.value)}
                placeholder={vi ? 'Khăn tắm, nước suối, taxi...' : 'Towels, water, taxi...'}
                className="flex-1 min-w-[160px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
            </>
          )}

          {step.type === 'FEEDBACK' && (
            <>
              <span className="font-semibold text-stone-700">{vi ? 'Khảo sát' : 'Survey'}</span>
              <select
                value={params.survey_type || '5_STAR_RATING'}
                onChange={(e) => handleFieldChange('survey_type', e.target.value)}
                className="bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-bold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white cursor-pointer shadow-2xs"
              >
                <option value="5_STAR_RATING">{vi ? '5 Ngôi Sao (Rating)' : '5-Star Rating'}</option>
                <option value="YES_NO">{vi ? 'Hài lòng / Không' : 'Satisfied / Not satisfied'}</option>
              </select>
              <span>{vi ? 'câu hỏi' : 'question'}</span>
              <StepTextInput
                readOnly={readOnly}
                value={params.question_text || ''}
                onChange={(e) => handleFieldChange('question_text', e.target.value)}
                placeholder={vi ? 'Câu hỏi đánh giá...' : 'Feedback question...'}
                className="flex-1 min-w-[220px] bg-stone-50 hover:bg-white text-stone-900 px-2.5 py-1 rounded-lg text-xs font-semibold border border-[#D3BF9C] focus:outline-none focus:border-stone-700 focus:bg-white shadow-2xs"
              />
            </>
          )}

          {step.type === 'CHOICE' && (
            <div className="w-full space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-stone-700">{vi ? 'Câu hỏi' : 'Question'}</span>
                <StepTextInput
                  readOnly={readOnly}
                  value={params.prompt || ''}
                  onChange={(e) => handleFieldChange('prompt', e.target.value)}
                  placeholder={vi ? 'Quý khách muốn xem bản đồ hay để em dẫn đường ạ?' : 'Would you like to view the map or be escorted?'}
                  className={`flex-1 min-w-[260px] ${FLOW_INPUT_CLASS}`}
                />
              </div>

              {choiceOptions.map((option, i) => (
                <div key={option.id} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-stone-50 border border-[#E0D0B4]">
                  <span className="font-mono font-bold text-[10px] text-stone-500">#{i + 1}</span>
                  <StepTextInput
                    readOnly={readOnly}
                    value={option.label || ''}
                    onChange={(e) => updateChoiceOption(i, { label: e.target.value })}
                    placeholder={vi ? 'Nhãn nút' : 'Button label'}
                    className={`w-[150px] ${FLOW_INPUT_CLASS}`}
                  />
                  <StepTextInput
                    readOnly={readOnly}
                    defaultValue={(option.keywords || []).join(', ')}
                    onBlur={(e) =>
                      updateChoiceOption(i, {
                        keywords: e.target.value.split(',').map((k) => k.trim()).filter(Boolean),
                      })
                    }
                    placeholder={vi ? 'Từ khóa giọng nói, cách nhau bởi dấu phẩy' : 'Voice keywords, comma separated'}
                    title={vi ? 'Khách nói một trong các từ này thì robot chọn nút tương ứng' : 'Robot picks this option when guest says any of these words'}
                    className={`flex-1 min-w-[180px] ${FLOW_INPUT_CLASS}`}
                  />
                  <span>{vi ? 'chuyển tới' : 'go to'}</span>
                  <FlowTargetSelect
                    value={choiceLink(`opt:${option.id}`, option.next_step_id)}
                    onChange={(v) => onLinkChange(`opt:${option.id}`, v)}
                    targets={flowTargets}
                    sequentialLabel={vi ? 'Bước kế tiếp theo thứ tự' : 'Next step in order'}
                  />
                  {!readOnly && <button
                    type="button"
                    onClick={() => setChoiceOptions(choiceOptions.filter((_, idx) => idx !== i))}
                    disabled={choiceOptions.length <= 1}
                    className="p-1 rounded-md text-stone-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-20 cursor-pointer"
                    title={vi ? 'Xóa lựa chọn' : 'Delete option'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>}
                </div>
              ))}

              {!readOnly && <button
                type="button"
                onClick={() =>
                  setChoiceOptions([
                    ...choiceOptions,
                    { id: `option-${Date.now().toString(36)}`, label: `${vi ? 'Lựa chọn' : 'Option'} ${choiceOptions.length + 1}`, keywords: [], next_step_id: '' },
                  ])
                }
                className="px-2.5 py-1 rounded-lg border border-[#D3BF9C] bg-white hover:bg-stone-100 text-stone-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {vi ? 'Thêm lựa chọn' : 'Add option'}
              </button>}

              <div className="flex flex-wrap items-center gap-2">
                <span>{vi ? 'Chờ' : 'Wait'}</span>
                <input
                  type="number"
                  min="5"
                  max="300"
                  value={params.timeout_sec ?? 30}
                  onChange={(e) => handleFieldChange('timeout_sec', Number(e.target.value) || 30)}
                  className={`w-16 ${FLOW_INPUT_CLASS}`}
                />
                <span>{vi ? 'giây, hết giờ chuyển tới' : 'sec, on timeout go to'}</span>
                <FlowTargetSelect
                  value={choiceLink('timeout', params.timeout_next_step_id ?? FLOW_END)}
                  onChange={(v) => onLinkChange('timeout', v)}
                  targets={flowTargets}
                  sequentialLabel={vi ? 'Bước kế tiếp theo thứ tự' : 'Next step in order'}
                />
                <span>{vi ? 'khách hủy chuyển tới' : 'on cancel go to'}</span>
                <FlowTargetSelect
                  value={choiceLink('cancel', params.cancel_next_step_id ?? FLOW_END)}
                  onChange={(v) => onLinkChange('cancel', v)}
                  targets={flowTargets}
                  sequentialLabel={vi ? 'Bước kế tiếp theo thứ tự' : 'Next step in order'}
                />
              </div>
            </div>
          )}
        </div>}

        {!isGuest && !readOnly && ['GREET', 'COMMUNICATE', 'SPEAK', 'SHOW', 'FEEDBACK'].includes(step.type) &&
          <WorkflowVoicePreview step={step} vi={vi} />}
        {isGuest && step.type !== 'CHOICE' && (
          <div className="flex flex-wrap items-center gap-2 mt-2.5 pt-2 border-t border-dashed border-[#E0D0B4] text-xs text-stone-600">
            <CornerDownRight className="w-3.5 h-3.5 text-stone-500" />
            <span className="font-semibold text-stone-700">{rc('After this step')}</span>
            <FlowTargetSelect
              value={params.next_step_id}
              onChange={(v) => handleFieldChange('next_step_id', v)}
              targets={flowTargets}
              allowUnwired={false}
              sequentialLabel={rc('Next step in order')}
            />
          </div>
        )}
        {!isGuest && step.type !== 'COMMUNICATE' && linkControls}
      </div>
    </div>
  );
};
