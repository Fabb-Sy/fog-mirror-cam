import { HandLandmarker } from '@mediapipe/tasks-vision';
import { openCamera, listCameras, describeCameraError } from './camera.js';
import { createDetector, onEachVideoFrame } from './handTracker.js';
import { HandTracks } from './hands.js';
import { createMapper } from './viewport.js';
import { Ink } from './ink.js';

// ── config (live-tunable from the D panel, persisted per browser) ──────
const DEFAULTS = {
  minCutoff: 1.0,
  beta: 0.006,
  enter: 0.3,
  numHands: 1, // 2 makes MediaPipe rerun palm detection every frame while only one hand is visible
  delegate: 'GPU',
  inputWidth: 960,
};
const STORE_KEY = 'fogmirror.tuning';
const tuning = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
})();
const cfg = {
  filter: { minCutoff: tuning.minCutoff, beta: tuning.beta, dCutoff: 1.0 },
  pinch: { enter: tuning.enter, gap: 0.12 },
  releaseDelay: 0.06, // s the fingers must stay apart before a stroke ends
  lostAfter: 0.15, // s a hand may vanish without breaking the stroke
};
const detectorSettings = { numHands: tuning.numHands, delegate: tuning.delegate, inputWidth: tuning.inputWidth };
const saveTuning = () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      minCutoff: cfg.filter.minCutoff, beta: cfg.filter.beta, enter: cfg.pinch.enter,
      numHands: detectorSettings.numHands, delegate: detectorSettings.delegate, inputWidth: detectorSettings.inputWidth,
    }));
  } catch { /* storage blocked: tuning just won't persist */ }
};

// ── dom ────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const video = $('cam');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const startBtn = $('start');
const introMsg = $('intro-msg');
const brush = $('brush');
const hud = $('hud');
const readouts = $('readouts');
const barFill = $('bar-fill');

// ── state ──────────────────────────────────────────────────────────────
const ink = new Ink($('ink'));
const hands = new HandTracks(cfg);
hands.onStrokeEnd = (s) => ink.commit(s);
let detector = null;
let camInfo = null;
let W = 0, H = 0, dpr = 1;
let showDebug = false;
let started = false;
let dirty = true; // overlay only repaints when something actually changed
let inFlight = false;
let lastTs = -1;
const stats = { inferMs: 0, roundMs: 0, detectHz: 0, lastDoneAt: 0, skipped: 0, latencyMs: null };
const lastPalm = new Map();
// With no hand in view MediaPipe runs its (expensive) palm detector on every
// frame just to look for one. Polling at ~10 Hz while idle saves most of that;
// the first frame that finds a hand switches back to full camera rate.
const IDLE_INTERVAL_MS = 100;

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  W = window.innerWidth;
  H = window.innerHeight;
  overlay.width = Math.round(W * dpr);
  overlay.height = Math.round(H * dpr);
  ink.resize(W, H, dpr);
  dirty = true;
}
window.addEventListener('resize', resize);
resize();

// ── load model immediately so it's ready by the time the user clicks ──
createDetector(detectorSettings)
  .then((d) => {
    detector = d;
    startBtn.disabled = false;
    startBtn.textContent = 'start mirror';
  })
  .catch((err) => {
    console.error(err);
    startBtn.textContent = 'model failed to load';
    introMsg.textContent = String(err?.message ?? err);
  });

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  startBtn.textContent = 'opening camera…';
  try {
    camInfo = await openCamera(video);
  } catch (err) {
    introMsg.textContent = describeCameraError(err);
    startBtn.disabled = false;
    startBtn.textContent = 'try again';
    return;
  }
  started = true;
  $('intro').hidden = true;
  $('pill').hidden = false;
  document.body.classList.add('running');
  fillCameraSelect();
  onEachVideoFrame(video, detect);
  requestAnimationFrame(render);
});

