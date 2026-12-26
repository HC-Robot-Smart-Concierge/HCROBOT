import React, { useEffect, useRef, useState } from 'react';

// The Blender orbit is rendered at 30 fps, including both end poses.
const LAST_FRAME = 120;
const FPS = 30;
const reducedMotion = '(prefers-reduced-motion: reduce)';

// Anchor x, y and label baseline in the 1040 × 1200 final render.
// Each label sits on the same side of the centre line as its anchor.
const CALLOUTS = [
  ['lidar', 485, 109, 91],
  ['bank', 712, 282, 196],
  ['camera', 318, 284, 228],
  ['acrylic', 369, 411, 366],
  ['wires', 598, 468, 402],
  ['pi', 365, 550, 492],
  ['esp', 644, 514, 479],
  ['spacers', 699, 565, 552],
  ['stand', 279, 623, 623],
  ['breadboard', 618, 618, 631],
  ['wood', 665, 648, 711],
  ['battery', 423, 769, 750],
  ['xt60', 714, 766, 796],
  ['driver', 364, 846, 846],
  ['buck', 555, 849, 892],
  ['chassis', 381, 935, 967],
  ['sonar', 651, 986, 986],
  ['wheels', 313, 1042, 1098],
];

function PartLabels({ parts }) {
  return (
    <ul className="home-part-list">
      {CALLOUTS.map(([key, x, y, row]) => (
        <li key={key} className={x < 520 ? 'part-left' : 'part-right'} style={{
          '--anchor': Math.abs(x - 520) / 1040 * 100 + '%',
          '--row': row / 1200 * 100 + '%',
          '--rise': Math.abs(row - y) / 1200 * 100 + '%',
          '--direction': y < row ? -1 : 1,
        }}>
          <span>{parts[key]}</span>
          <i aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              <path d={y === row ? 'M0 0 H100' : 'M0 0 H50 L90 100 H100'} vectorEffect="non-scaling-stroke" />
            </svg>
          </i>
        </li>
      ))}
    </ul>
  );
}

export function HardwareTower({ label, parts }) {
  const [still, setStill] = useState(() => window.matchMedia(reducedMotion).matches);
  const [failed, setFailed] = useState(false);
  const stageRef = useRef(null);
  const videoRef = useRef(null);

  useEffect(() => {
    const motion = window.matchMedia(reducedMotion);
    const update = () => setStill(motion.matches);
    motion.addEventListener('change', update);
    return () => motion.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const stage = stageRef.current;
    const section = stage.parentElement;
    const page = section.closest('.home-page');
    let target = 0;
    let position = 0;
    let requested = 0;
    let raf = 0;
    let previous = 0;

    // Coalesce rapid scroll events. Sending a new seek before the old one
    // finishes can leave mobile decoders stuck on the first frame.
    function seek() {
      const frame = Math.round(position);
      if (video.readyState < 1 || video.seeking) return;
      // Keep the leaders pinned only to the fully decoded exploded pose.
      if (requested === frame) {
        if (frame === LAST_FRAME) video.setAttribute('data-expanded', '');
        return;
      }
      video.removeAttribute('data-expanded');
      requested = frame;
      video.currentTime = (frame + 0.1) / FPS;
      // On narrow screens, make room on both sides as the labels come in.
      video.style.setProperty('--span', (102 + 32 * Math.sin(Math.PI * frame / LAST_FRAME)) + '%');
    }

    function animate(now) {
      const elapsed = Math.min(64, now - previous);
      previous = now;
      position += (target - position) * (1 - Math.exp(-elapsed / 65));
      if (Math.abs(target - position) < 0.4) position = target;
      seek();
      raf = position === target ? 0 : requestAnimationFrame(animate);
    }

    function sync() {
      // The sticky element's offset is clamped by its parent at both ends.
      const travel = section.offsetHeight - stage.offsetHeight;
      const progress = stage.offsetTop / Math.max(1, travel);
      target = LAST_FRAME * Math.min(1, Math.max(0, (progress - 0.025) / 0.72));
      if (!raf && position !== target) raf = requestAnimationFrame(animate);
    }

    const preload = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      preload.disconnect();
      video.src = '/videos/hc-assembly.mp4';
      video.load();
    }, { root: page, rootMargin: '0px 0px -24px' });
    preload.observe(section);
    const resize = new ResizeObserver(sync);
    resize.observe(stage);
    page.addEventListener('scroll', sync, { passive: true });
    video.addEventListener('loadedmetadata', seek);
    video.addEventListener('seeked', seek);
    sync();
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      preload.disconnect();
      page.removeEventListener('scroll', sync);
      video.removeEventListener('loadedmetadata', seek);
      video.removeEventListener('seeked', seek);
    };
  }, [still, failed]);

  return (
    <section id="hardware" aria-label={label} className={`home-tower${still || failed ? ' is-still' : ''}`}>
      <div className="home-tower-stage" ref={stageRef}>
        {still || failed ? (
          <img src="/images/home/hc-exploded.webp" alt="" loading="lazy" />
        ) : (
          <video ref={videoRef} muted playsInline disablePictureInPicture aria-hidden="true"
            poster="/images/home/hc-assembled.webp" onError={() => setFailed(true)} />
        )}
        <PartLabels parts={parts} />
      </div>
    </section>
  );
}
