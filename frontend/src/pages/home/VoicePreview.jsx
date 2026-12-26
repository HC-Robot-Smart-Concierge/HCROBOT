import React, { useEffect, useRef } from 'react';
import { RobotFace } from '../../components/robot/RobotFace';

export function VoicePreview({ section, label }) {
  const stage = useRef(null);

  useEffect(() => {
    const region = section.current;
    const screen = stage.current;
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    let release;

    function look(x, y) {
      screen.style.setProperty('--gaze-x', x);
      screen.style.setProperty('--gaze-y', y);
    }

    function follow(event) {
      if (!event.isPrimary) return;
      clearTimeout(release);
      // Measure the stationary screen, so the moving head never feeds back into the gaze.
      const { left, top, width, height } = screen.getBoundingClientRect();
      const dx = (event.clientX - left - width / 2) / (width * 0.38);
      const dy = (event.clientY - top - height / 2) / (height * 0.42);
      const distance = Math.max(1, Math.hypot(dx, dy));
      look(dx / distance, dy / distance);
    }

    function reset() {
      clearTimeout(release);
      look(0, 0);
    }

    function leave(event) {
      if (event.pointerType === 'touch') {
        clearTimeout(release);
        release = setTimeout(reset, 650);
      } else {
        reset();
      }
    }

    region.addEventListener('pointermove', follow, options);
    region.addEventListener('pointerdown', follow, options);
    region.addEventListener('pointerleave', leave, options);
    region.addEventListener('pointercancel', reset, options);
    window.addEventListener('blur', reset, options);
    return () => {
      events.abort();
      clearTimeout(release);
    };
  }, [section]);

  return (
    <div ref={stage} className="home-face bg-aurora-canvas" role="img" aria-label={label}>
      <RobotFace mode="listening" className="home-robot-face" />
    </div>
  );
}
