import { useEffect, useRef, useState } from 'react';

const EMPTY = { present: false, status: 'loading', profile: null };
const SNAPSHOT_URL = '/api/v1/operations/robot/camera/snapshot';
const DEMOGRAPHICS_URL = '/api/v1/operations/robot/analyze-demographics';

/**
 * Adaptive polling delay to avoid exhausting Cloudflare Workers Free quota
 * and saturating Tailscale Funnel upload bandwidth when Pi 5 is offline or idle.
 */
export function getNextSnapshotDelayMs({
  ok = true,
  present = false,
  consecutiveErrors = 0,
  hidden = false,
} = {}) {
  if (hidden) return 3000;
  if (!ok) {
    return Math.min(10000, 2000 * Math.pow(2, Math.max(0, consecutiveErrors - 1)));
  }
  return present ? 1500 : 1000;
}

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
    let consecutiveErrors = 0;
    const controller = new AbortController();
    const { signal } = controller;
    setState({ ...EMPTY, workflowId });

    const readFrame = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (!signal.aborted) {
          timer = setTimeout(readFrame, getNextSnapshotDelayMs({ hidden: true }));
        }
        return;
      }

      let retryDelay = getNextSnapshotDelayMs({ ok: true, present });
      let status = 'model_unavailable';
      try {
        if (!detector) {
          const { createFaceLandmarker } = await import('../services/faceLandmarker');
          detector = await createFaceLandmarker();
          if (signal.aborted) {
            detector.close();
            return;
          }
        }
        status = 'camera_unavailable';
        const frameSignal = AbortSignal.any && AbortSignal.timeout
          ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
          : signal;
        const response = await fetch(SNAPSHOT_URL, { signal: frameSignal, cache: 'no-store' });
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
        consecutiveErrors = 0;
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
        retryDelay = getNextSnapshotDelayMs({ ok: true, present });
        setState((current) => ({ ...current, workflowId, status: 'ready', present }));
      } catch {
        if (signal.aborted) return;
        if (status === 'model_unavailable') {
          detector?.close();
          detector = null;
        }
        consecutiveErrors += 1;
        present = false;
        profileRequested = false;
        visit += 1;
        seenFrames = 0;
        missedFrames = 0;
        setState((current) => ({ ...current, status, workflowId, present: false }));
        retryDelay = getNextSnapshotDelayMs({ ok: false, consecutiveErrors });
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
