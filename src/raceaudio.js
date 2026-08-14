const RACE_MUSIC_URL = "/audio/music/kulakovka-racing-281126.mp3";
const RACE_ENGINE_URL = "/audio/sfx/mizanstock-lamborghini-urus-racing-sound-effect-163336.mp3";

const SILENT_GAIN = 0.0001;
const RACE_MUSIC_GAIN = 0.36;
const ROAD_TOP_SPEED = 1000 / 3.6;

const clamp01 = (value) => Math.min(1, Math.max(0, value));

/**
 * 炼狱机道的专属音频层。
 *
 * 音乐和引擎与战斗音效共用一个 AudioContext，但走各自的干声增益节点：
 * 这样关卡转场能精确交叉淡化，也不会让持续音乐反复触发战斗音效压缩器。
 * 普通 MikuTap 垫乐仍保留它的节拍时钟，赛车关只停止它的背景采样排播。
 */
export class RaceAudio {
  constructor(sfx, {
    musicUrl = RACE_MUSIC_URL,
    engineUrl = RACE_ENGINE_URL,
  } = {}) {
    this.sfx = sfx;
    this.musicUrl = musicUrl;
    this.engineUrl = engineUrl;

    this.context = null;
    this.musicBus = null;
    this.engineBus = null;
    this.musicBuffer = null;
    this.engineBuffer = null;
    this.musicSource = null;
    this.engineSource = null;
    this.loading = null;
    this.ready = false;
    this.sceneActive = false;
    this.transitionDucked = false;
    this.engineRate = 0.74;
    this.engineGain = SILENT_GAIN;
  }

  async prime() {
    if (this.ready) return Number(Boolean(this.musicBuffer)) + Number(Boolean(this.engineBuffer));
    if (this.loading) return this.loading;
    this.loading = this.#load().finally(() => { this.loading = null; });
    return this.loading;
  }

  setSceneActive(active, fade = 0.55) {
    this.sceneActive = Boolean(active);
    if (this.sceneActive) {
      this.#ensureGraph();
      if (this.ready) this.#ensureVoices();
      else this.prime().catch(() => {});
    }
    this.#applyMusicMix(fade);
  }

  setTransitionDucked(ducked, fade = 0.55) {
    this.transitionDucked = Boolean(ducked);
    this.#applyMusicMix(fade);
    if (this.transitionDucked || !this.sceneActive) {
      this.#ramp(this.engineBus?.gain, SILENT_GAIN, fade);
      this.engineGain = SILENT_GAIN;
    }
  }

  /**
   * 引擎音高和响度由真实车速连续驱动。vehicle 为 null 表示尚未变形为摩托，
   * 此时保留赛车音乐，但不凭空播放发动机。
   */
  update(vehicle) {
    if (this.sceneActive && this.ready) this.#ensureVoices();
    if (!this.context || !this.engineBus || !this.engineSource) return;

    const audible = this.sceneActive && !this.transitionDucked && Boolean(vehicle);
    const speed = audible ? Math.abs(Number(vehicle.speed) || 0) : 0;
    const speedRatio = clamp01(speed / ROAD_TOP_SPEED);
    const load = Math.pow(speedRatio, 0.62);
    const boost = audible && vehicle.boosting ? 1 : 0;
    const airborne = audible && vehicle.airborne ? 1 : 0;
    const nextRate = audible
      ? Math.min(1.52, 0.74 + load * 0.66 + boost * 0.085 + airborne * 0.025)
      : 0.74;
    const nextGain = audible
      ? Math.min(0.27, 0.045 + Math.sqrt(speedRatio) * 0.17 + boost * 0.035)
      : SILENT_GAIN;
    const now = this.context.currentTime;

    if (Math.abs(nextRate - this.engineRate) > 0.002) {
      this.engineSource.playbackRate.setTargetAtTime(nextRate, now, 0.085);
      this.engineRate = nextRate;
    }
    if (Math.abs(nextGain - this.engineGain) > 0.0015) {
      this.engineBus.gain.setTargetAtTime(Math.max(SILENT_GAIN, nextGain), now, 0.075);
      this.engineGain = nextGain;
    }
  }

