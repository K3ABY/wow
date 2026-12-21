// Face-contour polygon masking, 1:1 landmark affine lock (scale + head roll + anchor),
// real-time auto skin-tone & luminance matching, and subtle oil-canvas texture overlay.

import { CANVAS_W, CANVAS_H } from './stages.js';

const MEDIAPIPE_VERSION = '0.10.18';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// MediaPipe 468 FaceMesh contour indices
const LOWER_FACE_POLY = [
  234, 111, 117, 118, 100, 195, 329, 347, 346, 340, 454,
  323, 361, 288, 397, 365, 379, 378, 400, 377, 152,
  148, 176, 149, 150, 136, 172, 58, 132, 93,
];

const EYES_POLY = [
  127, 162, 21, 54, 103, 67, 109, 10, 338, 297, 332, 284, 251, 389, 356,
  340, 346, 347, 329, 195, 100, 118, 117, 111,
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export class FaceBlendEngine {
  constructor() {
    this.faceLandmarker = null;
    this.imageFaceLandmarker = null;
    this.poseLandmarker = null;

    this.artCache = new Map();
    this.smoothCamFace = null;
    this.smoothGain = { r: 1, g: 1, b: 1 };
    this.lastColorSampleTs = 0;
    this.lastVideoTime = -1;

    // Reusable offscreen buffers
    this.patchCanvas = document.createElement('canvas');
    this.patchCtx = this.patchCanvas.getContext('2d', { willReadFrequently: true });

    this.maskCanvas = document.createElement('canvas');
    this.maskCtx = this.maskCanvas.getContext('2d');

    this.grainCanvas = this._createGrainTexture(128, 128);
  }

  _createGrainTexture(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    const img = g.createImageData(w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      // Subtle linen canvas weave + oil grain
      const px = (i / 4) % w;
      const py = Math.floor(i / 4 / w);
      const weave = ((px % 3 === 0 ? 12 : -6) + (py % 3 === 0 ? 12 : -6));
      const n = 128 + weave + (Math.random() - 0.5) * 26;
      d[i] = d[i + 1] = d[i + 2] = clamp(n, 0, 255);
      d[i + 3] = 28;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  async _createWithFallback(factory, fileset, modelAssetPath, extra = {}) {
    for (const delegate of ['GPU', 'CPU']) {
      try {
        return await factory.createFromOptions(fileset, {
          baseOptions: { modelAssetPath, delegate },
          ...extra,
        });
      } catch (e) {
        if (delegate === 'CPU') throw e;
        console.warn(`MediaPipe ${delegate} failed, falling back to CPU:`, e);
      }
    }
  }

  async init(onStatus) {
    if (this.faceLandmarker && this.imageFaceLandmarker && this.poseLandmarker) return;
    onStatus?.('กำลังโหลด AI ตรวจจับใบหน้าและท่าทาง...');

    const visionMod = await import(
      `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`
    );
    const { FilesetResolver, FaceLandmarker, PoseLandmarker } = visionMod;
    const fileset = await FilesetResolver.forVisionTasks(
      `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`
    );

    this.faceLandmarker = await this._createWithFallback(FaceLandmarker, fileset, FACE_MODEL_URL, {
      runningMode: 'VIDEO',
      outputFaceBlendshapes: true,
      numFaces: 1,
    });

    this.imageFaceLandmarker = await this._createWithFallback(FaceLandmarker, fileset, FACE_MODEL_URL, {
      runningMode: 'IMAGE',
      numFaces: 1,
    });

    this.poseLandmarker = await this._createWithFallback(PoseLandmarker, fileset, POSE_MODEL_URL, {
      runningMode: 'VIDEO',
      numPoses: 1,
    });
  }

  _extractGeometry(lms, width, height, cutoutType, mirrored = false) {
    const pt = (idx) => {
      const p = lms[idx];
      if (!p) return null;
      return { x: (mirrored ? 1 - p.x : p.x) * width, y: p.y * height };
    };

    const cA = pt(234);
    const cB = pt(454);
    const eA = pt(33);
    const eB = pt(263);
    const noseTip = pt(1);
    const upperLip = pt(13);
    if (!cA || !cB || !eA || !eB || !noseTip || !upperLip) return null;

    const leftCheek = cA.x < cB.x ? cA : cB;
    const rightCheek = cA.x < cB.x ? cB : cA;
    const leftEye = eA.x < eB.x ? eA : eB;
    const rightEye = eA.x < eB.x ? eB : eA;

    const faceWidth = Math.max(30, Math.hypot(rightCheek.x - leftCheek.x, rightCheek.y - leftCheek.y));
    const headRoll = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x);
    const eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };

    const anchor =
      cutoutType === 'eyes'
        ? { x: eyeMid.x, y: eyeMid.y }
        : { x: noseTip.x * 0.55 + upperLip.x * 0.45, y: noseTip.y * 0.5 + upperLip.y * 0.5 };

    const polyIndices = cutoutType === 'eyes' ? EYES_POLY : LOWER_FACE_POLY;
    const polygon = polyIndices.map((idx) => pt(idx)).filter(Boolean);

    return { faceWidth, headRoll, anchor, polygon };
  }

  _samplePolygonRGB(srcCtx, rect, polygon) {
    const x = Math.max(0, Math.round(rect.x));
    const y = Math.max(0, Math.round(rect.y));
    const w = Math.max(4, Math.min(CANVAS_W - x, Math.round(rect.w)));
    const h = Math.max(4, Math.min(CANVAS_H - y, Math.round(rect.h)));
    const data = srcCtx.getImageData(x, y, w, h).data;
    // Sample central 55% of bounding box (guaranteed inside the face skin)
    const x0 = Math.floor(w * 0.22), x1 = Math.ceil(w * 0.78);
    const y0 = Math.floor(h * 0.22), y1 = Math.ceil(h * 0.78);
    let r = 0, g = 0, b = 0, n = 0;
    for (let py = y0; py < y1; py += 2) {
      for (let px = x0; px < x1; px += 2) {
        const i = (py * w + px) * 4;
        if (data[i + 3] < 128) continue;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    }
    return n ? { r: r / n, g: g / n, b: b / n } : { r: 170, g: 138, b: 112 };
  }

  analyzeArtwork(rawArtCanvas, rawArtCtx, stage, cacheKey) {
    this.smoothGain = { r: 1, g: 1, b: 1 };
    this.smoothCamFace = null;

    if (this.artCache.has(cacheKey)) {
      return this.artCache.get(cacheKey);
    }

    const fb = stage.fallbackCutout;
    const fallbackRect = {
      x: Math.round(fb.x * CANVAS_W),
      y: Math.round(fb.y * CANVAS_H),
      w: Math.round(fb.w * CANVAS_W),
      h: Math.round(fb.h * CANVAS_H),
    };

    const fallbackMeta = {
      rect: fallbackRect,
      polygon: null,
      faceWidth: (stage.paintingFaceWidth || 0.26) * CANVAS_W,
      headRoll: 0,
      anchor: { x: fallbackRect.x + fallbackRect.w / 2, y: fallbackRect.y + fallbackRect.h * 0.48 },
      targetRGB: this._samplePolygonRGB(rawArtCtx, fallbackRect, null),
      detected: false,
      pieceCanvas: null,
    };

    if (stage.mode !== 'face' || !this.imageFaceLandmarker) {
      fallbackMeta.pieceCanvas = this._extractDetachedPiece(rawArtCanvas, fallbackMeta);
      return fallbackMeta;
    }

    try {
      const res = this.imageFaceLandmarker.detect(rawArtCanvas);
      if (!res.faceLandmarks?.length) {
        fallbackMeta.pieceCanvas = this._extractDetachedPiece(rawArtCanvas, fallbackMeta);
        this.artCache.set(cacheKey, fallbackMeta);
        return fallbackMeta;
      }

      const g = this._extractGeometry(res.faceLandmarks[0], CANVAS_W, CANVAS_H, stage.cutoutType, false);
      if (!g || g.polygon.length < 6) {
        fallbackMeta.pieceCanvas = this._extractDetachedPiece(rawArtCanvas, fallbackMeta);
        this.artCache.set(cacheKey, fallbackMeta);
        return fallbackMeta;
      }

      // Compute tight bounding box around the detected face contour polygon (+ padding for blur feather)
      let minX = CANVAS_W, minY = CANVAS_H, maxX = 0, maxY = 0;
      for (const p of g.polygon) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = 16;
      const rect = {
        x: Math.round(clamp(minX - pad, 0, CANVAS_W - 60)),
        y: Math.round(clamp(minY - pad, 0, CANVAS_H - 60)),
        w: Math.round(clamp(maxX - minX + pad * 2, 60, CANVAS_W)),
        h: Math.round(clamp(maxY - minY + pad * 2, 48, CANVAS_H)),
      };

      const meta = {
        rect,
        polygon: g.polygon,
        faceWidth: g.faceWidth,
        headRoll: g.headRoll,
        anchor: g.anchor,
        targetRGB: this._samplePolygonRGB(rawArtCtx, rect, g.polygon),
        detected: true,
        pieceCanvas: null,
      };
      meta.pieceCanvas = this._extractDetachedPiece(rawArtCanvas, meta);
      this.artCache.set(cacheKey, meta);
      return meta;
    } catch (e) {
      console.warn('Artwork analysis fallback:', e);
      fallbackMeta.pieceCanvas = this._extractDetachedPiece(rawArtCanvas, fallbackMeta);
      return fallbackMeta;
    }
  }

  _drawMaskPolygon(mCtx, meta, blurPx = 7) {
    const { rect, polygon } = meta;
    mCtx.clearRect(0, 0, rect.w, rect.h);
    mCtx.save();
    mCtx.filter = `blur(${blurPx}px)`;
    mCtx.fillStyle = '#fff';
    mCtx.beginPath();
    if (polygon && polygon.length >= 6) {
      // Slightly shrink polygon inward toward centroid so blurred edge stays strictly inside the face contour
      let cx = 0, cy = 0;
      for (const p of polygon) { cx += p.x; cy += p.y; }
      cx /= polygon.length;
      cy /= polygon.length;
      const shrink = 0.94;
      polygon.forEach((p, idx) => {
        const lx = (cx + (p.x - cx) * shrink) - rect.x;
        const ly = (cy + (p.y - cy) * shrink) - rect.y;
        if (idx === 0) mCtx.moveTo(lx, ly);
        else mCtx.lineTo(lx, ly);
      });
      mCtx.closePath();
    } else {
      const m = 10;
      mCtx.roundRect(m, m, rect.w - m * 2, rect.h - m * 2, 18);
    }
    mCtx.fill();
    mCtx.restore();
  }

  // Extract the original painting's face piece so we can animate it physically falling off during DROP!
  _extractDetachedPiece(rawArtCanvas, meta) {
    const { rect } = meta;
    const c = document.createElement('canvas');
    c.width = rect.w;
    c.height = rect.h;
    const g = c.getContext('2d');
    g.drawImage(rawArtCanvas, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);

    const m = document.createElement('canvas');
    m.width = rect.w;
    m.height = rect.h;
    this._drawMaskPolygon(m.getContext('2d'), meta, 3);

    g.globalCompositeOperation = 'destination-in';
    g.drawImage(m, 0, 0);
    return c;
  }

  detectLive(video, stage, nowMs, mirrored = false) {
    if (video.readyState < 2 || video.currentTime === this.lastVideoTime) {
      return null;
    }
    this.lastVideoTime = video.currentTime;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;

    if (stage.mode === 'face' && this.faceLandmarker) {
      const res = this.faceLandmarker.detectForVideo(video, nowMs);
      const metrics = {};
      if (res.faceBlendshapes?.length) {
        for (const c of res.faceBlendshapes[0].categories) {
          metrics[c.categoryName] = c.score;
        }
      }
      if (res.faceLandmarks?.length) {
        const g = this._extractGeometry(res.faceLandmarks[0], vw, vh, stage.cutoutType, mirrored);
        if (g) {
          if (!this.smoothCamFace) {
            this.smoothCamFace = { ...g };
          } else {
            const a = 0.32;
            this.smoothCamFace = {
              faceWidth: this.smoothCamFace.faceWidth + (g.faceWidth - this.smoothCamFace.faceWidth) * a,
              headRoll: this.smoothCamFace.headRoll + (g.headRoll - this.smoothCamFace.headRoll) * a,
              anchor: {
                x: this.smoothCamFace.anchor.x + (g.anchor.x - this.smoothCamFace.anchor.x) * a,
                y: this.smoothCamFace.anchor.y + (g.anchor.y - this.smoothCamFace.anchor.y) * a,
              },
            };
          }
        }
      }
      return { metrics, detected: Boolean(res.faceLandmarks?.length) };
    }

    if (stage.mode === 'pose' && this.poseLandmarker) {
      const res = this.poseLandmarker.detectForVideo(video, nowMs);
      if (res.landmarks?.length) {
        const lm = res.landmarks[0];
        const lS = lm[11]?.y ?? 0.72;
        const rS = lm[12]?.y ?? 0.72;
        const lW = lm[15]?.y ?? 1.0;
        const rW = lm[16]?.y ?? 1.0;
        const minW = Math.min(lW, rW);
        const liftRel = Math.max((lS - lW) / 0.22, (rS - rW) / 0.22);
        const liftAbs = (0.76 - minW) / 0.42;
        return { metrics: { armRaise: clamp(Math.max(liftRel, liftAbs), 0, 1) }, detected: true };
      }
      return { metrics: { armRaise: 0 }, detected: false };
    }

    return null;
  }

  renderBlendedComposite(ctx, rawArtCanvas, artMeta, video, stage, nowMs, opts = {}) {
    const { mirrored = false, demoMode = false, demoScore = 0 } = opts;
    const { rect } = artMeta;
    const pw = rect.w;
    const ph = rect.h;

    if (this.patchCanvas.width !== pw || this.patchCanvas.height !== ph) {
      this.patchCanvas.width = pw;
      this.patchCanvas.height = ph;
      this.maskCanvas.width = pw;
      this.maskCanvas.height = ph;
    }

    const pCtx = this.patchCtx;
    pCtx.clearRect(0, 0, pw, ph);
    pCtx.save();

    if (!demoMode && video.readyState >= 2) {
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;

      if (stage.mode === 'face' && this.smoothCamFace) {
        const scale = artMeta.faceWidth / Math.max(40, this.smoothCamFace.faceWidth);
        const deltaRoll = clamp(artMeta.headRoll - this.smoothCamFace.headRoll, -0.45, 0.45);
        const localAnchorX = artMeta.anchor.x - rect.x;
        const localAnchorY = artMeta.anchor.y - rect.y;

        pCtx.translate(localAnchorX, localAnchorY);
        pCtx.rotate(deltaRoll);
        pCtx.scale(scale, scale);
        pCtx.translate(-this.smoothCamFace.anchor.x, -this.smoothCamFace.anchor.y);
        if (mirrored) {
          pCtx.translate(vw, 0);
          pCtx.scale(-1, 1);
        }
        pCtx.drawImage(video, 0, 0, vw, vh);
      } else {
        // Arm / Pose cutout: center webcam cleanly inside the arm cutout
        const scale = Math.max(CANVAS_W / vw, CANVAS_H / vh) * 0.9;
        const dw = vw * scale;
        const dh = vh * scale;
        const dx = pw / 2 - dw / 2;
        const dy = ph / 2 - dh / 2;
        if (mirrored) {
          pCtx.translate(dx + dw, dy);
          pCtx.scale(-1, 1);
          pCtx.drawImage(video, 0, 0, dw, dh);
        } else {
          pCtx.drawImage(video, dx, dy, dw, dh);
        }
      }
    } else {
      // Demo mode preview
      const rgb = artMeta.targetRGB;
      pCtx.fillStyle = `rgb(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)})`;
      pCtx.fillRect(0, 0, pw, ph);
      const s = demoScore / 100;
      pCtx.strokeStyle = '#3d1c15';
      pCtx.lineWidth = 6;
      pCtx.lineCap = 'round';
      pCtx.beginPath();
      pCtx.moveTo(pw * 0.3, ph * 0.55);
      pCtx.quadraticCurveTo(pw * 0.5, ph * (0.55 + s * 0.25), pw * 0.7, ph * 0.55);
      pCtx.stroke();
    }
    pCtx.restore();

    // Auto Skin-Tone & Luminance Matching directly on the small face patch
    if (!demoMode && video.readyState >= 2 && artMeta.targetRGB) {
      const imgData = pCtx.getImageData(0, 0, pw, ph);
      const d = imgData.data;

      if (nowMs - this.lastColorSampleTs > 85) {
        this.lastColorSampleTs = nowMs;
        const x0 = Math.floor(pw * 0.25), x1 = Math.ceil(pw * 0.75);
        const y0 = Math.floor(ph * 0.25), y1 = Math.ceil(ph * 0.75);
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
          const t = artMeta.targetRGB;
          const gr = clamp(t.r / Math.max(20, sr / sn), 0.55, 2.4);
          const gg = clamp(t.g / Math.max(20, sg / sn), 0.55, 2.4);
          const gb = clamp(t.b / Math.max(20, sb / sn), 0.55, 2.4);
          const a = 0.22;
          this.smoothGain.r += (gr - this.smoothGain.r) * a;
          this.smoothGain.g += (gg - this.smoothGain.g) * a;
          this.smoothGain.b += (gb - this.smoothGain.b) * a;
        }
      }

      const rM = 1 + (this.smoothGain.r - 1) * 0.88;
      const gM = 1 + (this.smoothGain.g - 1) * 0.88;
      const bM = 1 + (this.smoothGain.b - 1) * 0.88;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = Math.min(255, d[i] * rM);
        d[i + 1] = Math.min(255, d[i + 1] * gM);
        d[i + 2] = Math.min(255, d[i + 2] * bM);
      }
      pCtx.putImageData(imgData, 0, 0);

      // Subtle painted canvas linen grain overlay so webcam feels painted on the same canvas
      pCtx.save();
      pCtx.globalCompositeOperation = 'overlay';
      const pattern = pCtx.createPattern(this.grainCanvas, 'repeat');
      if (pattern) {
        pCtx.fillStyle = pattern;
        pCtx.fillRect(0, 0, pw, ph);
      }
      pCtx.restore();
    }

    // Apply organic blurred Face-Contour Polygon Mask (ZERO dark room background!)
    this._drawMaskPolygon(this.maskCtx, artMeta, stage.mode === 'face' ? 8 : 6);
    pCtx.save();
    pCtx.globalCompositeOperation = 'destination-in';
    pCtx.drawImage(this.maskCanvas, 0, 0);
    pCtx.restore();

    // Composite intact painting + seamlessly blended face patch
    ctx.drawImage(rawArtCanvas, 0, 0);
    ctx.drawImage(this.patchCanvas, rect.x, rect.y);
  }
}
