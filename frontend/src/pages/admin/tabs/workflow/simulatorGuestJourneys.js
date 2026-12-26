import { MAINTENANCE_CATEGORIES } from '../../../../components/robot/RobotMaintenanceMenuScreen';
import { explicitLinks } from '../../../../utils/workflowGraph';
import { FLOW_END } from '../../../../utils/workflowFlow';
import { formatRobotControlText } from '../../../../context/RobotControlLanguage';
import { configureGuestScene, GUEST_ACTIONS, guestStepName, guestStepSettings } from './guestScenarioSteps';

// Each pair contains the Vietnamese and English text for a single simulation event.
const scene = (activity, vi, en, options = {}) => ({ activity, text: [vi, en], ...options });
const guest = (vi, en) => scene('talking', vi, en, { actor: 'guest' });
const robot = (vi, en, options) => scene('listening', vi, en, { actor: 'robot', ...options });
const system = (vi, en, options) => scene('viewing', vi, en, options);
const staff = (vi, en, options) => scene('waiting', vi, en, { actor: 'staff', ...options });
const arrival = system('Khách đến gần robot. Robot phát hiện khách và mở giao diện nói hoặc chạm.', 'A guest approaches. The robot detects the guest and opens the voice or touch interface.', { activity: 'approaching' });
const greeting = robot('Xin chào, tôi có thể giúp gì cho quý khách?', 'Hello, how may I help you?', { greeting: true });
const askMore = robot('Quý khách có cần tôi hỗ trợ gì thêm không?', 'Is there anything else I can help you with?');
const finish = [
  askMore,
  guest('Không, cảm ơn.', 'No, thank you.'),
  scene('rating', 'Robot mở màn hình đánh giá trải nghiệm.', 'The robot opens the feedback screen.', { rating: true }),
  robot('Cảm ơn quý khách. Chúc quý khách có một kỳ nghỉ vui vẻ!', 'Thank you. Enjoy your stay!'),
];
const roomPrompt = robot('Quý khách vui lòng cho biết số phòng.', 'Please tell me your room number.', { stepTitle: 'Ask for room number' });
const roomEntry = scene('requesting', 'Khách nói hoặc nhập số phòng của mình.', 'The guest says or enters their room number.', { actor: 'guest', room: '302' });
const pin = (wrong = false) => scene('requesting', 'Vui lòng nhập mã PIN.', 'Please enter your PIN.', { actor: 'robot', pin: wrong ? 'wrong' : 'correct' });
const verified = system('Phòng 302 đã được xác minh.', 'Room 302 is verified.', { stepTitle: 'Verify room' });
const verifyRoom = [roomPrompt, roomEntry, pin(), verified];
const demoTicket = (vi, en, code = 'DEMO-01') => system(
  `Robot tạo phiếu ${code}, gửi thông báo đến ${vi}. Phiếu đang chờ tiếp nhận.`,
  `The robot creates ticket ${code} and notifies ${en}. The ticket is pending.`,
  { ticket: code },
);
const claim = (vi, en) => staff(
  `${vi} tiếp nhận phiếu. Trạng thái chuyển sang Đang xử lý.`,
  `${en} accepts the ticket. Its status changes to In progress.`,
);
const roomService = ['Bộ phận Phục vụ phòng', 'Room Service'];
const bell = ['Bộ phận Hành lý', 'Bell Services'];
const maintenance = ['Bộ phận Kỹ thuật', 'Maintenance'];

function ticketJourney(key, label, request, details, department, afterClaim = []) {
  return {
    key, label,
    stages: [arrival, greeting, guest(...request), ...verifyRoom,
      system(...details, { stepTitle: 'Show request details' }), demoTicket(...department), claim(...department), ...afterClaim, ...finish],
  };
}

