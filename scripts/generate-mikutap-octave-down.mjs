/**
 * 把原始 MikuTap 伴奏与按键 MP3 离线降一个八度，同时保持时长不变。
 *
 * 做法：Rubber Band 在 tempo=1.0 下把 pitch 改为 0.5，输出为无编码延迟的
 * PCM WAV。文件会比 FLAC 大一点，但浏览器开局几乎不需要等待解码；运行时
 * AudioBufferSourceNode.playbackRate 始终保持 1.0。
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ffmpegCandidates = (() => {
  try {
    return execFileSync("where.exe", ["ffmpeg"], { encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
})();
const FFMPEG = process.env.MIKUTAP_FFMPEG
  || ffmpegCandidates.find((file) => /ffmpeg-(?:[6-9]|\d{2,})\./i.test(file))
  || ffmpegCandidates.at(-1)
  || "ffmpeg";
const siblingProbe = resolve(dirname(FFMPEG), "ffprobe.exe");
const FFPROBE = process.env.MIKUTAP_FFPROBE || (existsSync(siblingProbe) ? siblingProbe : "ffprobe");
const JOBS = [
  {
    input: resolve(ROOT, "public/audio/music/mikutap.json"),
    output: resolve(ROOT, "public/audio/music/mikutap-octave-down.json"),
  },
  {
    input: resolve(ROOT, "public/audio/vocal/mikuv4x.json"),
    output: resolve(ROOT, "public/audio/vocal/mikuv4x-octave-down.json"),
  },
];

const work = mkdtempSync(join(tmpdir(), "mecha-mikutap-octave-"));

function probeNumber(file, entry) {
  const output = execFileSync(FFPROBE, [
    "-v", "error",
    "-select_streams", "a:0",
    "-show_entries", entry,
    "-of", "default=noprint_wrappers=1:nokey=1",
    file,
  ], { encoding: "utf8" }).trim();
  const value = Number(output.split(/\r?\n/)[0]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`ffprobe 无法读取 ${file} 的 ${entry}`);
  return value;
}

function dataUrlBytes(value, label) {
  const match = /^data:audio\/[^;]+;base64,([\s\S]+)$/.exec(value);
  if (!match) throw new Error(`${label} 不是 base64 音频 data URL`);
  return Buffer.from(match[1], "base64");
}

function transformSample(dataUrl, label, serial) {
  const encodedInput = join(work, `${serial}-in.mp3`);
  const input = join(work, `${serial}-decoded.wav`);
  const output = join(work, `${serial}-out.wav`);
  writeFileSync(encodedInput, dataUrlBytes(dataUrl, label));

  /* 先解成 PCM，再以真实解码样本数为时长基准。MP3 容器 duration 含编码器
     padding，直接照它裁会比浏览器实际解出的 AudioBuffer 多几十毫秒。 */
  execFileSync(FFMPEG, [
    "-y",
    "-v", "error",
    "-i", encodedInput,
    "-vn",
    "-codec:a", "pcm_s16le",
    input,
  ], { stdio: "inherit" });

  const sampleRate = Math.round(probeNumber(input, "stream=sample_rate"));
  const sourceDuration = probeNumber(input, "format=duration");
  const targetSamples = Math.max(1, Math.round(sourceDuration * sampleRate));
  const tailPadSamples = Math.round(sampleRate * 0.30);
  execFileSync(FFMPEG, [
    "-y",
    "-v", "error",
    "-i", input,
    "-vn",
    /* Rubber Band 在 tempo=1 下只改 pitch；补尾静音后再按原样本数精确截断。 */
    "-af", `apad=pad_len=${tailPadSamples},rubberband=pitch=0.5:tempo=1.0:` +
      `transients=crisp:window=short,atrim=end_sample=${targetSamples}`,
    "-ar", String(sampleRate),
    "-codec:a", "pcm_s16le",
    output,
  ], { stdio: "inherit" });

  const resultDuration = probeNumber(output, "format=duration");
  const ratio = resultDuration / sourceDuration;
  /* WAV 没有编码器延迟；只容许一个毫秒级的采样取整尾差。 */
  if (Math.abs(resultDuration - sourceDuration) > 0.002) {
    throw new Error(`${label} 时长异常：${sourceDuration.toFixed(3)}s -> ${resultDuration.toFixed(3)}s`);
  }
  return {
    dataUrl: `data:audio/wav;base64,${readFileSync(output).toString("base64")}`,
    sourceDuration,
    resultDuration,
  };
}

try {
  let serial = 0;
  for (const job of JOBS) {
    const json = JSON.parse(readFileSync(job.input, "utf8"));
    const media = Object.entries(json.media ?? {});
    const durations = [];
    for (const [name, value] of media) {
      const result = transformSample(value, `${basename(job.input)}:${name}`, serial++);
      json.media[name] = result.dataUrl;
      durations.push(result);
    }
    writeFileSync(job.output, `${JSON.stringify(json, null, 2)}\n`, "utf8");
    const sourceTotal = durations.reduce((sum, item) => sum + item.sourceDuration, 0);
    const resultTotal = durations.reduce((sum, item) => sum + item.resultDuration, 0);
    console.log(
      `[mikutap pitch] ${basename(job.output)} · ${media.length} 条 · ` +
      `${sourceTotal.toFixed(2)}s -> ${resultTotal.toFixed(2)}s`,
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
