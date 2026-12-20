// Real public-domain artworks stored locally in ./assets/ (zero CORS issues).
// Each stage defines:
// - imageSrc: local path to real painting/poster
// - focus: { cx, cy, zoom } to frame the subject cleanly on the 640x800 canvas
// - cutout: normalized rectangle { x, y, w, h } on the 640x800 canvas
// - mode: 'face' | 'pose'
// - anchorRegion: 'mouth' | 'eyes' | 'arm'
// - evaluate(metrics): returns { score: 0..100, debugText: string }

export const CANVAS_W = 640;
export const CANVAS_H = 800;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function drawFocusedImage(ctx, img, w, h, focus = { cx: 0.5, cy: 0.5, zoom: 1.0 }) {
  const imgRatio = img.width / img.height;
  const canvasRatio = w / h;

  // Base cover-fit source rectangle
  let baseSw = img.width;
  let baseSh = img.height;
  if (imgRatio > canvasRatio) {
    baseSw = img.height * canvasRatio;
  } else {
    baseSh = img.width / canvasRatio;
  }

  const zoom = Math.max(1.0, focus.zoom || 1.0);
  const sw = baseSw / zoom;
  const sh = baseSh / zoom;

  const cx = (focus.cx ?? 0.5) * img.width;
  const cy = (focus.cy ?? 0.5) * img.height;
  const sx = Math.max(0, Math.min(img.width - sw, cx - sw / 2));
  const sy = Math.max(0, Math.min(img.height - sh, cy - sh / 2));

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
}

