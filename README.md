# fog mirror

Webcam mirror you draw on mid-air. Inspired by Lilian Chiu's fogmirror.

## run

```bash
npm install      # also copies the MediaPipe wasm + downloads the hand model into public/
npm run dev      # open http://localhost:5173 in Chrome/Edge (camera needs localhost or https)
```

Keys: **D** readouts + skeleton + tuning · **C** clear · **F** fullscreen

## gestures

- **pinch** thumb + index → draw (ring around ✦ tightens as fingers close)
- **fist** → wipe

## status

- [x] step 1 — camera + precise hand tracking (MediaPipe Tasks HandLandmarker, GPU,
      one detection per camera frame, One Euro filter, 3D pinch with hysteresis)
- [ ] step 2 — fog layer (WebGL blur + condensation mask, strokes re-fog over time)
- [ ] step 3 — breath / mic → fog, Space to fog, S to save photo
