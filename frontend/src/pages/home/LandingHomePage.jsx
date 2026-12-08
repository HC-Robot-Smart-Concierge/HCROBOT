import React, { useState, useEffect, useRef } from 'react';
import { loginUser } from '../../services/authApi';
import { useLanguage } from '../../context/LanguageContext';
import { usePwaInstall } from '../../hooks/usePwaInstall';

const HERO_VIDEO_PLAYBACK_RATE = 0.4;

const HOME_COPY = {
  VI: {
    aboutNav: 'Giới Thiệu',
    policyNav: 'Chính Sách',
    downloadAppNav: 'Tải Ứng Dụng',
    appInstalledNav: 'Đã Cài App',
    loginNav: 'Đăng Nhập',
    heroEyebrow: 'ROBOT TỰ HÀNH THÔNG MINH',
    heroSubtitle:
      'Trợ lý Robot khách sạn tích hợp AI Voice, RAG Knowledge Base, Socket.IO Real-time & 2D SLAM LiDAR.',
    learnMoreBtn: 'Tìm hiểu thêm',
    specs: [
      { value: '360°', label: 'Quét SLAM LiDAR' },
      { value: '1080p', label: 'Camera Thị Giác' },
      { value: 'AI Voice', label: 'Giao Tiếp Đa Ngữ' },
      { value: '4WD', label: 'Khung Gầm 3 Tầng' },
    ],
    aboutTitle: 'Giới Thiệu Sản Phẩm HC-Robot',
    aboutHeading: 'Từ Nguyên Mẫu Phần Cứng Đến Trợ Lý Tự Hành',
    aboutBody:
      'HC-Robot là giải pháp Robot trợ lý thông minh toàn diện phục vụ trong môi trường khách sạn cao cấp. Hệ thống tự động tiếp nhận và điều phối các nghiệp vụ giao thức ăn tận phòng, buồng phòng, vận chuyển hành lý, bảo trì cơ sở hạ tầng và tương tác giọng nói tự nhiên với khách hàng thông qua trí tuệ nhân tạo AI đàm thoại đa ngôn ngữ.',
    aboutPhotoAlt: 'Nguyên mẫu phần cứng HC-Robot trong quá trình lắp ráp và hiệu chỉnh',
    storyEyebrow: 'Bối Cảnh & Câu Chuyện Phát Triển',
    storyHeading: 'Giải Quyết Bài Toán Vận Hành Thực Tế Tại Khách Sạn',
    storyPhotoAlt: 'Nguyên mẫu HC-Robot giai đoạn đầu với khung gầm thử nghiệm và mạch điều khiển',
    storyItems: [
      {
        title: 'Bối cảnh ngành khách sạn',
        points: [
          'Khách sạn hiện đại hướng tới trải nghiệm cá nhân hóa, tức thì và phục vụ 24/7.',
          'Giờ cao điểm check-in/check-out thường quá tải lễ tân bởi các yêu cầu lặp lại, đồng thời rào cản ngôn ngữ làm chậm giao tiếp với khách quốc tế.',
        ],
      },
      {
        title: 'Giới hạn của giải pháp hiện tại',
        points: [
          'Chatbot web/mobile truyền thống thiếu sự hiện diện vật lý ngay tại sảnh khách sạn.',
          'Không thể đón tiếp trực tiếp, dẫn đường đến tiện ích hay phối hợp liền mạch với nhân sự đang trực.',
        ],
      },
      {
        title: 'Mục tiêu cốt lõi của HC-Robot',
        points: [
          'Triển khai HC-Robot như một trợ lý concierge vật lý thông minh ngay tại sảnh.',
          'Kết hợp AI đàm thoại với cơ chế human-in-the-loop để hỗ trợ lễ tân, buồng phòng và concierge duy trì chất lượng phục vụ đồng nhất.',
        ],
      },
    ],
    pillarsEyebrow: 'Năng Lực Cốt Lõi',
    pillarsHeading: 'Trải Nghiệm Phục Vụ Thông Minh',
    pillars: [
      {
        index: '01',
        title: 'Di Chuyển Tự Hành An Toàn',
        desc: 'Tự động di chuyển trong sảnh và hành lang khách sạn, nhận diện không gian 360° và chủ động né tránh người đi lại hay vật cản an toàn.',
      },
      {
        index: '02',
        title: 'Trợ Lý Giọng Nói Đa Ngôn Ngữ',
        desc: 'Trò chuyện tự nhiên bằng nhiều ngôn ngữ, giải đáp tức thì thông tin phòng, tiện ích, thực đơn và dịch vụ cho khách lưu trú.',
      },
      {
        index: '03',
        title: 'Phục Vụ & Điều Phối Tức Thời',
        desc: 'Tiếp nhận yêu cầu đặt món, dọn phòng, hành lý hay bảo trì và chuyển thẳng tới đúng bộ phận nhân viên phụ trách theo thời gian thực.',
      },
      {
        index: '04',
        title: 'Kết Nối Lễ Tân & Bản Đồ QR',
        desc: 'Hỗ trợ gọi video trực tiếp với nhân viên lễ tân khi cần tư vấn riêng và tạo mã QR dẫn đường ngay trên điện thoại của khách.',
      },
    ],
    policyEyebrow: 'Chính Sách & Bản Quyền',
    policyHeading: 'Minh Bạch & Quyền Riêng Tư',
    policies: [
      {
        title: 'Chính Sách Quyền Riêng Tư',
        desc: 'Camera và micro trên robot chỉ dùng để quan sát đường đi an toàn và lắng nghe yêu cầu hỗ trợ của bạn ngay tại khách sạn. Mọi thông tin của khách hàng luôn được bảo mật và không chia sẻ ra bên ngoài.',
      },
      {
        title: 'Bản Quyền',
        desc: 'Bản quyền © 2026 thuộc về đội ngũ phát triển HC-Robot. Toàn bộ thiết kế robot, phần mềm vận hành và giao diện sử dụng đều do nhóm trực tiếp xây dựng.',
      },
    ],
    footerSub: 'Hệ thống Trợ lý Robot Khách sạn Thông minh • Bản quyền © 2026 HC-Robot',
    backToTop: 'Đầu trang',
    pwaModalTitle: 'Cài Đặt Ứng Dụng (PWA)',
    pwaModalClose: 'Đóng',
    pwaInstalledMsg: 'Ứng dụng HC-Robot đã được cài đặt và đang chạy ở chế độ độc lập trên thiết bị của bạn.',
    pwaGuideIntro: 'Trình duyệt hiện chưa bật hộp thoại cài đặt tự động. Bạn có thể cài đặt trên laptop hoặc điện thoại theo hướng dẫn:',
    pwaSteps: [
      'Laptop (Chrome / Edge): Nhấn biểu tượng Cài đặt (Install) ở góc phải thanh địa chỉ, hoặc Menu (⋮) -> Ứng dụng -> Cài đặt HC-Robot.',
      'Điện thoại Android (Chrome): Mở Menu (⋮) -> Cài đặt ứng dụng / Thêm vào Màn hình chính.',
      'iPhone / iPad / macOS (Safari): Nhấn nút Chia sẻ (Share) -> Thêm vào Màn hình chính (Add to Home Screen) hoặc Add to Dock.',
    ],
  },
  EN: {
    aboutNav: 'About',
    policyNav: 'Policy',
    downloadAppNav: 'Download App',
    appInstalledNav: 'App Installed',
    loginNav: 'Sign In',
    heroEyebrow: 'AUTONOMOUS CONCIERGE UNIT',
    heroSubtitle:
      'Autonomous hospitality robot powered by AI Voice, RAG Knowledge Base, Socket.IO Real-time & 2D SLAM LiDAR.',
    learnMoreBtn: 'Learn more',
    specs: [
      { value: '360°', label: 'SLAM LiDAR Scan' },
      { value: '1080p', label: 'Vision Camera' },
      { value: 'AI Voice', label: 'Multilingual Voice' },
      { value: '4WD', label: '3-Tier Chassis' },
    ],
    aboutTitle: 'About HC-Robot Platform',
    aboutHeading: 'From Hardware Prototype to Autonomous Concierge',
    aboutBody:
      'HC-Robot is an integrated autonomous assistant solution built for modern hospitality. The system coordinates room service delivery, housekeeping, bell services, facility maintenance, and natural multilingual voice interaction powered by conversational AI.',
    aboutPhotoAlt: 'HC-Robot hardware prototype during assembly and calibration',
    storyEyebrow: 'Context & Development Story',
    storyHeading: 'Bridging Physical Presence and Hospitality Operations',
    storyPhotoAlt: 'Early HC-Robot prototype stage with test chassis and motor controller',
    storyItems: [
      {
        title: 'Hospitality Industry Context',
        points: [
          'Modern hotels strive to deliver personalized, immediate, and 24/7 guest experiences.',
          'Peak check-in/check-out hours overwhelm front-desk staff with routine inquiries, while language barriers hinder communication with international guests.',
        ],
      },
      {
        title: 'Limitations of Current Solutions',
        points: [
          'Standard web/mobile chatbots lack physical presence in the hotel lobby.',
          'Existing bots cannot deliver on-site welcoming, navigate amenities, or collaborate seamlessly with on-duty hotel staff.',
        ],
      },
      {
        title: 'Our Core Objective',
        points: [
          'Deploy HC-ROBOT as an intelligent, physical concierge assistant in the hotel lobby.',
          'Integrate conversational AI with a human-in-the-loop mechanism supporting receptionists, housekeeping, and concierges.',
        ],
      },
    ],
    pillarsEyebrow: 'Core Capabilities',
    pillarsHeading: 'Smart Hospitality Experience',
    pillars: [
      {
        index: '01',
        title: 'Safe Autonomous Navigation',
        desc: 'Navigates hotel lobbies and corridors autonomously using 360° spatial awareness while safely avoiding guests and obstacles.',
      },
      {
        index: '02',
        title: 'Multilingual Voice Assistant',
        desc: 'Speaks naturally across multiple languages to answer room, amenity, and dining questions instantly for international guests.',
      },
      {
        index: '03',
        title: 'Instant Service Dispatch',
        desc: 'Routes room service orders, housekeeping, luggage, and maintenance requests straight to the right hotel team in real time.',
      },
      {
        index: '04',
        title: 'Live Staff & QR Wayfinding',
        desc: 'Connects guests with on-duty receptionists via live video call when needed and provides instant QR wayfinding maps on their phone.',
      },
    ],
    policyEyebrow: 'Policy & Copyright',
    policyHeading: 'Privacy & Ownership',
    policies: [
      {
        title: 'Privacy Policy',
        desc: 'On-board cameras and microphones are used solely to help the robot move safely and understand your requests at the hotel. Your personal information is kept private and never shared externally.',
      },
      {
        title: 'Copyright',
        desc: 'Copyright © 2026 HC-Robot Team. All robot designs, operating software, and user interfaces are created and owned by the HC-Robot development team.',
      },
    ],
    footerSub: 'Smart Hotel Concierge Robot System • Copyright © 2026 HC-Robot',
    backToTop: 'Back to top',
    pwaModalTitle: 'Install App (PWA)',
    pwaModalClose: 'Close',
    pwaInstalledMsg: 'HC-Robot is already installed and running in standalone mode on your device.',
    pwaGuideIntro: 'Your browser did not open the automatic install prompt. You can install the app on your laptop or phone directly:',
    pwaSteps: [
      'Desktop (Chrome / Edge): Click the Install icon on the right side of the address bar, or open Menu (⋮) -> Apps -> Install HC-Robot.',
      'Android (Chrome): Open Menu (⋮) -> Install app / Add to Home screen.',
      'iPhone / iPad / macOS (Safari): Tap Share -> Add to Home Screen or Add to Dock.',
    ],
  },
};

