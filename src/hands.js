import { OneEuro2D } from './oneEuro.js';

const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const PALM = [0, 5, 9, 13, 17];
const FINGERS = [[8, 6], [12, 10], [16, 14], [20, 18]]; // [tip, pip]

/**
 * Thumb-tip ↔ index-tip distance divided by palm length (wrist → middle MCP),
 * measured on MediaPipe *world* landmarks (metric 3D). Dividing by palm size
 * makes it independent of how far the hand is from the camera, and 3D means
 * a pinch seen edge-on still reads correctly. ~0.2 touching, ~1.0 open.
 */
export function pinchRatio(w) {
  return d3(w[4], w[8]) / Math.max(1e-4, d3(w[0], w[9]));
}

function curledFingers(w) {
  let n = 0;
  for (const [tip, pip] of FINGERS) if (d3(w[tip], w[0]) < d3(w[pip], w[0])) n++;
  return n;
}

let nextId = 1;

class HandState {
  constructor(cfg) {
    this.id = nextId++;
    this.cfg = cfg;
    this.pointerFilter = new OneEuro2D(cfg.filter);
    this.palmFilter = new OneEuro2D(cfg.filter);
    this.x = this.y = 0; // filtered pointer (screen px)
    this.rawX = this.rawY = 0; // unfiltered pointer, for the debug view
    this.palmX = this.palmY = 0;
    this.palmR = 40;
    this.ratio = 1;
    this.closeness = 0; // 0 open → 1 pinched, drives the cursor ring
    this.pinching = false;
    this.fist = false;
    this.fistVotes = 0;
    this.pendingSince = 0; // time fingers started to separate
    this.pendingCount = 0;
    this.stroke = null; // { points: [{x,y,t,v}], width }
    this.lastSeen = -1;
    this.wrist = null;
    this.landmarks = null;
    this.score = 0;
    this.seen = false;
  }

  update(lm, w, score, t, toScreen, brushWidth) {
    const { cfg } = this;
    if (t - this.lastSeen > cfg.lostAfter) {
      this.pointerFilter.reset();
      this.palmFilter.reset();
    }
    this.lastSeen = t;
    this.seen = true;
    this.landmarks = lm;
    this.wrist = lm[0];
    this.score = score;

    // ── gesture readings ────────────────────────────────────────────
    const ratio = pinchRatio(w);
    this.ratio = ratio;
    const enter = cfg.pinch.enter;
    const release = enter + cfg.pinch.gap;
    const far = release * 1.8;
    this.closeness = clamp01((far - ratio) / (far - enter));

    // ── pointer: index tip, sliding to the thumb/index contact point
    //    as the pinch closes, so the ink lands where the fingers meet.
    const tip = toScreen(lm[8]);
    const th = toScreen(lm[4]);
    const c = this.closeness;
    this.rawX = lerp(tip.x, (tip.x + th.x) / 2, c);
    this.rawY = lerp(tip.y, (tip.y + th.y) / 2, c);
    const p = this.pointerFilter.filter(this.rawX, this.rawY, t);
    this.x = p.x;
    this.y = p.y;

    // ── palm (for wiping)
    let px = 0, py = 0;
    for (const i of PALM) {
      const s = toScreen(lm[i]);
      px += s.x; py += s.y;
    }
    const pp = this.palmFilter.filter(px / PALM.length, py / PALM.length, t);
    this.palmX = pp.x;
    this.palmY = pp.y;
    const a = toScreen(lm[0]), b = toScreen(lm[9]);
    this.palmR = Math.hypot(a.x - b.x, a.y - b.y) * 0.95;

    // ── fist (3 agreeing frames to flip, never while drawing)
    const fistLike = curledFingers(w) >= 4 && !this.pinching;
    if (fistLike === this.fist) this.fistVotes = 0;
    else if (++this.fistVotes >= 3) {
      this.fist = fistLike;
      this.fistVotes = 0;
    }

    // ── pinch state machine with hysteresis + release debounce
    let ended = null;
    if (!this.pinching) {
      if (!this.fist && ratio < enter) {
        this.pinching = true;
        this.pendingSince = 0;
        this.pendingCount = 0;
        this.stroke = { points: [], width: brushWidth };
      }
    } else if (ratio > release) {
      if (!this.pendingSince) this.pendingSince = t;
      this.pendingCount++;
      if (t - this.pendingSince >= cfg.releaseDelay) {
        ended = this.endStroke();
      }
    } else {
      this.pendingSince = 0;
      this.pendingCount = 0;
    }
    if (this.pinching) {
      this.stroke.points.push({ x: this.x, y: this.y, t, v: this.pointerFilter.speed });
    }
    return ended;
  }

  /** Points recorded while the fingers were already opening are dropped:
   *  that's the little "tail" that makes air-drawn strokes look sloppy. */
  endStroke() {
    if (!this.stroke) return null;
    const s = this.stroke;
    const drop = Math.min(this.pendingCount, Math.max(0, s.points.length - 1));
    if (drop) s.points.length -= drop;
    this.stroke = null;
    this.pinching = false;
    this.pendingSince = 0;
    this.pendingCount = 0;
    return s.points.length ? s : null;
  }

  /** Points safe to render right now (excludes the uncertain release tail). */
  visiblePoints() {
    if (!this.stroke) return [];
    const pts = this.stroke.points;
    return this.pendingCount ? pts.slice(0, Math.max(1, pts.length - this.pendingCount)) : pts;
  }
}

/**
 * Keeps a stable identity per physical hand. Detections are matched to
 * existing tracks by wrist proximity, not by the Left/Right label (which
 * can flicker), so a stroke survives label flips and 1–2 dropped frames.
 */
export class HandTracks {
  constructor(cfg) {
    this.cfg = cfg;
    this.tracks = [];
    this.onStrokeEnd = () => {};
  }

  update(result, t, toScreen, brushWidth) {
    const dets = result.landmarks.map((lm, i) => ({
      lm,
      w: result.worldLandmarks[i],
      score: (result.handedness ?? result.handednesses)?.[i]?.[0]?.score ?? 0,
    }));
    for (const tr of this.tracks) tr.seen = false;

    const free = new Set(this.tracks);
    for (const d of dets) {
      let best = null, bestDist = 0.25; // normalized image units
      for (const tr of free) {
        const dist = Math.hypot(tr.wrist.x - d.lm[0].x, tr.wrist.y - d.lm[0].y);
        if (dist < bestDist) { best = tr; bestDist = dist; }
      }
      if (best) free.delete(best);
      else this.tracks.push((best = new HandState(this.cfg)));
      const ended = best.update(d.lm, d.w, d.score, t, toScreen, brushWidth);
      if (ended) this.onStrokeEnd(ended);
    }

    this.tracks = this.tracks.filter((tr) => {
      if (tr.seen || t - tr.lastSeen <= this.cfg.lostAfter) return true;
      const ended = tr.endStroke();
      if (ended) this.onStrokeEnd(ended);
      return false;
    });
  }

  clearStrokes() {
    for (const tr of this.tracks) tr.endStroke();
  }
}
