export const CANVAS_W = 640;
export const CANVAS_H = 800;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function drawFocusedImage(ctx, img, w, h, focus = { cx: 0.5, cy: 0.5, zoom: 1.0 }) {
  const imgRatio = img.width / img.height;
  const canvasRatio = w / h;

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

export function getGrade(score) {
  if (score >= 90) return { letter: 'S', label: 'MASTERPIECE!', sub: 'ลูฟวร์โทรมาขอซื้อแล้ว', color: '#ffd166' };
  if (score >= 75) return { letter: 'A', label: 'CURATOR APPROVED', sub: 'เนียนจนแยกไม่ออก!', color: '#4ade80' };
  if (score >= 55) return { letter: 'B', label: 'MODERN ART', sub: 'ศิลปะต้องใช้จินตนาการ', color: '#60a5fa' };
  if (score >= 30) return { letter: 'C', label: 'CONFUSED CURATOR', sub: 'ภัณฑารักษ์กำลังกุมขมับ', color: '#fb923c' };
  return { letter: 'F', label: 'CALL SECURITY!!', sub: 'รปภ. มาเชิญออกแล้วครับ', color: '#f87171' };
}

export const STAGES = [
  {
    id: 'mona-lisa',
    title: 'Mona Lisa',
    artist: 'Leonardo da Vinci, 1503',
    prompt: 'ยิ้มกว้างๆ แทนรอยยิ้มปริศนา!',
    badge: '😁 ปากหาย',
    imageSrc: './assets/monalisa.jpg',
    focus: { cx: 0.46, cy: 0.34, zoom: 1.58 },
    mode: 'face',
    cutoutType: 'lowerFace',
    paintingFaceWidth: 0.25,
    fallbackCutout: { x: 0.36, y: 0.36, w: 0.21, h: 0.14 },
    evaluate(m) {
      const smile = ((m.mouthSmileLeft || 0) + (m.mouthSmileRight || 0)) / 2;
      return Math.round(clamp01(smile / 0.52) * 100);
    },
  },
  {
    id: 'the-scream',
    title: 'The Scream',
    artist: 'Edvard Munch, 1893',
    prompt: 'อ้าปากกว้างๆ ทำหน้าช็อกสุดขีด!',
    badge: '😱 ปากหาย',
    imageSrc: './assets/scream.jpg',
    focus: { cx: 0.52, cy: 0.53, zoom: 1.58 },
    mode: 'face',
    cutoutType: 'lowerFace',
    paintingFaceWidth: 0.20,
    fallbackCutout: { x: 0.42, y: 0.51, w: 0.19, h: 0.18 },
    evaluate(m) {
      const jaw = m.jawOpen || 0;
      const brow = m.browInnerUp || 0;
      return Math.round(clamp01((jaw * 0.82 + brow * 0.18) / 0.48) * 100);
    },
  },
  {
    id: 'pearl-earring',
    title: 'Girl with a Pearl Earring',
    artist: 'Johannes Vermeer, 1665',
    prompt: 'ขยิบตา 1 ข้าง ให้มีเสน่ห์!',
    badge: '😉 ตาหาย',
    imageSrc: './assets/pearl.jpg',
    focus: { cx: 0.47, cy: 0.47, zoom: 1.05 },
    mode: 'face',
    cutoutType: 'eyes',
    paintingFaceWidth: 0.29,
    fallbackCutout: { x: 0.30, y: 0.33, w: 0.24, h: 0.11 },
    evaluate(m) {
      const bL = m.eyeBlinkLeft || 0;
      const bR = m.eyeBlinkRight || 0;
      const wink = Math.min(Math.abs(bL - bR), Math.max(bL, bR));
      return Math.round(clamp01(wink / 0.40) * 100);
    },
  },
  {
    id: 'delacroix',
    title: 'Portrait of Delacroix',
    artist: 'Félix Nadar, 1858',
    prompt: 'ขมวดคิ้ว ทำสายตามองแรงสุดพลัง!',
    badge: '😠 ตาและคิ้วหาย',
    imageSrc: './assets/delacroix.jpg',
    focus: { cx: 0.49, cy: 0.33, zoom: 1.58 },
    mode: 'face',
    cutoutType: 'eyes',
    paintingFaceWidth: 0.28,
    fallbackCutout: { x: 0.36, y: 0.29, w: 0.24, h: 0.11 },
    evaluate(m) {
      const browDown = ((m.browDownLeft || 0) + (m.browDownRight || 0)) / 2;
      const squint = ((m.eyeSquintLeft || 0) + (m.eyeSquintRight || 0)) / 2;
      return Math.round(clamp01((browDown * 0.75 + squint * 0.25) / 0.38) * 100);
    },
  },
  {
    id: 'we-can-do-it',
    title: 'We Can Do It!',
    artist: 'J. Howard Miller, 1943',
    prompt: 'ยกแขนเบ่งกล้ามชูมือขึ้นสูงๆ!',
    badge: '💪 แขนหาย',
    imageSrc: './assets/wecandoit.jpg',
    focus: { cx: 0.50, cy: 0.50, zoom: 1.0 },
    mode: 'pose',
    cutoutType: 'arm',
    fallbackCutout: { x: 0.44, y: 0.26, w: 0.44, h: 0.48 },
    evaluate(m) {
      return Math.round(clamp01(m.armRaise || 0) * 100);
    },
  },
];
