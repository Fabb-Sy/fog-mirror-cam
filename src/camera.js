export async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}

/**
 * Opens the webcam at the highest sensible quality for hand tracking.
 * 1280x720 gives the landmark model a sharp crop of the hand; 60 fps
 * halves the time between samples when the camera supports it.
 */
export async function openCamera(video, deviceId) {
  const prev = video.srcObject;
  if (prev) prev.getTracks().forEach((t) => t.stop());

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 60 },
    },
  });
  video.srcObject = stream;
  await video.play();
  if (!video.videoWidth) {
    await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  }
  const track = stream.getVideoTracks()[0];
  return { stream, track, settings: track.getSettings() };
}

export function describeCameraError(err) {
  switch (err?.name) {
    case 'NotAllowedError':
      return 'Camera permission was blocked. Allow it in the address bar and reload.';
    case 'NotFoundError':
      return 'No camera found.';
    case 'NotReadableError':
      return 'The camera is busy in another app (Zoom, Teams, OBS…). Close it and retry.';
    case 'OverconstrainedError':
      return 'This camera does not support the requested mode.';
    default:
      return `Could not open the camera: ${err?.message ?? err}`;
  }
}
