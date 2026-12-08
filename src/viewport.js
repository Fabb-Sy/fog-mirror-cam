/**
 * Maps MediaPipe's normalized landmarks (0..1 of the raw camera frame) to
 * screen pixels, matching the <video> exactly: `object-fit: cover` crop
 * plus the horizontal mirror. Getting this wrong is the #1 cause of the
 * cursor sitting a few cm off the fingertip near the screen edges.
 */
export function createMapper(videoW, videoH, screenW, screenH) {
  const s = Math.max(screenW / videoW, screenH / videoH);
  const dw = videoW * s;
  const dh = videoH * s;
  const ox = (screenW - dw) / 2;
  const oy = (screenH - dh) / 2;
  return (lm) => ({ x: ox + (1 - lm.x) * dw, y: oy + lm.y * dh });
}
