import { useEffect, useRef, useState } from 'react';
import { quickTranslateText } from '../services/aiApi';
import { getStoredToken } from '../services/authApi';
import { isNoFurtherHelpOrThankYou } from '../utils/robotFeedbackFlow';
import { foldText } from '../utils/workflowFlow';
import { ESCORT_SPEECH_DEFAULTS, escortSpeech, escortSpeechDraft } from '../utils/workflowSpeech';
import { clearCompletedEscort, escortRequestWithDeadline, escortRetryDelay, readEscort, saveEscort, statusDecision } from './escortRecovery';

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED']);
const AT_DESTINATION = new Set(['ARRIVED', 'WAITING_RETURN']);
// The server checks confirm_until again before starting a trip.
const CONFIRMATION_WINDOW_MS = 45_000;
// Offline/low latency replies. Open-ended speech goes through the contextual interpreter below.
const CONFIRM = /^(?:(?:da|vang|u|uh|ok|okay) )?(?:co|vang|da|uh?|ok(?:ay)?|duoc|dong y|xac nhan|bat dau(?: dan duong)?|dan toi di|dan di|di (?:luon|thoi|di)|minh di thoi|yes|confirm|please do|let s go|go ahead|sounds good)$/;
const STOP = /^(?:da )?(?:khong(?: can| can nua| di nua)?|thoi|huy|huy dan duong|dung|dung lai|dung dan duong|no(?: thanks)?|cancel|stop|stop guiding)$/;
const GROUND_SUFFIX = /(?:^| )(?:(?:o |tai |in (?:the )?|on (?:the )?)?(?:tang tret|tret|ground floor|ground level))$/;
const FLOOR_SUFFIX = /(?:^| )(?:(?:o |tai |in |on )?(?:tang|lau|floor) (\d{1,2}))$/;
const NON_ESCORT_PREFIX = /\b(?:khong|dung|chua|vua|da|moi|dang|se|tu|khi|neu|sau|truoc|len|xuong)\b/;
const RESTROOM_NAME = /^(?:nha ve sinh|phong ve sinh|ve sinh|wc|toilet|to let|toa let|restroom|rest room|washroom|lobby restroom)\b/;
const RESTROOM_FLOOR = / (?:o |tai |tren |duoi |(?:on|in|at) (?:the )?)?(?:(?:tang|lau|floor|level)(?: .*)?|(?:ground|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|upper|lower|\d+(?:st|nd|rd|th)?) (?:floor|level))$/;

export function restroomEscortLookup(lookup, destinationKey) {
  if (RESTROOM_NAME.test(lookup?.destination || '')) {
    return { destination: lookup.destination.replace(RESTROOM_FLOOR, '') };
  }
  if (/^restroom(?:_|$)/.test(destinationKey || '')) return { destination: 'nha ve sinh' };
  return null;
}

export function spokenEscortDestination(name, english) {
  if (!english) return name;
  const words = foldText(name).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!RESTROOM_NAME.test(words)) return name;
  if (/\b(?:nu|women s|ladies)\b/.test(words)) return "the women's restroom";
  if (/\b(?:nam|men s|gents)\b/.test(words)) return "the men's restroom";
  if (/\b(?:sanh chinh|main lobby)\b/.test(words)) return 'the main lobby restroom';
  if (/\b(?:sanh|lobby)\b/.test(words)) return 'the lobby restroom';
  return 'the restroom';
}

function waypointLookup(text) {
  let destination = text.replace(/^(?:the |a )/, '');
  const ground = destination.match(GROUND_SUFFIX);
  const floor = ground || destination.match(FLOOR_SUFFIX);
  if (floor) destination = destination.slice(0, floor.index).trim();
  if (!destination || /^(?:di|di dau|there|me)$/.test(destination)) return undefined;
  return { destination, ...(floor ? { floor: ground ? 0 : Number(floor[1]) } : {}) };
}