const roomRequests = [
  ['towels', ['Khăn và tiện ích', 'Towels and amenities'], ['Cho tôi thêm hai khăn tắm.', 'Could I have two extra bath towels?'], ['Phòng 302 · Hai khăn tắm.', 'Room 302 · Two bath towels.']],
  ['bedding', ['Gối và chăn', 'Pillows and bedding'], ['Cho tôi một gối và một chăn nữa.', 'Could I have an extra pillow and blanket?'], ['Phòng 302 · Một gối và một chăn.', 'Room 302 · One pillow and one blanket.']],
  ['cleaning', ['Dọn phòng', 'Housekeeping'], ['Nhờ dọn phòng sau 15 giờ.', 'Please clean my room after 3 p.m.'], ['Phòng 302 · Dọn phòng sau 15 giờ.', 'Room 302 · Clean the room after 3 p.m.']],
  ['laundry', ['Giặt ủi', 'Laundry and ironing'], ['Nhờ lên lấy hai áo sơ mi để giặt và ủi.', 'Please collect two shirts for washing and ironing.'], ['Phòng 302 · Thu hai áo sơ mi để giặt và ủi.', 'Room 302 · Collect two shirts for laundry and ironing.']],
  ['massage', ['Massage tại phòng', 'In-room massage'], ['Tôi muốn đặt massage tại phòng nếu còn lịch lúc 17 giờ.', 'Could I book an in-room massage at 5 p.m. if available?'], ['Phòng 302 · Kiểm tra lịch massage lúc 17 giờ và xác nhận lại với khách.', 'Room 302 · Check 5 p.m. availability and confirm with the guest.']],
].map(([key, label, request, details]) => ticketJourney(key, label, request, details, roomService));

const bellDetails = {
  luggage_delivery: [['Nhờ mang hai vali từ sảnh lên phòng.', 'Please bring two suitcases from the lobby to my room.'], ['Phòng 302 · Hai vali tại sảnh.', 'Room 302 · Two suitcases in the lobby.']],
  luggage_pickup: [['Nhờ lên phòng lấy giúp hai vali sau 15 phút.', 'Please collect two suitcases from my room in 15 minutes.'], ['Phòng 302 · Hai vali · Lấy từ phòng xuống sảnh sau 15 phút.', 'Room 302 · Two suitcases · Collect from the room in 15 minutes.']],
  luggage_storage: [['Tôi muốn gửi một vali ở quầy hành lý.', 'I would like to leave one suitcase at the Bell desk.'], ['Phòng 302 · Gửi một vali tại quầy hành lý.', 'Room 302 · Store one suitcase at the Bell desk.']],
  luggage_retrieval: [['Nhờ lấy lại một vali đã gửi, thẻ hành lý B-42.', 'Please retrieve one stored suitcase. My claim tag is B-42.'], ['Phòng 302 · Một vali · Thẻ B-42.', 'Room 302 · One suitcase · Claim tag B-42.']],
  room_move: [['Nhờ chuyển hai vali khi tôi đổi phòng.', 'Please move two suitcases when I change rooms.'], ['Phòng hiện tại 302 · Hai vali · Chờ Lễ tân xác nhận phòng mới.', 'Current room 302 · Two bags · Front Desk to confirm the new room.']],
};
// These fixed labels describe the scripted demonstration, not the live Bell menu.
const bellRequests = [
  ['luggage_delivery', 'Mang hành lý lên phòng', 'Bring luggage to room'],
  ['luggage_pickup', 'Lấy hành lý xuống sảnh', 'Take luggage down to lobby'],
  ['luggage_storage', 'Gửi giữ hành lý', 'Store luggage'],
  ['luggage_retrieval', 'Lấy lại hành lý đã gửi', 'Retrieve stored luggage'],
  ['room_move', 'Chuyển đồ sang phòng mới', 'Room move assistance'],
].map(([key, nameVi, nameEn]) => {
  const [request, details] = bellDetails[key];
  const afterClaim = key === 'room_move'
    ? [staff('Lễ tân xác nhận phòng mới trước khi nhân viên chuyển đồ.', 'Front Desk confirms the new room before Bell Services moves the luggage.')]
    : [];
  return ticketJourney(key, [nameVi, nameEn], request, details, bell, afterClaim);
});

