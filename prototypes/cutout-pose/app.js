import { STAGES, CANVAS_W, CANVAS_H, drawFocusedImage } from './artworks.js';

// === NAMED TUNING CONSTANTS (retune here) ===
const ROUND_DURATION_SEC = 10.0;
const AUTO_SNAP_THRESHOLD = 85;      // % match to trigger early lock-in countdown
const AUTO_SNAP_HOLD_SEC = 1.1;      // seconds holding >= threshold to auto-snap
const PASS_THRESHOLD = 70;           // % considered a "first success" in telemetry
const SMOOTHING_ALPHA = 0.28;        // score smoothing factor (0..1)
const MEDIAPIPE_VERSION = '0.10.18';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// === DOM ELEMENTS ===
const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');
const video = document.getElementById('webcam');
const flashEl = document.getElementById('flash');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const roundPill = document.getElementById('roundPill');
const countdownPill = document.getElementById('countdownPill');
const timerBar = document.getElementById('timerBar');
const promptTitle = document.getElementById('promptTitle');
const promptDesc = document.getElementById('promptDesc');
const meterFill = document.getElementById('meterFill');
const debugHud = document.getElementById('debugHud');
const gallerySection = document.getElementById('gallerySection');
const galleryGrid = document.getElementById('galleryGrid');
const totalScoreEl = document.getElementById('totalScore');

const btnStartCam = document.getElementById('btnStartCam');
const btnStartDemo = document.getElementById('btnStartDemo');
const btnSnapNow = document.getElementById('btnSnapNow');
const btnNextStage = document.getElementById('btnNextStage');
const btnRestart = document.getElementById('btnRestart');
const btnPlayAgain = document.getElementById('btnPlayAgain');
const btnResetImage = document.getElementById('btnResetImage');
const customImageInput = document.getElementById('customImageInput');

const chkAutoCutout = document.getElementById('chkAutoCutout');
const chkAutoAlign = document.getElementById('chkAutoAlign');
const chkMirror = document.getElementById('chkMirror');
const chkColorMatch = document.getElementById('chkColorMatch');
const chkFeather = document.getElementById('chkFeather');
const chkGhost = document.getElementById('chkGhost');
const chkDebug = document.getElementById('chkDebug');
const cutoutTypeSelect = document.getElementById('cutoutTypeSelect');
const blendSlider = document.getElementById('blendSlider');
const blendLabel = document.getElementById('blendLabel');
const zoomSlider = document.getElementById('zoomSlider');
const offsetXSlider = document.getElementById('offsetXSlider');
const offsetYSlider = document.getElementById('offsetYSlider');
const zoomLabel = document.getElementById('zoomLabel');
const offsetXLabel = document.getElementById('offsetXLabel');
const offsetYLabel = document.getElementById('offsetYLabel');

const demoControls = document.getElementById('demoControls');
const demoScoreSlider = document.getElementById('demoScoreSlider');
const demoValLabel = document.getElementById('demoValLabel');

// Offscreen canvases:
// 1. rawArtCanvas: full intact painting (used for MediaPipe IMAGE face detection + skin color sampling)
const rawArtCanvas = document.createElement('canvas');
rawArtCanvas.width = CANVAS_W;
rawArtCanvas.height = CANVAS_H;
const rawArtCtx = rawArtCanvas.getContext('2d', { willReadFrequently: true });

// 2. patchCanvas: small offscreen buffer for the cutout region (color-match + feathering at <0.5ms/frame)
const patchCanvas = document.createElement('canvas');
const patchCtx = patchCanvas.getContext('2d', { willReadFrequently: true });

// === STATE ===
let state = 'idle'; // 'idle' | 'loading' | 'playing' | 'between' | 'gallery'
let mode = 'none';  // 'webcam' | 'demo'
let stageIndex = 0;
let roundTimeLeft = ROUND_DURATION_SEC;
let holdGoodTime = 0;
let smoothedScore = 0;
let timeToFirstSuccess = null;
let roundElapsed = 0;

let customUserImage = null;
let customImageVersion = 0;
let stageImages = new Map();
let autoArtCache = new Map(); // cacheKey -> { rect, faceWidth, headRoll, anchor, targetRGB, detected }
let activeArtMeta = null;

let draggingCutout = false;
let dragOffset = { x: 0, y: 0 };
let snapshots = [];

let faceLandmarker = null;      // VIDEO mode (live webcam)
let imageFaceLandmarker = null; // IMAGE mode (auto-cutout on paintings & uploaded photos)
let poseLandmarker = null;

