import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

const BASE = import.meta.env.BASE_URL;
const WASM = `${new URL(`${BASE}mediapipe/wasm`, location.href)}`;
const MODEL = `${new URL(`${BASE}models/hand_landmarker.task`, location.href)}`;

/**
 * Hand detector with one interface for two backends:
 *  - worker: inference in a Web Worker (default, keeps the page smooth)
 *  - main:   same thing on the main thread (fallback for old browsers)
 *
 * `detect(video, ts)` resolves with { landmarks, worldLandmarks, handedness, inferMs }.
 * Frames are downscaled to `inputWidth` before inference: MediaPipe crops
 * the hand to 224×224 anyway, so 960 px wide loses nothing at arm's length
 * while making each upload ~2× cheaper than 1280.
 */
export async function createDetector(settings) {
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    try {
      return await createWorkerDetector(settings);
    } catch (err) {
      console.warn('[hands] worker detector failed, falling back to main thread', err);
    }
  }
  return createMainDetector(settings);
}

function frameSize(video, inputWidth) {
  const w = Math.min(inputWidth, video.videoWidth);
  return { w, h: Math.round((w * video.videoHeight) / video.videoWidth) };
}

function createWorkerDetector(settings) {
  const worker = new Worker(new URL('./detector.worker.js', import.meta.url), { type: 'module' });
  let pending = null; // only ever one frame in flight: no queue, no growing lag
  let ready = null;

  worker.onmessage = ({ data: m }) => {
    if (m.type === 'ready') ready?.resolve(m.delegate);
    else if (m.type === 'error') ready?.reject(new Error(m.message));
    else if (m.type === 'result') {
      const p = pending;
      pending = null;
      p?.resolve(m);
    }
  };
  worker.onerror = (e) => {
    ready?.reject(e);
    pending?.reject(e);
    pending = null;
  };

  const init = (s) =>
    new Promise((resolve, reject) => {
      ready = { resolve, reject };
      const timer = setTimeout(() => reject(new Error('worker init timeout')), 30000);
      ready.resolve = (d) => { clearTimeout(timer); resolve(d); };
      worker.postMessage({ type: 'init', wasmBase: WASM, modelPath: MODEL, numHands: s.numHands, delegate: s.delegate });
    });

  return init(settings).then((delegate) => {
    const api = {
      mode: 'worker',
      delegate,
      inputWidth: settings.inputWidth,
      async detect(video, ts) {
        const { w, h } = frameSize(video, api.inputWidth);
        const bitmap = await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
          worker.postMessage({ type: 'frame', bitmap, ts }, [bitmap]);
        });
      },
      setNumHands(n) {
        settings.numHands = n;
        worker.postMessage({ type: 'options', options: { numHands: n } });
      },
      async setDelegate(d) {
        settings.delegate = d;
        api.delegate = await init(settings);
      },
      close() {
        worker.terminate();
      },
    };
    return api;
  }, (err) => {
    worker.terminate();
    throw err;
  });
}

async function createMainDetector(settings) {
  const fileset = await FilesetResolver.forVisionTasks(WASM);
  let landmarker = null;
  const create = async (delegate, numHands) => {
    landmarker?.close();
    const opts = (d) => ({
      baseOptions: { modelAssetPath: MODEL, delegate: d },
      runningMode: 'VIDEO',
      numHands,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    if (delegate === 'GPU') {
      try {
        landmarker = await HandLandmarker.createFromOptions(fileset, opts('GPU'));
        return 'GPU';
      } catch (err) {
        console.warn('[hands] GPU delegate failed, using CPU', err);
      }
    }
    landmarker = await HandLandmarker.createFromOptions(fileset, opts('CPU'));
    return 'CPU';
  };
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  const api = {
    mode: 'main',
    delegate: await create(settings.delegate, settings.numHands),
    inputWidth: settings.inputWidth,
    async detect(video, ts) {
      const { w, h } = frameSize(video, api.inputWidth);
      let src = video;
      if (w < video.videoWidth) {
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx.drawImage(video, 0, 0, w, h);
        src = canvas;
      }
      const t0 = performance.now();
      const r = landmarker.detectForVideo(src, ts);
      return { landmarks: r.landmarks, worldLandmarks: r.worldLandmarks, handedness: r.handedness, inferMs: performance.now() - t0 };
    },
    setNumHands(n) {
      settings.numHands = n;
      landmarker.setOptions({ numHands: n });
    },
    async setDelegate(d) {
      settings.delegate = d;
      api.delegate = await create(d, settings.numHands);
    },
    close() {
      landmarker?.close();
    },
  };
  return api;
}

/**
 * Runs `onFrame(now, meta)` once per *new* camera frame.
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