export const LandingHomePage = ({
  currentUser = null,
  isRobot = false,
  onNavigateToLogin = () => {},
  onNavigateToRobotDisplay = () => {},
  onLoginSuccess = null,
}) => {
  const { language, setLanguage } = useLanguage();
  const { canInstall, isStandalone, promptInstall } = usePwaInstall();
  const copy = HOME_COPY[language] || HOME_COPY.VI;

  // State cho Modal Đăng Nhập Robot & Hướng dẫn cài đặt PWA
  const [showRobotModal, setShowRobotModal] = useState(false);
  const [showPwaGuideModal, setShowPwaGuideModal] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [robotUsername, setRobotUsername] = useState('robot_01');
  const [robotPassword, setRobotPassword] = useState('123456');
  const [isLoading, setIsLoading] = useState(false);
  const [robotError, setRobotError] = useState(null);

  const pageContainerRef = useRef(null);
  const heroVideoRef = useRef(null);

  const applySlowPlayback = () => {
    if (heroVideoRef.current) {
      heroVideoRef.current.playbackRate = HERO_VIDEO_PLAYBACK_RATE;
    }
  };

  useEffect(() => {
    applySlowPlayback();
  }, []);

  useEffect(() => {
    const container = pageContainerRef.current;
    const handleScroll = () => {
      const scrollTop = container ? container.scrollTop : window.scrollY;
      setIsScrolled(scrollTop > 24);
    };
    container?.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container?.removeEventListener('scroll', handleScroll);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  const handleDownloadApp = async () => {
    if (isStandalone) {
      setShowPwaGuideModal(true);
      return;
    }
    if (canInstall) {
      try {
        const accepted = await promptInstall();
        if (!accepted) {
          setShowPwaGuideModal(true);
        }
      } catch {
        setShowPwaGuideModal(true);
      }
      return;
    }
    setShowPwaGuideModal(true);
  };

  const scrollToSection = (sectionId) => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const scrollToAbout = () => scrollToSection('about');
  const scrollToPolicy = () => scrollToSection('policy');

  const scrollToTop = () => {
    if (pageContainerRef.current) {
      pageContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Xử lý Đăng Nhập Tài Khoản Robot
  const handleRobotLoginSubmit = async (e) => {
    if (e) e.preventDefault();
    setIsLoading(true);
    setRobotError(null);

    const res = await loginUser(robotUsername, robotPassword);
    setIsLoading(false);

    if (res.success) {
      if (onLoginSuccess) {
        onLoginSuccess(res.user, res.targetDashboard);
      }
      setShowRobotModal(false);
      onNavigateToRobotDisplay();
    } else {
      setRobotError(
        language === 'VI'
          ? (res.error || 'Mật khẩu Robot không chính xác. Thử lại (Mặc định: 123456)')
          : (res.errorCode === 'NETWORK_ERROR'
              ? 'Unable to reach the authentication server. Please try again.'
              : 'Incorrect Robot password. Please try again (Default: 123456).')
      );
    }
  };

  return (
    <div ref={pageContainerRef} className="hc-page-container custom-scrollbar">
      {/* 1. Transparent Navbar */}
      <header
        className={`fixed top-0 left-0 right-0 z-30 mobile-safe-header pt-8 md:pt-0 transition-all duration-300 ${
          isScrolled
            ? 'bg-[#FAF6EB]/85 backdrop-blur-md border-b border-[#D3BF9C]'
            : 'bg-transparent border-b border-transparent'
        }`}
      >
        <div className="max-w-6xl mx-auto px-4 md:px-10 h-14 md:h-16 flex items-center justify-end">
          {/* Header Action Links: Chữ thuần túy phân cách bằng | */}
          <div className="flex items-center gap-2 sm:gap-3 text-[11px] sm:text-xs font-medium text-[#252823] whitespace-nowrap">
            <div className="flex items-center gap-1" role="group" aria-label="Language switch">
              <button
                type="button"
                onClick={() => setLanguage('VI')}
                className={`transition-colors cursor-pointer ${
                  language === 'VI' ? 'text-[#252823] font-bold' : 'text-stone-500 hover:text-[#252823]'
                }`}
              >
                VI
              </button>
              <span className="text-stone-500/70 select-none">/</span>
              <button
                type="button"
                onClick={() => setLanguage('EN')}
                className={`transition-colors cursor-pointer ${
                  language === 'EN' ? 'text-[#252823] font-bold' : 'text-stone-500 hover:text-[#252823]'
                }`}
              >
                EN
              </button>
            </div>

            <span className="text-stone-500/70 select-none">|</span>

            <button
              type="button"
              onClick={scrollToAbout}
              className="hover:text-[#252823] transition-colors cursor-pointer"
            >
              {copy.aboutNav}
            </button>

            <span className="text-stone-500/70 select-none">|</span>

            <button
              type="button"
              onClick={scrollToPolicy}
              className="hover:text-[#252823] transition-colors cursor-pointer"
            >
              {copy.policyNav}
            </button>

            <span className="text-stone-500/70 select-none">|</span>

            <button
              type="button"
              onClick={handleDownloadApp}
              className="hover:text-[#252823] transition-colors cursor-pointer"
            >
              {isStandalone ? copy.appInstalledNav : copy.downloadAppNav}
            </button>

            <span className="text-stone-500/70 select-none">|</span>

            <button
              type="button"
              onClick={currentUser ? (isRobot ? onNavigateToRobotDisplay : onNavigateToLogin) : onNavigateToLogin}
              className="hover:text-[#252823] font-semibold transition-colors cursor-pointer"
            >
              {currentUser ? (currentUser.full_name || currentUser.name) : copy.loginNav}
            </button>
          </div>
        </div>
      </header>

      {/* 2. Full-Screen Video Hero Section (Stacked cleanly on mobile PWA, side-by-side on desktop) */}
      <section className="relative w-full min-h-screen flex flex-col justify-start md:justify-between overflow-hidden bg-[#FAF6EB] pt-20 pb-8 md:py-0">
        <div
          className="order-2 md:order-none relative w-full my-2 md:my-0 md:absolute md:inset-0 flex items-center justify-center md:justify-end md:pr-[4%] pointer-events-none select-none"
        >
          <div
            className="relative w-[98%] sm:w-[88%] md:w-[74%] max-w-[1120px] aspect-video"
            style={{
              WebkitMaskImage:
                'linear-gradient(to right, transparent 0%, black 12%, black 90%, transparent 100%), linear-gradient(to bottom, transparent 0%, black 10%, black 90%, transparent 100%)',
              WebkitMaskComposite: 'source-in',
              maskImage:
                'linear-gradient(to right, transparent 0%, black 12%, black 90%, transparent 100%), linear-gradient(to bottom, transparent 0%, black 10%, black 90%, transparent 100%)',
              maskComposite: 'intersect',
            }}
          >
            <video
              ref={heroVideoRef}
              src="/videos/hc-robot-hero.mp4"
              autoPlay
              muted
              loop
              playsInline
              preload="auto"
              onLoadedMetadata={applySlowPlayback}
              onCanPlay={applySlowPlayback}
              onPlay={applySlowPlayback}
              className="w-full h-full object-contain"
              // Lift the video's beige backdrop to ivory; the page background #FAF6EB matches it.
              style={{ filter: 'brightness(1.15) saturate(0.6)' }}
            />
          </div>
        </div>

        {/* Unified Left Column: Logo, Hero Copy & Specs aligned beside the robot */}
        <div className="order-1 md:order-none relative z-10 max-w-6xl w-full mx-auto px-5 md:px-10 pt-2 md:pt-20 md:pb-14 md:flex-1 flex items-center">
          <div className="max-w-[340px] sm:max-w-[360px] text-left md:-mt-10">
            <div className="space-y-2.5">
              <img
                src="/hc-robot-logo.png"
                alt="HC-Robot Logo"
                className="w-20 h-20 sm:w-28 sm:h-28 md:w-36 md:h-36 object-contain"
              />
              <p className="text-[11px] font-bold tracking-[0.2em] uppercase text-stone-700">
                {copy.heroEyebrow}
              </p>
              <h2 className="text-4xl sm:text-5xl font-black tracking-tight text-[#252823] leading-[1.02]">
                HC-ROBOT
              </h2>
              <p className="text-xs sm:text-sm text-[#3A3D36] leading-relaxed font-medium">
                {copy.heroSubtitle}
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={scrollToAbout}
                  className="text-xs font-bold text-[#252823] border-b border-[#252823]/40 pb-0.5 hover:border-[#9E8055] transition-colors cursor-pointer bg-transparent"
                >
                  {copy.learnMoreBtn}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-8 gap-y-3 max-w-[280px] mt-6 md:mt-10">
              {copy.specs.map((spec) => (
                <div key={spec.label} className="space-y-0.5">
                  <div className="text-base sm:text-lg font-extrabold tracking-tight text-[#252823]">
                    {spec.value}
                  </div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-600">
                    {spec.label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Seamless bottom edge blend into #FAF6EB */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-b from-transparent to-[#FAF6EB] z-[5]"
        />
      </section>

      {/* 3. About Section (Split: Text Left, Photo Right) */}
      <main className="w-full bg-[#FAF6EB] border-t border-[#D3BF9C]">
        <div
          id="about"
          className="max-w-7xl mx-auto px-6 md:px-12 pt-24 pb-24 md:pt-44 md:pb-40 grid grid-cols-1 md:grid-cols-12 gap-10 md:gap-12 items-center scroll-mt-16"
        >
          <div className="md:col-span-5 space-y-4 text-left">
            <h3 className="hc-heading-section">
              {copy.aboutTitle}
            </h3>
            <h4 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#252823] leading-snug">
              {copy.aboutHeading}
            </h4>
            <p className="hc-text-body text-sm leading-relaxed text-[#4E4A42]">
              {copy.aboutBody}
            </p>
          </div>

          <div className="md:col-span-6 md:col-start-7">
            <div className="overflow-hidden border border-[#E0D0B4] bg-white shadow-aurora-lg">
              <img
                src="/images/robot/hc-robot-prototype.jpg"
                alt={copy.aboutPhotoAlt}
                className="w-full aspect-[4/3] object-cover object-center"
              />
            </div>
          </div>
        </div>

        {/* Story & Context Row (Split: Photo Left, Story Right) */}
        <div className="max-w-7xl mx-auto px-6 md:px-12 pb-24 md:pb-40 grid grid-cols-1 md:grid-cols-12 gap-10 md:gap-12 items-center">
          <div className="md:col-span-6 order-2 md:order-1">
            <div className="overflow-hidden border border-[#E0D0B4] bg-white shadow-aurora-lg">
              <img
                src="/images/robot/hc-robot-stage1.png"
                alt={copy.storyPhotoAlt}
                className="w-full aspect-[4/3] object-cover object-center"
              />
            </div>
          </div>

          <div className="md:col-span-5 md:col-start-8 space-y-5 text-left order-1 md:order-2">
            <div className="space-y-2">
              <h3 className="hc-heading-section">
                {copy.storyEyebrow}
              </h3>
              <h4 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#252823] leading-snug">
                {copy.storyHeading}
              </h4>
            </div>

            <div className="space-y-4">
              {copy.storyItems.map((section) => (
                <div key={section.title} className="space-y-1.5 border-l-2 border-[#9E8055]/70 pl-3.5">
                  <h5 className="text-xs font-extrabold uppercase tracking-wider text-[#252823]">
                    {section.title}
                  </h5>
                  <ul className="space-y-1 text-xs leading-relaxed text-[#4E4A42]">
                    {section.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 4. Minimalist Core Capabilities (4-column) */}
        <section className="max-w-7xl mx-auto px-6 md:px-12 pb-24 md:pb-40">
          <div className="pt-8 md:pt-10 space-y-10 border-t border-[#D3BF9C]">
            <div className="space-y-2 text-left">
              <h3 className="hc-heading-section">
                {copy.pillarsEyebrow}
              </h3>
              <h4 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#252823]">
                {copy.pillarsHeading}
              </h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 md:gap-10">
              {copy.pillars.map((pillar) => (
                <div
                  key={pillar.index}
                  className="rounded-2xl border border-[#D3BF9C] border-t-2 border-t-[#9E8055] bg-white/80 p-5 space-y-2 text-left shadow-aurora"
                >
                  <span className="text-[11px] font-mono font-bold text-stone-600 tracking-wider">
                    {pillar.index}
                  </span>
                  <h5 className="text-sm font-extrabold tracking-tight text-[#252823]">
                    {pillar.title}
                  </h5>
                  <p className="text-xs leading-relaxed text-[#4E4A42]">
                    {pillar.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 5. Minimalist Policy & Copyright Section */}
        <section id="policy" className="max-w-7xl mx-auto px-6 md:px-12 pb-24 md:pb-32 scroll-mt-16">
          <div className="pt-8 md:pt-10 space-y-8 border-t border-[#D3BF9C]">
            <div className="space-y-2 text-left">
              <h3 className="hc-heading-section">
                {copy.policyEyebrow}
              </h3>
              <h4 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#252823]">
                {copy.policyHeading}
              </h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 md:gap-12">
              {copy.policies.map((item) => (
                <div
                  key={item.title}
                  className="rounded-2xl border border-[#D3BF9C] border-t-2 border-t-[#9E8055] bg-white/80 p-5 space-y-2 text-left shadow-aurora"
                >
                  <h5 className="text-sm font-extrabold tracking-tight text-[#252823]">
                    {item.title}
                  </h5>
                  <p className="text-xs leading-relaxed text-[#4E4A42]">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* 3. Footer Minimalist */}
      <footer className="hc-footer">
        <div className="max-w-7xl mx-auto px-4 md:px-10 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-center sm:text-left">
            <p className="font-bold text-stone-800">
              HC-Robot Autonomous Concierge Platform
            </p>
            <p className="text-[11px] text-stone-500 mt-1">
              {copy.footerSub}
            </p>
          </div>

          <button
            type="button"
            onClick={scrollToTop}
            className="text-[11px] font-bold text-stone-700 hover:text-[#252823] transition-colors cursor-pointer bg-transparent shrink-0"
          >
            ↑ {copy.backToTop}
          </button>
        </div>
      </footer>


      {/* MODAL ĐĂNG NHẬP TÀI KHOẢN ROBOT */}
      {showRobotModal && (
        <div className="hc-modal-overlay animate-fadeIn">
          <div className="hc-modal-box space-y-5">
            <button
              onClick={() => setShowRobotModal(false)}
              className="absolute top-4 right-4 px-2 py-1 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 text-xs font-bold transition-colors cursor-pointer"
            >
              Đóng
            </button>

            <div className="border-b border-[#E8DCC6] pb-3 flex items-center gap-3">
              <img
                src="/hc-robot-logo.png"
                alt="HC-Robot Logo"
                className="w-10 h-10 object-contain shrink-0 drop-shadow-xs"
              />
              <div>
                <h3 className="text-base font-extrabold text-[#252823]">
                  {language === 'VI' ? 'Đăng Nhập Tài Khoản Robot' : 'Robot Account Sign In'}
                </h3>
                <p className="text-[11px] text-stone-500">
                  {language === 'VI'
                    ? 'Khởi chạy phiên làm việc trên màn hình Robot'
                    : 'Launch a session on the Robot display'}
                </p>
              </div>
            </div>

            {robotError && (
              <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                {robotError}
              </div>
            )}

            <form onSubmit={handleRobotLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-stone-600 uppercase tracking-wider mb-1.5">
                  {language === 'VI' ? 'Chọn Robot Unit' : 'Select Robot Unit'}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRobotUsername('robot_01')}
                    className={`py-2.5 px-3 rounded-2xl border text-xs font-bold transition-all cursor-pointer ${
                      robotUsername === 'robot_01'
                        ? 'bg-[#252823] text-white border-black shadow-md'
                        : 'bg-[#FCFAF4] text-stone-700 border-[#D3BF9C] hover:bg-[#FAF6EB]'
                    }`}
                  >
                    robot_01 (Unit 01)
                  </button>

                  <button
                    type="button"
                    onClick={() => setRobotUsername('robot_02')}
                    className={`py-2.5 px-3 rounded-2xl border text-xs font-bold transition-all cursor-pointer ${
                      robotUsername === 'robot_02'
                        ? 'bg-[#252823] text-white border-black shadow-md'
                        : 'bg-[#FCFAF4] text-stone-700 border-[#D3BF9C] hover:bg-[#FAF6EB]'
                    }`}
                  >
                    robot_02 (Unit 02)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-600 uppercase tracking-wider mb-1.5">
                  {language === 'VI' ? 'Mật khẩu Robot' : 'Robot Password'}
                </label>
                <input
                  type="password"
                  placeholder={language === 'VI' ? 'Mật khẩu (Mặc định: 123456)' : 'Password (Default: 123456)'}
                  value={robotPassword}
                  onChange={(e) => setRobotPassword(e.target.value)}
                  required
                  className="hc-input text-xs"
                />
                <p className="text-[11px] text-stone-500 mt-1.5">
                  {language === 'VI' ? 'Mật khẩu khởi tạo tài khoản Robot:' : 'Default Robot account password:'}{' '}
                  <code className="text-stone-800 font-bold bg-stone-100 px-1.5 py-0.5 rounded border border-[#D3BF9C]">123456</code>
                </p>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowRobotModal(false)}
                  className="flex-1 py-3 rounded-2xl bg-[#FCFAF4] hover:bg-[#F7F3EA] text-stone-700 font-bold text-xs transition-colors cursor-pointer border border-[#D3BF9C]"
                >
                  {language === 'VI' ? 'Hủy bỏ' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 py-3 rounded-2xl bg-[#F2ECE1] hover:bg-[#E5DCCD] text-stone-900 border border-[#C4AB82] font-bold text-xs transition-all cursor-pointer disabled:opacity-60"
                >
                  {isLoading
                    ? (language === 'VI' ? 'Đang đăng nhập...' : 'Signing in...')
                    : (language === 'VI' ? 'Xác Nhận Đăng Nhập' : 'Sign In')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showPwaGuideModal && (
        <div className="hc-modal-overlay animate-fadeIn">
          <div className="hc-modal-box space-y-4">
            <button
              type="button"
              onClick={() => setShowPwaGuideModal(false)}
              className="absolute top-4 right-4 px-2.5 py-1 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 text-xs font-bold transition-colors cursor-pointer"
            >
              {copy.pwaModalClose}
            </button>

            <div className="border-b border-[#E8DCC6] pb-3 flex items-center gap-3">
              <img
                src="/hc-robot-logo.png"
                alt="HC-Robot Logo"
                className="w-9 h-9 object-contain shrink-0"
              />
              <h3 className="text-base font-extrabold text-[#252823]">{copy.pwaModalTitle}</h3>
            </div>

            {isStandalone ? (
              <p className="text-xs text-stone-600 leading-relaxed">{copy.pwaInstalledMsg}</p>
            ) : (
              <div className="space-y-2.5 text-xs text-stone-600 leading-relaxed">
                <p>{copy.pwaGuideIntro}</p>
                <ul className="list-disc pl-4 space-y-1.5 text-stone-700 font-medium">
                  {copy.pwaSteps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowPwaGuideModal(false)}
              className="w-full py-2.5 rounded-2xl bg-[#252823] text-white font-bold text-xs transition-opacity hover:opacity-90 cursor-pointer"
            >
              {copy.pwaModalClose}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