let latestMetrics = {};
let latestCamFace = null; // smoothed { anchorX, anchorY, faceWidthPx, headRoll }
let inCutoutFrame = false;
let smoothColorGain = { r: 1, g: 1, b: 1 };
let lastColorSampleTs = 0;
let trackingStatus = 'idle';
let lastVideoTime = -1;
let lastFrameTs = performance.now();
let fps = 0;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// === AUDIO (tiny WebAudio shutter click) ===
function playShutterSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ac = new AudioCtx();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(620, ac.currentTime);
    osc.frequency.exponentialRampToValueAtTime(110, ac.currentTime + 0.08);
    gain.gain.setValueAtTime(0.22, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.09);
    osc.connect(gain).connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.1);
  } catch {
    // Ignore audio restriction errors
  }
}

function getEffectiveCutoutType(stage) {
  if (stage.mode !== 'face') return stage.cutoutType || 'arm';
  if (cutoutTypeSelect.value !== 'auto') return cutoutTypeSelect.value;
  return stage.cutoutType || 'lowerFace';
}

function getFallbackRect(stage) {
  return {
    x: Math.round(stage.cutout.x * CANVAS_W),
    y: Math.round(stage.cutout.y * CANVAS_H),
    w: Math.round(stage.cutout.w * CANVAS_W),
    h: Math.round(stage.cutout.h * CANVAS_H),
  };
}

function getActiveRect() {
  if (activeArtMeta?.rect) return activeArtMeta.rect;
  return getFallbackRect(STAGES[stageIndex]);
}

function sampleAverageRGB(srcCtx, rect) {
  const x = Math.max(0, Math.round(rect.x));
  const y = Math.max(0, Math.round(rect.y));
  const w = Math.max(4, Math.min(CANVAS_W - x, Math.round(rect.w)));
  const h = Math.max(4, Math.min(CANVAS_H - y, Math.round(rect.h)));
  const data = srcCtx.getImageData(x, y, w, h).data;
  let r = 0, g = 0, b = 0, n = 0;
  // Stride by 4 pixels for speed
  for (let i = 0; i < data.length; i += 16) {
    if (data[i + 3] < 128) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    n++;
  }
  if (!n) return { r: 165, g: 135, b: 110 };
  return { r: r / n, g: g / n, b: b / n };
}

function extractFaceGeometry(lms, width, height, cutoutType, mirrored = false) {
  const pt = (idx) => {
    const p = lms[idx];
    if (!p) return null;
    return {
      x: (mirrored ? 1 - p.x : p.x) * width,
      y: p.y * height,
    };
  };

  // Note: when mirrored, subject's right cheek (454) appears on screen-left, left cheek (234) on screen-right
  const cA = pt(234);
  const cB = pt(454);
  const eA = pt(33);
  const eB = pt(263);
  const noseTip = pt(1);
  const noseBridge = pt(168);
  const upperLip = pt(13);
  const chin = pt(152);
  if (!cA || !cB || !eA || !eB || !noseTip || !upperLip || !chin) return null;

  const leftCheek = cA.x < cB.x ? cA : cB;
  const rightCheek = cA.x < cB.x ? cB : cA;
  const leftEye = eA.x < eB.x ? eA : eB;
  const rightEye = eA.x < eB.x ? eB : eA;

  const faceWidth = Math.max(30, Math.hypot(rightCheek.x - leftCheek.x, rightCheek.y - leftCheek.y));
  const headRoll = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x);
  const eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };

  let anchor;
  if (cutoutType === 'eyes') {
    anchor = { x: eyeMid.x, y: eyeMid.y };
  } else {
    // Midpoint between nose tip & upper lip — stays rock solid when smiling/screaming
    anchor = {
      x: noseTip.x * 0.55 + upperLip.x * 0.45,
      y: noseTip.y * 0.5 + upperLip.y * 0.5,
    };
  }

  return { leftCheek, rightCheek, leftEye, rightEye, eyeMid, noseBridge, noseTip, upperLip, chin, faceWidth, headRoll, anchor };
}