export function escortIntent(text) {
  const utterance = String(text ?? '').normalize('NFC');
  const originalWords = utterance.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = foldText(originalWords);
  if (/^(?:tang nay|map nay|ban do nay|o day|on this floor|this floor) (?:co .*|what .*)$|^(?:what places are on this floor|what is on this floor|co nhung khu vuc nao tren tang nay)$/.test(words)) {
    return { words, lookup: {} };
  }
  // Strip the spoken honorific before it can be confused with a waypoint suffix like "A".
  const originalPhrase = originalWords.replace(/ ạ$/, '');
  const phrase = foldText(originalPhrase).replace(
    /\bdan duong (?:cho )?(?:toi minh|toi|minh|em|anh|chi)(?= (?:den|toi|ra|vao|len|xuong) )/,
    'dan duong',
  );
  const command = phrase.match(/^(?:(?:robot|rora)(?: oi)? |lam on |please |(?:ban|em) (?:co the )?)*(?:(?:hay )?(?:dan|dua) (?:(?:duong )?(?:cho )?)?(?:toi minh|toi|minh|em|anh|chi)|dan duong|(?:hay )?(?:dan|dua)(?= (?:den|toi|ra|vao|len|xuong) )|(?<english>(?:can you |could you )?(?:take|lead|guide) me)) (?:(?<direction>den|toi|ra|vao|len|xuong|to|up to|down to) )?(?<destination>.+?)(?: (?:giup (?:toi|minh|em)|voi|nhe|please|duoc khong))*$/);
  if (command) {
    const { english, direction, destination } = command.groups;
    const lookup = waypointLookup(destination);
    const language = english ? 'en' : 'vi';
    if (/^(?:len|xuong|up to|down to)$/.test(direction || '')) {
      return { words, lookup: restroomEscortLookup(lookup) || (ELEVATOR.test(lookup?.destination) ? lookup : undefined), requestsEscort: true, language };
    }
    return { words, lookup, requestsEscort: true, language };
  }
  const wish = phrase.match(/^(?:(?:bay gio|gio|tiep theo|sau do|robot oi) )?(?:(?:toi|minh|anh|em|chi|chung toi) (?:muon|can) |cho (?:toi|minh|anh|em|chi) )(?:(?:di|ghe|qua) )?(?:den|toi|qua|ra|sang|ghe) (.+?)(?: (?:giup (?:toi|minh|em)|nhe|voi|di|duoc khong))*$/);
  if (wish && !/\b(?:khong|chua|neu|taxi|dat xe)\b/.test(wish[1])) {
    return { words, lookup: waypointLookup(wish[1]), requestsEscort: true, language: 'vi' };
  }

  if (ELEVATOR.test(phrase) || /^(?:nha ve sinh|phong ve sinh|wc|toilet|restroom)$/.test(phrase)) {
    return { words, lookup: waypointLookup(phrase), locationQuestion: true };
  }
  const vietnameseLocation = phrase.match(/^(?:(?:robot|rora|cho toi hoi|cho minh hoi|lam on) )*(.+?) o dau(?: (?:vay|nhe))*$/);
  if (vietnameseLocation) {
    const name = vietnameseLocation[1];
    const endsInVerb = originalPhrase.includes(' nằm ') || !RESTROOM_NAME.test(name);
    const destination = endsInVerb ? name.replace(/ nam$/, '') : name;
    return { words, lookup: waypointLookup(destination), locationQuestion: true };
  }
  const location = phrase.match(/^where (?:is|are) (.+?)(?: please)?$/)
    || phrase.match(/^(?:(?:toi|minh|em) (?:muon|can) )?di (ve sinh|toilet|wc)(?: (?:voi|nhe))*$/);
  if (location) return { words, lookup: waypointLookup(location[1]), locationQuestion: true };

  // Recognition can garble the beginning while preserving "tới/đến" and the endpoint.
  const travel = originalPhrase.match(/^((?:\S+ ){0,5}\S+) (?:tới|đến) (.+)$/u);
  if (travel) {
    const prefix = foldText(travel[1]);
    if (!NON_ESCORT_PREFIX.test(prefix)) {
      const destination = foldText(travel[2]).replace(/(?: (?:giup (?:toi|minh|em)|voi|nhe|duoc khong))+$/, '');
      const lookup = waypointLookup(destination);
      // Keep escort commands whose pronoun was misheard without matching requests for directions.
      if (/^(?:(?:robot|rora)(?: oi)? |lam on |hay |(?:ban|em) (?:co the )?)*(?:dan|daan[xsrfjzc]*|dua)(?: |$)/.test(prefix)) {
        return { words, lookup, requestsEscort: true, language: 'vi' };
      }
      return { words, lookup, locationQuestion: true };
    }
  }
  return { words };
}

const ELEVATOR = /^(?:thang may|hanh may|elevator|lift)(?: ([a-z0-9]))?(?: o sanh)?$/;

