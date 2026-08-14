/**
 * MikuTap-compatible music and pad player.
 *
 * The original MikuTap data format stores short MP3 voices as data URLs in
 * JSON. This adapter keeps the data format intact and shares the game's one
 * AudioContext, but sends MikuTap music/vocals through their own clean path.
 * That preserves the original sample volume and timing instead of coloring
 * them with the combat SFX compressor, while Conductor still uses one clock.
 */

const DEFAULT_MUSIC_URL = "/audio/music/mikutap-octave-down.json";
const DEFAULT_VOCAL_URL = "/audio/vocal/mikuv4x-octave-down.json";
const DEFAULT_BPM = 140;
const DEFAULT_MUSIC_GAIN = 1;
const DEFAULT_VOCAL_GAIN = 1;

const numericMediaEntries = (media = {}) => Object.entries(media)
  .map(([name, data]) => ({
    index: Number.parseInt(name, 10),
    data,
  }))
  .filter((entry) => Number.isInteger(entry.index) && typeof entry.data === "string")
  .sort((a, b) => a.index - b.index);

const resolveValueTable = (table, length, fallback) => {
  const values = Array.from({ length }, () => fallback);
  if (!table || typeof table !== "object") return values;
  if (Number.isFinite(table.default)) values.fill(Number(table.default));
  for (const [name, value] of Object.entries(table)) {
    const index = Number.parseInt(name, 10);
    if (Number.isInteger(index) && index >= 0 && index < values.length && Number.isFinite(value)) {
      values[index] = Number(value);
    }
  }
  return values;
};

const dataToBytes = async (data) => {
  /* These samples live inside JSON as base64 data URLs.  Going through
     fetch(data:) turns every short note into a separate browser fetch job;
     under the full Three.js loading workload that left both maps empty for
     several seconds and the first taps were silent.  Decode the payload
     directly so loading can start immediately and deterministically. */
  const comma = data.indexOf(",");
  const encoded = comma >= 0 ? data.slice(comma + 1) : data;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
};

const fetchJson = async (url) => {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};

/**
 * Shared MikuTap audio runtime.
 *
 * `update()` should be called once per animation frame.  It returns the grid
 * steps crossed since the previous call, matching BeatLoopBgm's existing
 * Conductor contract.  `tap(index)` quantizes a vocal pad to the next eighth
 * note and replaces a previous tap in the same grid slot, just like the
 * original MikuTap player.
 */
export class MikuTapAudio {
  constructor(sfx, {
    musicUrl = DEFAULT_MUSIC_URL,
    vocalUrl = DEFAULT_VOCAL_URL,
    musicGain = DEFAULT_MUSIC_GAIN,
    vocalGain = DEFAULT_VOCAL_GAIN,
    onProgress = null,
  } = {}) {
    this.sfx = sfx;
    this.musicUrl = musicUrl;
    this.vocalUrl = vocalUrl;
    this.musicGain = musicGain;
    this.vocalGain = vocalGain;
    this.onProgress = onProgress;

    this.bpm = DEFAULT_BPM;
    this.gapMs = 60000 / DEFAULT_BPM / 2;
    this.trackLength = 0;
    this.tracks = [];
    this.musicVolume = [];
    this.vocalVolume = [];
    this.vocalDelay = [];

    this.musicBuffers = new Map();
    this.vocalBuffers = new Map();
    this.loading = null;
    this.ready = false;
    this.playing = false;
    this.backgroundEnabled = true;
    this.silent = false;
    this.startedAt = 0;
    this.progress = 0;
    this.lastPadSlot = null;
    this.padVoices = new Map();
    this.musicVoices = new Set();
    this.musicBus = null;
    this.musicWanted = 1;
    this.scheduledCount = 0;
    this.pendingPad = new Map();

    /* Start the embedded sample decode while the models and stage are still
       loading.  Waiting until preload() (after the character GLB arrives)
       made the first playable seconds silent on real pages.  prime() will
       reuse this same promise, so this only moves the work earlier. */
    this.loading = this.#load();
  }

  get stepDuration() {
    return this.gapMs / 1000;
  }

  get startedAtCtxTime() {
    return this.silent ? null : this.startedAt;
  }