function buildAutoArtMeta(stage) {
  const cutoutType = getEffectiveCutoutType(stage);
  const fallbackRect = getFallbackRect(stage);
  const defaultMeta = {
    rect: { ...fallbackRect },
    faceWidth: (stage.paintingFaceWidth || 0.26) * CANVAS_W,
    headRoll: 0,
    anchor: {
      x: fallbackRect.x + fallbackRect.w / 2,
      y: fallbackRect.y + fallbackRect.h * (cutoutType === 'eyes' ? 0.5 : 0.44),
    },
    targetRGB: sampleAverageRGB(rawArtCtx, fallbackRect),
    detected: false,
    cutoutType,
  };

  if (stage.mode !== 'face' || !chkAutoCutout.checked || !imageFaceLandmarker) {
    return defaultMeta;
  }

  const cacheKey = `${customUserImage ? 'custom-' + customImageVersion : stage.id}:${cutoutType}`;
  if (autoArtCache.has(cacheKey)) {
    const cached = autoArtCache.get(cacheKey);
    return { ...cached, rect: { ...cached.rect } };
  }

  try {
    const res = imageFaceLandmarker.detect(rawArtCanvas);
    if (!res.faceLandmarks?.length) {
      autoArtCache.set(cacheKey, defaultMeta);
      return defaultMeta;
    }

    const g = extractFaceGeometry(res.faceLandmarks[0], CANVAS_W, CANVAS_H, cutoutType, false);
    if (!g) {
      autoArtCache.set(cacheKey, defaultMeta);
      return defaultMeta;
    }

    let x, y, w, h;
    if (cutoutType === 'eyes') {
      w = g.faceWidth * 0.92;
      h = g.faceWidth * 0.42;
      x = g.eyeMid.x - w / 2;
      y = g.eyeMid.y - h * 0.52;
    } else {
      // Lower face cutout (just like the reference screenshot: from under eyes/mid-nose down past chin!)
      const topY = g.eyeMid.y * 0.52 + g.noseTip.y * 0.48;
      const botY = g.chin.y + g.faceWidth * 0.22;
      w = g.faceWidth * 1.04;
      h = Math.max(g.faceWidth * 0.65, botY - topY);
      x = (g.leftCheek.x + g.rightCheek.x) / 2 - w / 2;
      y = topY;
    }

    const rect = {
      x: Math.round(clamp(x, 8, CANVAS_W - 60)),
      y: Math.round(clamp(y, 8, CANVAS_H - 60)),
      w: Math.round(clamp(w, 60, CANVAS_W - 16)),
      h: Math.round(clamp(h, 48, CANVAS_H - 16)),
    };

    const meta = {
      rect,
      faceWidth: g.faceWidth,
      headRoll: g.headRoll,
      anchor: g.anchor,
      targetRGB: sampleAverageRGB(rawArtCtx, rect),
      detected: true,
      cutoutType,
    };
    autoArtCache.set(cacheKey, meta);
    return { ...meta, rect: { ...meta.rect } };
  } catch (err) {
    console.warn('Auto-cutout detection skipped:', err);
    return defaultMeta;
  }
}

function preloadStageImages() {
  for (const stage of STAGES) {
    if (!stage.imageSrc) continue;
    const img = new Image();
    img.onload = () => {
      stageImages.set(stage.id, img);
      if (STAGES[stageIndex]?.id === stage.id) {
        rebuildArtworkLayer();
      }
    };
    img.src = stage.imageSrc;
  }
}

function rebuildArtworkLayer() {
  const stage = STAGES[stageIndex];
  rawArtCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  const loadedStageImg = stageImages.get(stage.id);
  if (customUserImage) {
    drawFocusedImage(rawArtCtx, customUserImage, CANVAS_W, CANVAS_H, { cx: 0.5, cy: 0.5, zoom: 1.0 });
  } else if (loadedStageImg) {
    drawFocusedImage(rawArtCtx, loadedStageImg, CANVAS_W, CANVAS_H, stage.focus);
  } else {
    rawArtCtx.fillStyle = '#1b1820';
    rawArtCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    rawArtCtx.fillStyle = '#a39ba8';
    rawArtCtx.font = '600 22px system-ui, sans-serif';
    rawArtCtx.textAlign = 'center';
    rawArtCtx.fillText('กำลังโหลดภาพศิลปะ...', CANVAS_W / 2, CANVAS_H / 2);
  }

  activeArtMeta = buildAutoArtMeta(stage);
  smoothColorGain = { r: 1, g: 1, b: 1 };
}

async function createWithFallback(factory, fileset, modelAssetPath, extra = {}) {
  for (const delegate of ['GPU', 'CPU']) {
    try {
      return await factory.createFromOptions(fileset, {
        baseOptions: { modelAssetPath, delegate },
        ...extra,
      });
    } catch (e) {
      if (delegate === 'CPU') throw e;
      console.warn(`MediaPipe ${delegate} init failed, falling back to CPU:`, e);
    }
  }
}

async function initMediaPipe() {
  if (faceLandmarker && imageFaceLandmarker && poseLandmarker) return;
  statusPill.textContent = 'กำลังโหลด AI ตรวจจับ...';
  statusText.textContent = 'กำลังดาวน์โหลด MediaPipe Face (Live + Auto-Cut) & Pose models...';

  const visionMod = await import(
    `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`
  );
  const { FilesetResolver, FaceLandmarker, PoseLandmarker } = visionMod;
  const wasmRoot = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
  const fileset = await FilesetResolver.forVisionTasks(wasmRoot);

  faceLandmarker = await createWithFallback(FaceLandmarker, fileset, FACE_MODEL_URL, {
    runningMode: 'VIDEO',
    outputFaceBlendshapes: true,
    numFaces: 1,
  });

  imageFaceLandmarker = await createWithFallback(FaceLandmarker, fileset, FACE_MODEL_URL, {
    runningMode: 'IMAGE',
    numFaces: 1,
  });

  poseLandmarker = await createWithFallback(PoseLandmarker, fileset, POSE_MODEL_URL, {
    runningMode: 'VIDEO',
    numPoses: 1,
  });
}