export const STAGES = [
  {
    id: 'mona-lisa-smile',
    title: 'ด่าน 1: Mona Lisa (ปากหาย!)',
    prompt: 'ยิ้มกว้างๆ ให้สุดแก้ม แทนรอยยิ้มปริศนา!',
    hintEmoji: '😁',
    imageSrc: './assets/monalisa.jpg',
    focus: { cx: 0.46, cy: 0.34, zoom: 1.55 },
    mode: 'face',
    cutoutType: 'lowerFace',
    anchorRegion: 'mouth',
    paintingFaceWidth: 0.25,
    cutout: { x: 0.36, y: 0.36, w: 0.21, h: 0.14 },
    drawGhost(ctx, rect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(rect.x + rect.w / 2, rect.y + rect.h * 0.42, rect.w * 0.28, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.restore();
    },
    evaluate(m) {
      const smile = ((m.mouthSmileLeft || 0) + (m.mouthSmileRight || 0)) / 2;
      const score = Math.round(clamp01(smile / 0.55) * 100);
      return {
        score,
        debugText: `smile=${smile.toFixed(2)} (target >= 0.55)`,
      };
    },
  },
  {
    id: 'the-scream',
    title: 'ด่าน 2: The Scream (ปากหาย!)',
    prompt: 'อ้าปากกว้างๆ ทำหน้าช็อกสุดขีด!',
    hintEmoji: '😱',
    imageSrc: './assets/scream.jpg',
    focus: { cx: 0.52, cy: 0.53, zoom: 1.55 },
    mode: 'face',
    cutoutType: 'lowerFace',
    anchorRegion: 'mouth',
    paintingFaceWidth: 0.20,
    cutout: { x: 0.42, y: 0.51, w: 0.19, h: 0.18 },
    drawGhost(ctx, rect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.ellipse(rect.x + rect.w / 2, rect.y + rect.h * 0.55, rect.w * 0.2, rect.h * 0.3, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    },
    evaluate(m) {
      const jaw = m.jawOpen || 0;
      const brow = m.browInnerUp || 0;
      const combined = jaw * 0.8 + brow * 0.2;
      const score = Math.round(clamp01(combined / 0.52) * 100);
      return {
        score,
        debugText: `jawOpen=${jaw.toFixed(2)}, browUp=${brow.toFixed(2)}`,
      };
    },
  },
  {
    id: 'pearl-wink',
    title: 'ด่าน 3: Girl with a Pearl Earring (ตาหาย!)',
    prompt: 'ขยิบตา 1 ข้าง (ข้างไหนก็ได้) ให้เนียนๆ!',
    hintEmoji: '😉',
    imageSrc: './assets/pearl.jpg',
    focus: { cx: 0.47, cy: 0.47, zoom: 1.05 },
    mode: 'face',
    cutoutType: 'eyes',
    anchorRegion: 'eyes',
    paintingFaceWidth: 0.29,
    cutout: { x: 0.30, y: 0.33, w: 0.24, h: 0.11 },
    drawGhost(ctx, rect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 4;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.ellipse(rect.x + rect.w * 0.30, rect.y + rect.h * 0.55, 20, 11, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rect.x + rect.w * 0.70, rect.y + rect.h * 0.58, 16, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.restore();
    },
    evaluate(m) {
      const bL = m.eyeBlinkLeft || 0;
      const bR = m.eyeBlinkRight || 0;
      const asym = Math.abs(bL - bR);
      const maxBlink = Math.max(bL, bR);
      const winkStrength = Math.min(asym, maxBlink);
      const score = Math.round(clamp01(winkStrength / 0.42) * 100);
      return {
        score,
        debugText: `blinkL=${bL.toFixed(2)}, blinkR=${bR.toFixed(2)}, diff=${asym.toFixed(2)}`,
      };
    },
  },
  {
    id: 'delacroix-angry',
    title: 'ด่าน 4: Eugène Delacroix (ตาและคิ้วหาย!)',
    prompt: 'ขมวดคิ้ว ทำสายตาโกรธ/มองแรง!',
    hintEmoji: '😠',
    imageSrc: './assets/delacroix.jpg',
    focus: { cx: 0.49, cy: 0.33, zoom: 1.55 },
    mode: 'face',
    cutoutType: 'eyes',
    anchorRegion: 'eyes',
    paintingFaceWidth: 0.28,
    cutout: { x: 0.36, y: 0.29, w: 0.24, h: 0.11 },
    drawGhost(ctx, rect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.w * 0.16, rect.y + rect.h * 0.25);
      ctx.lineTo(rect.x + rect.w * 0.44, rect.y + rect.h * 0.48);
      ctx.moveTo(rect.x + rect.w * 0.84, rect.y + rect.h * 0.25);
      ctx.lineTo(rect.x + rect.w * 0.56, rect.y + rect.h * 0.48);
      ctx.stroke();
      ctx.restore();
    },
    evaluate(m) {
      const browDown = ((m.browDownLeft || 0) + (m.browDownRight || 0)) / 2;
      const squint = ((m.eyeSquintLeft || 0) + (m.eyeSquintRight || 0)) / 2;
      const angry = browDown * 0.75 + squint * 0.25;
      const score = Math.round(clamp01(angry / 0.40) * 100);
      return {
        score,
        debugText: `browDown=${browDown.toFixed(2)}, squint=${squint.toFixed(2)}`,
      };
    },
  },
  {
    id: 'we-can-do-it',
    title: 'ด่าน 5: We Can Do It! (แขนหาย!)',
    prompt: 'ยกแขน/เบ่งกล้ามชูมือขึ้นสูงๆ ในกรอบ!',
    hintEmoji: '💪',
    imageSrc: './assets/wecandoit.jpg',
    focus: { cx: 0.50, cy: 0.50, zoom: 1.0 },
    mode: 'pose',
    cutoutType: 'arm',
    anchorRegion: 'arm',
    cutout: { x: 0.44, y: 0.26, w: 0.44, h: 0.48 },
    drawGhost(ctx, rect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.w * 0.78, rect.y + rect.h * 0.85);
      ctx.lineTo(rect.x + rect.w * 0.52, rect.y + rect.h * 0.42);
      ctx.lineTo(rect.x + rect.w * 0.28, rect.y + rect.h * 0.22);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rect.x + rect.w * 0.25, rect.y + rect.h * 0.20, 24, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    },
    evaluate(m) {
      const raise = m.armRaise || 0;
      const score = Math.round(clamp01(raise) * 100);
      return {
        score,
        debugText: `armRaise=${raise.toFixed(2)} (lift either hand above shoulder)`,
      };
    },
  },
];