  get padLength() {
    return this.vocalVolume.length;
  }

  async prime() {
    if (this.ready) return this.musicBuffers.size + this.vocalBuffers.size;
    if (this.loading) return this.loading;
    this.loading = this.#load();
    return this.loading;
  }

  start(when = 0.12) {
    if (this.playing) return this.startedAt;
    const context = this.sfx?.audioContext?.() ?? null;
    if (context?.state === "suspended") context.resume().catch(() => {});

    this.silent = !context || context.state === "closed";
    this.startedAt = this.silent
      ? performance.now() / 1000 + when
      : context.currentTime + when;
    this.progress = 0;
    this.lastPadSlot = null;
    this.playing = true;
    if (!this.ready && !this.loading) this.loading = this.#load();
    return this.startedAt;
  }

  stop() {
    this.playing = false;
    this.progress = 0;
    this.lastPadSlot = null;
    for (const voice of this.padVoices.values()) this.#stopVoice(voice);
    for (const voice of this.musicVoices) this.#stopVoice(voice);
    this.padVoices.clear();
    this.musicVoices.clear();
    this.pendingPad.clear();
  }

  setBackgroundEnabled(enabled) {
    this.backgroundEnabled = Boolean(enabled);
  }

  setMusicDuck(ducked, fade = 0.55) {
    this.musicWanted = ducked ? 0.0001 : 1;
    const context = this.sfx?.audioContext?.() ?? null;
    const bus = this.#ensureMusicBus();
    if (!context || !bus) return;
    const now = context.currentTime;
    const current = Math.max(0.0001, bus.gain.value || 0.0001);
    const target = Math.max(0.0001, this.musicWanted);
    try {
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(current, now);
      bus.gain.exponentialRampToValueAtTime(target, now + Math.max(0.04, fade));
    } catch {
      bus.gain.value = target;
    }
  }

  /**
   * Schedule any grid steps crossed since the last frame.  The return value
   * is an array of integer step indices, suitable for Conductor.syncExternal.
   */
  update() {
    if (!this.playing) return [];
    const context = this.sfx?.audioContext?.() ?? null;
    const now = this.silent ? performance.now() / 1000 : context?.currentTime ?? 0;
    const elapsedMs = (now - this.startedAt) * 1000;
    if (elapsedMs < 0) return [];

    const next = Math.floor(elapsedMs / this.gapMs) + 1;
    if (next <= this.progress) return [];

    const crossed = [];
    const from = this.progress;
    if (next - from > Math.max(this.trackLength, 1)) {
      this.progress = next - 1;
      crossed.push(next - 1);
    } else {
      for (let step = from; step < next; step += 1) crossed.push(step);
    }

    /* Match the original scheduler: a dropped frame does not try to replay
       historical notes.  It schedules the newest crossed step on the exact
       Web Audio time line. */
    const latest = crossed[crossed.length - 1];
    if (latest != null && !this.silent) {
      const at = this.startedAt + (latest + 1) * this.stepDuration;
      this.#scheduleMusicStep(latest, Math.max(now + 0.003, at));
    }
    this.progress = next;
    return crossed;
  }

