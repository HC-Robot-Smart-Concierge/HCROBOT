import React from 'react';

/**
 * RobotFace Component
 * Các trạng thái khuôn mặt của Robot:
 * - 'welcome': Mặt 2 mắt dọc không miệng, màu xám đậm, nháy mắt 2 lần liên tiếp chu kỳ tự nhiên (RT-02)
 * - 'listening': Mặt cười màu xám nhạt (2 mắt dọc + miệng cười cong) (RT-03)
 * - 'speaking': Mặt 2 mắt dọc + miệng hé bán nguyệt mấp máy (Đang phát giọng nói)
 * - 'processing': Vòng tròn 12 chấm loading dots xoay mờ dần (RT-04)
 * - 'sleeping': Mắt nhắm nằm ngang (RT-01: Snooze / Sleeping - Giữ nguyên không đổi)
 * - 'sad': Lông mày chùng và miệng mếu khi pin yếu
 */
export function normalizeEyeExpression(value) {
  if (!value) return null;
  const raw = String(value).trim().toLowerCase();
  if (!raw || raw === 'none') return null;
  if (raw === 'happy_smile' || raw === 'smile' || raw === 'welcome') return 'happy';
  if (raw === 'unhappy') return 'sad';
  if (raw === 'love' || raw === 'shy') return 'blush';
  if (raw === 'playful') return 'wink';
  if (raw === 'sing' || raw === 'singing') return 'musical';
  if (raw === 'excited' || raw === 'wow') return 'sparkle';
  if (raw === 'thinking') return 'curious';
  return raw;
}

const EYE_GAZE_PROFILES = {
  look_up: { eyes: 'translate(0px, -115px) scaleY(0.92)', glint: { dx: 0, dy: -22 }, faceClass: 'robot-face-lean-up' },
  look_left: { eyes: 'translate(-120px, -10px) scaleX(0.94)', glint: { dx: -20, dy: 0 }, faceClass: 'robot-face-lean-left' },
  look_right: { eyes: 'translate(120px, -10px) scaleX(0.94)', glint: { dx: 20, dy: 0 }, faceClass: 'robot-face-lean-right' },
  look_around: { animClass: 'robot-eyes-look-around', glint: { dx: 0, dy: -10 }, faceClass: '' },
  attentive: { eyes: 'translate(0px, -24px) scaleY(1.06)', glint: { dx: 0, dy: -8 }, faceClass: 'robot-face-curious-tilt' },
  curious: { eyes: 'translate(0px, -20px)', glint: { dx: 10, dy: -12 }, faceClass: 'robot-face-curious-tilt' },
  wink: { eyes: 'translate(0px, -8px)', glint: { dx: 0, dy: -8 }, faceClass: 'robot-face-wink-tilt' },
  sparkle: { eyes: 'translate(0px, -16px)', glint: { dx: 0, dy: -12 }, faceClass: 'robot-face-happy-bounce' },
};

// Both kiosk layouts keep the same spinner mounted while a wait cue plays.
export function RobotProcessing({ isEn, mobile = false }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 cursor-wait">
      <RobotFace
        mode="processing"
        size={mobile ? 'mobile' : null}
        className={mobile ? 'max-w-[90vw]' : 'max-h-[60dvh]'}
      />
      <div
        role="status"
        className="rounded-full border border-stone-700/80 bg-stone-900/90 px-4 py-1.5 text-xs font-semibold text-stone-100 shadow-lg"
      >
        {isEn ? 'Processing…' : 'Đang xử lý…'}
      </div>
    </div>
  );
}

