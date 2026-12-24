import React, { useState, useEffect, useRef, useCallback } from 'react';
import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import {
  Camera,
  RefreshCw,
  Maximize2,
  Minimize2,
  VideoOff,
} from 'lucide-react';
import { useLanguage } from '../../../context/LanguageContext';
import { useFleetRobotSelector } from '../../../hooks/useFleetRobotSelector';
import {
  getLaptopWebcamConstraints,
  buildWebRTCOfferPayload,
  resolveFeedBadgeText,
  resolveWebRTCIceServers,
  estimateFacialDemographics,
  shouldPreferMjpegFromHealth,
} from './adminCameraHelpers';

// Cac chi so diem moc then chot nhat tao nen bieu cam (Sieu toi gian: 2 khoe mieng, 2 dau long may, dinh va day moi)
const MINIMAL_EXPRESSION_ANCHORS = [
  { id: 'mouth_left', index: 61, label: 'Mouth Left' },
  { id: 'mouth_right', index: 291, label: 'Mouth Right' },
  { id: 'brow_left', index: 70, label: 'Brow Left' },
  { id: 'brow_right', index: 300, label: 'Brow Right' },
  { id: 'lip_top', index: 13, label: 'Upper Lip' },
  { id: 'lip_bottom', index: 14, label: 'Lower Lip' },
];