// ── detection: newest camera frame only, one in flight at a time ───────
// If inference is slower than the camera, frames are skipped instead of
// queued, so the cursor never falls further and further behind.
async function detect(_now, meta) {
  if (!detector || video.readyState < 2 || !video.videoWidth) return;
  if (inFlight) {
    stats.skipped++;
    return;
  }
  if (!hands.tracks.length && performance.now() - stats.lastDoneAt < IDLE_INTERVAL_MS) return;
  inFlight = true;
  let ts = performance.now();
  if (ts <= lastTs) ts = lastTs + 0.01; // MediaPipe needs strictly increasing timestamps
  lastTs = ts;
  const captureTime = meta?.captureTime;

  let result;
  try {
    result = await detector.detect(video, ts);
  } catch (err) {
    console.warn('[hands] detect failed', err);
    return;
  } finally {
    inFlight = false;
  }
  const done = performance.now();
  stats.inferMs = stats.inferMs * 0.9 + result.inferMs * 0.1;
  stats.roundMs = stats.roundMs * 0.9 + (done - ts) * 0.1;
  if (stats.lastDoneAt) stats.detectHz = stats.detectHz * 0.9 + (1000 / (done - stats.lastDoneAt)) * 0.1;
  stats.lastDoneAt = done;
  if (captureTime) stats.latencyMs = done - captureTime;

  const toScreen = createMapper(video.videoWidth, video.videoHeight, W, H);
  const hadHands = hands.tracks.length > 0;
  hands.update(result, ts / 1000, toScreen, Number(brush.value));

  // fist = wipe the test ink, swept between frames so fast wipes leave no gaps
  for (const h of hands.tracks) {
    if (!h.seen) continue;
    const prev = lastPalm.get(h.id);
    if (h.fist) {
      ink.erase(prev?.x ?? h.palmX, prev?.y ?? h.palmY, h.palmX, h.palmY, h.palmR);
      lastPalm.set(h.id, { x: h.palmX, y: h.palmY });
    } else lastPalm.delete(h.id);
  }
  // nothing on screen before or after: skip the repaint entirely
  if (hadHands || hands.tracks.length || showDebug) dirty = true;
}

// ── render: only when a new result arrived ─────────────────────────────
function render() {
  requestAnimationFrame(render);
  if (!dirty) return;
  dirty = false;

  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);

  for (const h of hands.tracks) {
    if (h.stroke) Ink.draw(octx, h.visiblePoints(), h.stroke.width);
  }
  if (showDebug) drawSkeletons();
  for (const h of hands.tracks) drawCursor(h);
  updateBar();
}

