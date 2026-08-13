const clamp01 = (value) => Math.min(1, Math.max(0, value));
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Runtime cue registry. ElevenLabs is an offline authoring tool: generated files
 * live under public/audio/sfx and the browser only ever plays local assets.
 * Missing files deliberately fall back to a small procedural sketch so combat
 * never becomes silent while the final assets are still being selected.
 */
const CUES = Object.freeze({
  "dash.servo":           { file: "dash-servo.mp3",           synth: "servo",   duration: 0.52 },
  "dash.whoosh":          { file: "dash-whoosh.mp3",          synth: "whoosh",  duration: 0.68 },
  "dash.hit":             { file: "dash-hit.mp3",             synth: "impact",  duration: 0.48 },
  "plunge.descent":       { file: "plunge-descent.mp3",       synth: "whoosh",  duration: 0.92 },
  "plunge.land":          { file: "plunge-land.mp3",          synth: "land",    duration: 0.75 },
  "plunge.hit":           { file: "plunge-hit.mp3",           synth: "impact",  duration: 0.58 },
  "spellBolt.charge":     { file: "spell-bolt-charge.mp3",    synth: "charge",  duration: 0.85 },
  "spellBolt.release":    { file: "spell-bolt-release.mp3",   synth: "electric",duration: 0.52 },
  "spellBolt.impact":     { file: "spell-bolt-impact.mp3",    synth: "land",    duration: 0.72 },
  "spellBolt.hit":        { file: "spell-bolt-hit.mp3",       synth: "impact",  duration: 0.48 },
  "stormLance.release":   { file: "storm-lance-release.mp3", synth: "electric",duration: 0.48 },
  "stormLance.travel":    { file: "storm-lance-travel.mp3",  synth: "electric",duration: 1.50, loop: true },
  "stormLance.impact":    { file: "storm-lance-impact.mp3",  synth: "land",    duration: 0.75 },
  "stormLance.hit":       { file: "storm-lance-hit.mp3",     synth: "impact",  duration: 0.50 },
});

const assetUrl = (file) => `/audio/sfx/${file}`;

export class SfxDirector {
  constructor({ debug = false } = {}) {
    this.debug = debug;
    this.context = null;
    this.master = null;
    this.buffers = new Map();
    this.loading = new Map();
    this.missing = new Set();
    this.noiseBuffers = new Map();
    this.activeStorms = new Set();
    this.hitIds = new Set();
    this.hitOrder = [];

    // Browsers require a user gesture before creating/resuming Web Audio.
    this._unlock = () => this.unlock();
    window.addEventListener("pointerdown", this._unlock, { capture: true, once: true });
    window.addEventListener("keydown", this._unlock, { capture: true, once: true });
  }

  has(cue) {
    return Boolean(CUES[cue]);
  }

  unlock() {
    const context = this.#ensureContext();
    if (context?.state === "suspended") context.resume().catch(() => {});
  }