async function startWebcamMode() {
  try {
    state = 'loading';
    mode = 'webcam';
    demoControls.style.display = 'none';
    statusPill.textContent = 'กำลังเปิดกล้อง...';

    if (!video.srcObject) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
    }

    await initMediaPipe();
    autoArtCache.clear();
    statusPill.textContent = '📷 กำลังเล่น (Webcam)';
    statusText.textContent = 'เปิด Auto-Cutout + Auto Color-Match แล้ว! ลองอัปโหลดรูปมีมหรือเล่นทั้ง 5 ด่านได้เลย';
    startGame();
  } catch (err) {
    console.error(err);
    state = 'idle';
    statusPill.textContent = 'เปิดกล้องไม่สำเร็จ';
    statusText.textContent = `ไม่สามารถเปิดกล้องหรือโหลด MediaPipe ได้: ${err.message}`;
  }
}

function startDemoMode() {
  mode = 'demo';
  demoControls.style.display = 'block';
  statusPill.textContent = '🧪 โหมดจำลอง (Demo)';
  statusText.textContent = 'เลื่อนแถบ Demo Match ด้านบนเพื่อจำลองการทำสีหน้า/ท่าทางให้ตรงโจทย์';
  startGame();
}

function startGame() {
  snapshots = [];
  stageIndex = 0;
  gallerySection.classList.remove('visible');
  galleryGrid.innerHTML = '';
  btnSnapNow.disabled = false;
  btnNextStage.disabled = false;
  btnRestart.disabled = false;
  loadStage(0);
}

function loadStage(idx) {
  stageIndex = idx;
  roundTimeLeft = ROUND_DURATION_SEC;
  roundElapsed = 0;
  holdGoodTime = 0;
  smoothedScore = 0;
  timeToFirstSuccess = null;
  latestCamFace = null;
  state = 'playing';

  const stage = STAGES[stageIndex];
  roundPill.textContent = `ด่าน ${stageIndex + 1} / ${STAGES.length}`;
  promptTitle.textContent = `${stage.hintEmoji} ${stage.title}`;
  promptDesc.textContent = stage.prompt;
  rebuildArtworkLayer();
}

function detectFromWebcam(nowMs) {
  const stage = STAGES[stageIndex];
  if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;

  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;

  if (stage.mode === 'face' && faceLandmarker) {
    const res = faceLandmarker.detectForVideo(video, nowMs);
    if (res.faceBlendshapes?.length) {
      const map = {};
      for (const c of res.faceBlendshapes[0].categories) {
        map[c.categoryName] = c.score;
      }
      latestMetrics = map;
      trackingStatus = 'face-ok';
    } else {
      latestMetrics = {};
      trackingStatus = 'no-face';
    }

    if (res.faceLandmarks?.length) {
      const cutoutType = getEffectiveCutoutType(stage);
      const isMirrored = chkMirror.checked;
      const g = extractFaceGeometry(res.faceLandmarks[0], vw, vh, cutoutType, isMirrored);
      if (g) {
        const next = {
          anchorX: g.anchor.x,
          anchorY: g.anchor.y,
          faceWidthPx: g.faceWidth,
          headRoll: g.headRoll,
        };
        if (!latestCamFace) {
          latestCamFace = next;
        } else {
          const a = 0.3;
          latestCamFace = {
            anchorX: latestCamFace.anchorX + (next.anchorX - latestCamFace.anchorX) * a,
            anchorY: latestCamFace.anchorY + (next.anchorY - latestCamFace.anchorY) * a,
            faceWidthPx: latestCamFace.faceWidthPx + (next.faceWidthPx - latestCamFace.faceWidthPx) * a,
            headRoll: latestCamFace.headRoll + (next.headRoll - latestCamFace.headRoll) * a,
          };
        }
      }
    } else {
      latestCamFace = null;
    }
  } else if (stage.mode === 'pose' && poseLandmarker) {
    const res = poseLandmarker.detectForVideo(video, nowMs);
    if (res.landmarks?.length) {
      const lm = res.landmarks[0];
      const lShoulderY = lm[11]?.y ?? 0.72;
      const rShoulderY = lm[12]?.y ?? 0.72;
      const lWristY = lm[15]?.y ?? 1.0;
      const rWristY = lm[16]?.y ?? 1.0;
      const minWristY = Math.min(lWristY, rWristY);
      const liftRel = Math.max((lShoulderY - lWristY) / 0.22, (rShoulderY - rWristY) / 0.22);
      const liftAbs = (0.76 - minWristY) / 0.42;
      latestMetrics = { armRaise: clamp(Math.max(liftRel, liftAbs), 0, 1) };
      trackingStatus = 'pose-ok';
    } else {
      latestMetrics = { armRaise: 0 };
      trackingStatus = 'no-pose';
    }
    latestCamFace = null;
  }
}

