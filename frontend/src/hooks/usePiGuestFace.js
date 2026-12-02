import { useEffect, useRef, useState } from 'react';

const EMPTY = { present: false, status: 'loading', profile: null };
const SNAPSHOT_URL = '/api/v1/operations/robot/camera/snapshot';
const DEMOGRAPHICS_URL = '/api/v1/operations/robot/analyze-demographics';

async function loadGuestProfile(photo, landmarks, signal) {
  const image = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(photo);
  });
  const bounds = landmarks.reduce(([x1, y1, x2, y2], { x, y }) => [
    Math.min(x1, x), Math.min(y1, y), Math.max(x2, x), Math.max(y2, y),
  ], [1, 1, 0, 0]).map((edge) => Math.max(0, Math.min(1, edge)));
  const response = await fetch(DEMOGRAPHICS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_base64: image, bbox: bounds }),
    signal,
  });
  if (!response.ok) return null;
  const result = await response.json();
  return result.face_detected ? { ageGroup: result.age_group, gender: result.gender } : null;
}

/** Read Pi frames for guest detection and service recommendations. */
export function usePiGuestFace(workflowId, { analyzeProfile = true } = {}) {
  const [state, setState] = useState({ ...EMPTY, workflowId: null });
  const profileEnabled = useRef(analyzeProfile);
  profileEnabled.current = analyzeProfile;

  useEffect(() => {
    if (!workflowId) return undefined;
    let detector;
    let timer;
    let present = false;
    let seenFrames = 0;
    let missedFrames = 0;
    let visit = 0;
    let profileRequested = false;
    const controller = new AbortController();
    const { signal } = controller;
    setState({ ...EMPTY, workflowId });

    const readFrame = async () => {
      let retryDelay = 450;
      let status = 'model_unavailable';
      try {
        if (!detector) {
          const { createPhoneFaceLandmarker } = await import('../services/phoneFaceLandmarker');
          detector = await createPhoneFaceLandmarker('IMAGE');
          if (signal.aborted) {
            detector.close();
            return;
          }
        }
        status = 'camera_unavailable';
        const response = await fetch(SNAPSHOT_URL, { signal, cache: 'no-store' });
        if (!response.ok) throw new Error('No live Pi frame');
        const photo = await response.blob();
        const bitmap = await createImageBitmap(photo);
        let landmarks;
        try {
          if (signal.aborted) return;
          status = 'model_unavailable';
          [landmarks] = detector.detect(bitmap).faceLandmarks;
        } finally {
          bitmap.close();
        }
        if (landmarks?.length) {
          seenFrames += 1;
          missedFrames = 0;
          if (!present && seenFrames >= 2) {
            present = true;
            visit += 1;
            setState((current) => ({ ...current, profile: null }));
          }
          if (present && profileEnabled.current && !profileRequested) {
            profileRequested = true;
            const currentVisit = visit;
            loadGuestProfile(photo, landmarks, signal).then((profile) => {
              if (!signal.aborted && currentVisit === visit && profile) {
                setState((current) => ({ ...current, profile }));
              }
            }).catch(() => {});
          }
        } else {
          seenFrames = 0;
          missedFrames += 1;
          if (present && missedFrames >= 3) {
            present = false;
            profileRequested = false;
            visit += 1;
          }
        }
        setState((current) => ({ ...current, workflowId, status: 'ready', present }));
      } catch {
        if (signal.aborted) return;
        if (status === 'model_unavailable') {
          detector?.close();
          detector = null;
        }
        present = false;
        profileRequested = false;
        visit += 1;
        seenFrames = 0;
        missedFrames = 0;
        setState((current) => ({ ...current, status, workflowId, present: false }));
        retryDelay = 1500;
      } finally {
        if (!signal.aborted) timer = setTimeout(readFrame, retryDelay);
      }
    };

    readFrame();
    return () => {
      controller.abort();
      clearTimeout(timer);
      detector?.close();
    };
  }, [workflowId]);

  return workflowId && state.workflowId === workflowId ? state : EMPTY;
}
