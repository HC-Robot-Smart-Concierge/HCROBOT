import { useEffect, useRef, useState } from 'react';
import { getStoredToken } from '../services/authApi';
import { foldText } from '../utils/workflowFlow';

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'SKIPPED']);
const CONFIRM = /^(?:da )?(?:co|vang|dong y|xac nhan|bat dau dan duong|dan toi di|dan di|yes|confirm|please do)$/;
const STOP = /^(?:da )?(?:khong|thoi|huy|huy dan duong|dung|dung lai|dung dan duong|no|cancel|stop|stop guiding)$/;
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
  const command = phrase.match(/^(?:(?:robot|rora)(?: oi)? |lam on |please |(?:ban|em) (?:co the )?)*(?:(?:hay )?(?:dan|dua) (?:(?:duong )?(?:cho )?)?(?:toi minh|toi|minh|em|anh|chi)|dan duong|(?:hay )?(?:dan|dua)(?= (?:den|toi|ra|vao|len|xuong) )|(?:can you |could you )?(?:take|lead|guide) me) (?:(den|toi|ra|vao|len|xuong|to|up to|down to) )?(.+?)(?: (?:giup (?:toi|minh|em)|voi|nhe|please|duoc khong))*$/);
  if (command) {
    const lookup = waypointLookup(command[2]);
    if (/^(?:len|xuong|up to|down to)$/.test(command[1] || '')) {
      return { words, lookup: restroomEscortLookup(lookup) || undefined };
    }
    return { words, lookup };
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
      // A heard movement verb is an escort request even if the pronoun was misheard.
      if (/\b(?:dan|dua)\b/.test(prefix)) return { words, lookup };
      return { words, lookup, locationQuestion: true };
    }
  }
  return { words };
}

export function groundFloorEscortLookup(text, response, destination) {
  if (response?.action !== 'show_map' || !destination?.name || destination.isDifferentFloor !== false) return null;
  const { words } = escortIntent(text);
  if (/\b(?:len|xuong|upstairs|downstairs|up to|down to|(?:tang|lau|floor) (?:[2-9]|\d{2,})|xem (?:ban do|so do)|show (?:me )?(?:the )?map|qr)\b/.test(words)) return null;
  return { destination: destination.name, floor: 0 };
}

export function escortReplyIntent(words, { pending = false, active = false } = {}) {
  // Speech-to-text often preserves the polite suffix on short Vietnamese replies.
  const reply = words.replace(/ (?:a|nhe|voi)$/, '');
  if ((pending || active) && STOP.test(reply)) return 'cancel';
  if (pending && CONFIRM.test(reply)) return 'confirm';
  return null;
}

const guidanceAnswer = (en, vi, english, listen = false, activity) => ({ message: en ? english : vi, listen, activity });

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