export function guidanceLookup(intent, destination, fromCatalog = false) {
  const { words, lookup, requestsEscort, locationQuestion } = intent;
  if (!requestsEscort && !locationQuestion && !fromCatalog) return null;
  if (/\b(?:xem (?:ban do|so do)|mo ban do|show (?:me )?(?:the )?map|qr|tu di|dung dan|khong can dan)\b/.test(words)) return null;
  if (fromCatalog && (ELEVATOR.test(lookup?.destination) || RESTROOM_NAME.test(lookup?.destination))) return null;
  const name = fromCatalog ? destination?.name : lookup?.destination || destination?.name;
  if (!name) return null;
  const folded = foldText(name);
  const elevator = folded.match(ELEVATOR);
  // The active physical map determines the floor for shared facilities.
  if (elevator) return { destination: 'thang may' + (elevator[1] ? ' ' + elevator[1] : '') };
  if (RESTROOM_NAME.test(folded)) return restroomEscortLookup({ destination: folded.replace(/ o sanh$/, '') });
  const level = String(destination?.floorLevel ?? '').match(/\d+/);
  const floor = lookup?.floor ?? (destination?.isDifferentFloor && level ? Number(level[0]) : undefined);
  return { destination: folded, ...(Number.isInteger(floor) ? { floor } : {}) };
}

export function lobbyDestinationKey(intent, destinations) {
  const name = intent.lookup?.destination || '';
  if (!intent.requestsEscort && !intent.locationQuestion) return null;
  const key = ELEVATOR.test(name) ? 'elevator_ground' : RESTROOM_NAME.test(name) ? 'restroom_ground' : null;
  return key && destinations[key] ? key : null;
}

export function lobbyGuidanceReply(text) {
  if (escortReplyIntent(text, { pending: true }) === 'confirm') return null;
  const { words } = escortIntent(text);
  const reply = words
    .replace(/^(?:da |lam on |please |i (?:want|need|would like) (?:you to )?|(?:em |toi |minh )?muon (?:em |ban )?|(?:em|ban) (?:hay )?)*/, '')
    .replace(/(?: (?:cho (?:toi|minh|em)|giup (?:toi|minh|em)|a|nhe|voi|please))+$/, '');
  if (/^(?:chi duong|chi duong thoi|chi can chi duong|mo ban do|xem ban do|ban do|give (?:me )?directions|directions|show (?:me )?(?:the )?map|map)$/.test(reply)) return 'map';
  if (/^(?:dan duong(?: di)?|dan di|dan (?:toi|minh|em)(?: di)?|(?:di|di theo|di cung|dua|dan) (?:toi|minh|em|ban|anh|chi)(?: di| luon)?|di cung|di truoc di|toi (?:se )?di theo (?:ban|em)|escort me|take me there|guide me there|come with me|i ll follow you)$/.test(reply)) return 'escort';
  if (/^(?:(?:toi|minh|anh|em) )?(?:tu di|tu tim duong|xem ban do|xem so do|chi can ban do|i ll walk myself)(?: thoi| cung duoc)?$/.test(reply)) return 'map';
  if (STOP.test(reply) || reply === 'thoi huy') return 'cancel';
  return null;
}

export function escortReplyIntent(text, { pending = false, active = false } = {}) {
  const raw = String(text || '').normalize('NFC').toLowerCase().trim();
  const reply = foldText(raw).replace(/[^a-z0-9]+/g, ' ').trim().replace(/(?: (?:a|nhe|nha|voi|em|ban|di nhe|please))+$/, '');
  // Do not fold “đúng” (yes) into “dừng” (stop).
  if (/(?:^|\s)đúng(?:\s|[.!?,]|$)/u.test(raw)) {
    return pending && !raw.includes('?') && /^(?:da )?dung(?: roi| vay)?$/.test(reply) ? 'confirm' : null;
  }
  if ((pending || active) && STOP.test(reply)) return 'cancel';
  if (pending && !raw.includes('?') && CONFIRM.test(reply)) return 'confirm';
  return null;
}