function drawCursor(h) {
  const ctx = octx;
  if (h.fist) {
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(h.palmX, h.palmY, h.palmR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  // ring that tightens as thumb and index approach: feedback before the pinch fires
  const c = h.closeness;
  if (!h.pinching && c > 0.02) {
    ctx.strokeStyle = `rgba(255,214,236,${0.25 + c * 0.6})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(h.x, h.y, 8 + (1 - c) * 22, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.font = `${h.pinching ? 14 : 20}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.strokeText('✦', h.x, h.y);
  ctx.fillStyle = h.pinching ? '#ffd6ec' : '#ffffff';
  ctx.fillText('✦', h.x, h.y);
}

function drawSkeletons() {
  const ctx = octx;
  const toScreen = createMapper(video.videoWidth || 1, video.videoHeight || 1, W, H);
  for (const h of hands.tracks) {
    if (!h.landmarks) continue;
    const pts = h.landmarks.map(toScreen);
    ctx.strokeStyle = 'rgba(154,208,255,0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const { start, end } of HandLandmarker.HAND_CONNECTIONS) {
      ctx.moveTo(pts[start].x, pts[start].y);
      ctx.lineTo(pts[end].x, pts[end].y);
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(154,208,255,0.9)';
    for (const p of pts) ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
    // raw (red) vs filtered (✦) pointer shows what the One Euro filter removes
    ctx.fillStyle = '#ff5a7a';
    ctx.beginPath();
    ctx.arc(h.rawX, h.rawY, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ── readouts (D) ───────────────────────────────────────────────────────
function updateBar() {
  if (!showDebug) return;
  const h = hands.tracks[0];
  barFill.style.width = `${Math.min(1, h ? h.ratio : 1) * 100}%`;
  barFill.classList.toggle('on', !!h?.pinching);
}

function updateMarks() {
  $('bar-enter').style.left = `${cfg.pinch.enter * 100}%`;
  $('bar-release').style.left = `${(cfg.pinch.enter + cfg.pinch.gap) * 100}%`;
}

setInterval(() => {
  if (!showDebug) return;
  const s = camInfo?.settings ?? {};
  const lines = [
    `camera   ${s.width ?? video.videoWidth}×${s.height ?? video.videoHeight} @ ${s.frameRate ? Math.round(s.frameRate) : '?'} fps`,
    `model    ${detector?.delegate ?? '-'} · ${detector?.mode ?? '-'} thread · ${detectorSettings.inputWidth}px`,
    `infer    ${stats.inferMs.toFixed(1)} ms · round-trip ${stats.roundMs.toFixed(1)} ms`,
    `rate     ${stats.detectHz.toFixed(0)} Hz${hands.tracks.length ? '' : ' (idle)'} · skipped ${stats.skipped}`,
    `latency  ${stats.latencyMs != null ? `${stats.latencyMs.toFixed(0)} ms capture→result` : 'n/a'}`,
    `hands    ${hands.tracks.filter((h) => h.seen).length}`,
  ];
  for (const h of hands.tracks) {
    const state = h.fist ? 'FIST' : h.pinching ? 'PINCH' : 'open';
    lines.push(`  #${h.id} ${state.padEnd(5)} ratio ${h.ratio.toFixed(2)} · ${Math.round(h.pointerFilter.speed)} px/s`);
  }
  readouts.textContent = lines.join('\n');
}, 250);

function bindSlider(id, get, set) {
  const el = $(id);
  el.value = get();
  el.addEventListener('input', () => {
    set(Number(el.value));
    updateMarks();
    saveTuning();
    dirty = true;
  });
}
bindSlider('minCutoff', () => cfg.filter.minCutoff, (v) => (cfg.filter.minCutoff = v));
bindSlider('beta', () => cfg.filter.beta, (v) => (cfg.filter.beta = v));
bindSlider('enter', () => cfg.pinch.enter, (v) => (cfg.pinch.enter = v));
updateMarks();

function bindSelect(id, get, set) {
  const el = $(id);
  el.value = String(get());
  el.addEventListener('change', async () => {
    el.disabled = true;
    try {
      await set(el.value);
      saveTuning();
    } finally {
      el.disabled = false;
      el.value = String(get());
    }
  });
}
bindSelect('num-hands', () => detectorSettings.numHands, (v) => {
  detectorSettings.numHands = Number(v);
  detector?.setNumHands(Number(v));
});
bindSelect('delegate', () => detectorSettings.delegate, async (v) => {
  detectorSettings.delegate = v;
  await detector?.setDelegate(v);
});
bindSelect('input-width', () => detectorSettings.inputWidth, (v) => {
  detectorSettings.inputWidth = Number(v);
  if (detector) detector.inputWidth = Number(v);
});

async function fillCameraSelect() {
  const sel = $('camera-select');
  const cams = await listCameras();
  const current = camInfo?.settings?.deviceId;
  sel.innerHTML = '';
  for (const c of cams) {
    const o = document.createElement('option');
    o.value = c.deviceId;
    o.textContent = c.label || `camera ${sel.length + 1}`;
    o.selected = c.deviceId === current;
    sel.append(o);
  }
  sel.onchange = async () => {
    try {
      camInfo = await openCamera(video, sel.value);
    } catch (err) {
      alert(describeCameraError(err));
    }
  };
}

// ── keys ───────────────────────────────────────────────────────────────
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof HTMLSelectElement) return;
  const k = e.key.toLowerCase();
  if (k === 'd') {
    showDebug = !showDebug;
    hud.hidden = !showDebug;
    document.body.classList.toggle('running', started && !showDebug);
    dirty = true;
  } else if (k === 'c') {
    hands.clearStrokes();
    ink.clear();
    dirty = true;
  } else if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  }
});