function drawBlendedCutoutPatch(stage, rect, nowMs) {
  const pw = Math.max(8, Math.round(rect.w));
  const ph = Math.max(8, Math.round(rect.h));
  if (patchCanvas.width !== pw || patchCanvas.height !== ph) {
    patchCanvas.width = pw;
    patchCanvas.height = ph;
  }

  patchCtx.clearRect(0, 0, pw, ph);
  const zoom = Number(zoomSlider.value);
  const offsetX = Number(offsetXSlider.value);
  const offsetY = Number(offsetYSlider.value);
  const isMirrored = chkMirror.checked;

  patchCtx.save();
  if (mode === 'webcam' && video.readyState >= 2) {
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;

    if (chkAutoAlign.checked && stage.mode === 'face' && latestCamFace && activeArtMeta) {
      // Exact 1:1 landmark-to-landmark affine transform (Scale + Head Roll + Anchor Translation)
      const scale = (activeArtMeta.faceWidth / Math.max(40, latestCamFace.faceWidthPx)) * zoom;
      const deltaRoll = clamp(activeArtMeta.headRoll - latestCamFace.headRoll, -0.45, 0.45);
      const localAnchorX = activeArtMeta.anchor.x - rect.x + offsetX;
      const localAnchorY = activeArtMeta.anchor.y - rect.y + offsetY;

      patchCtx.translate(localAnchorX, localAnchorY);
      patchCtx.rotate(deltaRoll);
      patchCtx.scale(scale, scale);
      patchCtx.translate(-latestCamFace.anchorX, -latestCamFace.anchorY);
      if (isMirrored) {
        patchCtx.translate(vw, 0);
        patchCtx.scale(-1, 1);
      }
      patchCtx.drawImage(video, 0, 0, vw, vh);
      inCutoutFrame = true;
    } else {
      // Manual Face-in-Frame mode: center webcam on the cutout window so the player moves their face into the hole!
      const baseScale = Math.max(CANVAS_W / vw, CANVAS_H / vh);
      const scale = baseScale * zoom;
      const dw = vw * scale;
      const dh = vh * scale;
      // Map webcam center (vw/2, vh/2) directly to cutout center (pw/2, ph/2) + user offsets
      const dx = pw / 2 - dw / 2 + offsetX;
      const dy = ph / 2 - dh / 2 + offsetY;
      if (isMirrored) {
        patchCtx.translate(dx + dw, dy);
        patchCtx.scale(-1, 1);
        patchCtx.drawImage(video, 0, 0, dw, dh);
      } else {
        patchCtx.drawImage(video, dx, dy, dw, dh);
      }

      // Check whether detected face anchor currently lands inside the cutout window
      if (latestCamFace) {
        const px = dx + latestCamFace.anchorX * scale;
        const py = dy + latestCamFace.anchorY * scale;
        inCutoutFrame = px >= 0 && px <= pw && py >= 0 && py <= ph;
      } else {
        inCutoutFrame = false;
      }
    }
  } else {
    // Demo mode synthetic cutout
    const demoScore = Number(demoScoreSlider.value) / 100;
    const rgb = activeArtMeta?.targetRGB || { r: 205, g: 162, b: 130 };
    patchCtx.fillStyle = `rgb(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)})`;
    patchCtx.fillRect(0, 0, pw, ph);
    const cx = pw / 2;
    const cy = ph / 2;
    patchCtx.strokeStyle = '#4a231c';
    patchCtx.lineWidth = 6;
    patchCtx.lineCap = 'round';

    if (stage.anchorRegion === 'mouth') {
      patchCtx.beginPath();
      if (stage.id === 'the-scream') {
        patchCtx.fillStyle = '#331214';
        patchCtx.ellipse(cx, cy + 6, 14 + demoScore * 14, 8 + demoScore * 28, 0, 0, Math.PI * 2);
        patchCtx.fill();
      } else {
        patchCtx.moveTo(cx - 34, cy);
        patchCtx.quadraticCurveTo(cx, cy + demoScore * 38, cx + 34, cy);
        patchCtx.stroke();
      }
    } else if (stage.anchorRegion === 'eyes') {
      patchCtx.fillStyle = '#221510';
      patchCtx.beginPath();
      patchCtx.arc(cx - 32, cy, 8, 0, Math.PI * 2);
      patchCtx.fill();
      if (stage.id === 'pearl-wink' && demoScore > 0.55) {
        patchCtx.beginPath();
        patchCtx.arc(cx + 32, cy + 4, 12, Math.PI * 1.1, Math.PI * 1.9);
        patchCtx.stroke();
      } else {
        patchCtx.beginPath();
        patchCtx.arc(cx + 32, cy, 8, 0, Math.PI * 2);
        patchCtx.fill();
      }
    } else {
      const handY = ph * (0.85 - demoScore * 0.65);
      patchCtx.beginPath();
      patchCtx.moveTo(pw * 0.25, ph);
      patchCtx.lineTo(cx + 10, handY);
      patchCtx.stroke();
      patchCtx.fillStyle = '#e7bd99';
      patchCtx.beginPath();
      patchCtx.arc(cx + 10, handY, 20, 0, Math.PI * 2);
      patchCtx.fill();
    }
  }
  patchCtx.restore();

  // Real-time Auto Color-Match + Feathered Edge directly on the small patch ImageData (<0.5ms)
  const doColor = chkColorMatch.checked && mode === 'webcam' && activeArtMeta?.targetRGB;
  const doFeather = chkFeather.checked;
  const blendAmt = Number(blendSlider.value) / 100;

  if (doColor || doFeather) {
    const imgData = patchCtx.getImageData(0, 0, pw, ph);
    const d = imgData.data;

    if (doColor && nowMs - lastColorSampleTs > 90) {
      lastColorSampleTs = nowMs;
      // Sample center 60% of patch (skin area) to avoid background corners
      const x0 = Math.floor(pw * 0.2), x1 = Math.ceil(pw * 0.8);
      const y0 = Math.floor(ph * 0.2), y1 = Math.ceil(ph * 0.8);
      let sr = 0, sg = 0, sb = 0, sn = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * pw + x) * 4;
          sr += d[i];
          sg += d[i + 1];
          sb += d[i + 2];
          sn++;
        }
      }
      if (sn > 0) {
        const t = activeArtMeta.targetRGB;
        const gr = clamp(t.r / Math.max(22, sr / sn), 0.6, 2.3);
        const gg = clamp(t.g / Math.max(22, sg / sn), 0.6, 2.3);
        const gb = clamp(t.b / Math.max(22, sb / sn), 0.6, 2.3);
        const a = 0.25;
        smoothColorGain.r += (gr - smoothColorGain.r) * a;
        smoothColorGain.g += (gg - smoothColorGain.g) * a;
        smoothColorGain.b += (gb - smoothColorGain.b) * a;
      }
    }

    const rMul = doColor ? 1 + (smoothColorGain.r - 1) * blendAmt : 1;
    const gMul = doColor ? 1 + (smoothColorGain.g - 1) * blendAmt : 1;
    const bMul = doColor ? 1 + (smoothColorGain.b - 1) * blendAmt : 1;

    // Soft top seam (nose bridge blends into painting's eyes!) + gentle side feather
    const fTop = doFeather ? Math.max(8, Math.round(ph * 0.14)) : 0;
    const fBot = doFeather ? Math.max(4, Math.round(ph * 0.06)) : 0;
    const fSide = doFeather ? Math.max(5, Math.round(pw * 0.07)) : 0;

    for (let y = 0; y < ph; y++) {
      let ay = 1;
      if (doFeather) {
        if (y < fTop) ay = y / fTop;
        else if (y > ph - 1 - fBot) ay = (ph - 1 - y) / fBot;
      }
      const rowOff = y * pw;
      for (let x = 0; x < pw; x++) {
        const i = (rowOff + x) * 4;
        if (doColor) {
          d[i] = Math.min(255, d[i] * rMul);
          d[i + 1] = Math.min(255, d[i + 1] * gMul);
          d[i + 2] = Math.min(255, d[i + 2] * bMul);
        }
        if (doFeather) {
          let ax = 1;
          if (x < fSide) ax = x / fSide;
          else if (x > pw - 1 - fSide) ax = (pw - 1 - x) / fSide;
          const alpha = ay * ax;
          if (alpha < 1) {
            d[i + 3] = Math.round(d[i + 3] * alpha * alpha);
          }
        }
      }
    }
    patchCtx.putImageData(imgData, 0, 0);
  }

  // Draw the intact painting first, then composite the seamlessly blended cutout right on top!
  ctx.drawImage(rawArtCanvas, 0, 0);
  ctx.drawImage(patchCanvas, rect.x, rect.y);
}

