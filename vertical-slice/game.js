import { STAGES, CANVAS_W, CANVAS_H, drawFocusedImage, getGrade } from './stages.js';
import { FaceBlendEngine } from './face-blend.js';
import { sound } from './audio.js';

// === TUNING CONSTANTS ===
const REVEAL_SEC = 1.35;
const DROP_SEC = 0.55;
const MATCH_SEC = 7.5;
const STAMP_SEC = 1.65;
const AUTO_LOCK_SCORE = 88;
const AUTO_LOCK_HOLD_SEC = 0.95;

// === DOM ===
const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');
const video = document.getElementById('webcam');
const frameOuter = document.getElementById('frameOuter');
const timerFill = document.getElementById('timerFill');
const flashLayer = document.getElementById('flashLayer');
const stampEl = document.getElementById('stamp');
const stampLetter = document.getElementById('stampLetter');
const stampLabel = document.getElementById('stampLabel');
const stampSub = document.getElementById('stampSub');

const roundDots = document.getElementById('roundDots');
const artTitle = document.getElementById('artTitle');
const artArtist = document.getElementById('artArtist');
const missionText = document.getElementById('missionText');
const matchPct = document.getElementById('matchPct');
const curatorFill = document.getElementById('curatorFill');

const titleOverlay = document.getElementById('titleOverlay');
const loadStatus = document.getElementById('loadStatus');
const galleryOverlay = document.getElementById('galleryOverlay');
const galleryStrip = document.getElementById('galleryStrip');
const finalAvgScore = document.getElementById('finalAvgScore');

const btnPlayCam = document.getElementById('btnPlayCam');
const btnPlayDemo = document.getElementById('btnPlayDemo');
const btnSnapEarly = document.getElementById('btnSnapEarly');
const btnSettings = document.getElementById('btnSettings');
const settingsDrawer = document.getElementById('settingsDrawer');
const chkMirror = document.getElementById('chkMirror');
const chkMute = document.getElementById('chkMute');
const customPhotoInput = document.getElementById('customPhotoInput');
const btnClearCustom = document.getElementById('btnClearCustom');
const demoSliderWrap = document.getElementById('demoSliderWrap');
const demoSlider = document.getElementById('demoSlider');
const demoVal = document.getElementById('demoVal');
const btnExportPoster = document.getElementById('btnExportPoster');
const btnToggleAllBefore = document.getElementById('btnToggleAllBefore');
const btnReplay = document.getElementById('btnReplay');

// Offscreen intact painting canvas
const rawArtCanvas = document.createElement('canvas');
rawArtCanvas.width = CANVAS_W;
rawArtCanvas.height = CANVAS_H;
const rawArtCtx = rawArtCanvas.getContext('2d', { willReadFrequently: true });

const blender = new FaceBlendEngine();

// === GAME STATE ===
// 'title' | 'reveal' | 'drop' | 'match' | 'stamp' | 'gallery'
let phase = 'title';
let phaseTimer = 0;
let demoMode = false;
let stageIdx = 0;
let stageImages = new Map();
let customImage = null;
let customVersion = 0;
let artMeta = null;

let smoothedScore = 0;
let lockHold = 0;
let lastTickBucket = 0;
let trauma = 0;
let hitStopTimer = 0;
let frozenSnapImg = null;
let results = []; // { stage, score, grade, afterUrl, beforeUrl }
let showingAllBefore = false;
let lastTs = performance.now();

function preloadImages() {
  for (const s of STAGES) {
    const img = new Image();
    img.onload = () => stageImages.set(s.id, img);
    img.src = s.imageSrc;
  }
}

function renderRoundDots() {
  roundDots.innerHTML = '';
  STAGES.forEach((_, i) => {
    const d = document.createElement('div');
    d.className = 'dot' + (i < stageIdx ? ' done' : i === stageIdx && phase !== 'title' ? ' active' : '');
    roundDots.appendChild(d);
  });
}

function prepareStageCanvas(stage) {
  rawArtCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  const img = customImage || stageImages.get(stage.id);
  if (img) {
    const focus = customImage ? { cx: 0.5, cy: 0.5, zoom: 1.0 } : stage.focus;
    drawFocusedImage(rawArtCtx, img, CANVAS_W, CANVAS_H, focus);
  } else {
    rawArtCtx.fillStyle = '#1b1720';
    rawArtCtx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }
  const cacheKey = customImage ? `custom-${customVersion}:${stage.cutoutType}` : stage.id;
  artMeta = blender.analyzeArtwork(rawArtCanvas, rawArtCtx, stage, cacheKey);
}

