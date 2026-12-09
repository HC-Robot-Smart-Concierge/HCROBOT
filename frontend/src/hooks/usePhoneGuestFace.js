import { useEffect, useRef, useState } from 'react';
import { estimateFacialDemographics } from '../pages/admin/tabs/adminCameraHelpers';

const EMPTY = { key: null, present: false, profile: null, status: 'camera_unavailable' };
const stopTracks = (stream) => stream?.getTracks().forEach((track) => track.stop());

function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function usePhoneGuestFace(key, videoRef, { analyzeProfile = true } = {}) {
  const [sample, setSample] = useState(EMPTY);
  const profileEnabled = useRef(analyzeProfile);
  profileEnabled.current = analyzeProfile;

  useEffect(() => {
    const video = videoRef.current;
    if (!key || !video || !isMobileDevice() || !navigator.mediaDevices?.getUserMedia) {
      setSample(EMPTY);
      return undefined;
    }
    let cancelled = false;
    let stream;
    let detector;
    let timer;
    setSample({ ...EMPTY, key, status: 'loading' });

    const close = () => {
      if (cancelled) return;
      cancelled = true;
      clearInterval(timer);
      stopTracks(stream);
      if (video.srcObject === stream) video.srcObject = null;
      detector?.close();
    };

    const fail = () => {
      if (cancelled) return;
      close();
      setSample({ ...EMPTY, key });
    };

    const open = async () => {
      try {
        const camera = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'user' }, width: { ideal: 480 }, height: { ideal: 360 } },
          audio: false,
        });
        if (cancelled) {
          stopTracks(camera);
          return;
        }
        stream = camera;
        stream.getVideoTracks().forEach((track) => track.addEventListener('ended', fail, { once: true }));
        video.srcObject = stream;
        await video.play();
        if (cancelled) return;
        const { createFaceLandmarker } = await import('../services/faceLandmarker');
        const model = await createFaceLandmarker('VIDEO');
        if (cancelled) {
          model.close();
          return;
        }
        detector = model;

        let lastVideoTime = -1;
        let lastFrameAt = Date.now();
        let present = false;
        let seen = 0;
        let missed = 0;
        const trackerRef = { current: null };
        timer = setInterval(() => {
          const at = Date.now();
          if (video.readyState < 2 || video.currentTime === lastVideoTime) {
            if (at - lastFrameAt >= 3000) fail();
            return;
          }
          lastVideoTime = video.currentTime;
          lastFrameAt = at;
          try {
            const [landmarks] = detector.detectForVideo(video, performance.now()).faceLandmarks;
            const hasFace = Boolean(landmarks?.length);
            seen = hasFace ? seen + 1 : 0;
            missed = hasFace ? 0 : missed + 1;
            present = present ? missed < 3 : seen >= 2;
            if (!present) trackerRef.current = null;
            let profile;
            if (present && profileEnabled.current && landmarks?.length >= 455) {
              const estimate = estimateFacialDemographics({
                landmarks, videoWidth: video.videoWidth, videoHeight: video.videoHeight, trackerRef,
              });
              const ages = trackerRef.current?.ageHistory?.slice(-5);
              profile = {
                ageGroup: ages?.length === 5 && ages.every((age) => age === estimate.ageGroup) ? estimate.ageGroup : 'unknown',
                gender: Math.abs(estimate.genderScore) >= 0.18 ? estimate.gender : 'unknown',
              };
            }
            setSample((current) => ({
              key, status: 'ready', present, profile: present ? (profile ?? current.profile) : null,
            }));
          } catch {
            fail();
          }
        }, 500);
      } catch {
        fail();
      }
    };
    void open();
    return close;
  }, [key, videoRef]);

  return key && sample.key === key ? sample : EMPTY;
}