  /**
   * 预热：把 AudioContext 建出来，并把所有音效拉下来解码好。
   *
   * ── 为什么这也是"第一次动作会卡"的成因之一 ──
   * `#ensureContext()` 第一次调用要新建 AudioContext（浏览器要初始化整条
   * 音频图和输出设备），实测**单次 1408ms**。而它是懒调用的：第一次挥刀
   * 播音效时才走到。profile 出来第一次轻攻击那一帧 1389ms，其中 1408ms
   * 花在 `#ensureContext` 上 —— 和着色器一点关系都没有，我一开始全按
   * "着色器没预热"去查，白查了一轮。
   *
   * 每个 cue 第一次播放还要 fetch + decodeAudioData，同样是懒的。
   * 一共才 14 个文件，一次全拉不贵。
   *
   * ── 为什么可能失败，以及为什么不算错 ──
   * 浏览器要求**用户手势之后**才能建 AudioContext。加载画面阶段通常还没有
   * 任何点击，所以这里建出来的 context 多半是 suspended 状态 —— 但那没关系：
   * 对象和音频图已经建好了，真正贵的那 1.4 秒已经付过。后面第一次点击时
   * `unlock()` 只需要 resume，那是微秒级的。
   *
   * @returns {Promise<number>} 成功解码的音效数量
   */
  async prime() {
    const context = this.#ensureContext();
    if (!context) return 0;
    const loaded = await Promise.all(Object.keys(CUES).map((name) => this.#load(name)));
    return loaded.filter(Boolean).length;
  }

  #ensureContext() {
    if (this.context) return this.context;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    const context = new AudioContextClass();
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 12;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.16;

    const master = context.createGain();
    master.gain.value = 0.72;
    master.connect(compressor).connect(context.destination);

    this.context = context;
    this.master = master;
    return context;
  }

  async #load(cueName) {
    if (this.buffers.has(cueName) || this.missing.has(cueName)) return this.buffers.get(cueName) ?? null;
    if (this.loading.has(cueName)) return this.loading.get(cueName);
    const cue = CUES[cueName];
    if (!cue) return null;

    const context = this.#ensureContext();
    if (!context) return null;
    const task = fetch(assetUrl(cue.file))
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.arrayBuffer();
      })
      .then((bytes) => context.decodeAudioData(bytes))
      .then((buffer) => {
        this.buffers.set(cueName, buffer);
        return buffer;
      })
      .catch(() => {
        this.missing.add(cueName);
        return null;
      })
      .finally(() => this.loading.delete(cueName));
    this.loading.set(cueName, task);
    return task;
  }

  play(cueName, { gain = 1, rate = 1, detune = 0 } = {}) {
    const cue = CUES[cueName];
    const context = this.#ensureContext();
    if (!cue || !context || !this.master) return null;
    if (context.state === "suspended") context.resume().catch(() => {});

    const buffer = this.buffers.get(cueName);
    if (buffer) {
      if (this.debug) console.info(`[sfx] ${cueName} · asset`);
      return this.#playBuffer(buffer, { gain, rate, detune, loop: false });
    }

    // Load in the background; the current strike still gets an audible sketch.
    this.#load(cueName);
    if (this.debug) console.info(`[sfx] ${cueName} · procedural fallback`);
    return this.#playSynth(cue.synth, cue.duration, { gain, rate });
  }

  playHit(moveName, { hits = 0, kills = 0 } = {}) {
    if (!moveName || hits <= 0) return;
    const cue = `${moveName}.hit`;
    if (!this.has(cue)) return;
    this.play(cue, {
      gain: Math.min(1.25, 0.82 + hits * 0.08 + (kills > 0 ? 0.18 : 0)),
      rate: 1 + (Math.random() - 0.5) * 0.045,
    });
  }

  playHitOnce(castId, cueName, options = {}) {
    if (!castId || this.hitIds.has(castId)) return;
    this.hitIds.add(castId);
    this.hitOrder.push(castId);
    while (this.hitOrder.length > 256) this.hitIds.delete(this.hitOrder.shift());
    this.play(cueName, options);
  }

  /**
   * Storm Lance keeps the actual Ability object. Its travel stem follows u and
   * ends on the real TRAVEL -> IMPACT transition, so hit-stop, time scale and
   * future speed tuning cannot desynchronise the sound.
   */
  beginStormLance({ ability, distance, maxRange }) {
    if (!ability) return null;
    const lengthRatio = clamp01(distance / Math.max(0.1, maxRange));
    if (this.debug) console.info(`[sfx] Storm Lance ${distance.toFixed(2)}m · ${(lengthRatio * 100).toFixed(0)}% range`);
    this.play("stormLance.release", {
      gain: lerp(0.65, 1.0, lengthRatio),
      rate: lerp(1.12, 0.88, lengthRatio),
    });

    const voice = this.#startStormTravel(lengthRatio);
    const state = { ability, lengthRatio, voice, impacted: false };
    this.activeStorms.add(state);
    return state;
  }

  update() {
    for (const state of this.activeStorms) {
      const ability = state.ability;
      const phase = ability?.phase ?? "idle";
      if (phase === "travel") {
        state.voice?.setProgress(ability.u ?? 0);
        continue;
      }

      if (!state.impacted) {
        state.impacted = true;
        state.voice?.stop(0.055);
        this.play("stormLance.impact", {
          gain: lerp(0.62, 1.18, state.lengthRatio),
          rate: lerp(1.08, 0.84, state.lengthRatio),
        });
      }

      if (!ability?.isActive || phase === "idle" || phase === "done") this.activeStorms.delete(state);
    }
  }

  reset() {
    for (const state of this.activeStorms) state.voice?.stop(0.025);
    this.activeStorms.clear();
    this.hitIds.clear();
    this.hitOrder.length = 0;
  }

  #playBuffer(buffer, { gain = 1, rate = 1, detune = 0, loop = false } = {}) {
    const context = this.context;
    if (!context || !this.master) return null;
    const source = context.createBufferSource();
    const volume = context.createGain();
    source.buffer = buffer;
    source.loop = loop;
    source.playbackRate.value = rate;
    if (source.detune) source.detune.value = detune;
    volume.gain.value = gain;
    source.connect(volume).connect(this.master);
    source.start();
    return { source, gain: volume };
  }

  #noise(duration) {
    const context = this.context;
    if (!context) return null;
    const key = Math.ceil(duration * 20) / 20;
    if (this.noiseBuffers.has(key)) return this.noiseBuffers.get(key);
    const frames = Math.max(1, Math.ceil(context.sampleRate * key));
    const buffer = context.createBuffer(1, frames, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
    this.noiseBuffers.set(key, buffer);
    return buffer;
  }

  #envelope(gainNode, peak, duration, attack = 0.015) {
    const now = this.context.currentTime;
    const gain = gainNode.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(0.0001, now);
    gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), now + Math.min(attack, duration * 0.35));
    gain.exponentialRampToValueAtTime(0.0001, now + duration);
  }

  #playSynth(kind, duration, { gain = 1, rate = 1 } = {}) {
    const context = this.context;
    if (!context || !this.master) return null;
    const d = Math.max(0.08, duration / Math.max(0.35, rate));
    const now = context.currentTime;

    if (kind === "whoosh") {
      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      const volume = context.createGain();
      source.buffer = this.#noise(d);
      source.playbackRate.value = rate;
      filter.type = "bandpass";
      filter.Q.value = 0.7;
      filter.frequency.setValueAtTime(260, now);
      filter.frequency.exponentialRampToValueAtTime(2600, now + d * 0.72);
      filter.frequency.exponentialRampToValueAtTime(620, now + d);
      this.#envelope(volume, 0.24 * gain, d, d * 0.18);
      source.connect(filter).connect(volume).connect(this.master);
      source.start();
      return { source, gain: volume };
    }

    if (kind === "charge") {
      const oscillator = context.createOscillator();
      const filter = context.createBiquadFilter();
      const volume = context.createGain();
      oscillator.type = "sawtooth";
      oscillator.frequency.setValueAtTime(95 * rate, now);
      oscillator.frequency.exponentialRampToValueAtTime(720 * rate, now + d);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(350, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + d);
      this.#envelope(volume, 0.09 * gain, d, d * 0.35);
      oscillator.connect(filter).connect(volume).connect(this.master);
      oscillator.start();
      oscillator.stop(now + d + 0.02);
      return { source: oscillator, gain: volume };
    }

    if (kind === "servo") {
      const oscillator = context.createOscillator();
      const volume = context.createGain();
      oscillator.type = "square";
      oscillator.frequency.setValueAtTime(210 * rate, now);
      oscillator.frequency.exponentialRampToValueAtTime(62 * rate, now + d);
      this.#envelope(volume, 0.07 * gain, d, 0.008);
      oscillator.connect(volume).connect(this.master);
      oscillator.start();
      oscillator.stop(now + d + 0.02);
      return { source: oscillator, gain: volume };
    }

    // Impact, land and electric sketches combine a short noise crack with a
    // pitched body. They are intentionally plain placeholders, not final art.
    const noise = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const noiseGain = context.createGain();
    noise.buffer = this.#noise(d);
    filter.type = kind === "electric" ? "highpass" : "lowpass";
    filter.frequency.setValueAtTime(kind === "electric" ? 900 : 1800, now);
    if (kind !== "electric") filter.frequency.exponentialRampToValueAtTime(160, now + d);
    this.#envelope(noiseGain, (kind === "land" ? 0.30 : 0.20) * gain, d, 0.004);
    noise.connect(filter).connect(noiseGain).connect(this.master);
    noise.start();

    const body = context.createOscillator();
    const bodyGain = context.createGain();
    body.type = kind === "electric" ? "sawtooth" : "sine";
    const start = kind === "electric" ? 520 : kind === "land" ? 78 : 112;
    const end = kind === "electric" ? 118 : 38;
    body.frequency.setValueAtTime(start * rate, now);
    body.frequency.exponentialRampToValueAtTime(end * rate, now + d);
    this.#envelope(bodyGain, (kind === "land" ? 0.16 : 0.09) * gain, d, 0.003);
    body.connect(bodyGain).connect(this.master);
    body.start();
    body.stop(now + d + 0.02);
    return { source: noise, gain: noiseGain };
  }

  #startStormTravel(lengthRatio) {
    const context = this.#ensureContext();
    if (!context || !this.master) return null;
    const now = context.currentTime;
    const output = context.createGain();
    const filter = context.createBiquadFilter();
    output.gain.value = 0.0001;
    filter.type = "bandpass";
    filter.Q.value = 1.4;
    filter.frequency.value = lerp(850, 420, lengthRatio);
    filter.connect(output).connect(this.master);

    const sources = [];
    const buffer = this.buffers.get("stormLance.travel");
    if (buffer) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = lerp(1.12, 0.86, lengthRatio);
      source.connect(filter);
      source.start();
      sources.push(source);
    } else {
      this.#load("stormLance.travel");
      const noise = context.createBufferSource();
      noise.buffer = this.#noise(1);
      noise.loop = true;
      noise.connect(filter);
      noise.start();
      sources.push(noise);

      const tone = context.createOscillator();
      tone.type = "sawtooth";
      tone.frequency.value = lerp(180, 92, lengthRatio);
      tone.connect(filter);
      tone.start();
      sources.push(tone);
    }

    let stopped = false;
    return {
      setProgress: (progress) => {
        if (stopped) return;
        const p = clamp01(progress);
        const t = context.currentTime;
        output.gain.setTargetAtTime(lerp(0.035, 0.14, lengthRatio) * lerp(0.55, 1, p), t, 0.012);
        filter.frequency.setTargetAtTime(lerp(520, 2500, p) * lerp(1.12, 0.86, lengthRatio), t, 0.014);
      },
      stop: (fade = 0.05) => {
        if (stopped) return;
        stopped = true;
        const t = context.currentTime;
        output.gain.cancelScheduledValues(t);
        output.gain.setTargetAtTime(0.0001, t, Math.max(0.005, fade / 3));
        for (const source of sources) {
          try { source.stop(t + fade * 2.5); } catch {}
        }
      },
    };
  }
}

export { CUES };