function captureSnapshot() {
  const stage = STAGES[stageIndex];
  const rect = getActiveRect();
  const finalScore = Math.round(smoothedScore);

  // Clean composite without ghost/border
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  drawBlendedCutoutPatch(stage, rect, performance.now());
  const dataUrl = canvas.toDataURL('image/png');

  snapshots.push({
    title: stage.title,
    prompt: stage.prompt,
    score: finalScore,
    timeToFirstSuccess,
    dataUrl,
  });

  flashEl.classList.add('active');
  playShutterSound();
  setTimeout(() => flashEl.classList.remove('active'), 80);

  if (stageIndex + 1 < STAGES.length) {
    state = 'between';
    statusPill.textContent = `📸 แชะ! ได้ ${finalScore}%`;
    setTimeout(() => {
      if (state === 'between') {
        statusPill.textContent = mode === 'webcam' ? '📷 กำลังเล่น (Webcam)' : '🧪 โหมดจำลอง (Demo)';
        loadStage(stageIndex + 1);
      }
    }, 850);
  } else {
    showGallery();
  }
}

function showGallery() {
  state = 'gallery';
  btnSnapNow.disabled = true;
  btnNextStage.disabled = true;
  statusPill.textContent = '🎉 จบรอบแล้ว! ดูแกลเลอรีด้านล่าง';
  promptTitle.textContent = '🎉 จบการแสดงผลงานแล้ว!';
  promptDesc.textContent = 'เลื่อนลงไปดูภาพผลงานฮาๆ ของคุณและกดเซฟเก็บไว้ได้เลย';

  const avg = snapshots.length
    ? Math.round(snapshots.reduce((acc, s) => acc + s.score, 0) / snapshots.length)
    : 0;
  totalScoreEl.textContent = String(avg);

  galleryGrid.innerHTML = '';
  snapshots.forEach((snap, i) => {
    const card = document.createElement('div');
    card.className = 'gallery-card';

    const img = document.createElement('img');
    img.src = snap.dataUrl;
    img.alt = snap.title;

    const meta = document.createElement('div');
    meta.className = 'gallery-meta';
    meta.innerHTML = `<span>#${i + 1} ${snap.title.split(':')[0]}</span><span class="score-badge">${snap.score}%</span>`;

    const dl = document.createElement('button');
    dl.textContent = '💾 เซฟรูป PNG';
    dl.onclick = () => {
      const a = document.createElement('a');
      a.href = snap.dataUrl;
      a.download = `cutout-pose-${i + 1}.png`;
      a.click();
    };

    card.append(img, meta, dl);
    galleryGrid.appendChild(card);
  });

  gallerySection.classList.add('visible');
  gallerySection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function updateAndRender(now) {
  const dt = Math.min(0.1, (now - lastFrameTs) / 1000);
  lastFrameTs = now;
  fps = fps * 0.9 + (1 / Math.max(0.001, dt)) * 0.1;

  const stage = STAGES[stageIndex];
  const rect = getActiveRect();

  // 1. Evaluate match score
  let evalResult = { score: 0, debugText: 'idle' };
  if (state === 'playing') {
    if (mode === 'webcam') {
      detectFromWebcam(now);
      evalResult = stage.evaluate(latestMetrics);
    } else if (mode === 'demo') {
      const demoScore = Number(demoScoreSlider.value);
      trackingStatus = 'demo-ok';
      evalResult = { score: demoScore, debugText: `demoSlider=${demoScore}%` };
    }

    smoothedScore = smoothedScore + (evalResult.score - smoothedScore) * SMOOTHING_ALPHA;
    roundElapsed += dt;
    roundTimeLeft = Math.max(0, roundTimeLeft - dt);

    if (timeToFirstSuccess === null && smoothedScore >= PASS_THRESHOLD) {
      timeToFirstSuccess = Number(roundElapsed.toFixed(2));
    }

    if (smoothedScore >= AUTO_SNAP_THRESHOLD) {
      holdGoodTime += dt;
    } else {
      holdGoodTime = Math.max(0, holdGoodTime - dt * 1.5);
    }

    const pct = Math.round(smoothedScore);
    meterFill.style.width = `${pct}%`;
    meterFill.style.background =
      pct >= AUTO_SNAP_THRESHOLD ? '#4ade80' : pct >= PASS_THRESHOLD ? '#f4b942' : '#f87171';

    timerBar.style.width = `${(roundTimeLeft / ROUND_DURATION_SEC) * 100}%`;
    countdownPill.textContent =
      holdGoodTime > 0.15
        ? `🔒 ค้างไว้! ${(AUTO_SNAP_HOLD_SEC - holdGoodTime).toFixed(1)}s`
        : `${roundTimeLeft.toFixed(1)}s`;

    if (roundTimeLeft <= 0 || holdGoodTime >= AUTO_SNAP_HOLD_SEC) {
      captureSnapshot();
    }
  }

  // 2. Render composite frame
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  drawBlendedCutoutPatch(stage, rect, now);

  // Subtle green glow only when locking in >= 85%, or when dragging/ghost enabled
  if (smoothedScore >= AUTO_SNAP_THRESHOLD || draggingCutout || chkGhost.checked) {
    ctx.save();
    ctx.strokeStyle =
      smoothedScore >= AUTO_SNAP_THRESHOLD
        ? 'rgba(74, 222, 128, 0.85)'
        : 'rgba(244, 185, 66, 0.45)';
    ctx.lineWidth = smoothedScore >= AUTO_SNAP_THRESHOLD ? 3 : 2;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.restore();
  }

  if (chkGhost.checked && state !== 'gallery') {
    stage.drawGhost(ctx, rect);
  }

  // 3. Debug HUD
  debugHud.style.display = chkDebug.checked ? 'block' : 'none';
  if (chkDebug.checked) {
    const autoTag = activeArtMeta?.detected ? 'AUTO-FACE' : 'FALLBACK';
    const rollDeg = activeArtMeta ? ((activeArtMeta.headRoll * 180) / Math.PI).toFixed(1) : '0.0';
    debugHud.textContent = [
      `state=${state} | mode=${mode} | fps=${fps.toFixed(0)} | mirror=${chkMirror.checked ? 'ON' : 'OFF'}`,
      `cutout=${autoTag} (${getEffectiveCutoutType(stage)}) | inCutout=${inCutoutFrame ? 'YES' : 'NO'} | track=${trackingStatus}`,
      `colorGain=(R:${smoothColorGain.r.toFixed(2)}, G:${smoothColorGain.g.toFixed(2)}, B:${smoothColorGain.b.toFixed(2)})`,
      `match=${smoothedScore.toFixed(1)}% (raw=${evalResult.score}%) | lock=${holdGoodTime.toFixed(2)}/${AUTO_SNAP_HOLD_SEC}s`,
      `signal: ${evalResult.debugText}`,
    ].join('\n');
  }

  requestAnimationFrame(updateAndRender);
}

// === EVENT LISTENERS ===
btnStartCam.addEventListener('click', startWebcamMode);
btnStartDemo.addEventListener('click', startDemoMode);
btnSnapNow.addEventListener('click', () => {
  if (state === 'playing') captureSnapshot();
});
btnNextStage.addEventListener('click', () => {
  if (state === 'playing') {
    if (stageIndex + 1 < STAGES.length) loadStage(stageIndex + 1);
    else showGallery();
  }
});
btnRestart.addEventListener('click', startGame);
btnPlayAgain.addEventListener('click', startGame);

chkAutoCutout.addEventListener('change', rebuildArtworkLayer);
cutoutTypeSelect.addEventListener('change', rebuildArtworkLayer);

demoScoreSlider.addEventListener('input', () => {
  demoValLabel.textContent = `${demoScoreSlider.value}%`;
});
blendSlider.addEventListener('input', () => {
  blendLabel.textContent = `${blendSlider.value}%`;
});
zoomSlider.addEventListener('input', () => {
  zoomLabel.textContent = `${Number(zoomSlider.value).toFixed(2)}x`;
});
offsetXSlider.addEventListener('input', () => {
  offsetXLabel.textContent = offsetXSlider.value;
});
offsetYSlider.addEventListener('input', () => {
  offsetYLabel.textContent = offsetYSlider.value;
});

customImageInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    customUserImage = img;
    customImageVersion++;
    btnResetImage.disabled = false;
    rebuildArtworkLayer();
    statusText.textContent = `โหลดรูป "${file.name}" + ออโต้ตัดใบหน้าเรียบร้อย!`;
  };
  img.src = URL.createObjectURL(file);
});

