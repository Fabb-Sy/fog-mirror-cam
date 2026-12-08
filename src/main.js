import { HandLandmarker } from '@mediapipe/tasks-vision';
import { openCamera, listCameras, describeCameraError } from './camera.js';
import { createHandTracker, onEachVideoFrame } from './handTracker.js';
import { HandTracks } from './hands.js';
import { createMapper } from './viewport.js';
import { Ink } from './ink.js';

// ── config (live-tunable from the D panel, persisted per browser) ──────
const DEFAULTS = { minCutoff: 1.0, beta: 0.006, enter: 0.3 };
const saved = (() => {
  try { return JSON.parse(localStorage.getItem('fogmirror.tuning') || '{}'); } catch { return {}; }
})();
const tuning = { ...DEFAULTS, ...saved };
const cfg = {
  filter: { minCutoff: tuning.minCutoff, beta: tuning.beta, dCutoff: 1.0 },
  pinch: { enter: tuning.enter, gap: 0.12 },
  releaseDelay: 0.06, // s the fingers must stay apart before a stroke ends
  lostAfter: 0.15, // s a hand may vanish without breaking the stroke
};
const saveTuning = () => {
  try {
    localStorage.setItem('fogmirror.tuning', JSON.stringify({
      minCutoff: cfg.filter.minCutoff, beta: cfg.filter.beta, enter: cfg.pinch.enter,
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
const ink = new Ink();
const hands = new HandTracks(cfg);
hands.onStrokeEnd = (s) => ink.commit(s);
let tracker = null;
let camInfo = null;
let W = 0, H = 0, dpr = 1;
let showDebug = false;
let started = false;
let lastTs = -1;
const stats = { detectMs: 0, detectHz: 0, latencyMs: null, lastDetectAt: 0 };
const lastPalm = new Map();

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  overlay.width = Math.round(W * dpr);
  overlay.height = Math.round(H * dpr);
  ink.resize(W, H, dpr);
}
window.addEventListener('resize', resize);
resize();

// ── load model immediately so it's ready by the time the user clicks ──
createHandTracker({ numHands: 2 })
  .then((t) => {
    tracker = t;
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

// ── detection: once per camera frame ───────────────────────────────────
function detect(_now, meta) {
  if (!tracker || video.readyState < 2 || !video.videoWidth) return;
  let ts = performance.now();
  if (ts <= lastTs) ts = lastTs + 0.01; // MediaPipe needs strictly increasing timestamps
  lastTs = ts;

  const t0 = performance.now();
  const result = tracker.landmarker.detectForVideo(video, ts);
  const t1 = performance.now();

  stats.detectMs = stats.detectMs * 0.9 + (t1 - t0) * 0.1;
  if (stats.lastDetectAt) {
    const hz = 1000 / (t1 - stats.lastDetectAt);
    stats.detectHz = stats.detectHz * 0.9 + hz * 0.1;
  }
  stats.lastDetectAt = t1;
  if (meta?.captureTime) stats.latencyMs = t1 - meta.captureTime;

  const toScreen = createMapper(video.videoWidth, video.videoHeight, W, H);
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
}

// ── render: every display frame ────────────────────────────────────────
function render() {
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.drawImage(ink.canvas, 0, 0);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);

  for (const h of hands.tracks) {
    if (h.stroke) Ink.draw(octx, h.visiblePoints(), h.stroke.width);
  }
  if (showDebug) drawSkeletons();
  for (const h of hands.tracks) drawCursor(h);
  updateBar();

  requestAnimationFrame(render);
}

function drawCursor(h) {
  const ctx = octx;
  ctx.save();
  if (h.fist) {
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(h.palmX, h.palmY, h.palmR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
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
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 6;
  ctx.fillStyle = h.pinching ? '#ffd6ec' : '#ffffff';
  ctx.fillText('✦', h.x, h.y);
  ctx.restore();
}

function drawSkeletons() {
  const ctx = octx;
  const toScreen = createMapper(video.videoWidth || 1, video.videoHeight || 1, W, H);
  ctx.save();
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
  ctx.restore();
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
    `model    ${tracker?.delegate ?? '-'} · ${stats.detectMs.toFixed(1)} ms · ${stats.detectHz.toFixed(0)} Hz`,
    `latency  ${stats.latencyMs != null ? `${stats.latencyMs.toFixed(0)} ms capture→result` : 'n/a'}`,
    `hands    ${hands.tracks.filter((h) => h.seen).length}`,
  ];
  for (const h of hands.tracks) {
    const state = h.fist ? 'FIST' : h.pinching ? 'PINCH' : 'open';
    lines.push(`  #${h.id} ${state.padEnd(5)} ratio ${h.ratio.toFixed(2)} · ${Math.round(h.pointerFilter.speed)} px/s`);
  }
  readouts.textContent = lines.join('\n');
}, 200);

function bindSlider(id, get, set) {
  const el = $(id);
  el.value = get();
  el.addEventListener('input', () => {
    set(Number(el.value));
    updateMarks();
    saveTuning();
  });
}
bindSlider('minCutoff', () => cfg.filter.minCutoff, (v) => (cfg.filter.minCutoff = v));
bindSlider('beta', () => cfg.filter.beta, (v) => (cfg.filter.beta = v));
bindSlider('enter', () => cfg.pinch.enter, (v) => (cfg.pinch.enter = v));
updateMarks();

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
  const k = e.key.toLowerCase();
  if (k === 'd') {
    showDebug = !showDebug;
    hud.hidden = !showDebug;
    document.body.classList.toggle('running', started && !showDebug);
  } else if (k === 'c') {
    hands.clearStrokes();
    ink.clear();
  } else if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  }
});
