/**
 * Temporary "test ink" so precision can be judged by eye.
 * In the next step this becomes the mask that wipes the fog.
 */
export class Ink {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.dpr = 1;
  }

  resize(w, h, dpr) {
    const old = this.canvas;
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d');
    if (old.width && old.height) ctx.drawImage(old, 0, 0, c.width, c.height);
    this.canvas = c;
    this.ctx = ctx;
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

  static draw(ctx, pts, width) {
    if (!pts.length) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.shadowColor = 'rgba(255, 214, 236, 0.85)';
    ctx.shadowBlur = width * 0.6;
    ctx.lineWidth = width;
    Ink.tracePath(ctx, pts);
    ctx.stroke();
    ctx.restore();
  }

  commit(stroke) {
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    Ink.draw(this.ctx, stroke.points, stroke.width);
  }

  /** Soft round eraser swept from (x0,y0) to (x1,y1). */
  erase(x0, y0, x1, y1, r) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (r * 0.3)));
    for (let i = 1; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      const g = ctx.createRadialGradient(x, y, r * 0.4, x, y, r);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
  }

  clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