btnResetImage.addEventListener('click', () => {
  customUserImage = null;
  btnResetImage.disabled = true;
  customImageInput.value = '';
  rebuildArtworkLayer();
});

// Drag cutout box directly on canvas to nudge position
function getCanvasPoint(e) {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - bounds.left) / bounds.width) * CANVAS_W,
    y: ((e.clientY - bounds.top) / bounds.height) * CANVAS_H,
  };
}

canvas.addEventListener('pointerdown', (e) => {
  const p = getCanvasPoint(e);
  const rect = getActiveRect();
  if (p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h) {
    draggingCutout = true;
    dragOffset = { x: p.x - rect.x, y: p.y - rect.y };
    canvas.setPointerCapture(e.pointerId);
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!draggingCutout || !activeArtMeta) return;
  const p = getCanvasPoint(e);
  const rect = activeArtMeta.rect;
  const nx = Math.round(clamp(p.x - dragOffset.x, 0, CANVAS_W - rect.w));
  const ny = Math.round(clamp(p.y - dragOffset.y, 0, CANVAS_H - rect.h));
  const dx = nx - rect.x;
  const dy = ny - rect.y;
  rect.x = nx;
  rect.y = ny;
  activeArtMeta.anchor.x += dx;
  activeArtMeta.anchor.y += dy;
  activeArtMeta.targetRGB = sampleAverageRGB(rawArtCtx, rect);
});

canvas.addEventListener('pointerup', () => {
  draggingCutout = false;
});

// Initial idle render
preloadStageImages();
rebuildArtworkLayer();
requestAnimationFrame(updateAndRender);