export function useRobotEscort(enabled, sessionId, onStatusSpeech) {
  const pending = useRef(null);
  const restroomChoices = useRef(null);
  const [active, setActive] = useState(null);
  const [activeStatus, setActiveStatus] = useState(null);
  const statusSpeech = useRef(onStatusSpeech);
  statusSpeech.current = onStatusSpeech;

  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    let timer;
    let lastStatus;
    const check = async () => {
      try {
        const run = await request('status', { confirmation: active.confirmation }, controller.signal);
        if (controller.signal.aborted) return;
        const status = escortRunStatus(run);
        setActiveStatus(status);
        if (status !== lastStatus) {
          const en = active.en;
          const announcement = status === 'RETURNING' ? run.escort_result : status;
          const message = {
            RUNNING: en ? 'Please follow me.' : 'Mời quý khách đi theo em ạ.',
            COMPLETED: en ? `We have arrived at ${active.name}.` : `Dạ, mình đã đến ${active.name} rồi ạ.`,
            CANCELLED: en ? 'Guidance has stopped.' : 'Dạ, em đã dừng dẫn đường.',
            FAILED: run.escort_result
              ? (en ? 'I could not return to the patrol route.' : 'Dạ, em chưa thể quay lại tuyến tuần tra ạ.')
              : (en ? 'I could not reach the destination.' : 'Dạ, em chưa thể đến điểm đó ạ.'),
          }[announcement];
          if (message && !(lastStatus === 'RETURNING' && status === run.escort_result)) {
            statusSpeech.current(message, en);
          }
          lastStatus = status;
        }
        if (TERMINAL.has(run.status)) {
          setActive(null);
          return;
        }
      } catch (error) {
        if (!controller.signal.aborted && [401, 403, 404, 409].includes(error.status)) {
          setActive(null);
          return;
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 1200);
    };
    check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active]);

  const cancel = async () => {
    if (!active) return;
    await request('cancel', { confirmation: active.confirmation });
  };

  const resolveWaypoint = async (destination, { en, signal, fallbackToMap = false, patrolRunId }) => {
    if (!enabled || !destination) return null;
    const answer = (vi, english, listen, activity) => guidanceAnswer(en, vi, english, listen, activity);
    if (activeStatus === 'RETURNING' && active) {
      return answer('Dạ, em đang quay lại tuyến tuần tra ạ.', 'I am returning to my patrol route.');
    }
    if (active) return answer('Dạ, em đang dẫn đường. Quý khách đợi xong hoặc nói “dừng dẫn đường” ạ.', 'Guidance is in progress. Please wait or say “stop guiding”.');
    let result;
    try {
      result = await request('resolve', { ...destination, patrol_run_id: patrolRunId }, signal);
    } catch {
      if (fallbackToMap || signal.aborted) return null;
      return answer('Dạ, em chưa kiểm tra được bản đồ đang dùng. Quý khách thử lại ạ.',
        'I could not check the active map. Please try again.');
    }
    if (signal.aborted) return null;
    if (result.status === 'CONFIRM') {
      restroomChoices.current = null;
      pending.current = { confirmation: result.confirmation, name: result.name, sessionId, en };
      return answer(`Quý khách muốn em dẫn tới ${result.name} phải không ạ? Hãy nói “xác nhận” hoặc “hủy”.`,
        `Would you like me to take you to ${result.name}? Say “confirm” or “cancel”.`, true, 'GUIDANCE_CONFIRMATION');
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

  const consume = async (text, { en, hotelDestination, restroomLookup, signal, patrolRunId }) => {
    if (!enabled) return null;
    const { words, lookup, locationQuestion } = escortIntent(text);
    const current = pending.current?.sessionId === sessionId ? pending.current : null;
    const reply = escortReplyIntent(words, { pending: Boolean(current), active: Boolean(active) });
    const answer = (vi, english, listen) => guidanceAnswer(en, vi, english, listen);
    if (reply === 'cancel') {
      pending.current = null;
      if (active) {
        if (activeStatus === 'RETURNING') {
          return answer('Dạ, em đang quay lại tuyến tuần tra ạ.', 'I am returning to my patrol route.');
        }
        try {
          await cancel();
        } catch {
          return answer('Dạ, em chưa gửi được lệnh dừng. Quý khách thử lại ạ.', 'I could not send the stop request. Please try again.');
        }
        return answer('Dạ, em đang dừng dẫn đường.', 'Stopping guidance.');
      }
      return answer('Dạ, em đã hủy yêu cầu dẫn đường.', 'The guidance request was cancelled.');
    }
    if (reply === 'confirm') {
      try {
        const run = await request('start', { confirmation: current.confirmation });
        pending.current = null;
        setActiveStatus(escortRunStatus(run));
        setActive(current);
        return answer('Dạ, em đã nhận yêu cầu. Quý khách chờ em sẵn sàng nhé.', 'I received your request. Please wait while I get ready.');
      } catch (error) {
        return answer(`Dạ, em chưa dẫn được ạ. ${error.message}`, 'I could not start guidance. Please ask again.');
      }
    }

    discardPending();
    if (restroomLookup) return resolveWaypoint(restroomLookup, { en, signal, patrolRunId });
    if (!lookup || (lookup.destination && lookup.floor == null && hotelDestination?.isDifferentFloor)) return null;
    const hotelFloor = hotelDestination?.floorLevel?.match(/\d+/)?.[0];
    const destination = lookup.destination && lookup.floor == null && hotelFloor
      ? { ...lookup, floor: Number(hotelFloor) }
      : lookup;
    return resolveWaypoint(destination, { en, signal, patrolRunId, fallbackToMap: locationQuestion || hotelDestination?.isDifferentFloor });
  };

  const lookupRestroom = (intent, destinationKey) => {
    const options = restroomChoices.current;
    if (options?.sessionId === sessionId) {
      const choice = options.names
        .map((name) => ({ name, words: foldText(name).replace(/[^a-z0-9]+/g, ' ').trim() }))
        .filter(({ words }) => words && ` ${intent.words} `.includes(` ${words} `))
        .sort((a, b) => b.words.length - a.words.length);
      if (choice[0] && choice[0].words.length !== choice[1]?.words.length) return { destination: choice[0].name };
    }
    return restroomEscortLookup(intent.lookup, destinationKey);
  };

  const discardPending = () => {
    pending.current = null;
    restroomChoices.current = null;
  };
  const handlesReply = (text) => enabled && Boolean(escortReplyIntent(escortIntent(text).words, {
    pending: pending.current?.sessionId === sessionId,
    active: Boolean(active),
  }));
  return { consume, resolveWaypoint, lookupRestroom, cancel, discardPending, handlesReply, active, activeStatus };
}