export const AdminPhoneCameraTab = () => {
  const { language } = useLanguage();
  const isEn = language === 'EN';
  const tr = (vi, en) => (isEn ? en : vi);

  // Connection States
  const [feedSource, setFeedSource] = useState('pi5_tailscale'); // 'pi5_tailscale' | 'local_webcam'
  const [streamMode, setStreamMode] = useState('mjpeg'); // 'webrtc' | 'mjpeg'
  const [mjpegStreamKey, setMjpegStreamKey] = useState(() => Date.now());
  const {
    fleetRobots,
    selectedRobotId,
    robotIp: controlIp,
    setRobotIp: setControlIp,
    selectRobot: handleSelectFleetRobot,
  } = useFleetRobotSelector();
  const [pi5Port, setPi5Port] = useState(8554);
  const [activeResolution, setActiveResolution] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected'
  const [iceConnectionState, setIceConnectionState] = useState('idle');
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [snapshotUrl, setSnapshotUrl] = useState(null);

  // Huong xoay video: Doc tu localStorage hoac mac dinh 0 do cho Camera USB Pi 5 va Webcam Laptop
  const [videoRotation, setVideoRotationState] = useState(() => {
    try {
      const saved = localStorage.getItem('kiosk_video_rotation');
      if (saved !== null) return parseInt(saved, 10);
    } catch {}
    return 0;
  });

  const setVideoRotation = useCallback((valOrFn) => {
    setVideoRotationState((prev) => {
      const nextVal = typeof valOrFn === 'function' ? valOrFn(prev) : valOrFn;
      try {
        localStorage.setItem('kiosk_video_rotation', String(nextVal));
      } catch {}
      return nextVal;
    });
  }, []);

  // Che do hien thi khung hinh video: 'cover' (tran 100% do rong) | 'contain' (vua van nguyen ban)
  const [fitMode, setFitMode] = useState(() => {
    try {
      const saved = localStorage.getItem('kiosk_video_fit');
      if (saved) return saved;
    } catch {}
    return 'cover';
  });

  // AI Emotion Recognition States
  const [isAiEmotionActive, setIsAiEmotionActive] = useState(true);
  const [visionModelReady, setVisionModelReady] = useState(false);
  const [isFaceDetected, setIsFaceDetected] = useState(false);
  const [detectedEmotion, setDetectedEmotion] = useState('neutral');
  const [smileScore, setSmileScore] = useState(0);
  const [frownScore, setFrownScore] = useState(0);
  const [overrideEmotion, setOverrideEmotion] = useState(null);
  const overrideEmotionRef = useRef(null);
  const [showMeshDiagnostics, setShowMeshDiagnostics] = useState(false);

  // AI Demographics States (Age & Gender Detection)
  const [detectedGender, setDetectedGender] = useState('female');
  const [detectedAgeGroup, setDetectedAgeGroup] = useState('young_adult');
  const [demographicsConfidence, setDemographicsConfidence] = useState(88);
  const demographicsHistoryRef = useRef([]);

  // Detailed Facial Blendshapes Metrics
  const [blendshapeMetrics, setBlendshapeMetrics] = useState({
    smileLeft: 0,
    smileRight: 0,
    browDownLeft: 0,
    browDownRight: 0,
    mouthFrownLeft: 0,
    mouthFrownRight: 0,
    eyeSquint: 0,
    jawOpen: 0,
  });

  // Refs
  const videoRef = useRef(null);
  const imgRef = useRef(null);
  const canvasRef = useRef(null);
  const pcRef = useRef(null);
  const webrtcTimerRef = useRef(null);
  const wsRef = useRef(null);
  const landmarkerRef = useRef(null);
  const noFaceCountRef = useRef(0);
  const consecutiveUnhappyFramesRef = useRef(0);
  const lastDemographicsAtRef = useRef(0);
  const demographicsInFlightRef = useRef(false);
  const lastBackendDemoRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const iceCandidateQueueRef = useRef([]);
  const containerRef = useRef(null);

  // 1. Khoi tao Google MediaPipe Face Landmarker
  useEffect(() => {
    let isCancelled = false;

    const initLandmarker = async () => {
      try {
        const fileset = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
        );
        if (isCancelled) return;

        const landmarker = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
            delegate: 'GPU',
          },
          outputFaceBlendshapes: true,
          runningMode: 'IMAGE',
          numFaces: 1,
        });

        if (isCancelled) {
          landmarker.close();
          return;
        }

        landmarkerRef.current = landmarker;
        setVisionModelReady(true);
      } catch (err) {
        // Fallback init silent
      }
    };

    initLandmarker();

    return () => {
      isCancelled = true;
      if (landmarkerRef.current) {
        try {
          landmarkerRef.current.close();
        } catch {}
      }
    };
  }, []);

  // 2. Don dep ket noi WebRTC va Local Streams
  const cleanupWebRTC = useCallback(() => {
    if (webrtcTimerRef.current) {
      clearTimeout(webrtcTimerRef.current);
      webrtcTimerRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {}
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      try {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      localStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (imgRef.current) {
      imgRef.current.src = '';
    }
    remoteStreamRef.current = null;
    iceCandidateQueueRef.current = [];
    setHasRemoteVideo(false);
    setConnectionStatus('disconnected');
    setIceConnectionState('disconnected');
    setActiveResolution(null);

    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }
  }, []);

  // 3. Ket noi WebRTC toi Camera USB Pi 5 qua Tailscale (Port 8554 / webrtc-offer)
  const fallbackToMjpeg = useCallback(() => {
    cleanupWebRTC();
    setStreamMode('mjpeg');
    setMjpegStreamKey(Date.now());
    setConnectionStatus('connecting');
    setHasRemoteVideo(false);
  }, [cleanupWebRTC]);

  const connectPi5WebRTC = useCallback(async () => {
    cleanupWebRTC();
    setStreamMode('webrtc');
    setConnectionStatus('connecting');

    try {
      try {
        const healthRes = await fetch(
          `/api/v1/operations/robot/camera/health?target_ip=${encodeURIComponent(controlIp)}&port=${encodeURIComponent(pi5Port)}`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (healthRes.ok) {
          const healthData = await healthRes.json().catch(() => null);
          if (shouldPreferMjpegFromHealth(healthData)) {
            fallbackToMjpeg();
            return;
          }
        }
      } catch {
        // Proceed with WebRTC offer attempt if health check is unavailable.
      }

      const pc = new RTCPeerConnection({
        iceServers: resolveWebRTCIceServers(controlIp),
      });
      pcRef.current = pc;

      webrtcTimerRef.current = setTimeout(() => {
        if (pcRef.current !== pc) return;
        fallbackToMjpeg();
      }, 3500);

      pc.ontrack = (event) => {
        event.track.enabled = true;
        let incomingStream = event.streams && event.streams[0];
        if (!incomingStream) {
          if (!remoteStreamRef.current) {
            remoteStreamRef.current = new MediaStream();
          }
          if (!remoteStreamRef.current.getTracks().some((t) => t.id === event.track.id)) {
            remoteStreamRef.current.addTrack(event.track);
          }
          incomingStream = remoteStreamRef.current;
        } else {
          remoteStreamRef.current = incomingStream;
        }

        const videoEl = videoRef.current;
        if (videoEl) {
          if (videoEl.srcObject !== incomingStream) {
            videoEl.srcObject = incomingStream;
          }
          videoEl.muted = true;
          videoEl.playsInline = true;

          const markReady = () => {
            if (pcRef.current !== pc) return;
            if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
              if (webrtcTimerRef.current) {
                clearTimeout(webrtcTimerRef.current);
                webrtcTimerRef.current = null;
              }
              setActiveResolution({ width: videoEl.videoWidth, height: videoEl.videoHeight });
              setHasRemoteVideo(true);
              setConnectionStatus('connected');
            }
          };

          const playPromise = videoEl.play();
          if (playPromise !== undefined) {
            playPromise.catch(() => {});
          }

          videoEl.onloadedmetadata = markReady;
          videoEl.onloadeddata = markReady;
          videoEl.onplaying = markReady;
        }
      };

      pc.onconnectionstatechange = () => {
        if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) {
          fallbackToMjpeg();
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState) {
          setIceConnectionState(pc.iceConnectionState);
        }
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (videoRef.current) {
            videoRef.current.play().catch(() => {});
          }
        } else if (pc.iceConnectionState === 'failed') {
          fallbackToMjpeg();
        }
      };

      pc.addTransceiver('video', { direction: 'recvonly' });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      if (pc.iceGatheringState !== 'complete') {
        await new Promise((resolve) => {
          const checkState = () => {
            if (pc.iceGatheringState === 'complete') {
              pc.removeEventListener('icegatheringstatechange', checkState);
              resolve();
            }
          };
          pc.addEventListener('icegatheringstatechange', checkState);
          setTimeout(() => {
            pc.removeEventListener('icegatheringstatechange', checkState);
            resolve();
          }, 1200);
        });
      }

      const res = await fetch('/api/v1/operations/robot/camera/webrtc-offer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildWebRTCOfferPayload(pc.localDescription, controlIp, pi5Port)),
        signal: AbortSignal.timeout(20000),
      });

      if (!res.ok) {
        throw new Error(`Pi 5 WebRTC server returned status ${res.status}`);
      }

      const answer = await res.json();
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
    } catch (err) {
      console.warn('[AdminPhoneCameraTab] Kết nối Pi 5 WebRTC thất bại, chuyển sang MJPEG fallback:', err);
      fallbackToMjpeg();
    }
  }, [cleanupWebRTC, controlIp, pi5Port, fallbackToMjpeg]);

  // 4. Che do Camera Laptop Test (Cau hinh do phan giai chuan Pi 5 USB: 640x480 @ 15fps, ti le 4:3)
  const connectLocalWebcam = useCallback(async () => {
    cleanupWebRTC();
    setStreamMode('webrtc');
    setConnectionStatus('connecting');
    try {
      let mediaStream;
      try {
        // Uu tien ep dung do phan giai goc 640x480 @ 15fps giong Camera USB Pi 5
        mediaStream = await navigator.mediaDevices.getUserMedia(getLaptopWebcamConstraints(true));
      } catch (errExact) {
        // Fallback ideal neu webcam laptop khong ho tro exact constraint
        mediaStream = await navigator.mediaDevices.getUserMedia(getLaptopWebcamConstraints(false));
      }

      localStreamRef.current = mediaStream;
      const videoEl = videoRef.current;
      if (videoEl) {
        videoEl.srcObject = mediaStream;
        videoEl.muted = true;
        videoEl.playsInline = true;
        const playPromise = videoEl.play();
        if (playPromise !== undefined) {
          playPromise.catch(() => {});
        }
        videoEl.onloadedmetadata = () => {
          setActiveResolution({ width: videoEl.videoWidth, height: videoEl.videoHeight });
          videoEl.play().catch(() => {});
        };
      }
      setHasRemoteVideo(true);
      setConnectionStatus('connected');
    } catch (err) {
      console.warn('[AdminPhoneCameraTab] Không thể khởi động Camera Laptop Test:', err);
      setConnectionStatus('disconnected');
      setHasRemoteVideo(false);
    }
  }, [cleanupWebRTC]);

  // 5. Dong bo trang thai Nhan dien Khach (Bieu cam, Gioi tinh, Do tuoi) ve Server -> Ban qua Robot Screen
  const lastSyncStateRef = useRef({
    emotion: '',
    gender: '',
    ageGroup: '',
    isFaceDetected: false,
    timestamp: 0,
  });

  const syncPerceptionToRobot = useCallback(
    async ({ emotion, gender, ageGroup, confidence, isFaceDetected }) => {
      if (feedSource !== 'pi5_tailscale') return;
      const now = Date.now();
      const prev = lastSyncStateRef.current;
      const stateChanged =
        prev.emotion !== emotion ||
        prev.gender !== gender ||
        prev.ageGroup !== ageGroup ||
        prev.isFaceDetected !== isFaceDetected;

      // Rate limit: sync ngay khi state thay doi, hoac dinh ky 3s neu khach van o truoc camera
      if (!stateChanged && now - prev.timestamp < 3000) {
        return;
      }
      if (now - prev.timestamp < 400) {
        return;
      }

      lastSyncStateRef.current = {
        emotion,
        gender,
        ageGroup,
        isFaceDetected,
        timestamp: now,
      };

      try {
        await fetch('/api/v1/operations/robot/guest-perception', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'PI_CAMERA',
            emotion,
            gender,
            age_group: ageGroup,
            confidence,
            is_face_detected: isFaceDetected,
          }),
        });
      } catch {
        // Tranh anh huong UI khi backend tam thoi khong phan hoi
      }
    },
    [feedSource]
  );

  useEffect(() => {
    if (feedSource === 'pi5_tailscale') {
      fallbackToMjpeg();
    } else if (feedSource === 'local_webcam') {
      connectLocalWebcam();
    }
    return () => {
      cleanupWebRTC();
    };
  }, [feedSource, controlIp, pi5Port, fallbackToMjpeg, connectLocalWebcam, cleanupWebRTC]);

  // Dam bao video thuc su play khi remote video duoc bat
  useEffect(() => {
    if (hasRemoteVideo && videoRef.current) {
      videoRef.current.play().catch(() => {});
    }
  }, [hasRemoteVideo]);

  // 4. Vong lap nhan dien MediaPipe va Ve Cac Diem Neo Bieu Cam Toi Gian (Key Anchors Only)
  useEffect(() => {
    if (!isAiEmotionActive || connectionStatus !== 'connected') {
      setIsFaceDetected(false);
      if (canvasRef.current) {
        const ctx = canvasRef.current.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      }
      return;
    }

    const intervalId = setInterval(() => {
      const isMjpeg = feedSource === 'pi5_tailscale' && streamMode === 'mjpeg';
      const mediaEl = isMjpeg ? imgRef.current : videoRef.current;
      if (!landmarkerRef.current || !mediaEl) return;
      if (isMjpeg) {
        if (!mediaEl.complete || mediaEl.naturalWidth === 0) return;
      } else if (mediaEl.readyState < 2 || mediaEl.videoWidth === 0) {
        return;
      }

      const canvas = canvasRef.current;
      const ctx = canvas ? canvas.getContext('2d') : null;
      const mediaW = (isMjpeg ? mediaEl.naturalWidth : mediaEl.videoWidth) || 640;
      const mediaH = (isMjpeg ? mediaEl.naturalHeight : mediaEl.videoHeight) || 480;

      try {
        const results = landmarkerRef.current.detect(mediaEl);

        if (results && results.faceLandmarks && results.faceLandmarks.length > 0) {
          setIsFaceDetected(true);
          noFaceCountRef.current = 0;

          const landmarks = results.faceLandmarks[0];

          // 4.1. Trich xuat cac chi so co mat Blendshapes
          let currentDetected = 'neutral';
          if (results.faceBlendshapes && results.faceBlendshapes.length > 0) {
            const categories = results.faceBlendshapes[0].categories;
            let sLeft = 0;
            let sRight = 0;
            let bDownL = 0;
            let bDownR = 0;
            let mFrownL = 0;
            let mFrownR = 0;
            let eyeSquint = 0;
            let jawOpen = 0;

            for (const c of categories) {
              if (c.categoryName === 'mouthSmileLeft') sLeft = c.score;
              else if (c.categoryName === 'mouthSmileRight') sRight = c.score;
              else if (c.categoryName === 'browDownLeft') bDownL = c.score;
              else if (c.categoryName === 'browDownRight') bDownR = c.score;
              else if (c.categoryName === 'mouthFrownLeft') mFrownL = c.score;
              else if (c.categoryName === 'mouthFrownRight') mFrownR = c.score;
              else if (c.categoryName === 'eyeSquintLeft') eyeSquint = Math.max(eyeSquint, c.score);
              else if (c.categoryName === 'eyeSquintRight') eyeSquint = Math.max(eyeSquint, c.score);
              else if (c.categoryName === 'jawOpen') jawOpen = c.score;
            }

            const smile = (sLeft + sRight) / 2;
            const browDown = (bDownL + bDownR) / 2;
            const mouthFrown = (mFrownL + mFrownR) / 2;
            const compoundDistress = browDown * 0.7 + mouthFrown * 0.3;
            const frown = Math.max(browDown, mouthFrown);
            setSmileScore(smile);
            setFrownScore(frown);

            setBlendshapeMetrics({
              smileLeft: sLeft,
              smileRight: sRight,
              browDownLeft: bDownL,
              browDownRight: bDownR,
              mouthFrownLeft: mFrownL,
              mouthFrownRight: mFrownR,
              eyeSquint,
              jawOpen,
            });

            // 1. Danh gia ung vien bieu cam (Candidate Emotion)
            let candidate = 'neutral';
            if (smile >= 0.35) {
              candidate = 'happy';
            } else if (
              (browDown >= 0.28 || mouthFrown >= 0.25 || compoundDistress >= 0.26 || (browDown >= 0.22 && mouthFrown >= 0.18)) &&
              smile < 0.20
            ) {
              candidate = 'unhappy';
            }

            // 2. Bo loc xac nhan theo thoi gian (Temporal Confirmation Filter):
            // O toc do 200ms/frame, can duy tri >= 3 frames (~600ms) nhan mat thuc su de tranh nhan nham khi noi/chop mat
            if (candidate === 'unhappy') {
              consecutiveUnhappyFramesRef.current += 1;
              if (consecutiveUnhappyFramesRef.current >= 3) {
                currentDetected = 'unhappy';
              } else {
                currentDetected = 'neutral';
              }
            } else {
              consecutiveUnhappyFramesRef.current = 0;
              currentDetected = candidate;
            }

            setDetectedEmotion(currentDetected);

            let demoResult = lastBackendDemoRef.current;
            const nowMs = Date.now();
            if (!demographicsInFlightRef.current && nowMs - lastDemographicsAtRef.current >= 1500) {
              lastDemographicsAtRef.current = nowMs;
              demographicsInFlightRef.current = true;
              try {
                let minX = 1, minY = 1, maxX = 0, maxY = 0;
                for (let i = 0; i < landmarks.length; i += 1) {
                  const pt = landmarks[i];
                  if (pt.x < minX) minX = pt.x;
                  if (pt.y < minY) minY = pt.y;
                  if (pt.x > maxX) maxX = pt.x;
                  if (pt.y > maxY) maxY = pt.y;
                }
                const snapCanvas = document.createElement('canvas');
                const scale = Math.min(1, 480 / Math.max(mediaW, mediaH));
                snapCanvas.width = Math.max(160, Math.round(mediaW * scale));
                snapCanvas.height = Math.max(120, Math.round(mediaH * scale));
                const snapCtx = snapCanvas.getContext('2d');
                if (snapCtx) {
                  snapCtx.drawImage(mediaEl, 0, 0, snapCanvas.width, snapCanvas.height);
                  const imageBase64 = snapCanvas.toDataURL('image/jpeg', 0.8);
                  fetch('/api/v1/operations/robot/analyze-demographics', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      image_base64: imageBase64,
                      bbox: [minX, minY, maxX, maxY],
                    }),
                  })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((data) => {
                      if (data && data.face_detected && data.gender && data.gender !== 'unknown') {
                        const nextDemo = {
                          gender: data.gender,
                          ageGroup: data.age_group || 'young_adult',
                          confidence: data.confidence ?? 85,
                        };
                        lastBackendDemoRef.current = nextDemo;
                        setDetectedGender(nextDemo.gender);
                        setDetectedAgeGroup(nextDemo.ageGroup);
                        setDemographicsConfidence(nextDemo.confidence);
                        syncPerceptionToRobot({
                          emotion: overrideEmotionRef.current || currentDetected,
                          gender: nextDemo.gender,
                          ageGroup: nextDemo.ageGroup,
                          confidence: nextDemo.confidence,
                          isFaceDetected: true,
                        });
                      }
                    })
                    .catch(() => {})
                    .finally(() => {
                      demographicsInFlightRef.current = false;
                    });
                } else {
                  demographicsInFlightRef.current = false;
                }
              } catch {
                demographicsInFlightRef.current = false;
              }
            } else if (!demoResult && landmarks && landmarks[10] && landmarks[152]) {
              const demo = estimateFacialDemographics({
                landmarks,
                videoWidth: mediaW,
                videoHeight: mediaH,
                trackerRef: demographicsHistoryRef,
                smileScore: smile,
              });
              demoResult = demo;
              setDetectedGender(demo.gender);
              setDetectedAgeGroup(demo.ageGroup);
              setDemographicsConfidence(demo.confidence);
            }

            const effectiveEmotion = overrideEmotionRef.current || currentDetected;
            syncPerceptionToRobot({
              emotion: effectiveEmotion,
              gender: demoResult?.gender || 'unknown',
              ageGroup: demoResult?.ageGroup || 'young_adult',
              confidence: demoResult?.confidence ?? 0,
              isFaceDetected: true,
            });
          }

          // 4.2. Ve Chi 6 Diem Neo Bieu Cam Then Chot (It diem nhat co the, khong ve luoi da giac)
          if (canvas && ctx) {
            if (canvas.width !== mediaW || canvas.height !== mediaH) {
              canvas.width = mediaW;
              canvas.height = mediaH;
            }

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Tinh toa do cac diem neo
            const ptMouthL = landmarks[61];
            const ptMouthR = landmarks[291];
            const ptBrowL = landmarks[70];
            const ptBrowR = landmarks[300];
            const ptLipBottom = landmarks[14];

            // 1. Ve duong cau may duy nhat khi Unhappy
            if (currentDetected === 'unhappy' && ptBrowL && ptBrowR) {
              ctx.beginPath();
              ctx.moveTo(ptBrowL.x * canvas.width, ptBrowL.y * canvas.height);
              ctx.lineTo(ptBrowR.x * canvas.width, ptBrowR.y * canvas.height);
              ctx.lineWidth = 2.5;
              ctx.strokeStyle = '#F43F5E';
              ctx.stroke();
            }

            // 2. Ve cung cuoi duy nhat khi Happy
            if (currentDetected === 'happy' && ptMouthL && ptMouthR && ptLipBottom) {
              ctx.beginPath();
              ctx.moveTo(ptMouthL.x * canvas.width, ptMouthL.y * canvas.height);
              ctx.quadraticCurveTo(
                ptLipBottom.x * canvas.width,
                ptLipBottom.y * canvas.height,
                ptMouthR.x * canvas.width,
                ptMouthR.y * canvas.height
              );
              ctx.lineWidth = 2.5;
              ctx.strokeStyle = '#10B981';
              ctx.stroke();
            }

            // 3. Cham dung cac diem neo quan trong nhat
            MINIMAL_EXPRESSION_ANCHORS.forEach((anchor) => {
              const pt = landmarks[anchor.index];
              if (!pt) return;
              const x = pt.x * canvas.width;
              const y = pt.y * canvas.height;

              let dotRadius = 3;
              let dotColor = '#38BDF8';
              let hasGlow = false;
              let glowColor = '';

              if (currentDetected === 'happy') {
                if (anchor.id === 'mouth_left' || anchor.id === 'mouth_right') {
                  dotRadius = 5;
                  dotColor = '#10B981';
                  hasGlow = true;
                  glowColor = 'rgba(16, 185, 129, 0.4)';
                } else {
                  dotColor = '#6EE7B7';
                }
              } else if (currentDetected === 'unhappy') {
                if (anchor.id === 'brow_left' || anchor.id === 'brow_right') {
                  dotRadius = 5;
                  dotColor = '#F43F5E';
                  hasGlow = true;
                  glowColor = 'rgba(244, 63, 94, 0.4)';
                } else if (anchor.id === 'mouth_left' || anchor.id === 'mouth_right') {
                  dotColor = '#FB7185';
                } else {
                  dotColor = '#FECDD3';
                }
              }

              // Glow ring
              if (hasGlow) {
                ctx.beginPath();
                ctx.arc(x, y, dotRadius + 4, 0, 2 * Math.PI);
                ctx.fillStyle = glowColor;
                ctx.fill();
              }

              // Dot chinh
              ctx.beginPath();
              ctx.arc(x, y, dotRadius, 0, 2 * Math.PI);
              ctx.fillStyle = dotColor;
              ctx.fill();
              ctx.lineWidth = 1;
              ctx.strokeStyle = '#FFFFFF';
              ctx.stroke();
            });
          }
        } else {
          noFaceCountRef.current += 1;
          if (noFaceCountRef.current >= 3) {
            setIsFaceDetected(false);
            setDetectedEmotion('neutral');
            setSmileScore(0);
            setFrownScore(0);
            consecutiveUnhappyFramesRef.current = 0;
            demographicsHistoryRef.current = [];
            lastBackendDemoRef.current = null;
            lastDemographicsAtRef.current = 0;
            if (canvas && ctx) {
              ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            syncPerceptionToRobot({
              emotion: 'neutral',
              gender: 'unknown',
              ageGroup: 'young_adult',
              confidence: 0,
              isFaceDetected: false,
            });
          }
        }
      } catch {
        // Tranh treo khi frame bi gian doan
      }
    }, 200);

    return () => clearInterval(intervalId);
  }, [isAiEmotionActive, connectionStatus, syncPerceptionToRobot, feedSource, streamMode]);

  // 5. Override bieu cam thu cong va gui len Robot
  const handleOverrideEmotion = useCallback(
    async (emo) => {
      setOverrideEmotion(emo);
      overrideEmotionRef.current = emo;
      if (isFaceDetected) {
        syncPerceptionToRobot({
          emotion: emo || 'neutral',
          gender: detectedGender,
          ageGroup: detectedAgeGroup,
          confidence: demographicsConfidence,
          isFaceDetected,
        });
      }
      if (emo) {
        try {
          await fetch('/api/v1/operations/robot/control', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              command: `emotion:${emo}`,
              target_ip: controlIp,
              robot_id: selectedRobotId,
              port: 9999,
            }),
          });
        } catch {
          // ignore
        }
      }
    },
    [controlIp, selectedRobotId, syncPerceptionToRobot, detectedGender, detectedAgeGroup, demographicsConfidence, isFaceDetected]
  );

  // 6. Chup anh Snapshot tu Video (ho tro tinh ca huong xoay video)
  const handleTakeSnapshot = useCallback(() => {
    const isMjpeg = feedSource === 'pi5_tailscale' && streamMode === 'mjpeg';
    const mediaEl = isMjpeg ? imgRef.current : videoRef.current;
    if (!mediaEl) return;
    const canvas = document.createElement('canvas');
    const isSideways = videoRotation === 90 || videoRotation === 270;
    const vw = isMjpeg ? (mediaEl.naturalWidth || 640) : (mediaEl.videoWidth || 640);
    const vh = isMjpeg ? (mediaEl.naturalHeight || 480) : (mediaEl.videoHeight || 480);

    canvas.width = isSideways ? vh : vw;
    canvas.height = isSideways ? vw : vh;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((videoRotation * Math.PI) / 180);
      ctx.drawImage(mediaEl, -vw / 2, -vh / 2, vw, vh);
      if (canvasRef.current) {
        ctx.drawImage(canvasRef.current, -vw / 2, -vh / 2, vw, vh);
      }
      setSnapshotUrl(canvas.toDataURL('image/jpeg'));
    }
  }, [videoRotation, feedSource, streamMode]);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  }, []);

  const activeDisplayEmotion = overrideEmotion || detectedEmotion;
  const activeGender = detectedGender;
  const activeAgeGroup = detectedAgeGroup;

  const getDemographicRecommendations = (gender, ageGroup) => {
    if (ageGroup === 'child') {
      return [
        {
          poiKey: 'infinity_pool',
          name: tr('Hồ Bơi Vô Cực Nước Ấm', 'Heated Infinity Pool'),
          location: tr('Tầng 5 · 06:00 - 22:00', 'Floor 5 · 06:00 - 22:00'),
          tag: tr('Thư giãn · Miễn phí', 'Leisure · Complimentary'),
          fastPathQuery: tr('hồ bơi ở đâu', 'where is the pool'),
          scenarioId: 'scn-pool',
        },
        {
          poiKey: 'restaurant',
          name: tr('Ẩm Thực Tận Phòng 24/7', '24/7 In-Room Dining'),
          location: tr('Tầng 2 Bếp Trung Tâm · 24/7', 'Floor 2 Central Kitchen · 24/7'),
          tag: tr('Ẩm thực 24/7', 'Dining 24/7'),
          fastPathQuery: tr('đặt món tận phòng', 'in-room dining menu'),
          scenarioId: 'scn-restaurant',
        },
        {
          poiKey: 'gift_shop',
          name: tr('Cửa Hàng Lưu Niệm', 'Aurora Gift Shop'),
          location: tr('Tầng 6 · 08:00 - 22:00', 'Floor 6 · 08:00 - 22:00'),
          tag: tr('Mua sắm & Quà tặng', 'Souvenirs & Gifts'),
          fastPathQuery: tr('cửa hàng lưu niệm ở đâu', 'where is the gift shop'),
          scenarioId: 'scn-gift-shop',
        },
      ];
    }
    if (ageGroup === 'senior') {
      return [
        {
          poiKey: 'spa',
          name: tr('Thảo Mộc Spa & Massage Trị Liệu', 'Herbal Spa & Therapeutic Massage'),
          location: tr('Tầng 5 · 09:00 - 22:00', 'Floor 5 · 09:00 - 22:00'),
          tag: tr('Sức khỏe & Trị liệu', 'Wellness & Therapy'),
          fastPathQuery: tr('dịch vụ spa ở đâu', 'where is the spa'),
          scenarioId: 'scn-spa',
        },
        {
          poiKey: 'rooftop_coffee',
          name: tr('Rooftop Coffee & Trà Thảo Mộc', 'Rooftop Coffee & Herbal Tea'),
          location: tr('Tầng 6 · 07:00 - 23:00', 'Floor 6 · 07:00 - 23:00'),
          tag: tr('Thư thái ngắm cảnh', 'Panoramic Lounge'),
          fastPathQuery: tr('rooftop coffee mở cửa mấy giờ', 'rooftop coffee opening hours'),
          scenarioId: 'scn-rooftop-coffee',
        },
        {
          poiKey: 'front_desk',
          name: tr('Quầy Lễ Tân & Hỗ Trợ 24/7', '24/7 Front Desk & Concierge'),
          location: tr('Tầng Trệt Sảnh Chính · 24/7', 'Ground Floor Main Lobby · 24/7'),
          tag: tr('Dịch vụ Lễ tân 24/7', 'Front Desk 24/7'),
          fastPathQuery: tr('quầy lễ tân ở đâu', 'where is reception'),
          scenarioId: 'scn-front-desk',
        },
      ];
    }
    if (ageGroup === 'young_adult') {
      if (gender === 'female') {
        return [
          {
            poiKey: 'spa',
            name: tr('Thảo Mộc Spa & Xông Hơi Đá Muối', 'Herbal Spa & Salt Stone Sauna'),
            location: tr('Tầng 5 · 09:00 - 22:00', 'Floor 5 · 09:00 - 22:00'),
            tag: tr('Thư giãn cao cấp', 'Signature Wellness'),
            fastPathQuery: tr('thảo mộc spa ở đâu', 'where is the spa'),
            scenarioId: 'scn-spa',
          },
          {
            poiKey: 'rooftop_coffee',
            name: tr('Rooftop Coffee & View Toàn Cảnh', 'Rooftop Coffee & Skyline View'),
            location: tr('Tầng 6 · 07:00 - 23:00', 'Floor 6 · 07:00 - 23:00'),
            tag: tr('Điểm ngắm cảnh nổi bật', 'Skyline Spot'),
            fastPathQuery: tr('quán cà phê ở đâu', 'where is rooftop coffee'),
            scenarioId: 'scn-rooftop-coffee',
          },
          {
            poiKey: 'infinity_pool',
            name: tr('Hồ Bơi Vô Cực', 'Infinity Pool'),
            location: tr('Tầng 5 · 06:00 - 22:00', 'Floor 5 · 06:00 - 22:00'),
            tag: tr('Hồ bơi ngắm hoàng hôn', 'Sunset Pool'),
            fastPathQuery: tr('hồ bơi ở đâu', 'where is the infinity pool'),
            scenarioId: 'scn-pool',
          },
        ];
      }
      return [
        {
          poiKey: 'gym',
          name: tr('Phòng Tập Gym 24/7', '24/7 Fitness & Gym Center'),
          location: tr('Tầng 5 · Mở cửa 24/7', 'Floor 5 · Open 24/7'),
          tag: tr('Thể thao miễn phí', 'Complimentary Fitness'),
          fastPathQuery: tr('phòng gym ở đâu', 'where is the gym'),
          scenarioId: 'scn-gym',
        },
        {
          poiKey: 'bar',
          name: tr('Sky Lounge Bar & Craft Beer', 'Sky Lounge Bar & Craft Beer'),
          location: tr('Tầng 6 · 16:30 - 01:00', 'Floor 6 · 16:30 - 01:00'),
          tag: tr('Giải trí buổi tối', 'Evening Lounge'),
          fastPathQuery: tr('quầy bar ở đâu', 'where is the sky bar'),
          scenarioId: 'scn-rooftop-bar',
        },
        {
          poiKey: 'karaoke',
          name: tr('Phòng VIP Karaoke Cách Âm', 'Soundproof VIP Karaoke'),
          location: tr('Tầng 6 · 14:00 - 00:00', 'Floor 6 · 14:00 - 00:00'),
          tag: tr('Giải trí nhóm', 'Private Entertainment'),
          fastPathQuery: tr('phòng karaoke ở đâu', 'where is the karaoke room'),
          scenarioId: 'scn-karaoke',
        },
      ];
    }
    if (gender === 'female') {
      return [
        {
          poiKey: 'spa',
          name: tr('Thảo Mộc Spa Trị Liệu Đá Nóng', 'Herbal Hot-Stone Spa'),
          location: tr('Tầng 5 · 09:00 - 22:00', 'Floor 5 · 09:00 - 22:00'),
          tag: tr('Trị liệu chuyên sâu', 'Deep Relaxation'),
          fastPathQuery: tr('dịch vụ spa ở đâu', 'where is the spa'),
          scenarioId: 'scn-spa',
        },
        {
          poiKey: 'restaurant',
          name: tr('Ẩm Thực Tận Phòng 24/7', '24/7 In-Room Dining'),
          location: tr('Tầng 2 Bếp Trung Tâm · 24/7', 'Floor 2 Central Kitchen · 24/7'),
          tag: tr('Ẩm thực 24/7', 'Dining 24/7'),
          fastPathQuery: tr('đặt món tận phòng', 'in-room dining'),
          scenarioId: 'scn-restaurant',
        },
        {
          poiKey: 'rooftop_coffee',
          name: tr('Rooftop Coffee & View Thành Phố', 'Rooftop Coffee & City View'),
          location: tr('Tầng 6 · 07:00 - 23:00', 'Floor 6 · 07:00 - 23:00'),
          tag: tr('Thư giãn yên tĩnh', 'Quiet Lounge'),
          fastPathQuery: tr('rooftop coffee', 'rooftop coffee'),
          scenarioId: 'scn-rooftop-coffee',
        },
      ];
    }
    return [
      {
        poiKey: 'gym',
        name: tr('Phòng Tập Gym 24/7', '24/7 Fitness & Gym Center'),
        location: tr('Tầng 5 · Mở cửa 24/7', 'Floor 5 · Open 24/7'),
        tag: tr('Thể hình & Sức khỏe', 'Fitness & Wellness'),
        fastPathQuery: tr('giờ mở cửa phòng gym', 'gym opening hours'),
        scenarioId: 'scn-gym-hours',
      },
      {
        poiKey: 'bar',
        name: tr('Sky Lounge Bar', 'Sky Lounge Bar'),
        location: tr('Tầng 6 · 16:30 - 01:00', 'Floor 6 · 16:30 - 01:00'),
        tag: tr('Tiếp khách & Đồ uống', 'Cocktails & Wine'),
        fastPathQuery: tr('quầy bar ở đâu', 'where is the bar'),
        scenarioId: 'scn-rooftop-bar',
      },
      {
        poiKey: 'parking_car',
        name: tr('Bãi Đỗ Xe Ô Tô & Trạm Sạc EV', 'Underground Parking & EV Charging'),
        location: tr('Hầm B2 · Mở cửa 24/7', 'Basement B2 · Open 24/7'),
        tag: tr('Bãi đỗ xe an ninh', 'Secure Parking'),
        fastPathQuery: tr('bãi đỗ xe ở đâu', 'where is parking'),
        scenarioId: 'scn-parking',
      },
    ];
  };

  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col overflow-hidden text-[#252823] font-sans select-none"
      style={{ backgroundColor: '#FAF6EB' }}
    >
      {/* Header Bar - aligned seamlessly with all other Admin tabs */}
      <div
        className="min-h-16 px-5 py-2 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#252823' }}>
            {tr('Phân Tích Khuôn Mặt & Biểu Cảm AI', 'AI Face & Emotion Analytics')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {feedSource === 'pi5_tailscale'
              ? tr(
                  `Nhận diện khuôn mặt và cảm xúc thời gian thực từ Camera Pi 5 (${controlIp}:${pi5Port})`,
                  `Real-time facial expression and demographic analysis from Pi 5 Camera (${controlIp}:${pi5Port})`
                )
              : tr(
                  'Chế độ thử nghiệm Webcam máy tính (640x480 @ 15fps)',
                  'Local webcam test mode (640x480 @ 15fps)'
                )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {feedSource === 'pi5_tailscale' && (
            <select
              aria-label={tr('Chọn robot', 'Select robot')}
              value={selectedRobotId}
              onChange={(e) => {
                handleSelectFleetRobot(e.target.value);
                setMjpegStreamKey(Date.now());
              }}
              className="rounded-lg border px-2.5 py-1.5 text-xs font-mono font-semibold outline-none"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
              title={`Pi 5 IP: ${controlIp}`}
            >
              {fleetRobots.length === 0 ? (
                <option value={selectedRobotId}>{selectedRobotId} · {controlIp}</option>
              ) : (
                fleetRobots.map((robot) => (
                  <option key={robot.id} value={robot.id}>
                    {robot.is_online ? '●' : '○'} {robot.id}{robot.ip_address ? ` · ${robot.ip_address}` : ''}
                  </option>
                ))
              )}
            </select>
          )}
          <div
            className="flex items-center rounded-lg border p-0.5 text-xs"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
          >
            <button
              type="button"
              onClick={() => setFeedSource('pi5_tailscale')}
              className="px-2.5 py-1 rounded font-semibold transition-all cursor-pointer text-xs"
              style={
                feedSource === 'pi5_tailscale'
                  ? { backgroundColor: '#252823', color: '#FFFFFF' }
                  : { backgroundColor: 'transparent', color: '#5A544A' }
              }
            >
              Pi 5 Camera
            </button>
            <button
              type="button"
              onClick={() => setFeedSource('local_webcam')}
              className="px-2.5 py-1 rounded font-semibold transition-all cursor-pointer text-xs"
              style={
                feedSource === 'local_webcam'
                  ? { backgroundColor: '#252823', color: '#FFFFFF' }
                  : { backgroundColor: 'transparent', color: '#5A544A' }
              }
            >
              {tr('Webcam thử nghiệm cục bộ', 'Local Webcam Test')}
            </button>
          </div>

          <div
            className="flex items-center rounded-lg border p-0.5 text-xs"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
          >
            <span className="px-2 text-[11px] font-medium" style={{ color: '#4E4A42' }}>
              {tr('Xoay:', 'Rotate:')}
            </span>
            {[0, 90, 180, 270].map((deg) => (
              <button
                key={deg}
                type="button"
                onClick={() => setVideoRotation(deg)}
                className="px-2 py-1 rounded font-semibold transition-all cursor-pointer text-[11px]"
                style={
                  videoRotation === deg
                    ? { backgroundColor: '#252823', color: '#FFFFFF' }
                    : { backgroundColor: 'transparent', color: '#5A544A' }
                }
                title={tr(`Xoay khung hình ${deg}°`, `Rotate frame ${deg}°`)}
              >
                {deg}°
              </button>
            ))}
          </div>

          <div
            className="flex items-center rounded-lg border p-0.5 text-xs"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
          >
            <button
              type="button"
              onClick={() => {
                setFitMode('contain');
                try { localStorage.setItem('kiosk_video_fit', 'contain'); } catch {}
              }}
              className="px-2.5 py-1 rounded font-semibold transition-all cursor-pointer text-[11px]"
              style={
                fitMode === 'contain'
                  ? { backgroundColor: '#252823', color: '#FFFFFF' }
                  : { backgroundColor: 'transparent', color: '#5A544A' }
              }
            >
              {tr('Vừa khung', 'Fit')}
            </button>
            <button
              type="button"
              onClick={() => {
                setFitMode('cover');
                try { localStorage.setItem('kiosk_video_fit', 'cover'); } catch {}
              }}
              className="px-2.5 py-1 rounded font-semibold transition-all cursor-pointer text-[11px]"
              style={
                fitMode === 'cover'
                  ? { backgroundColor: '#252823', color: '#FFFFFF' }
                  : { backgroundColor: 'transparent', color: '#5A544A' }
              }
            >
              {tr('Tràn khung', 'Fill')}
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (feedSource === 'pi5_tailscale') {
                if (streamMode === 'webrtc') connectPi5WebRTC();
                else fallbackToMjpeg();
              } else if (feedSource === 'local_webcam') {
                connectLocalWebcam();
              }
            }}
            className="p-1.5 rounded-lg border transition-colors cursor-pointer hover:bg-[#F2ECE1]/80"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
            title={tr('Kết nối lại luồng camera', 'Reconnect stream')}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleTakeSnapshot}
            className="p-1.5 rounded-lg border transition-colors cursor-pointer hover:bg-[#F2ECE1]/80"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
            title={tr('Chụp ảnh khung hình', 'Capture snapshot')}
          >
            <Camera className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="p-1.5 rounded-lg border transition-colors cursor-pointer hover:bg-[#F2ECE1]/80"
            style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
            title={isFullscreen ? tr('Thoát toàn màn hình', 'Exit fullscreen') : tr('Toàn màn hình', 'Fullscreen')}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="p-4 flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 h-full min-h-0">
          {/* Left Column: Video Viewport + Overlaid Canvas */}
          <div
            className="lg:col-span-6 flex flex-col border rounded-xl overflow-hidden relative bg-white"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="flex-1 min-h-[380px] w-full relative flex items-center justify-center bg-stone-950 overflow-hidden p-2">
              <div
                className="relative flex items-center justify-center transition-all duration-300 w-full h-full"
                style={{
                  transform: `rotate(${videoRotation}deg)`,
                  width: videoRotation % 180 !== 0 ? (fitMode === 'cover' ? '100%' : '75%') : '100%',
                  height: videoRotation % 180 !== 0 ? (fitMode === 'cover' ? '100%' : '75%') : '100%',
                  maxHeight: '100%',
                }}
              >
                {feedSource === 'pi5_tailscale' && streamMode === 'mjpeg' ? (
                  <img
                    key={mjpegStreamKey}
                    ref={imgRef}
                    src={`/api/v1/operations/robot/camera/stream?target_ip=${encodeURIComponent(controlIp)}&port=${encodeURIComponent(pi5Port)}&t=${mjpegStreamKey}`}
                    alt="Pi 5 Stream"
                    crossOrigin="anonymous"
                    onLoad={(e) => {
                      setHasRemoteVideo(true);
                      setConnectionStatus('connected');
                      if (e.target.naturalWidth && e.target.naturalHeight) {
                        setActiveResolution({ width: e.target.naturalWidth, height: e.target.naturalHeight });
                      }
                    }}
                    onError={() => {
                      setHasRemoteVideo(false);
                      setConnectionStatus('disconnected');
                    }}
                    className={`w-full h-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'} ${!hasRemoteVideo && 'hidden'}`}
                  />
                ) : (
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedMetadata={(e) => {
                      e.target.play().catch(() => {});
                    }}
                    onCanPlay={(e) => {
                      e.target.play().catch(() => {});
                    }}
                    className={`w-full h-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'} ${!hasRemoteVideo && 'hidden'}`}
                  />
                )}

                <canvas
                  ref={canvasRef}
                  className={`absolute inset-0 w-full h-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'} pointer-events-none ${
                    !hasRemoteVideo && 'hidden'
                  }`}
                />
              </div>

              {!hasRemoteVideo && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 text-stone-500 gap-2.5 select-none bg-stone-950/95">
                  <VideoOff className="w-10 h-10 text-stone-600" />
                  <div>
                    <h3 className="text-sm font-semibold text-stone-200">
                      {feedSource === 'pi5_tailscale'
                        ? tr('Đang chờ luồng hình ảnh từ Camera Pi 5...', 'Waiting for Pi 5 camera stream...')
                        : tr('Webcam thử nghiệm đang chờ (640x480)', 'Webcam test standby (640x480)')}
                    </h3>
                    <p className="text-xs text-stone-500 mt-1">
                      {feedSource === 'pi5_tailscale'
                        ? tr(
                            `Đang kết nối ${streamMode === 'webrtc' ? 'WebRTC' : 'MJPEG'} tới http://${controlIp}:${pi5Port}`,
                            `Connecting via ${streamMode === 'webrtc' ? 'WebRTC' : 'MJPEG'} to http://${controlIp}:${pi5Port}`
                          )
                        : tr(
                            'Bấm nút Kết nối lại để cấp quyền camera trên trình duyệt',
                            'Click Reconnect to grant browser webcam access'
                          )}
                    </p>
                  </div>
                </div>
              )}

              {activeResolution && (
                <div className="absolute top-3 left-3 flex items-center gap-2 pointer-events-none">
                  <span className="px-2 py-1 rounded text-[10px] font-mono border backdrop-blur-md bg-black/65 border-white/20 text-stone-200">
                    {activeResolution.width}x{activeResolution.height}
                  </span>
                </div>
              )}

              {hasRemoteVideo && isFaceDetected && (
                <div
                  className="absolute bottom-3 left-3 border px-3 py-1.5 rounded-lg flex items-center gap-2 pointer-events-none"
                  style={{ backgroundColor: 'rgba(255, 255, 255, 0.92)', borderColor: '#D3BF9C' }}
                >
                  <span className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                    {activeDisplayEmotion}
                  </span>
                  <span className="text-[11px] font-mono" style={{ color: '#4E4A42' }}>
                    {tr('Cười', 'Smile')}: {Math.round(smileScore * 100)}% · {tr('Nhíu mày', 'Frown')}: {Math.round(frownScore * 100)}%
                  </span>
                </div>
              )}
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-t text-[11px] shrink-0"
              style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#5A544A' }}
            >
              <div className="flex items-center gap-3 flex-wrap">
                <span>
                  {tr('Trạng thái:', 'Status:')}{' '}
                  <strong className="uppercase" style={{ color: '#252823' }}>{connectionStatus}</strong>
                </span>
                <span>
                  AI:{' '}
                  <strong style={{ color: '#252823' }}>
                    {visionModelReady ? tr('Sẵn sàng', 'Ready') : tr('Đang khởi tạo', 'Initializing')}
                  </strong>
                </span>
                <span>
                  {tr('Độ phân giải:', 'Resolution:')}{' '}
                  <strong className="font-mono" style={{ color: '#252823' }}>
                    {activeResolution ? `${activeResolution.width}x${activeResolution.height}` : '640x480'}
                  </strong>
                </span>
                <span>
                  {tr('Góc xoay:', 'Rotation:')}{' '}
                  <strong className="font-mono" style={{ color: '#252823' }}>{videoRotation}°</strong>
                </span>
              </div>

              {feedSource === 'pi5_tailscale' ? (
                <span className="font-mono text-[11px]" style={{ color: '#4E4A42' }}>
                  {selectedRobotId} · {controlIp}
                </span>
              ) : (
                <span className="font-mono text-[11px]" style={{ color: '#4E4A42' }}>
                  640x480 @ 15fps (4:3)
                </span>
              )}
            </div>
          </div>

          {/* Right Column: AI Emotion Analytics & Guest Profile */}
          <div className="lg:col-span-6 flex flex-col gap-3 overflow-y-auto custom-scrollbar pr-0.5">
            {/* 1. AI Expression Analytics Card */}
            <div
              className="border rounded-xl p-3.5 bg-white flex flex-col gap-3 shrink-0"
              style={{ borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: '#E0D0B4' }}>
                <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                  {tr('Phân Tích Biểu Cảm AI', 'AI Expression Analytics')}
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowMeshDiagnostics((prev) => !prev)}
                    className="px-2.5 py-0.5 rounded text-[11px] font-semibold cursor-pointer transition-all border"
                    style={
                      showMeshDiagnostics
                        ? { backgroundColor: '#252823', color: '#FFFFFF', borderColor: '#252823' }
                        : { backgroundColor: '#F2ECE1', color: '#252823', borderColor: '#D3BF9C' }
                    }
                  >
                    {showMeshDiagnostics ? tr('Ẩn chi tiết Mesh', 'Hide Mesh') : tr('Chi tiết Mesh', 'Mesh Details')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsAiEmotionActive((prev) => !prev)}
                    className="px-2.5 py-0.5 rounded text-[11px] font-semibold cursor-pointer transition-all border"
                    style={
                      isAiEmotionActive
                        ? { backgroundColor: '#252823', color: '#FFFFFF', borderColor: '#252823' }
                        : { backgroundColor: '#FFFFFF', color: '#4E4A42', borderColor: '#D3BF9C' }
                    }
                  >
                    {isAiEmotionActive ? 'AI ON' : 'AI OFF'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div
                  className="p-3 rounded-lg border flex items-center justify-between"
                  style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                >
                  <div className="flex flex-col">
                    <span className="text-[10px] uppercase font-semibold" style={{ color: '#4E4A42' }}>
                      {tr('Biểu cảm hiện tại', 'Current Expression')}
                    </span>
                    <span className="text-base font-bold uppercase mt-0.5" style={{ color: '#252823' }}>
                      {activeDisplayEmotion}
                    </span>
                  </div>
                  <span
                    className="text-[10px] px-2 py-0.5 rounded font-semibold border"
                    style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    {overrideEmotion ? tr('Thủ công', 'Override') : tr('Tự động AI', 'Live AI')}
                  </span>
                </div>

                {/* Monochrome Gauges for Smile & Frown */}
                <div
                  className="p-3 rounded-lg border flex flex-col justify-center gap-2"
                  style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                >
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span className="font-medium" style={{ color: '#5A544A' }}>
                        {tr('Độ tươi cười (Smile)', 'Smile')}
                      </span>
                      <span className="font-mono font-bold" style={{ color: '#252823' }}>
                        {Math.round(smileScore * 100)}%
                      </span>
                    </div>
                    <div
                      className="w-full h-1.5 rounded-full overflow-hidden border"
                      style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
                    >
                      <div
                        className="h-full transition-all duration-300"
                        style={{
                          backgroundColor: '#252823',
                          width: `${Math.min(100, Math.round(smileScore * 100))}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span className="font-medium" style={{ color: '#5A544A' }}>
                        {tr('Độ cau mày (Frown)', 'Frown')}
                      </span>
                      <span className="font-mono font-bold" style={{ color: '#252823' }}>
                        {Math.round(frownScore * 100)}%
                      </span>
                    </div>
                    <div
                      className="w-full h-1.5 rounded-full overflow-hidden border"
                      style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
                    >
                      <div
                        className="h-full transition-all duration-300"
                        style={{
                          backgroundColor: '#252823',
                          width: `${Math.min(100, Math.round(frownScore * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Test Robot Expression Override Buttons */}
              <div className="pt-2 border-t space-y-1.5" style={{ borderColor: '#E0D0B4' }}>
                <span className="text-[10px] block uppercase font-semibold" style={{ color: '#4E4A42' }}>
                  {tr('Thử nghiệm biểu cảm mắt Robot:', 'Test / Override Robot Expression:')}
                </span>
                <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                  {[
                    { id: null, label: 'AUTO' },
                    { id: 'happy', label: 'HAPPY' },
                    { id: 'neutral', label: 'NEUTRAL' },
                    { id: 'unhappy', label: 'UNHAPPY' },
                    { id: 'look_up', label: 'UP' },
                    { id: 'look_left', label: 'LEFT' },
                    { id: 'look_right', label: 'RIGHT' },
                    { id: 'look_around', label: 'AROUND' },
                  ].map((mode) => (
                    <button
                      key={String(mode.id)}
                      type="button"
                      onClick={() => handleOverrideEmotion(mode.id)}
                      className="py-1 rounded text-[10px] font-semibold transition-all cursor-pointer border text-center"
                      style={
                        overrideEmotion === mode.id
                          ? { backgroundColor: '#252823', color: '#FFFFFF', borderColor: '#252823' }
                          : { backgroundColor: '#F2ECE1', color: '#252823', borderColor: '#D3BF9C' }
                      }
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 2. Guest Profile & Demographics Card */}
            <div
              className="border rounded-xl p-3.5 bg-white flex flex-col gap-3 shrink-0"
              style={{ borderColor: '#D3BF9C' }}
            >
              <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: '#E0D0B4' }}>
                <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                  {tr('Hồ Sơ Khách & Nhân Khẩu Học', 'Guest Profile & Demographics')}
                </h3>
                <div className="flex items-center gap-1.5">
                  <span
                    className="text-[10px] px-2 py-0.5 rounded font-semibold border"
                    style={
                      isFaceDetected
                        ? { backgroundColor: '#252823', borderColor: '#252823', color: '#FAF6EB' }
                        : { backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#4E4A42' }
                    }
                  >
                    {isFaceDetected ? tr('Đang nhận diện', 'Detected') : tr('Chưa có khuôn mặt', 'No Face')}
                  </span>
                  <span
                    className="text-[10px] px-2 py-0.5 rounded font-mono font-semibold border"
                    style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    {tr('Độ tin cậy:', 'Confidence:')} {isFaceDetected ? `${demographicsConfidence}%` : '--'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div
                  className="p-2.5 rounded-lg border flex flex-col justify-between"
                  style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                >
                  <span className="text-[10px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                    {tr('Giới tính', 'Gender')}
                  </span>
                  <span className="text-sm font-bold mt-0.5" style={{ color: '#252823' }}>
                    {activeGender === 'female' ? tr('Nữ', 'Female') : tr('Nam', 'Male')}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-lg border flex flex-col justify-between"
                  style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                >
                  <span className="text-[10px] font-semibold uppercase" style={{ color: '#4E4A42' }}>
                    {tr('Nhóm tuổi', 'Age Group')}
                  </span>
                  <span className="text-sm font-bold mt-0.5" style={{ color: '#252823' }}>
                    {activeAgeGroup === 'child'
                      ? tr('Trẻ em', 'Child')
                      : activeAgeGroup === 'young_adult'
                        ? tr('Thanh niên (18–35)', 'Young Adult (18–35)')
                        : activeAgeGroup === 'senior'
                          ? tr('Cao tuổi', 'Senior')
                          : tr('Trưởng thành', 'Adult')}
                  </span>
                </div>
              </div>

              {/* Recommended Services */}
              <div className="space-y-2 pt-0.5">
                <span className="block text-[10px] uppercase font-semibold" style={{ color: '#4E4A42' }}>
                  {tr('Dịch vụ đề xuất theo hồ sơ khách', 'Recommended Hotel Services')}
                </span>
                <div className="space-y-2">
                  {getDemographicRecommendations(activeGender, activeAgeGroup).map((rec, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 rounded-lg border flex flex-col gap-1 text-xs transition-colors"
                      style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs leading-tight" style={{ color: '#252823' }}>
                          {rec.name}
                        </span>
                        <span
                          className="text-[10px] px-2 py-0.5 rounded font-semibold border shrink-0"
                          style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                        >
                          {rec.tag}
                        </span>
                      </div>
                      <div className="text-[11px]" style={{ color: '#5A544A' }}>
                        {rec.location}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t" style={{ borderColor: '#E0D0B4' }}>
                        <span
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded border"
                          style={{ backgroundColor: '#FFFFFF', color: '#252823', borderColor: '#D3BF9C' }}
                        >
                          Fast-Path: "{rec.fastPathQuery}"
                        </span>
                        <span
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded border"
                          style={{ backgroundColor: '#FFFFFF', color: '#4E4A42', borderColor: '#D3BF9C' }}
                        >
                          POI: {rec.poiKey.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 3. Facial Landmark Mesh & Blendshapes Diagnostic Panel (Collapsible) */}
            {showMeshDiagnostics && (
              <div
                className="border rounded-xl p-3.5 bg-white flex flex-col gap-2.5 shrink-0"
                style={{ borderColor: '#D3BF9C' }}
              >
                <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: '#E0D0B4' }}>
                  <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: '#252823' }}>
                    {tr('Chỉ Số Chi Tiết Khuôn Mặt (Blendshapes)', 'Facial Mesh & Blendshapes')}
                  </h3>
                  <span className="text-[10px] font-mono font-semibold" style={{ color: '#4E4A42' }}>
                    6 PTS
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  <div
                    className="p-2.5 rounded-lg border space-y-1.5"
                    style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                  >
                    <div className="text-[11px] font-semibold flex items-center justify-between" style={{ color: '#252823' }}>
                      <span>{tr('Khóe miệng cười (Trái / Phải)', 'Mouth Corners (Smile L/R)')}</span>
                      <span className="font-mono">
                        {Math.round(blendshapeMetrics.smileLeft * 100)}% | {Math.round(blendshapeMetrics.smileRight * 100)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: '#F2ECE1' }}>
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#252823', width: `${Math.round(blendshapeMetrics.smileLeft * 50)}%` }}
                      />
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#5A544A', width: `${Math.round(blendshapeMetrics.smileRight * 50)}%` }}
                      />
                    </div>
                  </div>

                  <div
                    className="p-2.5 rounded-lg border space-y-1.5"
                    style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                  >
                    <div className="text-[11px] font-semibold flex items-center justify-between" style={{ color: '#252823' }}>
                      <span>{tr('Hạ chân mày (Trái / Phải)', 'Brow Depression (L/R)')}</span>
                      <span className="font-mono">
                        {Math.round(blendshapeMetrics.browDownLeft * 100)}% | {Math.round(blendshapeMetrics.browDownRight * 100)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: '#F2ECE1' }}>
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#252823', width: `${Math.round(blendshapeMetrics.browDownLeft * 50)}%` }}
                      />
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#5A544A', width: `${Math.round(blendshapeMetrics.browDownRight * 50)}%` }}
                      />
                    </div>
                  </div>

                  <div
                    className="p-2.5 rounded-lg border space-y-1.5"
                    style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                  >
                    <div className="text-[11px] font-semibold flex items-center justify-between" style={{ color: '#252823' }}>
                      <span>{tr('Trễ khóe miệng (Trái / Phải)', 'Mouth Frown (L/R)')}</span>
                      <span className="font-mono">
                        {Math.round(blendshapeMetrics.mouthFrownLeft * 100)}% | {Math.round(blendshapeMetrics.mouthFrownRight * 100)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full overflow-hidden flex gap-0.5" style={{ backgroundColor: '#F2ECE1' }}>
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#252823', width: `${Math.round(blendshapeMetrics.mouthFrownLeft * 50)}%` }}
                      />
                      <div
                        className="h-full transition-all duration-200"
                        style={{ backgroundColor: '#5A544A', width: `${Math.round(blendshapeMetrics.mouthFrownRight * 50)}%` }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div
                      className="p-2 rounded-lg border flex flex-col justify-between"
                      style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                    >
                      <span className="font-semibold" style={{ color: '#4E4A42' }}>
                        {tr('Độ nheo mắt', 'Eye Squint')}
                      </span>
                      <span className="text-xs font-mono font-bold mt-0.5" style={{ color: '#252823' }}>
                        {Math.round(blendshapeMetrics.eyeSquint * 100)}%
                      </span>
                    </div>
                    <div
                      className="p-2 rounded-lg border flex flex-col justify-between"
                      style={{ backgroundColor: '#FCFAF4', borderColor: '#D3BF9C' }}
                    >
                      <span className="font-semibold" style={{ color: '#4E4A42' }}>
                        {tr('Độ mở hàm', 'Jaw Open')}
                      </span>
                      <span className="text-xs font-mono font-bold mt-0.5" style={{ color: '#252823' }}>
                        {Math.round(blendshapeMetrics.jawOpen * 100)}%
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Snapshot Preview Modal */}
      {snapshotUrl && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            className="border rounded-2xl p-5 max-w-xl w-full flex flex-col gap-3 shadow-2xl bg-white"
            style={{ borderColor: '#D3BF9C' }}
          >
            <div className="flex items-center justify-between pb-2 border-b" style={{ borderColor: '#E0D0B4' }}>
              <span className="text-xs font-bold uppercase" style={{ color: '#252823' }}>
                {tr('Ảnh chụp khung hình', 'Captured Snapshot')}
              </span>
              <button
                type="button"
                onClick={() => setSnapshotUrl(null)}
                className="text-xs font-semibold cursor-pointer transition-colors"
                style={{ color: '#4E4A42' }}
              >
                {tr('Đóng', 'Close')}
              </button>
            </div>
            <img
              src={snapshotUrl}
              alt="Snapshot"
              className="rounded-xl w-full object-contain max-h-[400px] border"
              style={{ borderColor: '#D3BF9C' }}
            />
            <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: '#E0D0B4' }}>
              <a
                href={snapshotUrl}
                download={`kiosk-snapshot-${Date.now()}.jpg`}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all"
                style={{ backgroundColor: '#252823', color: '#FFFFFF' }}
              >
                {tr('Tải ảnh về', 'Download')}
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
