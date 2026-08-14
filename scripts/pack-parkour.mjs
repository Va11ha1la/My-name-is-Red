/**
 * 给跑酷关的独立部署挑资源。
 *
 * ── 为什么不能直接让 vite 拷 public/ ──
 * `public/models` 是 147MB：八个 Boss、三种小怪、摩托、武器库、
 * 二十多个场景件。跑酷关只用到其中**六个文件**（角色 + 五个装饰件），
 * 加起来约 14MB。直接拷等于让每个打开这个网址的人先下 147MB。
 *
 * 所以 vite.config 的 parkour 模式把 publicDir 关掉，由这个脚本
 * 在构建之后把真正用到的文件拷进去。
 *
 * ── 清单从代码里读，不手写 ──
 * PROPS 的文件名写在 src/parkour/track.js 里。这里再手抄一份的话，
 * 哪天加一个装饰件就会**静默地**少拷一个文件 —— 而且只在生产构建里
 * 才看得出来（dev 走 public/，一切正常）。这类"只在生产崩"的差异
 * 是这条管线上最贵的一种。
 *
 * 所以直接用正则从源文件里抠 `file: "xxx.glb"`。不 import 是因为
 * track.js 顶上 import 了 three 和 GLTFLoader，在 node 里跑不起来。
 *
 * 用法: node scripts/pack-parkour.mjs
 *       （通常不单独跑，由 npm run build:parkour 串起来）
 */

import { readFileSync, mkdirSync, copyFileSync, existsSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, "dist-parkour");

if (!existsSync(OUT)) {
  console.error("✗ dist-parkour/ 不存在 —— 先跑 vite build --mode parkour");
  process.exit(1);
}

/* 从 track.js 抠出装饰件的文件名。 */
const trackSource = readFileSync(resolve(ROOT, "src/parkour/track.js"), "utf8");
const propFiles = [...trackSource.matchAll(/file:\s*"([^"]+\.glb)"/g)].map((m) => m[1]);

if (!propFiles.length) {
  console.error("✗ 没从 track.js 里读到任何 props —— 正则和源码对不上了，请检查");
  process.exit(1);
}

/* 角色模型。同样从源码里读，理由同上。 */
const mainSource = readFileSync(resolve(ROOT, "src/parkour/main.js"), "utf8");
const characterMatch = mainSource.match(/loadCharacter\(\s*"([^"]+)"/);
if (!characterMatch) {
  console.error("✗ 没从 main.js 里读到角色模型路径");
  process.exit(1);
}

/* 跑酷专属 BGM。同样从 audio.js 读取唯一真相，避免独立构建漏拷。 */
const audioSource = readFileSync(resolve(ROOT, "src/parkour/audio.js"), "utf8");
const musicMatch = audioSource.match(/PARKOUR_BGM_URL\s*=\s*"([^"]+)"/);
if (!musicMatch) {
  console.error("✗ 没从 audio.js 里读到跑酷 BGM 路径");
  process.exit(1);
}

const files = [
  characterMatch[1].replace(/^\//, ""),                 // models/mecha.glb
  ...propFiles.map((f) => `models/props/${f}`),
  musicMatch[1].replace(/^\.\//, ""),                 // audio/music/*.mp3
];

let bytes = 0;
let copied = 0;
for (const rel of files) {
  const from = resolve(ROOT, "public", rel);
  const to = resolve(OUT, rel);
  if (!existsSync(from)) {
    console.error(`✗ 缺文件：public/${rel}`);
    process.exit(1);
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  bytes += statSync(from).size;
  copied += 1;
}

const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`✓ 拷了 ${copied} 个资源到 dist-parkour/（${mb} MB）`);
for (const f of files) console.log(`   · ${f}`);
console.log("");
console.log("独立部署：把 dist-parkour/ 整个目录扔到任意静态托管即可。");
console.log("base 是相对路径，放根目录或子目录都能跑。");