function startStage(idx) {
  stageIdx = idx;
  const stage = STAGES[stageIdx];
  prepareStageCanvas(stage);

  smoothedScore = 0;
  lockHold = 0;
  lastTickBucket = 0;
  frozenSnapImg = null;
  stampEl.classList.remove('show');
  frameOuter.classList.remove('hot');
  timerFill.classList.remove('urgent');
  timerFill.style.width = '100%';
  curatorFill.style.width = '0%';
  matchPct.textContent = '0%';

  artTitle.textContent = stage.title;
  artArtist.textContent = stage.artist;
  missionText.textContent = `👀 จำภาพต้นฉบับไว้ให้ดี...`;
  btnSnapEarly.style.display = 'none';

  renderRoundDots();
  phase = 'reveal';
  phaseTimer = REVEAL_SEC;
  sound.playCurtainReveal();
}

function beginRun() {
  results = [];
  showingAllBefore = false;
  titleOverlay.classList.add('hidden');
  galleryOverlay.classList.add('hidden');
  startStage(0);
}

function triggerSnap() {
  if (phase !== 'match') return;
  sound.stopBgm();
  sound.playShutter();

  const stage = STAGES[stageIdx];
  const score = Math.round(smoothedScore);
  const grade = getGrade(score);

  // Capture clean final snapshot + clean original before snapshot
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  blender.renderBlendedComposite(ctx, rawArtCanvas, artMeta, video, stage, performance.now(), {
    mirrored: chkMirror.checked,
    demoMode,
    demoScore: Number(demoSlider.value),
  });
  const afterUrl = canvas.toDataURL('image/png');
  const beforeUrl = rawArtCanvas.toDataURL('image/png');

  frozenSnapImg = new Image();
  frozenSnapImg.src = afterUrl;

  results.push({ stage, score, grade, afterUrl, beforeUrl });

  // Flash + Hit-Stop + Trauma Screen Shake
  flashLayer.classList.add('active');
  setTimeout(() => flashLayer.classList.remove('active'), 90);
  hitStopTimer = 0.06;
  trauma = score >= 75 ? 0.85 : 0.55;

  // Slam museum grade stamp
  stampLetter.textContent = grade.letter;
  stampLetter.style.color = grade.color;
  stampEl.style.borderColor = grade.color;
  stampLabel.textContent = grade.label;
  stampLabel.style.color = grade.color;
  stampSub.textContent = grade.sub;
  stampEl.classList.remove('show');
  void stampEl.offsetWidth;
  stampEl.classList.add('show');
  setTimeout(() => sound.playStampSlam(grade.letter), 130);

  btnSnapEarly.style.display = 'none';
  frameOuter.classList.remove('hot');
  missionText.textContent = `${grade.letter} — ${grade.label} (${score}%)`;

  phase = 'stamp';
  phaseTimer = STAMP_SEC;
}

function showExhibitionGallery() {
  phase = 'gallery';
  sound.stopBgm();
  renderRoundDots();

  const avg = results.length
    ? Math.round(results.reduce((s, r) => s + r.score, 0) / results.length)
    : 0;
  finalAvgScore.textContent = String(avg);

  galleryStrip.innerHTML = '';
  results.forEach((r, idx) => {
    const card = document.createElement('div');
    card.className = 'exhibit-card';

    const frame = document.createElement('div');
    frame.className = 'exhibit-frame';
    let showBefore = false;

    const img = document.createElement('img');
    img.src = r.afterUrl;
    img.alt = r.stage.title;

    const badge = document.createElement('div');
    badge.className = 'exhibit-badge';
    badge.style.borderColor = r.grade.color;
    badge.style.color = r.grade.color;
    badge.textContent = `${r.grade.letter} ${r.score}%`;

    frame.onclick = () => {
      showBefore = !showBefore;
      img.src = showBefore ? r.beforeUrl : r.afterUrl;
      badge.textContent = showBefore ? 'ORIGINAL' : `${r.grade.letter} ${r.score}%`;
    };
    frame.dataset.idx = String(idx);
    frame.append(img, badge);

    const info = document.createElement('div');
    info.className = 'exhibit-info';
    info.innerHTML = `<strong style="color:var(--gold-1);">${r.stage.title}</strong><span>${r.grade.label}</span>`;

    const hint = document.createElement('div');
    hint.className = 'exhibit-hint';
    hint.textContent = r.grade.sub;

    card.append(frame, info, hint);
    galleryStrip.appendChild(card);
  });

  galleryOverlay.classList.remove('hidden');
}