  /**
   * Play a MikuTap vocal pad. `index` follows the original mapping (0..31),
   * and the sound is quantized to the next eighth-note grid.  Returns a small
   * scheduling record, or null when the audio backend is unavailable.
   */
  tap(index) {
    const normalized = Number.parseInt(index, 10);
    if (!Number.isInteger(normalized) || normalized < 0 || normalized >= this.padLength) return null;
    const context = this.sfx?.audioContext?.() ?? null;
    if (!context || context.state === "closed") return null;
    if (context.state === "suspended") context.resume().catch(() => {});
    if (!this.playing) this.start();

    const now = context.currentTime;
    const delay = this.vocalDelay[normalized] ?? 0;
    const elapsed = Math.max(0, now + delay - this.startedAt);
    const slot = Math.floor(elapsed / this.stepDuration);
    const target = this.startedAt + (slot + 1) * this.stepDuration - delay;
    const at = Math.max(now + 0.003, target);
    const previous = this.padVoices.get(slot);
    if (previous) this.#stopVoice(previous);

    const buffer = this.vocalBuffers.get(normalized);
    if (!buffer) {
      /* 低八度素材第一次载入仍需数秒。不能让玩家这几秒的按键全部静音：
         保存同一声音格里最后一次输入，目标 pad 一解码完就立即补播。 */
      if (!this.loading) this.loading = this.#load();
      this.pendingPad.set(slot, {
        index: normalized,
        gain: this.vocalGain * (this.vocalVolume[normalized] ?? 1),
      });
      this.lastPadSlot = slot;
      return { index: normalized, slot, at, pending: true };
    }

    const voice = this.#createVoice(buffer, {
      gain: this.vocalGain * (this.vocalVolume[normalized] ?? 1),
    });
    if (!voice) return null;
    this.padVoices.set(slot, voice);
    this.lastPadSlot = slot;
    try {
      voice.source.start(at);
    } catch {
      this.#stopVoice(voice);
      return null;
    }
    voice.source.addEventListener?.("ended", () => {
      if (this.padVoices.get(slot) === voice) this.padVoices.delete(slot);
    });
    return { index: normalized, slot, at, pending: false };
  }

  playPad(index) {
    return this.tap(index);
  }

  #ensureMusicBus() {
    if (this.musicBus) return this.musicBus;
    const context = this.sfx?.audioContext?.() ?? null;
    const output = context?.destination;
    if (!context || !output) return null;
    const bus = context.createGain();
    bus.gain.value = Math.max(0.0001, this.musicWanted);
    bus.connect(output);
    this.musicBus = bus;
    return bus;
  }

  #createVoice(buffer, { gain = 1, output = null } = {}) {
    const context = this.sfx?.audioContext?.() ?? null;
    const destination = output ?? context?.destination;
    if (!context || !destination || !buffer) return null;
    const source = context.createBufferSource();
    const volume = context.createGain();
    source.buffer = buffer;
    /* 低八度已经离线写进采样，运行时倍率必须保持 1.0；否则音高、时长和
       瞬态会一起改变。 */
    source.playbackRate.value = 1;
    volume.gain.value = Math.max(0.0001, gain);
    source.connect(volume).connect(destination);
    return { source, volume };
  }

  #stopVoice(voice) {
    if (!voice?.source) return;
    try { voice.source.stop(); } catch { /* already ended */ }
    try { voice.source.disconnect(); } catch { /* already disconnected */ }
    try { voice.volume?.disconnect(); } catch { /* already disconnected */ }
  }

  #flushPendingPad(index) {
    const context = this.sfx?.audioContext?.() ?? null;
    const buffer = this.vocalBuffers.get(index);
    if (!context || !buffer || context.state === "closed") return;
    for (const [slot, pending] of this.pendingPad) {
      if (pending.index !== index) continue;
      this.pendingPad.delete(slot);
      const voice = this.#createVoice(buffer, { gain: pending.gain });
      if (!voice) continue;
      const currentSlot = Math.floor(Math.max(0, context.currentTime - this.startedAt) / this.stepDuration);
      const liveSlot = Math.max(slot, currentSlot);
      const previous = this.padVoices.get(liveSlot);
      if (previous) this.#stopVoice(previous);
      this.padVoices.set(liveSlot, voice);
      try {
        voice.source.start(context.currentTime + 0.003);
      } catch {
        this.#stopVoice(voice);
        this.padVoices.delete(liveSlot);
        continue;
      }
      voice.source.addEventListener?.("ended", () => {
        if (this.padVoices.get(liveSlot) === voice) this.padVoices.delete(liveSlot);
      });
    }
  }

  #scheduleMusicStep(step, at) {
    if (!this.backgroundEnabled || !this.tracks.length) return;
    const slot = ((step % Math.max(1, this.trackLength)) + Math.max(1, this.trackLength))
      % Math.max(1, this.trackLength);
    for (const track of this.tracks) {
      const note = track[slot];
      if (!Number.isInteger(note) || note < 0) continue;
      const buffer = this.musicBuffers.get(note);
      if (!buffer) continue;
      const voice = this.#createVoice(buffer, {
        gain: this.musicGain * (this.musicVolume[note] ?? 1),
        output: this.#ensureMusicBus(),
      });
      if (!voice) continue;
      this.musicVoices.add(voice);
      try {
        voice.source.start(at);
        this.scheduledCount += 1;
      } catch {
        this.musicVoices.delete(voice);
        this.#stopVoice(voice);
        continue;
      }
      voice.source.addEventListener?.("ended", () => this.musicVoices.delete(voice));
    }
  }

  async #load() {
    try {
      const context = this.sfx?.audioContext?.() ?? null;
      if (!context || context.state === "closed") throw new Error("no audio context");
      const [music, vocal] = await Promise.all([
        fetchJson(this.musicUrl),
        fetchJson(this.vocalUrl),
      ]);
      this.bpm = Number.isFinite(music.bpm) ? Number(music.bpm) : DEFAULT_BPM;
      this.gapMs = 60000 / this.bpm / 2;

      const musicEntries = numericMediaEntries(music.media);
      const vocalEntries = numericMediaEntries(vocal.media);
      this.musicVolume = resolveValueTable(music.volume, musicEntries.length, 1);
      this.vocalVolume = resolveValueTable(vocal.volume, vocalEntries.length, 1);
      this.vocalDelay = resolveValueTable(vocal.d_value, vocalEntries.length, 0);

      const trackLength = Math.max(0, ...(music.tracks || []).map((track) => track?.notes?.length || 0));
      this.trackLength = trackLength;
      this.tracks = (music.tracks || []).map((track) => {
        const notes = Array.isArray(track?.notes) ? track.notes : [];
        if (!track?.loop || !notes.length || !trackLength) return notes.slice();
        return Array.from({ length: trackLength }, (_, i) => notes[i % notes.length]);
      });

      const total = musicEntries.length + vocalEntries.length;
      let done = 0;
      /* 低八度采样是无编码延迟的 PCM 音频，逐条串行 decode 仍会让 32 个按键音
         排在全部伴奏之后，开局几十秒都按不出声音。这里用有限并发并交错安排
         伴奏/键音；J/K 是基础轻重击，必须进入第一批，其余正式按键随后。 */
      const priorityPads = [17, 18, 23, 24, 16, 19, 20, 21, 22, 25, 26, 27, 28, 29, 30, 31,
        10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
      const priorityOf = new Map(priorityPads.map((index, order) => [index, order]));
      const vocalPriority = vocalEntries.slice().sort((a, b) =>
        (priorityOf.get(a.index) ?? 999) - (priorityOf.get(b.index) ?? 999));
      const jobs = [];
      const length = Math.max(musicEntries.length, vocalPriority.length);
      for (let i = 0; i < length; i += 1) {
        if (musicEntries[i]) jobs.push({ ...musicEntries[i], target: this.musicBuffers, kind: "伴奏" });
        if (vocalPriority[i]) jobs.push({ ...vocalPriority[i], target: this.vocalBuffers, kind: "按键" });
      }
      let cursor = 0;
      const worker = async () => {
        while (cursor < jobs.length) {
          const job = jobs[cursor++];
          try {
            const bytes = await dataToBytes(job.data);
            const buffer = await context.decodeAudioData(bytes);
            job.target.set(job.index, buffer);
            if (job.target === this.vocalBuffers) this.#flushPendingPad(job.index);
          } catch (error) {
            console.warn(`[mikutap] ${job.kind}音频 ${job.index} 解码失败`, error);
          } finally {
            done += 1;
            this.onProgress?.(done, total);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, () => worker()));

      this.ready = true;
      console.info(`[mikutap] 已载入 ${this.musicBuffers.size}/${musicEntries.length} 背景采样、` +
        `${this.vocalBuffers.size}/${vocalEntries.length} 键音 · ${this.bpm} BPM`);
      return this.musicBuffers.size + this.vocalBuffers.size;
    } catch (error) {
      console.warn("[mikutap] 音频加载失败，保留静默节拍：", error);
      this.ready = false;
      return 0;
    } finally {
      this.loading = null;
    }
  }
}

export const MIKUTAP_MUSIC_URL = DEFAULT_MUSIC_URL;
export const MIKUTAP_VOCAL_URL = DEFAULT_VOCAL_URL;
