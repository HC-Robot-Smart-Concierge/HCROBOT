// Doi ma loi ky thuat cua robot (encoder, drive_block, Nav2/AMCL...) thanh cau de hieu cho nguoi
// van hanh. Ma goc van giu lai o dong "Chi tiet ky thuat" de dev tra log.

const WHEEL_VI = {
  M1: 'bánh trước-trái',
  M2: 'bánh sau-trái',
  M3: 'bánh trước-phải',
  M4: 'bánh sau-phải',
};

const SIDE_PAIR_VI = {
  M1_M2: 'bên trái',
  M3_M4: 'bên phải',
};

const SIDE_VI = { 'trước': 'phía trước', sau: 'phía sau', 'trái': 'bên trái', 'phải': 'bên phải' };

/** encoder_fault (vd "ENCODER_M1_IMPOSSIBLE_SPEED (+1.30 m/s)") -> { title, hint }. */
export function friendlyEncoderFault(fault) {
  const text = String(fault || '');
  const speed = text.match(/^ENCODER_(M[1-4])_IMPOSSIBLE_SPEED/);
  if (speed) {
    return {
      title: `Cảm biến ${WHEEL_VI[speed[1]]} báo tốc độ bất thường`,
      hint: 'Robot tạm ngưng tự đi để tránh lạc vị trí. Kiểm tra dây cảm biến ở bánh này, rồi đặt lại vị trí robot trên bản đồ.',
    };
  }
  const pair = text.match(/^ENCODER_(M[1-4])_(M[1-4])_DISAGREEMENT/);
  if (pair) {
    const side = SIDE_PAIR_VI[`${pair[1]}_${pair[2]}`] || 'cùng bên';
    return {
      title: `Hai bánh ${side} quay lệch nhau`,
      hint: 'Có thể một bánh bị trượt, kẹt hoặc lỏng dây cảm biến. Kiểm tra bánh xe, rồi đặt lại vị trí robot trên bản đồ.',
    };
  }
  if (text.startsWith('ENCODER_SAMPLE_TIME_INVALID')) {
    return {
      title: 'Tín hiệu bánh xe đến không đều',
      hint: 'Kết nối tới robot đang chập chờn. Kiểm tra Wi-Fi, đợi vài giây rồi đặt lại vị trí robot trên bản đồ.',
    };
  }
  if (text.startsWith('ENCODER_NONFINITE_TICKS') || text.startsWith('ENCODER_MISSING_OR_INVALID_CHANNEL')) {
    return {
      title: 'Robot không đọc được cảm biến bánh xe',
      hint: 'Kiểm tra dây cảm biến bánh xe và bo mạch điều khiển bánh (ESP32), rồi đặt lại vị trí robot.',
    };
  }
  return {
    title: 'Cảm biến bánh xe chưa ổn định',
    hint: 'Đợi vài giây cho tín hiệu ổn định. Nếu vẫn báo lỗi, kiểm tra dây cảm biến bánh xe.',
  };
}

// "siêu âm trái 11 cm (cần > 15 cm)" -> "bên trái còn 11 cm (cần hơn 15 cm)"
function friendlySonarText(message) {
  return String(message || '')
    .replace(/^Pi chặn [^:]*:\s*/, '')
    .replace(/siêu âm (trước|sau|trái|phải) không đo được/g, (_, s) => `cảm biến ${SIDE_VI[s]} không đo được`)
    .replace(/siêu âm (trước|sau|trái|phải) (\d+) cm \(cần > (\d+) cm\)/g,
      (_, s, v, need) => `${SIDE_VI[s]} chỉ còn ${v} cm (cần hơn ${need} cm)`)
    .replace(/\.$/, '');
}

/** drive_block tu bridge (hoac block encoder) -> { title, hint, detail, tech }. */
export function friendlyDriveBlock(block) {
  if (!block) return null;
  const tech = [block.code, block.message, block.detail ? `Pi: ${block.detail}` : '']
    .filter(Boolean).join(' · ');
  const out = (title, hint, detail = '') => ({ title, hint, detail, tech });
  switch (block.code) {
    case 'ENCODER_INVALID': {
      const f = friendlyEncoderFault(block.fault);
      return out(f.title, f.hint);
    }
    case 'NO_ENCODER':
      return out('Robot mất tín hiệu bánh xe',
        'Robot không biết mình có đang chạy hay không nên đã dừng. Kiểm tra bo mạch bánh xe (ESP32) và chương trình trên robot.');
    case 'NO_PI_STATUS':
      return out('Mất liên lạc với robot',
        'Kiểm tra robot đã bật, chương trình điều khiển đang chạy và cùng mạng Wi-Fi với máy tính.');
    case 'PI_BLOCK_FORWARD':
      return out('Phía trước có vật cản quá gần',
        'Bấm DỪNG rồi lái lùi ra, hoặc chọn điểm đến/đường đi khác.', friendlySonarText(block.message));
    case 'PI_BLOCK_BACKWARD':
      return out('Phía sau có vật cản quá gần',
        'Bấm DỪNG rồi lái tiến ra, hoặc dọn vật phía sau robot.', friendlySonarText(block.message));
    case 'PI_BLOCK_TURN':
      return out('Không đủ chỗ để xoay',
        'Bấm DỪNG, lái tay tiến hoặc lùi ra chỗ rộng rồi chọn lại điểm đến. Nên đặt điểm đến cách tường/vật ít nhất 25 cm.',
        friendlySonarText(block.message));
    case 'PI_IDLE':
      return out('Robot không nhận được lệnh chạy',
        'Lệnh từ máy tính không tới được robot (mạng chập chờn). Kiểm tra Wi-Fi rồi thử lái tay một chút.');
    case 'NOT_ROLLING':
      return out('Bánh xe quay không nổi',
        'Có thể bánh bị kẹt hoặc vướng vật dưới gầm. Bấm DỪNG, kiểm tra bánh xe rồi thử lại.');
    default:
      return out(block.message || 'Robot đang dừng', block.hint || '');
  }
}

/** Ly do dinh vi tu localization_manager (robot) -> bo bot thuat ngu. */
export function friendlyLocalizationReason(reason) {
  return String(reason || '')
    .replace('AMCL chưa đủ chắc chắn (độ phân tán vị trí còn lớn)', 'robot chưa đủ chắc chắn về vị trí')
    .replace('Chưa nhận LiDAR (/scan): kiểm tra Pi/RPLiDAR và bridge.',
      'Chưa nhận dữ liệu cảm biến quét: kiểm tra robot đã bật và kết nối mạng.')
    .replace('chưa đánh giá được LiDAR/TF', 'chưa so được dữ liệu quét với bản đồ')
    .replace(/trên Web/g, 'trên bản đồ')
    .replace(/LiDAR/g, 'cảm biến quét');
}
