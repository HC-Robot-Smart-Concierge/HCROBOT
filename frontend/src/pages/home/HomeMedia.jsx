import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, Minus, Pause, Play, Plus, X } from 'lucide-react';
import { VoicePreview } from './VoicePreview';

const SCENES = ['front', 'left', 'back', 'right'];
const SCENE_MS = 5500;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const CHAPTERS = [
  { start: 5 },
  { image: 'order', start: 10 },
  { image: 'map', start: 16 },
  { image: 'trial', start: 21 },
];
const FILM = '/videos/hc-introduction.mp4';
const twoDigits = (n) => String(n).padStart(2, '0');

// Both sizes share one high-resolution WebP per photo from docs/hardware-evidence.
function RobotPhoto({ scene, alt = '', hidden = false }) {
  return (
    <span className={`home-photo home-photo-${scene}`} aria-hidden={hidden}>
      <img src={`/images/home/rora-${scene}-hd.webp`} alt={alt}
        fetchpriority={scene === SCENES[0] ? 'high' : 'low'} />
    </span>
  );
}

export function Hero({ copy, onPlay, onExplore, suspended }) {
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(() => !window.matchMedia(REDUCED_MOTION).matches);
  const hero = useRef(null);
  const start = useRef(null);

  useEffect(() => {
    const motion = window.matchMedia(REDUCED_MOTION);
    const stopMotion = () => { if (motion.matches) setPlaying(false); };
    motion.addEventListener('change', stopMotion);
    return () => motion.removeEventListener('change', stopMotion);
  }, []);

  useEffect(() => {
    if (!playing || suspended) return;
    let inView = false;
    let timer;
    function schedule() {
      clearInterval(timer);
      if (inView && !document.hidden) {
        timer = setInterval(() => setActive(i => (i + 1) % SCENES.length), SCENE_MS);
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= 0.5;
      schedule();
    }, { threshold: 0.5 });
    observer.observe(hero.current);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      clearInterval(timer);
    };
  }, [playing, suspended]);

  function select(index) {
    setPlaying(false);
    setActive((index + SCENES.length) % SCENES.length);
  }

  function endSwipe(event) {
    if (!start.current) return;
    const dx = event.changedTouches[0].clientX - start.current.clientX;
    const dy = event.changedTouches[0].clientY - start.current.clientY;
    start.current = null;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) select(active + (dx < 0 ? 1 : -1));
  }

  return (
    <section id="overview" className="home-hero" ref={hero} aria-labelledby="home-headline"
      onTouchStart={e => { start.current = e.touches.length === 1 ? e.touches[0] : null; }}
      onTouchEnd={endSwipe}>
      <div className="home-wrap home-hero-inner">
        <div className="home-intro">
          <p className="home-kicker">{copy.heroEyebrow}</p>
          <h1 id="home-headline">{copy.headline[0]} <em>{copy.headline[1]}</em></h1>
          <p className="home-summary">{copy.heroSubtitle}</p>
          <div className="home-actions">
            <button className="home-watch" onClick={() => onPlay(0)}>
              <Play size={16} fill="currentColor" aria-hidden />{copy.watch}
            </button>
            <button className="home-explore" onClick={onExplore}>{copy.explore}<ArrowDown size={17} aria-hidden /></button>
          </div>
        </div>

        <div className="home-scenes">
          <svg width="0" height="0" aria-hidden="true">
            <defs>
              <filter id="home-photo-detail" colorInterpolationFilters="sRGB">
                <feGaussianBlur in="SourceGraphic" stdDeviation="1.4" result="soft" />
                <feComposite in="SourceGraphic" in2="soft" operator="arithmetic" k2="1.54" k3="-0.54" />
              </filter>
            </defs>
          </svg>
          {SCENES.map((scene, i) => (
            <RobotPhoto key={scene} scene={scene} alt={copy.scenes[scene]} hidden={i !== active} />
          ))}
        </div>

        <div className="home-gallery" role="group" aria-label={copy.gallery}
          onKeyDown={e => {
            if (e.key === 'ArrowRight') select(active + 1);
            if (e.key === 'ArrowLeft') select(active - 1);
          }}>
          <div className="home-gallery-nav">
            <button className="home-autoplay" aria-label={playing ? copy.pauseGallery : copy.playGallery}
              onClick={() => setPlaying(value => !value)}>
              {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
            </button>
            <button aria-label={copy.previous} onClick={() => select(active - 1)}><ArrowLeft size={19} /></button>
            <button aria-label={copy.next} onClick={() => select(active + 1)}><ArrowRight size={19} /></button>
            <div className="home-counter" aria-hidden>
              {twoDigits(active + 1)}
              <span><i style={{ width: `${100 * (active + 1) / SCENES.length}%` }} /></span>
              <span>{twoDigits(SCENES.length)}</span>
            </div>
          </div>
          <span className="sr-only" aria-live={playing ? 'off' : 'polite'}>{copy.scenes[SCENES[active]]}</span>
          <div className="home-thumbs">
            {SCENES.map((scene, i) => (
              <button key={scene} aria-label={copy.scenes[scene]} aria-pressed={i === active} onClick={() => select(i)}>
                <RobotPhoto scene={scene} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function Features({ copy, onPlay }) {
  const [active, setActive] = useState(0);
  const section = useRef(null);
  const { image, start } = CHAPTERS[active];
  const description = copy.features[active][2];
  return (
    <section className="home-wrap home-section home-features" id="about" ref={section}>
      <div>
        <p className="home-kicker">{copy.nav[2]}</p>
        <h2>{copy.featuresTitle}</h2>
        {copy.features.map(([title, body], i) => (
          <div key={i} className="home-feature">
            <h3>
              <button onClick={() => setActive(i)} aria-expanded={active === i}
                aria-controls={`feature-${i}`} aria-disabled={active === i}>
                <span>{twoDigits(i + 1)}</span>{title}
                {active === i ? <Minus size={18} /> : <Plus size={18} />}
              </button>
            </h3>
            <p hidden={i !== active} id={`feature-${i}`}>{body}</p>
          </div>
        ))}
      </div>
      <div className="home-preview-panel">
        {image
          ? <img loading="lazy" src={`/images/home/${image}.webp`} alt={description} />
          : <VoicePreview section={section} label={description} />}
        <button className="home-preview" onClick={() => onPlay(start)}>
          <Play fill="currentColor" size={13} aria-hidden />{copy.playChapter} 00:{twoDigits(start)}
        </button>
      </div>
    </section>
  );
}

export function HomeDialog({ title, closeLabel, onClose, children, film = false }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} className={`home-dialog ${film ? 'home-film' : 'home-guide'}`}
      aria-labelledby="home-dialog-heading" onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div>
        <div className="home-dialog-heading">
          <h2 id="home-dialog-heading">{title}</h2>
          <button aria-label={closeLabel} onClick={onClose}><X size={22} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Introduction({ copy, language, start, onClose }) {
  const [failed, setFailed] = useState(false);
  return (
    <HomeDialog title={copy.film} closeLabel={copy.pwaModalClose} onClose={onClose} film>
      {failed ? (
        <p>{copy.filmUnavailable} <a href={FILM}>{copy.openFile}</a></p>
      ) : (
        <video controls autoPlay playsInline aria-label={copy.film} src={FILM}
          poster="/images/home/turntable.webp" onError={() => setFailed(true)}
          onLoadedMetadata={e => { if (start) e.currentTarget.currentTime = start; }}>
          <track kind="captions" src="/videos/hc-introduction.en.vtt" srcLang="en" label="English" default={language === 'EN'} />
          <track kind="captions" src="/videos/hc-introduction.vi.vtt" srcLang="vi" label="Tiếng Việt" default={language === 'VI'} />
        </video>
      )}
    </HomeDialog>
  );
}
