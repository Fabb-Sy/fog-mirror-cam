// One Euro filter (Casiez et al. 2012), 2D variant.
// Low speed  -> low cutoff  -> heavy smoothing (kills jitter when hovering).
// High speed -> high cutoff -> almost no lag (strokes stay sharp).
// The cutoff is driven by the *speed magnitude*, so x and y lag equally
// and curves don't get skewed.
const alpha = (cutoff, dt) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuro2D {
  constructor(params) {
    this.params = params; // shared, live-tunable: { minCutoff, beta, dCutoff }
    this.reset();
  }

  reset() {
    this.x = this.y = null;
    this.dx = this.dy = 0;
    this.t = 0;
  }

  /** @param t time in seconds */
  filter(x, y, t) {
    if (this.x === null) {
      this.x = x; this.y = y; this.t = t;
      return { x, y };
    }
    const dt = Math.min(0.2, Math.max(1e-3, t - this.t));
    this.t = t;
    const { minCutoff, beta, dCutoff } = this.params;

    const ad = alpha(dCutoff, dt);
    this.dx += ad * ((x - this.x) / dt - this.dx);
    this.dy += ad * ((y - this.y) / dt - this.dy);
    const speed = Math.hypot(this.dx, this.dy);

    const a = alpha(minCutoff + beta * speed, dt);
    this.x += a * (x - this.x);
    this.y += a * (y - this.y);
    return { x: this.x, y: this.y };
  }

  get speed() {
    return Math.hypot(this.dx, this.dy);
  }
}