export const RobotFace = ({
  mode = 'welcome',
  compact = false,
  size = null,
  isSpeakingActive = false,
  eyeExpression = null,
  className = '',
}) => {
  const normalizedEye = normalizeEyeExpression(eyeExpression);
  const isListening = mode === 'listening';
  const isSpeaking = mode === 'speaking';
  const isProcessing = mode === 'processing';
  const isSad = mode === 'sad' || normalizedEye === 'sad';
  const isBlush = normalizedEye === 'blush';
  const isMusical = normalizedEye === 'musical';
  const isHappy = mode === 'happy' || mode === 'smile' || normalizedEye === 'happy' || isBlush || isMusical;
  const isMiniSize = size === 'mini' || size === 'avatar';
  const isMobileSize = size === 'mobile' && !isMiniSize;
  const isCompactSize = compact && !isMobileSize && !isMiniSize;

  // Biểu cảm mắt linh hoạt: hỗ trợ truyền qua eyeExpression prop hoặc trực tiếp qua mode
  const activeEye = normalizedEye && !['happy', 'sad', 'blush', 'musical'].includes(normalizedEye)
    ? normalizedEye
    : (['look_up', 'look_left', 'look_right', 'look_around', 'attentive', 'curious', 'wink', 'sparkle'].includes(mode) ? mode : null);

  const resolvedExpression = isBlush
    ? 'blush'
    : isMusical
      ? 'musical'
      : activeEye || (isHappy ? 'happy' : isSad ? 'sad' : 'none');

  const isWelcome = (mode === 'welcome' || isHappy || activeEye !== null) && !isListening && !isSpeaking;

  // 1. Sleeping Mode (Snooze - Giữ nguyên không đổi theo chỉ đạo của ông chủ)
  if (mode === 'sleeping') {
    return (
      <div className={`relative flex items-center justify-center transition-all duration-500 select-none ${isMiniSize ? 'w-8 h-8' : isCompactSize ? 'py-4 px-2 min-h-[116px]' : isMobileSize ? 'py-4 px-2 min-h-[140px]' : 'py-12 px-6 min-h-[180px]'} ${className}`}>
        <div className={`relative z-10 flex items-center justify-center transition-all duration-500 ${isMiniSize ? 'gap-2' : isCompactSize ? 'gap-8' : isMobileSize ? 'gap-12' : 'gap-20'}`}>
          <div className={`${isMiniSize ? 'w-[10px] h-[3px]' : isCompactSize ? 'w-[105px] h-[6px]' : isMobileSize ? 'w-[135px] h-[7px]' : 'w-[170px] h-[8px]'} bg-stone-600/70 rounded-full transition-all duration-500 translate-y-1 shadow-sm`} />
          <div className={`${isMiniSize ? 'w-[10px] h-[3px]' : isCompactSize ? 'w-[105px] h-[6px]' : isMobileSize ? 'w-[135px] h-[7px]' : 'w-[170px] h-[8px]'} bg-stone-600/70 rounded-full transition-all duration-500 translate-y-1 shadow-sm`} />
        </div>
      </div>
    );
  }

  // 2. Processing Mode (Loading dots spinner xoay mờ dần - Kích thước to đồng bộ với các trạng thái khác)
  if (isProcessing) {
    const spinnerSize = isMiniSize ? 28 : isCompactSize ? 170 : isMobileSize ? 260 : 420;
    const dotsCount = 12;
    const center = 100;
    const radius = 70;
    const dotRadius = 9;

    const sizeClass = isMiniSize
      ? 'w-8 h-8 sm:w-9 sm:h-9'
      : isCompactSize 
        ? 'w-[170px] h-[170px]' 
        : isMobileSize 
          ? 'w-[280px] h-[280px] sm:w-[340px] sm:h-[340px] max-h-[65vh]' 
          : 'w-[440px] h-[440px] sm:w-[500px] sm:h-[500px] md:w-[580px] md:h-[580px] lg:w-[640px] lg:h-[640px]';

    return (
      <div 
        className={`relative flex flex-col items-center justify-center select-none ${sizeClass} ${className}`}
        data-testid="robot-face-processing"
      >
        <svg 
          viewBox="0 0 200 200" 
          width={spinnerSize} 
          height={spinnerSize} 
          className="animate-spin text-[#4E4A42]"
          style={{ animationDuration: '1.1s' }}
        >
          {Array.from({ length: dotsCount }).map((_, i) => {
            const angle = (i * 30 * Math.PI) / 180;
            const cx = center + radius * Math.cos(angle);
            const cy = center + radius * Math.sin(angle);
            const opacity = Math.max(0.12, (i + 1) / dotsCount);
            return (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={dotRadius}
                fill="currentColor"
                fillOpacity={opacity}
              />
            );
          })}
        </svg>
      </div>
    );
  }

  // 3. Màu sắc: Trạng thái Lắng nghe dùng xám nhạt #B3A897 nháy chậm; Happy và Speaking giữ nét đậm #4E4A42 để biểu cảm rõ ràng
  const isSlowPulsing = isListening;
  const color = isSlowPulsing ? '#B3A897' : '#4E4A42';
  const showSmileMouth = (isListening || isHappy) && !isSpeaking;
  const sizeClass = isMiniSize
    ? 'w-8 h-8 sm:w-9 sm:h-9'
    : isCompactSize 
      ? 'w-[170px] h-[170px]' 
      : isMobileSize 
        ? 'w-[280px] h-[280px] sm:w-[340px] sm:h-[340px] max-h-[65vh]' 
        : 'w-[440px] h-[440px] sm:w-[500px] sm:h-[500px] md:w-[580px] md:h-[580px] lg:w-[640px] lg:h-[640px]';

  // Xác định transform cho mắt & chuyển động đầu theo biểu cảm
  const gazeProfile = activeEye ? EYE_GAZE_PROFILES[activeEye] : null;
  let eyesTransform = gazeProfile?.eyes || (isHappy ? 'translate(0px, -12px)' : 'translate(0px, 0px)');
  let eyesAnimationClass = gazeProfile?.animClass || '';
  const glintOffset = gazeProfile?.glint || { dx: 0, dy: 0 };
  const faceMotionClass = isMiniSize
    ? ''
    : isMusical
      ? 'robot-face-musical-sway'
      : gazeProfile?.faceClass
        ? gazeProfile.faceClass
        : isHappy
          ? 'robot-face-happy-bounce'
          : '';
  const showBlushCheeks = isBlush || (!isMiniSize && isHappy && !isListening);

  return (
    <div
      className={`relative flex items-center justify-center select-none transition-all duration-300 ${sizeClass} ${className}`}
      data-testid={`robot-face-${mode}`}
      data-eye-expression={resolvedExpression}
    >
      <style>{`
        @keyframes robotBlinkTwice {
          0%, 55%, 65%, 75%, 100% {
            transform: scaleY(1);
          }
          58% {
            transform: scaleY(0.08);
          }
          70% {
            transform: scaleY(0.08);
          }
        }
        @keyframes robotTalkingMouth {
          0%, 100% {
            transform: scaleY(1) scaleX(1);
          }
          50% {
            transform: scaleY(1.22) scaleX(1.04);
          }
        }
        @keyframes robotLookAround {
          0%, 100% {
            transform: translate(0px, 0px);
          }
          20% {
            transform: translate(-120px, -18px);
          }
          45% {
            transform: translate(120px, -18px);
          }
          70% {
            transform: translate(0px, -115px);
          }
          85% {
            transform: translate(0px, -115px);
          }
        }
        .robot-blink-left {
          transform-box: fill-box;
          transform-origin: center;
          -webkit-transform-origin: 261px 500px;
          animation: robotBlinkTwice 4.2s infinite ease-in-out;
          will-change: transform;
        }
        .robot-blink-right {
          transform-box: fill-box;
          transform-origin: center;
          -webkit-transform-origin: 739px 500px;
          animation: robotBlinkTwice 4.2s infinite ease-in-out;
          will-change: transform;
        }
        .robot-talking-mouth {
          transform-origin: 500px 760px;
          animation: robotTalkingMouth 0.35s infinite ease-in-out;
        }
        .robot-eyes-look-around {
          animation: robotLookAround 2.6s infinite ease-in-out;
        }
        .robot-mouth-transition {
          transform-origin: 500px 760px;
          transition: opacity 0.45s cubic-bezier(0.34, 1.4, 0.64, 1),
                      transform 0.45s cubic-bezier(0.34, 1.4, 0.64, 1),
                      stroke 0.3s ease;
        }
        .robot-eyes-group {
          transform-origin: 500px 500px;
          transition: transform 0.42s cubic-bezier(0.34, 1.3, 0.64, 1);
        }
        @keyframes robotHappyBounce {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          35% { transform: translateY(-14px) rotate(-1.5deg); }
          70% { transform: translateY(4px) rotate(1.5deg); }
        }
        @keyframes robotMusicalSway {
          0%, 100% { transform: translateY(0px) rotate(-4deg); }
          25% { transform: translateY(-16px) rotate(0deg); }
          50% { transform: translateY(0px) rotate(4deg); }
          75% { transform: translateY(-14px) rotate(0deg); }
        }
        @keyframes robotFloatNote {
          0%, 100% { transform: translateY(0px) scale(0.95); opacity: 0.7; }
          50% { transform: translateY(-24px) scale(1.08); opacity: 1; }
        }
        @keyframes robotSparklePulse {
          0%, 100% { transform: scale(0.9); opacity: 0.85; }
          50% { transform: scale(1.16); opacity: 1; }
        }
        .robot-face-happy-bounce {
          transform-origin: 500px 550px;
          animation: robotHappyBounce 1.8s infinite ease-in-out;
        }
        .robot-face-musical-sway {
          transform-origin: 500px 600px;
          animation: robotMusicalSway 1.6s infinite ease-in-out;
        }
        .robot-face-curious-tilt {
          transform: rotate(-5deg);
          transform-origin: 500px 550px;
          transition: transform 0.4s cubic-bezier(0.34, 1.4, 0.64, 1);
        }
        .robot-face-wink-tilt {
          transform: rotate(4deg) translateY(-6px);
          transform-origin: 500px 550px;
          transition: transform 0.35s cubic-bezier(0.34, 1.4, 0.64, 1);
        }
        .robot-face-lean-left {
          transform: rotate(-3.5deg) translateX(-10px);
          transform-origin: 500px 550px;
          transition: transform 0.4s ease-out;
        }
        .robot-face-lean-right {
          transform: rotate(3.5deg) translateX(10px);
          transform-origin: 500px 550px;
          transition: transform 0.4s ease-out;
        }
        .robot-face-lean-up {
          transform: translateY(-14px);
          transform-origin: 500px 550px;
          transition: transform 0.4s ease-out;
        }
        .robot-note-float {
          transform-box: fill-box;
          transform-origin: center;
          animation: robotFloatNote 1.5s infinite ease-in-out;
        }
        .robot-sparkle-star {
          transform-box: fill-box;
          transform-origin: center;
          animation: robotSparklePulse 1.1s infinite ease-in-out;
        }
      `}</style>

      <svg
        viewBox="0 0 1000 1000"
        className={`w-full h-full transition-colors duration-300 block ${isSlowPulsing ? 'animate-pulse' : ''} ${faceMotionClass}`}
        style={{ animationDuration: isSlowPulsing ? '2.5s' : undefined }}
      >
        {/* Nhóm hai mắt chuyển động theo biểu cảm - Tăng kích thước mắt to rõ, cân đối với mặt ngủ */}
        <g
          className={`robot-eyes-group ${eyesAnimationClass}`}
          style={{ transform: eyesAnimationClass ? undefined : eyesTransform }}
        >
          {isHappy ? (
            <g fill="none" stroke={color} strokeWidth="56" strokeLinecap="round" data-testid="robot-eyes-happy">
              <path d="M 175 545 Q 261 390 347 545" />
              <path d="M 653 545 Q 739 390 825 545" />
            </g>
          ) : activeEye === 'wink' ? (
            <g data-testid="robot-eyes-wink">
              {/* Mắt trái mở sáng cùng điểm phản quang */}
              <rect x="213" y="310" width="96" height="380" rx="32" ry="32" fill={color} />
              <circle cx="246" cy="390" r="18" fill="#FAF6EB" opacity="0.9" />
              {/* Mắt phải nháy tinh nghịch */}
              <path d="M 645 535 Q 739 420 833 535" fill="none" stroke={color} strokeWidth="54" strokeLinecap="round" />
            </g>
          ) : activeEye === 'sparkle' ? (
            <g data-testid="robot-eyes-sparkle">
              <rect x="213" y="310" width="96" height="380" rx="32" ry="32" fill={color} />
              <rect x="691" y="310" width="96" height="380" rx="32" ry="32" fill={color} />
              {/* Đốm sao lấp lánh bên trong hai mắt */}
              <path
                d="M 261 360 L 274 405 L 319 418 L 274 431 L 261 476 L 248 431 L 203 418 L 248 405 Z"
                fill="#FFF8E7"
                className="robot-sparkle-star"
              />
              <path
                d="M 739 360 L 752 405 L 797 418 L 752 431 L 739 476 L 726 431 L 681 418 L 726 405 Z"
                fill="#FFF8E7"
                className="robot-sparkle-star"
              />
            </g>
          ) : (
            <>
              {/* Mắt Trái */}
              <g
                className={`robot-eye-left ${isWelcome && !activeEye ? 'robot-blink-left' : ''}`}
                style={{
                  transformOrigin: '261px 500px',
                  transform: activeEye === 'curious' ? 'scaleY(1.08)' : undefined,
                }}
              >
                <rect
                  x="213"
                  y="310"
                  width="96"
                  height="380"
                  rx="32"
                  ry="32"
                  fill={color}
                  className="transition-all duration-300"
                />
                {!isMiniSize && activeEye && (
                  <circle
                    cx={261 + glintOffset.dx}
                    cy={385 + glintOffset.dy}
                    r="15"
                    fill="#FAF6EB"
                    opacity="0.85"
                  />
                )}
              </g>

              {/* Mắt Phải */}
              <g
                className={`robot-eye-right ${isWelcome && !activeEye ? 'robot-blink-right' : ''}`}
                style={{
                  transformOrigin: '739px 500px',
                  transform: activeEye === 'curious' ? 'scaleY(0.86)' : undefined,
                }}
              >
                <rect
                  x="691"
                  y="310"
                  width="96"
                  height="380"
                  rx="32"
                  ry="32"
                  fill={color}
                  className="transition-all duration-300"
                />
                {!isMiniSize && activeEye && (
                  <circle
                    cx={739 + glintOffset.dx}
                    cy={385 + glintOffset.dy}
                    r="15"
                    fill="#FAF6EB"
                    opacity="0.85"
                  />
                )}
              </g>
            </>
          )}
        </g>

        {/* Má hồng tinh tế khi vui vẻ / được khen (Blush & Happy) */}
        {showBlushCheeks && (
          <g data-testid="robot-cheeks-blush" opacity={isBlush ? 0.65 : 0.32}>
            <ellipse cx="145" cy="645" rx="58" ry="26" fill="#F29C9C" />
            <ellipse cx="855" cy="645" rx="58" ry="26" fill="#F29C9C" />
          </g>
        )}

        {/* Nốt nhạc nổi khi hát (Musical) */}
        {isMusical && !isMiniSize && (
          <g data-testid="robot-music-notes" fill={color}>
            <g className="robot-note-float">
              <circle cx="870" cy="275" r="22" />
              <rect x="884" y="170" width="12" height="105" rx="6" />
              <path d="M 886 172 L 945 190 L 945 216 L 886 198 Z" />
            </g>
            <g className="robot-note-float" style={{ animationDelay: '0.45s' }}>
              <circle cx="115" cy="255" r="18" />
              <rect x="126" y="170" width="10" height="85" rx="5" />
              <path d="M 128 170 L 170 184 L 170 205 L 128 190 Z" />
            </g>
          </g>
        )}

        {isSad && (
          <g fill="none" stroke={color} strokeWidth="30" strokeLinecap="round">
            <path d="M 185 270 Q 265 270 334 206 M 666 206 Q 735 270 815 270" />
            <path d="M 340 814 Q 500 688 660 814" className={isSpeakingActive ? 'robot-talking-mouth' : undefined} />
          </g>
        )}

        {/* Miệng Robot: Kích thước to rõ hơn, nụ cười và khẩu hình mở rộng cân xứng với khuôn mặt */}
        
        {/* 1. Miệng Listening / Happy (ẩn khi đang nói để không đè lên miệng Speaking) */}
        <path
          d="M 280 730 Q 500 850 720 730"
          fill="none"
          stroke={color}
          strokeWidth="30"
          strokeLinecap="round"
          className="robot-mouth-transition"
          style={{
            transformOrigin: '500px 760px',
            opacity: showSmileMouth ? 1 : 0,
            transform: showSmileMouth
              ? 'scale(1) translateY(0)'
              : 'scale(0.6) translateY(24px)',
            pointerEvents: showSmileMouth ? 'auto' : 'none',
          }}
        />

        {/* 2. Miệng Speaking: Miệng hé bán nguyệt to rõ, mấp máy sinh động khi nói */}
        <path 
          d="M 290 740 L 710 740 Q 500 870 290 740 Z" 
          fill="none" 
          stroke={color} 
          strokeWidth="30" 
          strokeLinejoin="round" 
          strokeLinecap="round"
          className={`robot-mouth-transition ${isSpeakingActive ? 'robot-talking-mouth' : ''}`}
          style={{
            transformOrigin: '500px 760px',
            opacity: isSpeaking ? 1 : 0,
            transform: isSpeaking 
              ? 'scale(1) translateY(0)' 
              : 'scale(0.6) translateY(24px)',
            pointerEvents: isSpeaking ? 'auto' : 'none',
          }}
        />
      </svg>
    </div>
  );
};