  snapshot() {
    return {
      ready: this.ready,
      musicReady: Boolean(this.musicBuffer),
      engineReady: Boolean(this.engineBuffer),
      sceneActive: this.sceneActive,
      transitionDucked: this.transitionDucked,
      musicPlaying: Boolean(this.musicSource),
      enginePlaying: Boolean(this.engineSource),
      musicGain: Number(this.musicBus?.gain.value ?? 0),
      engineGain: Number(this.engineBus?.gain.value ?? 0),
      engineRate: Number(this.engineSource?.playbackRate.value ?? this.engineRate),
      contextState: this.context?.state ?? "none",
    };
  }

  dispose() {
    for (const source of [this.musicSource, this.engineSource]) {
      try { source?.stop(); } catch { /* already stopped */ }
      try { source?.disconnect(); } catch { /* already disconnected */ }
    }
    this.musicSource = null;
    this.engineSource = null;
    this.musicBus?.disconnect();
    this.engineBus?.disconnect();
    this.musicBus = null;
    this.engineBus = null;
  }

  async #load() {
    const context = this.#ensureGraph();
    if (!context || context.state === "closed") return 0;
    const loadBuffer = async (url, label) => {
      try {
        const response = await fetch(url, { cache: "force-cache" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await context.decodeAudioData(await response.arrayBuffer());
      } catch (error) {
        console.warn(`[race-audio] ${label}加载失败：${url}`, error);
        return null;
      }
    };
    const [music, engine] = await Promise.all([
      loadBuffer(this.musicUrl, "赛车 BGM"),
      loadBuffer(this.engineUrl, "引擎音"),
    ]);
    this.musicBuffer = music;
    this.engineBuffer = engine;
    this.ready = Boolean(music || engine);
    if (this.sceneActive) this.#ensureVoices();
    this.#applyMusicMix(0.08);
    console.info(`[race-audio] 赛车 BGM ${music ? "就绪" : "缺失"} · 引擎 ${engine ? "就绪" : "缺失"}`);
    return Number(Boolean(music)) + Number(Boolean(engine));
  }

  #ensureGraph() {
    if (this.context) return this.context;
    const context = this.sfx?.audioContext?.() ?? null;
    if (!context) return null;
    this.context = context;
    this.musicBus = context.createGain();
    this.engineBus = context.createGain();
    this.musicBus.gain.value = SILENT_GAIN;
    this.engineBus.gain.value = SILENT_GAIN;
    this.musicBus.connect(context.destination);
    this.engineBus.connect(context.destination);
    return context;
  }

  #ensureVoices() {
    const context = this.#ensureGraph();
    if (!context || context.state === "closed") return;
    if (this.musicBuffer && !this.musicSource) {
      const source = context.createBufferSource();
      source.buffer = this.musicBuffer;
      source.loop = true;
      source.connect(this.musicBus);
      source.start(context.currentTime + 0.01);
      this.musicSource = source;
    }
    if (this.engineBuffer && !this.engineSource) {
      const source = context.createBufferSource();
      source.buffer = this.engineBuffer;
      source.loop = true;
      /* 避开 MP3 首尾最容易出现的编码空隙，循环点仍保留原录音的主体。 */
      source.loopStart = Math.min(0.18, this.engineBuffer.duration * 0.04);
      source.loopEnd = Math.max(source.loopStart + 0.25, this.engineBuffer.duration - 0.12);
      source.playbackRate.value = this.engineRate;
      source.connect(this.engineBus);
      source.start(context.currentTime + 0.01, source.loopStart);
      this.engineSource = source;
    }
  }

  #applyMusicMix(fade) {
    const target = this.sceneActive && !this.transitionDucked ? RACE_MUSIC_GAIN : SILENT_GAIN;
    this.#ramp(this.musicBus?.gain, target, fade);
  }

  #ramp(param, target, fade) {
    if (!param || !this.context) return;
    const now = this.context.currentTime;
    const current = Math.max(SILENT_GAIN, Number(param.value) || SILENT_GAIN);
    const end = Math.max(SILENT_GAIN, target);
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(current, now);
      param.exponentialRampToValueAtTime(end, now + Math.max(0.04, fade));
    } catch {
      param.value = end;
    }
  }
}

export { RACE_MUSIC_URL, RACE_ENGINE_URL };
