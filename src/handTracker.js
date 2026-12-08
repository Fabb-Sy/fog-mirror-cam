import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

const BASE = import.meta.env.BASE_URL;

/**
 * MediaPipe Tasks HandLandmarker in VIDEO mode. VIDEO mode keeps tracking
 * between frames (the palm detector only reruns when a hand is lost),
 * which is both faster and steadier than running detection on every frame.
 */
export async function createHandTracker({ numHands = 2 } = {}) {
  const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: `${BASE}models/hand_landmarker.task`, delegate },
    runningMode: 'VIDEO',
    numHands,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    const landmarker = await HandLandmarker.createFromOptions(fileset, options('GPU'));
    return { landmarker, delegate: 'GPU' };
  } catch (err) {
    console.warn('[hands] GPU delegate failed, using CPU', err);
    const landmarker = await HandLandmarker.createFromOptions(fileset, options('CPU'));
    return { landmarker, delegate: 'CPU' };
  }
}

/**
 * Runs `onFrame(now, meta)` exactly once per *new* camera frame.
 * requestVideoFrameCallback avoids both duplicate work (rAF faster than the
 * camera) and skipped frames; falls back to rAF + currentTime polling.
 */
export function onEachVideoFrame(video, onFrame) {
  let stopped = false;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const step = (now, meta) => {
      if (stopped) return;
      onFrame(now, meta);
      video.requestVideoFrameCallback(step);
    };
    video.requestVideoFrameCallback(step);
  } else {
    let lastTime = -1;
    const step = (now) => {
      if (stopped) return;
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        onFrame(now, {});
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  return () => { stopped = true; };
}
