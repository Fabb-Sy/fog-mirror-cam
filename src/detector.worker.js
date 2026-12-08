// Hand landmark inference off the main thread, so the page never stalls on
// the GPU readback that MediaPipe's WebGL delegate does every frame.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

let landmarker = null;
let fileset = null;

async function create({ wasmBase, modelPath, numHands, delegate }) {
  // `true` = ES-module build of the wasm loader, required inside a module worker.
  fileset ??= await FilesetResolver.forVisionTasks(wasmBase, true);
  const options = (d) => ({
    baseOptions: { modelAssetPath: modelPath, delegate: d },
    runningMode: 'VIDEO',
    numHands,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  landmarker?.close();
  landmarker = null;
  if (delegate === 'GPU') {
    try {
      landmarker = await HandLandmarker.createFromOptions(fileset, options('GPU'));
      return 'GPU';
    } catch (err) {
      console.warn('[worker] GPU delegate failed, using CPU', err);
    }
  }
  landmarker = await HandLandmarker.createFromOptions(fileset, options('CPU'));
  return 'CPU';
}

self.onmessage = async ({ data: msg }) => {
  if (msg.type === 'init') {
    try {
      const delegate = await create(msg);
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err?.message ?? err) });
    }
  } else if (msg.type === 'frame') {
    const { bitmap, ts } = msg;
    try {
      const t0 = performance.now();
      const r = landmarker.detectForVideo(bitmap, ts);
      const inferMs = performance.now() - t0;
      self.postMessage({
        type: 'result',
        inferMs,
        landmarks: r.landmarks,
        worldLandmarks: r.worldLandmarks,
        handedness: r.handedness,
      });
    } catch (err) {
      self.postMessage({ type: 'result', inferMs: 0, error: String(err?.message ?? err), landmarks: [], worldLandmarks: [], handedness: [] });
    } finally {
      bitmap.close();
    }
  } else if (msg.type === 'options') {
    await landmarker?.setOptions(msg.options);
  }
};