export async function interpretEscortTurn(text, { stage, destination, signal }, classify = request) {
  const local = escortIntent(text);
  const pending = stage === 'confirm';
  const active = stage === 'moving' || stage === 'arrival';
  const reply = escortReplyIntent(text, { pending, active });
  if (reply) return { ...local, reply };
  if (stage === 'choice') {
    const mode = lobbyGuidanceReply(text);
    if (mode) return { ...local, mode };
  }
  if (stage === 'request' && (local.requestsEscort || (local.lookup && !local.lookup.destination))) return local;
  if (stage === 'request' && local.locationQuestion &&
    (ELEVATOR.test(local.lookup?.destination) || RESTROOM_NAME.test(local.lookup?.destination))) return local;
  if (stage === 'arrival' && !local.requestsEscort && !local.locationQuestion && !String(text || '').trim().endsWith('?') && (
    /^(?:thoi |da )?(?:cam on(?: em| ban)?|du roi|xong roi|no thank you|thanks)$/.test(local.words)
    || isNoFurtherHelpOrThankYou(text)
  )) {
    return { ...local, reply: 'cancel' };
  }
  let result;
  try {
    const timeout = AbortSignal.timeout(4000);
    result = await classify('interpret', { text, stage, destination },
      signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout);
  } catch {
    result = { intent: 'unavailable' };
  }
  const intent = result.intent;
  if (intent === 'blocked') return { words: local.words, blocked: true };
  if (intent === 'cancel' && stage !== 'request') {
    return stage === 'choice' ? { words: local.words, mode: 'cancel' } : { words: local.words, reply: 'cancel' };
  }
  if (stage === 'moving') return local;
  if (pending && intent === 'confirm' && !result.destination) return { words: local.words, reply: 'confirm' };
  const place = result.destination && escortIntent(result.destination).words;
  const samePlace = !place || (destination && place === escortIntent(destination).words);
  if (stage === 'choice' && samePlace && (intent === 'escort' || intent === 'map')) {
    return { words: local.words, mode: intent };
  }
  if (place && (intent === 'escort' || intent === 'map')) {
    return { words: local.words, lookup: waypointLookup(place), requestsEscort: intent === 'escort', locationQuestion: intent === 'map' };
  }
  if (local.requestsEscort && local.lookup?.destination && intent === 'unavailable') return local;
  if (intent === 'escort' && !pending) return { words: local.words, askDestination: true };
  if (stage === 'arrival' && escortReplyIntent(text, { pending: true }) === 'confirm') {
    return { words: local.words, askDestination: true };
  }
  if (intent === 'unavailable' && ['arrival', 'destination'].includes(stage) && !local.locationQuestion) {
    return { words: local.words, lookup: waypointLookup(local.words), requestsEscort: true };
  }
  if (intent !== 'other' && !local.locationQuestion && (stage === 'choice' || pending || stage === 'destination')) {
    return { words: local.words, clarify: stage };
  }
  return local;
}

const guidanceAnswer = (en, vi, english, listen = false, activity) => ({ message: en ? english : vi, listen, activity });

export function escortConfirmationPrompt({ name, en }) {
  return guidanceAnswer(en,
    `Quý khách muốn em dẫn đến ${name} phải không ạ? Vui lòng nói “xác nhận” để bắt đầu hoặc “hủy” để kết thúc.`,
    `Would you like me to take you to ${name}? Please say “confirm” to start or “cancel” to finish.`,
    true, 'GUIDANCE_CONFIRMATION');
}

export function escortSignInMessage(en) {
  return en ? 'Please sign in on this screen with the robot account to use physical guidance.'
    : 'Dạ, màn hình này cần đăng nhập bằng tài khoản robot để em có thể dẫn đường ạ.';
}

export async function prepareEscortSpeech(settings, language, destination) {
  const keys = Object.keys(ESCORT_SPEECH_DEFAULTS);
  const timeout = language === 'en' ? AbortSignal.timeout(3000) : undefined;
  const lines = await Promise.all(keys.map(async (key) => {
    if (language === 'vi') return [key, escortSpeech(settings, key, 'vi', destination)];
    const vietnamese = escortSpeechDraft(settings, key, 'vi').trim();
    const legacy = typeof settings?.[`${key}_vi`] === 'string' ? null : settings;
    const fallback = escortSpeech(legacy, key, 'en', destination);
    if (!vietnamese) return [key, fallback];
    const result = await quickTranslateText({
      text: vietnamese, sourceLang: 'vi', targetLang: 'en', withAudio: false, signal: timeout,
    });
    const translated = result.translated_text?.trim();
    const placeholder = /\{\s*destination\s*\}/gi;
    if (result.error || (!result.needs_translation && result.source_lang !== 'en') || !translated
        || (vietnamese.includes('{destination}') && !translated.match(placeholder))) {
      return [key, fallback];
    }
    return [key, translated.replace(placeholder, () => destination)];
  }));
  return Object.fromEntries(lines);
}

function escortRunStatus(run) {
  return !run.patrol_run_id && run.status === 'RUNNING' && !run.events?.some((event) => event.type === 'STEP_STARTED')
    ? 'PENDING'
    : run.status;
}