const SIMULATED_MAINTENANCE_CATALOG = {
  hvac: { name_vi: 'Điều hòa không mát / Chỉ có gió', name_en: 'AC not cooling / Fan only' },
  plumbing: { name_vi: 'Vòi nước rò rỉ / Không vặn chặt được', name_en: 'Leaking faucet / Cannot close tightly' },
  electrical: { name_vi: 'Mất điện toàn bộ phòng / Nhảy aptomat', name_en: 'Complete room blackout / Circuit breaker tripped' },
  door_lock: { name_vi: 'Khóa từ phòng báo đèn đỏ / Không mở được', name_en: 'Smart door lock red light / Unable to unlock' },
  media_network: { name_vi: 'Wifi phòng mất kết nối / Sóng rất yếu', name_en: 'Room Wifi disconnected / Weak signal' },
  other: { name_vi: 'Két sắt phòng bị khóa / Quên mã số', name_en: 'In-room safe locked / Code forgotten' },
};

const maintenanceRequests = MAINTENANCE_CATEGORIES.map(({ id, nameVi, nameEn }) => {
  const issue = SIMULATED_MAINTENANCE_CATALOG[id];
  return ticketJourney(`repair-${id}`, [`Báo hỏng · ${nameVi}`, `Repair · ${nameEn}`],
    [`Phòng tôi có sự cố: ${issue.name_vi}.`, `I need a repair in my room: ${issue.name_en}.`],
    [`Phòng 302 · ${issue.name_vi}. Khách xác nhận nội dung báo hỏng.`,
      `Room 302 · ${issue.name_en}. The guest confirms the issue.`],
    maintenance);
});

const taxiStart = [arrival, greeting, guest('Tôi muốn đặt taxi.', 'I need a taxi.'), ...verifyRoom];
const taxiChoice = robot(
  'Quý khách muốn xem số tổng đài để tự gọi hay nhờ nhân viên đặt xe?',
  'Would you like to view taxi numbers or ask our staff to arrange a car?',
  { activity: 'choosing', choices: [
    { id: 'directory', label: ['Xem số tổng đài', 'View taxi numbers'] },
    { id: 'concierge', label: ['Nhờ nhân viên đặt xe', 'Ask staff to arrange a car'] },
  ] },
);
const waitForCall = [
  system('Robot báo bộ phận Concierge và hiện màn hình chờ người nhận cuộc gọi.', 'The robot alerts Concierge and shows the waiting screen.', { stepTitle: 'Connect to staff' }),
  staff('Nhân viên nhận cuộc gọi. Khách và nhân viên nói chuyện qua màn hình robot.', 'A staff member accepts. The guest and staff speak through the robot screen.'),
];
const bilingualCall = [
  guest('Khách nói (EN): I need help finding my bag. Nhân viên nhận phụ đề: Tôi cần giúp tìm hành lý.', 'Guest says: I need help finding my bag. Staff sees: Tôi cần giúp tìm hành lý.'),
  staff('Nhân viên nói: Xin quý khách cho biết đã để hành lý ở đâu. Khách nhận: Where did you last see your bag?', 'Staff says: Xin quý khách cho biết đã để hành lý ở đâu. The guest hears: Where did you last see your bag?'),
  system('Khách kết thúc cuộc gọi. Robot quay lại phiên hỗ trợ.', 'The guest ends the call. The robot returns to the assistance session.', { stepTitle: 'Resume assistance' }),
];

