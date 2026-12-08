/**
 * Temporary "test ink" so precision can be judged by eye.
 * In the next step this becomes the mask that wipes the fog.
 *
 * Committed strokes live on their own DOM canvas: they're drawn once and
 * then left to the compositor, instead of being re-blitted every frame.
 */
export class Ink {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
  }

  resize(w, h, dpr) {
    const { canvas } = this;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (canvas.width === bw && canvas.height === bh) return;
    let snapshot = null;
    if (canvas.width && canvas.height) {
      snapshot = document.createElement('canvas');
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      snapshot.getContext('2d').drawImage(canvas, 0, 0);
    }
    canvas.width = bw;
    canvas.height = bh;
    if (snapshot) this.ctx.drawImage(snapshot, 0, 0, bw, bh);
    this.dpr = dpr;
  }

  /** Quadratic curves through segment midpoints: smooth even at 30 Hz input. */
  static tracePath(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) {
      ctx.lineTo(pts[0].x + 0.01, pts[0].y);
      return;
    }
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  /** Glow = one wide translucent pass under the core line. Two plain strokes
   *  cost a fraction of `shadowBlur`, which re-blurs the whole path. */
  static draw(ctx, pts, width) {
    if (!pts.length) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    Ink.tracePath(ctx, pts);
    ctx.strokeStyle = 'rgba(255, 214, 236, 0.22)';
    ctx.lineWidth = width * 1.7;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = width;
    ctx.stroke();
  }

  commit(stroke) {
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    Ink.draw(this.ctx, stroke.points, stroke.width);
  }

  /** Round eraser swept from (x0,y0) to (x1,y1). */
  erase(x0, y0, x1, y1, r) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1 + 0.01, y1);
    ctx.stroke();
    ctx.restore();
  }

  clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
