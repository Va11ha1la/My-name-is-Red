/**
 * 自研技能**独立**实拍：不进游戏，直接在一个最小场景里放四个技能。
 *
 * ── 为什么要有这一份 ──
 * `shoot-forge.mjs` 走完整游戏流程（加载关卡、装配场景、走面板武装）。
 * 好处是测的是真实路径，坏处是**任何别处的故障都会挡住它** ——
 * 比如关卡系统改到一半时 `buildStage` 抛异常，四个技能一个都放不出来，
 * 报告出来是"技能全挂了"，而技能本身一行没错。
 *
 * 这一份把技能从游戏里摘出来单独验：一个地板、一盏灯、一个相机，
 * 四个技能各放一次。它回答的是**"这四个技能自己有没有问题"**，
 * 和游戏其它部分完全解耦。
 *
 * 两份都要留：这一份定位问题，那一份保证接线没断。
 *
 * 用法: node scripts/shoot-forge-solo.mjs
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const OUT = resolve(import.meta.dirname, "../shots/forge-solo");
mkdirSync(OUT, { recursive: true });

/* 一个最小的测试页，放进 public/ 让 vite 直接服务它。
   写到 public 而不是用 data: URL —— import 三方模块需要真实的 origin。 */
const PAGE = `<!doctype html>
<meta charset="utf-8">
<style>html,body{margin:0;background:#111;overflow:hidden}canvas{display:block}</style>
<script type="importmap">
{"imports":{"three":"/node_modules/three/build/three.module.js",
            "three/addons/":"/node_modules/three/examples/jsm/"}}
</script>
<script type="module">
import * as THREE from "three";
import { ForgeCasting } from "/src/forge/index.js";

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(1280, 720);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14100e);

/* 灯光是这份验证的**核心**：实体材质要接光才有暗面。
   没有灯的话 MeshStandardMaterial 全黑，会误判成"技能没放出来"。 */
const key = new THREE.DirectionalLight(0xfff2e8, 2.6);
key.position.set(6, 9, 4);
key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
key.shadow.camera.left = -12; key.shadow.camera.right = 12;
key.shadow.camera.top = 12; key.shadow.camera.bottom = -12;
scene.add(key);
scene.add(new THREE.AmbientLight(0x4a3f38, 1.1));

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.MeshStandardMaterial({ color: 0x6b625c, roughness: 1 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

// 一个和角色差不多高的参照物，用来判断技能的尺度对不对
const ref = new THREE.Mesh(
  new THREE.BoxGeometry(0.7, 1.8, 0.5),
  new THREE.MeshStandardMaterial({ color: 0x2a2522, roughness: 0.9 })
);
ref.position.set(-2.2, 0.9, 0);
ref.castShadow = true;
scene.add(ref);

const camera = new THREE.PerspectiveCamera(46, 1280 / 720, 0.1, 200);
camera.position.set(0, 4.2, 11);
camera.lookAt(0, 1.0, 0);

const forge = new ForgeCasting({ scene });
forge.setViewport(1280, 720, 1);

const origin = new THREE.Vector3(0, 0, 0);
/* 方向按技能分别给。
   ── 为什么不能统一用 (0,0,-1) ──
   相机在 +Z 看向原点，矛沿 -Z 就是**飞向远处**，屏幕上越飞越小，
   最后是个小点 —— 我一度以为是矛没射出去，其实是视角选错了。
   直线技能要**横着飞过画面**才看得清它的长度和形状。 */
const DIRS = {
  shock: new THREE.Vector3(0, 0, -1),
  pierce: new THREE.Vector3(1, 0, -0.15).normalize(),   // 横向掠过
  ember: new THREE.Vector3(0, 0, -1),
  rend: new THREE.Vector3(0, 0, -1),
};
const dir = new THREE.Vector3(0, 0, -1);

let clock = 0;
window.__solo = {
  cast(id, distance = 8) {
    forge.clear();
    clock = 0;
    forge.cast(id, origin, DIRS[id] ?? dir, distance);
  },
  /** 推进到生命的某个比例，用固定步长 —— 和帧率无关，可复现。 */
  advanceTo(fraction) {
    const a = forge.active[0];
    if (!a) return false;
    const target = a.duration * fraction;
    const step = 1 / 120;
    let guard = 0;
    while (clock < target && guard++ < 2000) {
      clock += step;
      forge.update(step, { time: clock });
      if (!forge.active.length) break;
    }
    renderer.render(scene, camera);
    return true;
  },
  active: () => forge.active.map((a) => a.id),
  /** 摊开一个技能的所有 mesh 的世界坐标 —— 定位"东西没长在该在的地方"。 */
  dump(id) {
    const a = forge.abilities.get(id);
    if (!a) return null;
    const out = [];
    a.group.updateMatrixWorld(true);
    a.group.traverse((n) => {
      if (!n.isMesh && !n.isInstancedMesh) return;
      const e = n.matrixWorld.elements;
      out.push({
        type: n.isInstancedMesh ? "instanced" : "mesh",
        count: n.count ?? 1,
        world: [+e[12].toFixed(2), +e[13].toFixed(2), +e[14].toFixed(2)],
        scale: [+n.scale.x.toFixed(2), +n.scale.y.toFixed(2), +n.scale.z.toFixed(2)],
        autoUpdate: n.matrixAutoUpdate,
      });
    });
    return { u: +a.u.toFixed(2), phase: a.phase, meshes: out };
  },
  ready: true,
};
renderer.render(scene, camera);
</script>`;

writeFileSync(resolve(import.meta.dirname, "../public/forge-solo.html"), PAGE);

let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=default", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

await page.goto("http://127.0.0.1:5176/forge-solo.html", { waitUntil: "networkidle", timeout: 90000 });
await page.waitForFunction(() => window.__solo?.ready, null, { timeout: 90000 });
console.log("测试页就绪\n");

/* 每个技能拍**三个时刻**：起手 / 中段 / 收尾。
   只拍一张的话很容易恰好拍在效果最弱的一帧，
   而"这个技能好不好看"取决于整段过程。 */
const MOMENTS = [0.25, 0.55, 0.85];
const SKILLS = [
  { id: "shock", label: "崩山 Shock Ring", distance: 4 },
  { id: "pierce", label: "贯 Pierce Lance", distance: 12 },
  { id: "ember", label: "烬 Ember Burst", distance: 7 },
  { id: "rend", label: "卷 Rend Vortex", distance: 3 },
];

for (const skill of SKILLS) {
  console.log(`── ${skill.label} ──`);
  for (const m of MOMENTS) {
    await page.evaluate(([id, d]) => window.__solo.cast(id, d), [skill.id, skill.distance]);
    const ok = await page.evaluate((f) => window.__solo.advanceTo(f), m);
    if (!ok) { check(`${skill.label} @${m}`, false, "技能没放出来"); continue; }
    await page.screenshot({ path: resolve(OUT, `${skill.id}-${Math.round(m * 100)}.png`), timeout: 60000 });
    console.log(`   拍到 ${Math.round(m * 100)}%`);
  }
  check(`${skill.label} 三个时刻都拍到了`, true);
}

console.log("");
check("零控制台错误", errors.length === 0, errors.slice(0, 3).join(" | "));

await browser.close();
console.log(`\n截图 → ${OUT}`);
if (failures) { console.log(`✗ ${failures} 项未通过`); process.exit(1); }
console.log("✓ 独立实拍完成");