const journeys = [
  ...roomRequests,
  ticketJourney('food', ['Đặt món ăn và đồ uống', 'Food and drink order'],
    ['Cho tôi hai phần súp và một chai nước. Tôi dị ứng tôm.', 'I would like two soups and a bottle of water. I am allergic to shrimp.'],
    ['Phòng 302 · Hai phần súp và một chai nước · Ghi chú dị ứng tôm.', 'Room 302 · Two soups and one water · Shrimp allergy.'],
    roomService, [staff('Bộ phận Phục vụ phòng chuyển món cho Bếp. Bếp kiểm tra ghi chú dị ứng và tiếp nhận chuẩn bị.', 'Room Service forwards the order to Kitchen. Kitchen checks the allergy note and accepts it for preparation.')]),
  ...bellRequests,
  ticketJourney('lost-found', ['Báo đồ thất lạc', 'Lost and found'],
    ['Tôi để quên một túi đen ở ghế chờ tại sảnh.', 'I left a black bag on a seat in the lobby.'],
    ['Phòng 302 · Túi đen · Ghế chờ tại sảnh · Ghi nhận vị trí thấy lần cuối.', 'Room 302 · Black bag · Lobby seating · Record last known location.'],
    bell, [staff('Nhân viên bắt đầu tìm. Phiếu chỉ hoàn tất khi xác nhận trả lại đồ.', 'Staff begin their search. The ticket is completed after the item is returned.')]),
  ...maintenanceRequests,
  { key: 'taxi', label: ['Taxi · Tự gọi hoặc nhờ nhân viên', 'Taxi · Self-call or ask staff'], stages: [...taxiStart, taxiChoice,
    system('Robot hiện danh bạ hãng taxi. Khách tự gọi bằng điện thoại.', 'The robot shows the taxi directory. The guest calls from their phone.',
      { key: 'directory', directory: true, next: 'finish' }),
    robot('Quý khách đi bao nhiêu người hoặc muốn xe mấy chỗ?', 'How many passengers are travelling, or how many seats do you need?', { key: 'concierge' }),
    guest('Bốn khách, xe bảy chỗ, có hai vali lớn.', 'Four passengers, a seven-seater, and two large suitcases.'),
    system('Khách xác nhận gửi phòng 302, bốn khách, xe bảy chỗ và ghi chú hai vali lớn. Concierge liên hệ theo thông tin của phòng.', 'The guest confirms room 302, four passengers, a seven-seater, and two large suitcases. Concierge uses the contact details linked to the room.', { stepTitle: 'Confirm taxi request' }),
    demoTicket('Concierge', 'Concierge', 'DEMO-TAXI'),
    staff('Concierge tiếp nhận và chuyển sang Đang gọi xe.', 'Concierge accepts the request and changes its status to Calling.'),
    staff('Sau khi có xe, Concierge cập nhật Gọi thành công và báo lại khách.', 'Once a car is arranged, Concierge records the successful booking and updates the guest.'),
    { ...askMore, key: 'finish' }, ...finish.slice(1)] },
  { key: 'taxi-seats', label: ['Taxi · Khách chỉ nêu số chỗ và yêu cầu thêm', 'Taxi · Seats and special requirements only'], stages: [...taxiStart,
    guest('Nhờ nhân viên đặt giúp một xe bảy chỗ có ghế trẻ em.', 'Could staff arrange a seven-seater with a child seat?'),
    system('Khách xác nhận yêu cầu xe bảy chỗ và ghế trẻ em cho phòng 302. Số khách để trống để Concierge xác nhận nếu cần.',
      'The guest confirms a seven-seater with a child seat for room 302. Passenger count is left open for Concierge to confirm if needed.', { stepTitle: 'Confirm taxi request' }),
    demoTicket('Concierge', 'Concierge', 'DEMO-TAXI'),
    staff('Concierge tiếp nhận và tìm xe phù hợp với yêu cầu.', 'Concierge accepts and looks for a car that meets the requirements.'), ...finish] },
  { key: 'hotel-information', label: ['Hỏi thông tin khách sạn', 'Hotel information'], stages: [arrival, greeting,
    guest('Khách sạn mấy giờ trả phòng?', 'What time is check-out?'),
    robot('Quý khách vui lòng trả phòng trước 12 giờ trưa. Nếu cần trả muộn, quý khách có thể hỏi Lễ tân.', 'Check-out is before noon. If you need a late check-out, please ask Front Desk.'), ...finish] },
  { key: 'recommendation', label: ['Gợi ý dịch vụ', 'Service recommendation'], stages: [arrival, greeting,
    guest('Tối nay tôi muốn ăn ở khách sạn, bạn gợi ý ở đâu?', 'Where would you recommend dining at the hotel tonight?'),
    robot('Khách sạn phục vụ gọi món tại phòng 24 giờ. Quý khách có thể xem thực đơn trên màn hình trong phòng.', 'In-room dining is available 24 hours. You can browse the menu on the screen in your room.'), ...finish] },
  { key: 'directions', label: ['Chỉ đường bằng mã QR', 'Directions by QR'], stages: [arrival, greeting,
    guest('Chỉ đường đến khu spa giúp tôi.', 'Could you show me how to get to the spa?'),
    robot('Đây là đường đến khu spa. Quý khách có thể quét mã QR để mở chỉ đường trên điện thoại.', 'Here is the route to the spa. Scan the QR code to open the directions on your phone.', { destination: 'spa' }),
    ...finish] },
  { key: 'status', label: ['Tra cứu tiến độ yêu cầu', 'Check request status'], stages: [arrival, greeting,
    guest('Yêu cầu sửa điều hòa của tôi đang đến đâu?', 'What is the status of my AC repair request?'), ...verifyRoom,
    robot('Phiếu sửa điều hòa DEMO-01 của phòng 302 đã được kỹ thuật tiếp nhận và đang xử lý.', 'Maintenance has accepted AC repair ticket DEMO-01 for room 302. It is in progress.', { ticket: 'DEMO-01' }), ...finish] },
  { key: 'staff-request', label: ['Khách yêu cầu nói chuyện với nhân viên', 'Guest requests a staff call'], stages: [arrival, greeting,
    guest('Tôi cần nói chuyện với nhân viên.', 'I would like to speak to a staff member.'), ...waitForCall, ...bilingualCall, ...finish] },
  { key: 'staff-expression', label: ['Robot nhận thấy khách không hài lòng', 'Robot detects dissatisfaction'], stages: [arrival, greeting,
    guest('Tôi vẫn chưa tìm thấy đồ của mình.', 'I still cannot find my bag.'),
    system('Robot phát hiện nét mặt không hài lòng trong phiên tương tác.', 'The robot detects a dissatisfied expression during the conversation.', { stepTitle: 'Detect dissatisfaction' }),
    robot('Quý khách có muốn tôi kết nối với nhân viên để hỗ trợ thêm không?', 'Would you like me to connect you with staff for more help?'),
    guest('Có, kết nối giúp tôi.', 'Yes, please.'), ...waitForCall, ...bilingualCall, ...finish] },
  { key: 'pin-retry', label: ['Nhập sai PIN và thử lại', 'Incorrect PIN and retry'], stages: [arrival, greeting,
    guest('Nhờ mang thêm khăn lên phòng.', 'Please bring extra towels to my room.'),
    roomPrompt, roomEntry, pin(true),
    robot('Mã PIN chưa đúng. Vui lòng nhập lại mã PIN.', 'That PIN is incorrect. Please try again.'),
    pin(), verified, demoTicket(...roomService), claim(...roomService), ...finish] },
  { key: 'repair-duplicate', label: ['Báo thêm triệu chứng cùng thiết bị', 'Report another symptom on the same equipment'], stages: [arrival, greeting,
    guest('Điều hòa phòng tôi còn phát ra tiếng kêu.', 'The AC in my room is also making noise.'), ...verifyRoom,
    system('Đã có phiếu DEMO-01 cho điều hòa phòng 302. Triệu chứng mới được ghi vào phiếu đang mở.',
      'Ticket DEMO-01 already covers the AC in room 302. The new symptom is added to the open ticket.', { ticket: 'DEMO-01' }),
    ...finish] },
  { key: 'more-requests', label: ['Hai yêu cầu trong cùng một phiên', 'Two requests in one session'], stages: [arrival, greeting,
    guest('Mang thêm hai khăn tắm lên cho tôi.', 'Can you send up two extra towels?'), ...verifyRoom,
    demoTicket(...roomService, 'DEMO-01'), claim(...roomService), askMore,
    guest('Cửa ban công phòng tôi khó đóng, báo kỹ thuật giúp tôi.', 'My balcony door is hard to close. Could you let Maintenance know?'),
    system('Robot dùng phiên phòng 302 còn hiệu lực và xác nhận nội dung sự cố.', 'The robot uses the still-valid session for room 302 and confirms the issue.', { stepTitle: 'Confirm request details' }),
    demoTicket(...maintenance, 'DEMO-02'), claim(...maintenance), ...finish] },
];