async function exportExhibitionPoster() {
  if (!results.length) return;
  const W = 1720, H = 760;
  const poster = document.createElement('canvas');
  poster.width = W;
  poster.height = H;
  const g = poster.getContext('2d');

  // Museum wall background
  const bg = g.createRadialGradient(W / 2, 0, 80, W / 2, H / 2, W * 0.7);
  bg.addColorStop(0, '#2a2130');
  bg.addColorStop(1, '#0d0a10');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  // Header
  g.fillStyle = '#f5d37b';
  g.font = '900 42px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('PHAP WOW — GRAND EXHIBITION', W / 2, 74);

  const avg = Math.round(results.reduce((s, r) => s + r.score, 0) / results.length);
  g.fillStyle = '#c8bfb3';
  g.font = '600 22px system-ui, sans-serif';
  g.fillText(`CURATOR SCORE: ${avg}%`, W / 2, 112);

  // Draw all 5 framed snapshots side by side
  const cardW = 290;
  const cardH = 362;
  const gap = 36;
  const totalW = results.length * cardW + (results.length - 1) * gap;
  const startX = (W - totalW) / 2;
  const startY = 165;

  const loadImg = (src) =>
    new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.src = src;
    });

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const x = startX + i * (cardW + gap);
    const im = await loadImg(r.afterUrl);

    // Gold frame
    g.fillStyle = '#c89738';
    g.fillRect(x - 10, startY - 10, cardW + 20, cardH + 20);
    g.strokeStyle = '#f8df94';
    g.lineWidth = 3;
    g.strokeRect(x - 10, startY - 10, cardW + 20, cardH + 20);
    g.drawImage(im, x, startY, cardW, cardH);

    // Placard under each painting
    g.fillStyle = '#f5d37b';
    g.font = '700 18px system-ui, sans-serif';
    g.fillText(r.stage.title, x + cardW / 2, startY + cardH + 42);
    g.fillStyle = r.grade.color;
    g.font = '800 22px system-ui, sans-serif';
    g.fillText(`${r.grade.letter} • ${r.score}%`, x + cardW / 2, startY + cardH + 72);
  }

  const a = document.createElement('a');
  a.href = poster.toDataURL('image/png');
  a.download = `phap-wow-exhibition-${avg}.png`;
  a.click();
}

