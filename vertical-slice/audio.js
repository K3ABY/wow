// Zero-asset synthesized WebAudio engine for PHAP WOW
// Provides museum pluck BGM with tempo escalation, canvas rip, tick, shutter, stamp slam, and crowd reactions.

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.bgmTimer = null;
    this.bgmStep = 0;
    this.bgmUrgent = false;
  }

  ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(m) {
    this.muted = m;
    if (m) this.stopBgm();
  }

  playTone(freq, duration, type = 'triangle', vol = 0.14, slideTo = null) {
    if (this.muted) return;
    const ac = this.ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain).connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playNoise(duration, vol = 0.12, filterFreq = 1200) {
    if (this.muted) return;
    const ac = this.ensureCtx();
    if (!ac) return;
    const bufferSize = Math.floor(ac.sampleRate * duration);
    const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    const src = ac.createBufferSource();
    src.buffer = buffer;

    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;

    const gain = ac.createGain();
    const now = ac.currentTime;
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter).connect(gain).connect(ac.destination);
    src.start(now);
  }

  // Playful pizzicato museum loop that speeds up when urgent
  startBgm() {
    this.stopBgm();
    if (this.muted) return;
    this.bgmStep = 0;
    this.bgmUrgent = false;
    const notes = [392, 440, 493.88, 587.33, 523.25, 493.88, 440, 329.63];

    const tick = () => {
      if (this.muted) return;
      const n = notes[this.bgmStep % notes.length];
      const mult = this.bgmUrgent ? 1.122 : 1.0; // +2 semitones when urgent!
      this.playTone(n * mult, 0.13, 'triangle', 0.055);
      if (this.bgmStep % 2 === 0) {
        this.playTone((n * mult) / 2, 0.16, 'sine', 0.045);
      }
      this.bgmStep++;
      const intervalMs = this.bgmUrgent ? 175 : 270;
      this.bgmTimer = setTimeout(tick, intervalMs);
    };
    tick();
  }

  setBgmUrgent(urgent) {
    this.bgmUrgent = urgent;
  }

  stopBgm() {
    if (this.bgmTimer) {
      clearTimeout(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  playCurtainReveal() {
    this.playTone(330, 0.12, 'triangle', 0.10);
    setTimeout(() => this.playTone(440, 0.14, 'triangle', 0.10), 75);
    setTimeout(() => this.playTone(587.33, 0.22, 'triangle', 0.12), 150);
  }

  playPieceDrop() {
    this.playNoise(0.14, 0.15, 900);
    this.playTone(360, 0.28, 'sawtooth', 0.08, 95);
  }

  playMatchTick(scorePct) {
    const freq = 420 + (scorePct / 100) * 520;
    this.playTone(freq, 0.06, 'sine', 0.07);
  }

  playShutter() {
    this.playNoise(0.07, 0.22, 2400);
    this.playTone(740, 0.06, 'triangle', 0.14, 140);
  }

  playStampSlam(gradeLetter) {
    // Heavy thud
    this.playTone(130, 0.18, 'sine', 0.24, 42);
    this.playNoise(0.09, 0.18, 450);

    // Reaction chord based on grade
    setTimeout(() => {
      if (gradeLetter === 'S' || gradeLetter === 'A') {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          setTimeout(() => this.playTone(f, 0.28, 'triangle', 0.11), i * 55);
        });
      } else if (gradeLetter === 'B') {
        this.playTone(440, 0.18, 'triangle', 0.10);
        setTimeout(() => this.playTone(554.37, 0.24, 'triangle', 0.10), 90);
      } else {
        // Sad trombone / funny fail descending notes
        this.playTone(293.66, 0.2, 'sawtooth', 0.08);
        setTimeout(() => this.playTone(277.18, 0.2, 'sawtooth', 0.08), 180);
        setTimeout(() => this.playTone(261.63, 0.38, 'sawtooth', 0.08, 220), 360);
      }
    }, 110);
  }
}

export const sound = new SoundEngine();