function interactionWaypoint(key) {
  if (key.startsWith('taxi') || key.startsWith('luggage_')) return 'MAIN_ENTRANCE';
  if (['food', 'recommendation', 'lost-found'].includes(key)) return 'LOBBY_LOUNGE';
  if (['hotel-information', 'directions', 'staff-request', 'staff-expression', 'room_move', 'status'].includes(key)) return 'FRONT_DESK';
  return 'CENTRAL_LOBBY';
}

// Older saved scenarios use individual guest/staff nodes. Move them onto the
// robot step's outgoing link so dialogue plays only on the branch that uses it.
function groupGuestConversation(workflow, language) {
  const { steps } = explicitLinks(workflow);
  const byId = new Map(steps.map((step) => [step.step_id, step]));
  const isConversation = ({ params: { guest_settings: { actor, action } } }) =>
    (actor === 'guest' && ['dialogue', 'message', 'room'].includes(action))
    || (actor === 'staff' && ['dialogue', 'message'].includes(action));
  const retained = steps.filter((step) => !isConversation(step));
  const follow = (target) => {
    const lines = [];
    const seen = new Set();
    while (byId.has(target) && isConversation(byId.get(target))) {
      if (seen.has(target)) return { target: FLOW_END, lines };
      seen.add(target);
      const { guest_scene: { actor, text, room }, next_step_id } = byId.get(target).params;
      lines.push({ actor, text, ...(room && { room }) });
      target = next_step_id;
    }
    return { target, lines };
  };
  const entry = follow(steps[0]?.step_id);
  if (!retained.length && steps.length) {
    const first = steps[0];
    return { ...workflow, steps: [{
      ...first, type: 'COMMUNICATE', title: formatRobotControlText(language, 'Receive guest input'), params: {
        guest_settings: { ...first.params.guest_settings, action: 'dialogue', actor: 'system', timeout_sec: 0 },
        guest_scene: { actor: 'system', activity: 'listening', text: formatRobotControlText(language, 'The robot listens to the guest.') },
        guest_conversation: { next: entry.lines }, next_step_id: FLOW_END,
      },
    }] };
  }
  return {
    ...workflow,
    steps: retained.map((step) => {
      const params = { ...step.params };
      const conversation = { ...params.guest_conversation };
      if (step.step_id === entry.target && entry.lines.length) {
        conversation.before = [...entry.lines, ...(conversation.before || [])];
      }
      const rewrite = (key, target) => {
        const link = follow(target);
        if (link.lines.length) conversation[key] = [...(conversation[key] || []), ...link.lines];
        return link.target;
      };
      if (step.type === 'CHOICE') {
        params.options = params.options.map((option) => ({
          ...option, next_step_id: rewrite(`option:${option.id}`, option.next_step_id),
        }));
        params.timeout_next_step_id = rewrite('timeout', params.timeout_next_step_id);
        params.cancel_next_step_id = rewrite('cancel', params.cancel_next_step_id);
      } else {
        params.next_step_id = rewrite('next', params.next_step_id);
      }
      // A previously saved feedback step may still identify its actor as the guest.
      if (['guest', 'staff'].includes(params.guest_settings.actor)) {
        params.guest_settings = { ...params.guest_settings, actor: 'system' };
        params.guest_scene = { ...params.guest_scene, actor: 'system' };
      }
      params.guest_conversation = conversation;
      return { ...step, params };
    }).sort((a, b) => Number(b.step_id === entry.target) - Number(a.step_id === entry.target)),
  };
}