function tick(now) {
  const realDt = Math.min(0.08, (now - lastTs) / 1000);
  lastTs = now;

  // Apply trauma screen shake to the gold frame (decays on real time even during hit-stop)
  if (trauma > 0.001) {
    trauma = Math.max(0, trauma - realDt * 2.2);
    const s = trauma * trauma;
    const ox = Math.sin(now * 0.065) * 14 * s;
    const oy = Math.cos(now * 0.082) * 10 * s;
    const rot = Math.sin(now * 0.05) * 2.2 * s;
    frameOuter.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px) rotate(${rot.toFixed(2)}deg)`;
  } else {
    frameOuter.style.transform = '';
  }

  if (hitStopTimer > 0) {
    hitStopTimer = Math.max(0, hitStopTimer - realDt);
    requestAnimationFrame(tick);
    return;
  }

  const stage = STAGES[stageIdx];

  if (phase === 'reveal') {
    phaseTimer -= realDt;
    ctx.drawImage(rawArtCanvas, 0, 0);
    if (phaseTimer <= 0) {
      phase = 'drop';
      phaseTimer = DROP_SEC;
      missionText.textContent = `${stage.badge} ${stage.prompt}`;
      sound.playPieceDrop();
    }
  } else if (phase === 'drop') {
    phaseTimer -= realDt;
    const p = 1 - Math.max(0, phaseTimer / DROP_SEC); // 0 -> 1
    // Draw live blended player face underneath
    if (!demoMode) blender.detectLive(video, stage, now, chkMirror.checked);
    blender.renderBlendedComposite(ctx, rawArtCanvas, artMeta, video, stage, now, {
      mirrored: chkMirror.checked,
      demoMode,
      demoScore: Number(demoSlider.value),
    });

    // Animate detached original piece falling off with gravity + rotation!
    if (artMeta?.pieceCanvas) {
      const { rect } = artMeta;
      const dropY = p * p * 540;
      const dropX = p * 55;
      const rot = p * 0.65;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p * 1.15);
      ctx.translate(rect.x + rect.w / 2 + dropX, rect.y + rect.h / 2 + dropY);
      ctx.rotate(rot);
      ctx.drawImage(artMeta.pieceCanvas, -rect.w / 2, -rect.h / 2);
      ctx.restore();
    }

    if (phaseTimer <= 0) {
      phase = 'match';
      phaseTimer = MATCH_SEC;
      btnSnapEarly.style.display = 'inline-block';
      sound.startBgm();
    }
  } else if (phase === 'match') {
    phaseTimer = Math.max(0, phaseTimer - realDt);

    let rawScore = 0;
    if (demoMode) {
      rawScore = Number(demoSlider.value);
    } else {
      const det = blender.detectLive(video, stage, now, chkMirror.checked);
      if (det) rawScore = stage.evaluate(det.metrics);
      else rawScore = smoothedScore;
    }

    smoothedScore = smoothedScore + (rawScore - smoothedScore) * 0.28;
    const pct = Math.round(smoothedScore);

    // Rising musical tick every +20% threshold crossed
    const bucket = Math.floor(pct / 20);
    if (bucket > lastTickBucket && bucket >= 2) {
      sound.playMatchTick(pct);
    }
    lastTickBucket = bucket;

    // Urgent tempo in last 3 seconds
    const urgent = phaseTimer <= 3.0;
    sound.setBgmUrgent(urgent);
    timerFill.classList.toggle('urgent', urgent);
    timerFill.style.width = `${(phaseTimer / MATCH_SEC) * 100}%`;

    curatorFill.style.width = `${pct}%`;
    matchPct.textContent = `${pct}%`;
    frameOuter.classList.toggle('hot', pct >= 78);

    if (pct >= AUTO_LOCK_SCORE) {
      lockHold += realDt;
      missionText.textContent = `✨ สุดยอด! ค้างไว้...`;
    } else {
      lockHold = Math.max(0, lockHold - realDt * 1.5);
      missionText.textContent = `${stage.badge} ${stage.prompt}`;
    }

    blender.renderBlendedComposite(ctx, rawArtCanvas, artMeta, video, stage, now, {
      mirrored: chkMirror.checked,
      demoMode,
      demoScore: Number(demoSlider.value),
    });

    if (phaseTimer <= 0 || lockHold >= AUTO_LOCK_HOLD_SEC) {
      triggerSnap();
    }
  } else if (phase === 'stamp') {
    phaseTimer -= realDt;
    if (frozenSnapImg?.complete) {
      ctx.drawImage(frozenSnapImg, 0, 0);
    }
    if (phaseTimer <= 0) {
      if (stageIdx + 1 < STAGES.length) startStage(stageIdx + 1);
      else showExhibitionGallery();
    }
  }

  requestAnimationFrame(tick);
}

// === EVENTS ===
btnPlayCam.addEventListener('click', async () => {
  try {
    btnPlayCam.disabled = true;
    demoMode = false;
    demoSliderWrap.style.display = 'none';
    loadStatus.textContent = 'กำลังขอสิทธิ์เปิดกล้อง...';

    if (!video.srcObject) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
    }

    await blender.init((msg) => { loadStatus.textContent = msg; });
    loadStatus.textContent = '';
    btnPlayCam.disabled = false;
    beginRun();
  } catch (err) {
    btnPlayCam.disabled = false;
    loadStatus.textContent = `เปิดกล้องไม่สำเร็จ: ${err.message} (ลองโหมด Demo แทนได้ครับ)`;
  }
});

btnPlayDemo.addEventListener('click', () => {
  demoMode = true;
  demoSliderWrap.style.display = 'block';
  beginRun();
});

btnSnapEarly.addEventListener('click', triggerSnap);
btnSettings.addEventListener('click', () => settingsDrawer.classList.toggle('hidden'));
chkMute.addEventListener('change', () => sound.setMuted(chkMute.checked));

demoSlider.addEventListener('input', () => {
  demoVal.textContent = `${demoSlider.value}%`;
});

customPhotoInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    customImage = img;
    customVersion++;
    btnClearCustom.style.display = 'block';
    prepareStageCanvas(STAGES[stageIdx]);
    settingsDrawer.classList.add('hidden');
  };
  img.src = URL.createObjectURL(file);
});

btnClearCustom.addEventListener('click', () => {
  customImage = null;
  customPhotoInput.value = '';
  btnClearCustom.style.display = 'none';
  prepareStageCanvas(STAGES[stageIdx]);
});

btnExportPoster.addEventListener('click', exportExhibitionPoster);
btnReplay.addEventListener('click', beginRun);

btnToggleAllBefore.addEventListener('click', () => {
  showingAllBefore = !showingAllBefore;
  btnToggleAllBefore.textContent = showingAllBefore ? '👁️ กลับไปดูผลงานของคุณ' : '👁️ สลับดูภาพต้นฉบับทั้งหมด';
  galleryStrip.querySelectorAll('.exhibit-frame').forEach((frame) => {
    const idx = Number(frame.dataset.idx);
    const r = results[idx];
    const img = frame.querySelector('img');
    const badge = frame.querySelector('.exhibit-badge');
    img.src = showingAllBefore ? r.beforeUrl : r.afterUrl;
    badge.textContent = showingAllBefore ? 'ORIGINAL' : `${r.grade.letter} ${r.score}%`;
  });
});

// Boot
preloadImages();
renderRoundDots();
requestAnimationFrame(tick);