async function request(action, data, signal) {
  const response = await fetch(`/api/v1/map/escort/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getStoredToken()}` },
    body: JSON.stringify(data),
    signal,
  });
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(typeof body.detail === 'string' ? body.detail : 'Escort request failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

export function resolveEscortSpeechLines(active) {
  const language = active?.en ? 'en' : 'vi';
  const name = active?.name || '';
  return {
    arrival: active?.lines?.escort_arrival_text ?? escortSpeech(null, 'escort_arrival_text', language, name),
    goodbye: active?.lines?.escort_goodbye_text ?? escortSpeech(null, 'escort_goodbye_text', language, name),
  };
}

export function shouldAnnounceEscortStatus({ status, previousStatus, announcement, arrivalHandled, escortResult }) {
  const announcedArrival = (arrivalHandled || AT_DESTINATION.has(previousStatus)) && announcement === 'COMPLETED';
  if (announcedArrival) return false;
  if (previousStatus === 'RETURNING' && status === escortResult) return false;
  return true;
}

export function useRobotEscort(enabled, sessionId, onStatusSpeech, onListen, cacheKey) {
  // Render the prompt from state, but invalidate stale touch/voice callbacks synchronously.
  const [pending, setPending] = useState(null);
  const pendingRef = useRef(null);
  const updatePending = value => {
    pendingRef.current = value;
    setPending(value);
  };
  const restroomChoices = useRef(null);
  const awaitingPlace = useRef(null);
  const followup = useRef(null);
  const listen = useRef(onListen);
  listen.current = onListen;
  const [active, setActive] = useState(() => enabled ? readEscort(cacheKey, sessionId) : null);
  const [activeStatus, setActiveStatus] = useState(null);
  const [reconnecting, setReconnecting] = useState(Boolean(active));
  const [stopState, setStopState] = useState(null);
  const stopping = useRef(null);
  const [unverified, setUnverified] = useState(null);
  const scope = enabled ? cacheKey : null;
  const previousScope = useRef(scope);
  const statusSpeech = useRef(onStatusSpeech);
  statusSpeech.current = onStatusSpeech;

  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    const saved = readEscort(scope, sessionId);
    updatePending(null);
    setActive(saved);
    setActiveStatus(null);
    setReconnecting(Boolean(saved));
    setUnverified(null);
  }, [scope, sessionId]);

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      if (pendingRef.current === pending) updatePending(null);
    }, Math.max(0, pending.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (!active || !enabled || active.scope !== cacheKey) return undefined;
    const controller = new AbortController();
    let timer;
    let failures = 0;
    let missingCount = 0;
    let polling = false;
    const since = Date.now();
    const finish = () => {
      clearCompletedEscort(cacheKey, active.confirmation);
      setActive(null);
      setReconnecting(false);
      setActiveStatus(null);
      updatePending(null);
    };
    let lastStatus;
    let arrivalHandled = false;
    let askAgain = false;
    const check = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      clearTimeout(timer);
      try {
        const run = await escortRequestWithDeadline(request, 'status', { confirmation: active.confirmation }, controller.signal);
        if (controller.signal.aborted) return;
        if (!run?.status) throw new Error('Missing escort status');
        failures = 0;
        missingCount = 0;
        setUnverified(null);
        setReconnecting(Boolean(run.awaiting_pi));
        const status = escortRunStatus(run);
        setActiveStatus(status);
        if (status === 'RETURNING' || status === 'CANCELLING') setStopState(null);
        if (status === 'WAITING_RETURN' && run.accepts_followup && followup.current !== active) {
          // The server already started its timer. Do not replay arrival-spoken on refresh.
          followup.current = active;
          askAgain = true;
          arrivalHandled = true;
          listen.current?.(active.en);
        }
        if (status !== lastStatus) {
          const previousStatus = lastStatus;
          lastStatus = status;
          const en = active.en;
          const language = en ? 'en' : 'vi';
          const announcement = status === 'RETURNING' ? run.escort_result : status;
          const { arrival, goodbye } = resolveEscortSpeechLines(active);
          if (status === 'ARRIVED') {
            askAgain = Boolean(run.accepts_followup);
            const next = askAgain
              ? (en ? 'Is there anything else I can help you with?' : 'Quý khách có cần em hỗ trợ gì thêm không ạ?')
              : goodbye;
            try {
              await statusSpeech.current(`${arrival} ${next}`, en);
            } catch {
              // Keep arrival-spoken and mic reopen running even if TTS playback rejects.
            }
            arrivalHandled = true;
          }
          if (status === 'RETURNING' || TERMINAL.has(status)) {
            if (followup.current === active) {
              followup.current = null;
              updatePending(null);
              awaitingPlace.current = null;
              restroomChoices.current = null;
            }
            if (status === 'RETURNING' && askAgain && run.escort_result === 'COMPLETED') {
              statusSpeech.current(goodbye, en);
            }
          }
          const message = {
            RUNNING: active.patrolRunId || active.recovered ? null : escortSpeech(null, 'escort_departure_text', language, active.name),
            COMPLETED: arrival,
            CANCELLED: status === 'RETURNING'
              ? (en ? 'I am returning to the patrol route.' : 'Em đang quay lại tuyến tuần tra ạ.')
              : (en ? 'Guidance has stopped.' : 'Dạ, em đã dừng dẫn đường.'),
            FAILED: run.escort_result
              ? (en ? 'I could not return to the patrol route.' : 'Dạ, em chưa thể quay lại tuyến tuần tra ạ.')
              : (en ? 'I could not reach the destination.' : 'Dạ, em chưa thể đến điểm đó ạ.'),
          }[announcement];
          if (message && shouldAnnounceEscortStatus({
            status, previousStatus, announcement, arrivalHandled, escortResult: run.escort_result,
          })) {
            statusSpeech.current(message, en);
          }
        }
        if (status === 'ARRIVED' && arrivalHandled && !controller.signal.aborted) {
          await escortRequestWithDeadline(request, 'arrival-spoken', { confirmation: active.confirmation }, controller.signal);
          if (controller.signal.aborted) return;
          if (askAgain && followup.current !== active) {
            followup.current = active;
            setActiveStatus('WAITING_RETURN');
            listen.current?.(active.en);
          }
        }
        if (TERMINAL.has(run.status)) {
          finish();
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        failures++;
        missingCount = error.status === 404 ? missingCount + 1 : 0;
        // A lost status invalidates follow-up choices, never the trip or its stop control.
        updatePending(null);
        awaitingPlace.current = null;
        restroomChoices.current = null;
        followup.current = null;
        if (statusDecision(error.status, missingCount, Date.now() - since) !== 'retry') {
          setUnverified(active.en ? 'Trip unverified. Please ask staff to check the robot.'
            : 'Chưa xác minh được chuyến đi. Vui lòng nhờ nhân viên kiểm tra robot.');
        }
        setReconnecting(true);
      } finally {
        polling = false;
      }
      if (!controller.signal.aborted) timer = setTimeout(check, escortRetryDelay(failures));
    };
    window.addEventListener('online', check);
    check();
    return () => {
      window.removeEventListener('online', check);
      controller.abort();
      stopping.current = null;
      setStopState(null);
      if (followup.current === active) followup.current = null;
      clearTimeout(timer);
    };
  }, [active, cacheKey, enabled]);

  const cancel = async () => {
    if (!active || stopping.current === active) return;
    stopping.current = active;
    setStopState('sending');
    try {
      const run = await escortRequestWithDeadline(request, 'cancel', { confirmation: active.confirmation });
      if (stopping.current === active) setStopState(run?.status ? 'sent' : 'unknown');
    } catch (error) {
      if (stopping.current === active) setStopState('unknown');
      throw error;
    } finally {
      if (stopping.current === active) stopping.current = null;
    }
  };

  const atDestination = Boolean(active && !reconnecting && !stopState && followup.current === active && activeStatus === 'WAITING_RETURN'
    && active.sessionId === sessionId);
  const arrivalTurn = async (processing, signal) => {
    if (!atDestination || followup.current !== active) return !atDestination;
    try {
      await request('arrival-turn', { confirmation: active.confirmation, processing }, signal || AbortSignal.timeout(3500));
      return followup.current === active;
    } catch {
      return false;
    }
  };
  const context = (patrolRunId, communicateStepId) => {
    const matches = value => value && value.sessionId === sessionId && value.patrolRunId === patrolRunId
      && value.communicateStepId === communicateStepId && value.previous === (atDestination ? active : null);
    if (active && !atDestination) return { stage: 'moving' };
    if (enabled && pending === pendingRef.current && matches(pending) && Date.now() < pending.expiresAt) {
      return { stage: 'confirm', destination: pending.name, en: pending.en };
    }
    if (matches(awaitingPlace.current) || restroomChoices.current?.sessionId === sessionId) return { stage: 'destination' };
    return { stage: atDestination ? 'arrival' : 'request' };
  };
  const askDestination = (en, patrolRunId, communicateStepId) => {
    discardPending();
    awaitingPlace.current = { sessionId, patrolRunId, communicateStepId, previous: atDestination ? active : null };
    return guidanceAnswer(en, 'Quý khách muốn đến đâu ạ?', 'Where would you like to go?', true);
  };

  const resolveWaypoint = async (destination, { en, signal, fallbackToMap = false, patrolRunId, communicateStepId }) => {
    if (!enabled || !destination) return null;
    const answer = (vi, english, listen, activity) => guidanceAnswer(en, vi, english, listen, activity);
    if (activeStatus === 'RETURNING' && active) {
      return answer('Dạ, em đang quay lại tuyến tuần tra ạ.', 'I am returning to my patrol route.');
    }
    if (active && !atDestination) return answer('Dạ, em đang dẫn đường. Quý khách có thể bảo em dừng nếu cần ạ.', 'Guidance is in progress. You can ask me to stop.');
    let result;
    const timeout = AbortSignal.timeout?.(10_000);
    const resolveSignal = signal && timeout && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal || timeout;
    try {
      result = await request('resolve', { ...destination, patrol_run_id: patrolRunId, communicate_step_id: communicateStepId,
        previous_confirmation: atDestination ? active.confirmation : undefined }, resolveSignal);
    } catch (error) {
      if (signal?.aborted) return null;
      if (error.status === 401 || error.status === 403) return { message: escortSignInMessage(en) };
      if (fallbackToMap) return null;
      return answer('Dạ, em chưa kiểm tra được bản đồ đang dùng. Quý khách thử lại ạ.',
        'I could not check the active map. Please try again.');
    }
    if (signal?.aborted || (atDestination && followup.current !== active)) return null;
    if (result.status === 'CONFIRM') {
      restroomChoices.current = null;
      const name = spokenEscortDestination(result.name, en);
      updatePending({ confirmation: result.confirmation, name, sessionId, en, communicateStepId, patrolRunId, issuedAt: Date.now(),
        previous: atDestination ? active : null, expiresAt: Date.now() + CONFIRMATION_WINDOW_MS });
      return escortConfirmationPrompt({ name, en });
    }
    if (result.status === 'DIRECTORY') {
      if (!result.names.length) return answer('Tầng này chưa có điểm dẫn đường đã lưu.', 'There are no saved guidance destinations on this floor.');
      const names = result.names.join(', ');
      return answer(`Các điểm em có thể dẫn tới gồm ${names}.`, `Saved guidance destinations include ${names}.`);
    }
    if (result.status === 'AMBIGUOUS') {
      if (result.names?.length > 1) {
        restroomChoices.current = { sessionId, names: result.names };
        const names = result.names.join(', ');
        return answer(`Dạ, trên bản đồ này có ${names}. Quý khách muốn em dẫn tới điểm nào ạ?`,
          `This map has ${names}. Which one would you like me to take you to?`, true);
      }
      return answer('Dạ, có nhiều điểm trùng tên. Quý khách nói rõ tên đầy đủ hoặc tầng giúp em ạ.', 'I found more than one match. Please say the full name or floor.', true);
    }
    if (fallbackToMap) return null;
    if (result.status === 'PATROL_UNAVAILABLE') {
      return answer('Dạ, em chưa thể rời tuyến để dẫn đường lúc này ạ.', 'I cannot leave the patrol route to guide you right now.');
    }
    if (result.status === 'NO_MATCH' && restroomEscortLookup(destination)) {
      return answer('Dạ, bản đồ robot đang dùng chưa có điểm dẫn đường tới nhà vệ sinh ạ.',
        'There is no saved restroom waypoint on the active robot map.');
    }
    return result.status === 'UNAVAILABLE'
      ? answer('Dạ, robot chưa định vị được trên bản đồ nên hiện chưa thể dẫn đường ạ.', 'I cannot guide you until I am localized on the map.')
      : answer('Dạ, em chưa có điểm dẫn đường tới nơi đó trên bản đồ tầng này ạ.', 'There is no saved guidance waypoint for that destination on this floor.');
  };

  const consume = async (text, { en, destinationLookup, signal, patrolRunId, communicateStepId, escortSettings, intent }) => {
    if (!enabled) return null;
    const { lookup } = intent || escortIntent(text);
    const current = context(patrolRunId, communicateStepId).stage === 'confirm' ? pending : null;
    const reply = intent?.reply || escortReplyIntent(text, { pending: Boolean(current), active: Boolean(active) });
    const answer = (vi, english, listen) => guidanceAnswer(current?.en ?? active?.en ?? en, vi, english, listen);
    const expired = () => answer('Đã hết thời gian xác nhận. Quý khách vui lòng yêu cầu lại ạ.',
      'The confirmation has expired. Please ask again.');
    if (intent?.clarify === 'confirm' && current) {
      return escortConfirmationPrompt(current);
    }
    if (reply === 'cancel') {
      discardPending();
      if (active) {
        if (!reconnecting && activeStatus === 'RETURNING') {
          return answer('Dạ, em đang quay lại tuyến tuần tra ạ.', 'I am returning to my patrol route.');
        }
        try {
          await cancel();
          if (atDestination) {
            const { goodbye } = resolveEscortSpeechLines(active);
            return { message: goodbye, spoken: true };
          }
        } catch {
          return answer('Chưa xác nhận được lệnh dừng. Quý khách vui lòng thử lại.', 'Stop not confirmed. Please try again.');
        }
        return answer('Dạ, em đang dừng dẫn đường.', 'Stopping guidance.');
      }
      return answer('Dạ, em đã hủy yêu cầu dẫn đường.', 'The guidance request was cancelled.');
    }
    if (reply === 'confirm') {
      if (!current) return expired();
      try {
        let lines;
        if (patrolRunId) {
          lines = await prepareEscortSpeech(escortSettings, current.en ? 'en' : 'vi', current.name);
          if (signal?.aborted) return null;
          if (pendingRef.current !== current) return expired();
          const spoken = await statusSpeech.current(lines.escort_departure_text, current.en, 'GUIDANCE_PENDING');
          if (signal?.aborted) return null;
          if (pendingRef.current !== current) return expired();
          if (!spoken) return answer('Dạ, em chưa phát được lời mời. Quý khách vui lòng xác nhận lại ạ.',
            'I could not play the invitation. Please confirm again.', true);
        }
        if (atDestination && followup.current !== active) return null;
        // Save before dispatch. A lost response does not tell us whether the robot received the command.
        const trip = { ...current, previous: null, patrolRunId, lines, scope: cacheKey };
        saveEscort(cacheKey, trip);
        setUnverified(null);
        let run;
        try {
          run = await escortRequestWithDeadline(request, 'start', { confirmation: current.confirmation }, signal, 10000);
          if (!run?.status) throw new Error('Missing start acknowledgement');
        } catch (error) {
          if (error.status >= 400 && error.status < 500 && error.status !== 408) {
            saveEscort(cacheKey, active);
            throw error;
          }
          updatePending(null);
          setReconnecting(true);
          setActiveStatus('VERIFYING');
          setActive(trip);
          return answer('Em đang kiểm tra xem robot đã nhận yêu cầu chưa. Quý khách vui lòng chờ.',
            'I am checking whether the trip was accepted. Please wait.');
        }
        updatePending(null);
        setReconnecting(false);
        setActiveStatus(escortRunStatus(run));
        setActive(trip);
        if (lines) return { message: lines.escort_departure_text, spoken: true };
        return answer('Dạ, em đã nhận yêu cầu. Quý khách chờ em sẵn sàng nhé.', 'I received your request. Please wait while I get ready.');
      } catch (error) {
        if ([401, 403, 409].includes(error.status)) discardPending();
        if (error.status === 401 || error.status === 403) return { message: escortSignInMessage(current.en) };
        return answer(`Dạ, em chưa dẫn được ạ. ${error.message}`, 'I could not start guidance. Please ask again.');
      }
    }

    discardPending();
    const target = destinationLookup || (lookup && !lookup.destination ? lookup : null);
    if (!target) return null;
    return resolveWaypoint(target, { en, signal, patrolRunId, communicateStepId, fallbackToMap: Boolean(target.destination) });
  };

  const lookupChoice = (intent) => {
    const options = restroomChoices.current;
    if (options?.sessionId === sessionId && !intent.locationQuestion) {
      const choice = options.names
        .map((name) => ({ name, words: foldText(name).replace(/[^a-z0-9]+/g, ' ').trim() }))
        .filter(({ words }) => words && ` ${intent.words} `.includes(` ${words} `))
        .sort((a, b) => b.words.length - a.words.length);
      if (choice[0] && choice[0].words.length !== choice[1]?.words.length) return { destination: choice[0].name };
    }
    return null;
  };

  const discardPending = () => {
    updatePending(null);
    restroomChoices.current = null;
    awaitingPlace.current = null;
  };
  return { consume, resolveWaypoint, lookupChoice, cancel, discardPending, context, askDestination,
    arrivalTurn, atDestination, active, activeStatus, reconnecting, stopState, unverified };
}