export function buildGuestJourneys(language, copies = {}) {
  const index = language === 'VI' ? 0 : 1;
  const locale = index ? 'en' : 'vi';
  const translate = (key) => formatRobotControlText(language, key);
  return journeys.map(({ key, label, stages }) => {
    const id = `guest-demo-${key}`;
    const copy = copies[id];
    const defaultSteps = stages.map(({ key: stageKey, text, choices, next, ...stage }, stepIndex) => {
      const stepId = `${key}-${stageKey || stepIndex + 1}`;
      return {
        step_id: stepId,
        type: choices ? 'CHOICE' : 'SHOW',
        title: text[index],
        params: {
          ...(next && { next_step_id: `${key}-${next}` }),
          ...(choices && { options: choices.map(({ id: optionId, label: choiceLabel }) => ({
            id: optionId, label: choiceLabel[index], next_step_id: `${key}-${optionId}`,
          })) }),
          guest_scene: { ...stage, text: text[index] },
        },
      };
    });
    const defaultsById = new Map(defaultSteps.map((step) => [step.step_id, step]));
    return groupGuestConversation({
      id,
      name: copy?.name?.[locale] || label[index],
      description: index ? 'Guest interaction simulation' : 'Mô phỏng tương tác với khách',
      guestDemo: true,
      simulationWaypoint: interactionWaypoint(key),
      steps: (copy?.order || [...defaultsById.keys()]).map((stepId) => {
        const defaults = defaultsById.get(stepId);
        const edited = copy?.steps?.[stepId];
        const line = edited?.text?.[locale] || defaults?.params.guest_scene.text || '';
        const params = defaults?.params || {};
        const defaultSettings = guestStepSettings(params.guest_scene, Boolean(params.options));
        const settings = edited?.settings || defaultSettings;
        const scene = configureGuestScene(settings, params.guest_scene, line);
        const savedTitle = edited?.title?.[locale];
        const defaultTitle = guestStepName(settings, {
          ...scene, stepTitle: settings.action === defaultSettings.action ? params.guest_scene?.stepTitle : undefined,
        }, translate);
        const legacyArrivalTitle = scene.activity === 'approaching' && savedTitle === translate('Guest approaches');
        const legacyPinTitle = settings.action === 'pin' && savedTitle === translate('Enter demo PIN');
        const title = !savedTitle || legacyArrivalTitle || legacyPinTitle ? defaultTitle : savedTitle;
        const links = copy?.order && edited ? {
          next_step_id: edited.next_step_id,
          timeout_next_step_id: edited.timeout_next_step_id,
          cancel_next_step_id: edited.cancel_next_step_id,
          ui_position: edited.position,
        } : {};
        const optionIds = settings.action !== 'choice' ? [] : edited?.settings
          ? Object.keys(edited.choices || {}) : (params.options || []).map((option) => option.id);
        return {
          step_id: stepId,
          type: GUEST_ACTIONS[settings.action].type,
          title,
          params: {
            ...params,
            ...links,
            options: optionIds.map((id) => {
              const option = params.options?.find((item) => item.id === id);
              return {
                id,
                label: edited?.choices?.[id]?.[locale] || option?.label || id,
                next_step_id: copy?.order ? edited?.choice_targets?.[id] || 'END' : option?.next_step_id,
              };
            }),
            timeout_sec: settings.timeout_sec,
            guest_settings: settings,
            guest_scene: scene,
            guest_conversation: Object.fromEntries(Object.entries(edited?.conversation || {}).map(([key, lines]) => [
              key, lines.map((entry) => ({ ...entry, text: entry.text[locale] })),
            ])),
          },
        };
      }),
    }, language);
  });
}

