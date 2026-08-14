export const PARKOUR_BGM_URL = "./audio/music/soundsurfer-street-racing-262363.mp3";

/**
 * 跑酷反馈音 + 专属 BGM。
 * 加载页先创建 AudioContext 并解码音乐；第一次键盘/触屏输入只负责 resume，
 * 因此开跑时不会再临时 fetch/decode，也不会继续使用主游戏的普通场景 BGM。
 */
export class ParkourAudio {
  constructor({ musicUrl = PARKOUR_BGM_URL } = {}) {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.musicUrl = musicUrl;
    this.musicBuffer = null;
    this.musicBus = null;
    this.musicSource = null;
    this.musicLoading = null;
    this.unlocked = false;
  }

  #ensureContext() {
    if (!this.ctx) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return null;
      this.ctx = new Audio();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.42;
      this.master.connect(this.ctx.destination);
      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 0.36;
      this.musicBus.connect(this.ctx.destination);
      const length = Math.ceil(this.ctx.sampleRate * 0.45);
      this.noiseBuffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    return this.ctx;
  }

  async prime() {
    if (this.musicBuffer) return 1;
    if (this.musicLoading) return this.musicLoading;
    const context = this.#ensureContext();
    if (!context) return 0;
    this.musicLoading = fetch(this.musicUrl, { cache: "force-cache" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((bytes) => context.decodeAudioData(bytes))
      .then((buffer) => {
        this.musicBuffer = buffer;
        if (this.unlocked) this.#startMusic();
        return 1;
      })
      .catch((error) => {
        console.warn(`[parkour-audio] BGM 加载失败：${this.musicUrl}`, error);
        return 0;
      })
      .finally(() => { this.musicLoading = null; });
    return this.musicLoading;
  }

  unlock() {
    const context = this.#ensureContext();
    if (!context) return false;
    this.unlocked = true;
    context.resume?.().catch(() => {});
    if (this.musicBuffer) this.#startMusic();
    else this.prime().catch(() => {});
    return true;
  }

  #startMusic() {
    if (!this.ctx || !this.musicBus || !this.musicBuffer || this.musicSource) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.musicBuffer;
    source.loop = true;
    source.connect(this.musicBus);
    source.start(this.ctx.currentTime + 0.01);
    this.musicSource = source;
  }

  #tone(from, to, duration, gain, type = "sine", delay = 0) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + duration);
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(amp).connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  #noise(duration, gain, frequency, delay = 0) {
    if (!this.ctx || !this.master || !this.noiseBuffer) return;
    const t = this.ctx.currentTime + delay;
    const source = this.ctx.createBufferSource();
    const filter = this.ctx.createBiquadFilter();
    const amp = this.ctx.createGain();
    source.buffer = this.noiseBuffer;
    filter.type = "bandpass";
    filter.frequency.value = frequency;
    filter.Q.value = 0.7;
    amp.gain.setValueAtTime(gain, t);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    source.connect(filter).connect(amp).connect(this.master);
    source.start(t);
    source.stop(t + duration);
  }

  input(action) {
    if (!this.unlock()) return;
    if (action === "jump") {
      this.#tone(170, 430, 0.12, 0.12, "triangle");
      this.#noise(0.11, 0.11, 1500);
    } else if (action === "slide") {
      this.#tone(140, 65, 0.15, 0.13, "sawtooth");
      this.#noise(0.16, 0.15, 520);
    } else {
      this.#tone(95, 260, 0.18, 0.14, "square");
      this.#noise(0.18, 0.13, 2100);
    }
  }

  judge(grade) {
    if (!this.ctx) return;
    const power = grade === "perfect" ? 1 : grade === "good" ? 0.78 : 0.58;
    this.#tone(92, 42, 0.13, 0.22 * power, "sine");
    this.#tone(360, 190, 0.075, 0.08 * power, "square", 0.008);
    this.#noise(0.09, 0.2 * power, 980);
  }

  land(strength = 1) {
    if (!this.ctx) return;
    this.#tone(72, 35, 0.11, 0.18 * strength, "sine");
    this.#noise(0.075, 0.13 * strength, 310);
  }

  /* A footstep is intentionally much shorter and quieter than an action
     landing. Its job is to put a hard leading edge on each authored contact,
     not to turn the normal sprint into a row of combat impacts. */
  step(strength = 1, side = 0) {
    if (!this.ctx) return;
    this.#tone(64, 42, 0.052, 0.055 * strength, "sine");
    this.#noise(0.040, 0.044 * strength, 390 + side * 55);
  }

  miss() {
    if (!this.ctx) return;
    this.#tone(120, 48, 0.2, 0.12, "sawtooth");
  }

  snapshot() {
    return {
      ready: Boolean(this.musicBuffer),
      playing: Boolean(this.musicSource),
      unlocked: this.unlocked,
      contextState: this.ctx?.state ?? "none",
      musicGain: Number(this.musicBus?.gain.value ?? 0),
    };
  }

  dispose() {
    try { this.musicSource?.stop(); } catch { /* already stopped */ }
    try { this.musicSource?.disconnect(); } catch { /* already disconnected */ }
    this.musicSource = null;
    this.musicBus?.disconnect();
    this.master?.disconnect();
  }
}