export function guestScenarioCopy(vi, en) {
  return {
    name: { vi: vi.name, en: en.name },
    steps: Object.fromEntries(vi.steps.map((step, index) => [step.step_id, {
      title: { vi: step.title, en: en.steps[index].title },
      text: { vi: step.params.guest_scene.text, en: en.steps[index].params.guest_scene.text },
      choices: Object.fromEntries((step.params.options || []).map((option, optionIndex) => [
        option.id, { vi: option.label, en: en.steps[index].params.options[optionIndex].label },
      ])),
      conversation: Object.fromEntries(Object.entries(step.params.guest_conversation).map(([key, lines]) => [
        key, lines.map((line, lineIndex) => ({
          ...line, text: { vi: line.text, en: en.steps[index].params.guest_conversation[key][lineIndex].text },
        })),
      ])),
    }])),
  };
}

export function serializeGuestScenario(workflow, copy) {
  const { steps } = explicitLinks(workflow);
  return {
    name: copy.name,
    order: steps.map((step) => step.step_id),
    steps: Object.fromEntries(steps.map(({ step_id: id, params }) => [id, {
      ...copy.steps[id],
      conversation: Object.fromEntries(Object.entries(copy.steps[id].conversation || {}).map(([key, lines]) => [
        key, lines.map((line) => ({ ...line, room: line.room || undefined })),
      ])),
      settings: params.guest_settings,
      next_step_id: params.next_step_id,
      timeout_next_step_id: params.timeout_next_step_id,
      cancel_next_step_id: params.cancel_next_step_id,
      choice_targets: Object.fromEntries((params.options || []).map((option) => [option.id, option.next_step_id])),
      position: params.ui_position,
    }])),
  };
}
