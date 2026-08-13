/**
 * 程序化近战特效验收：斩击弧 / 冲击环 / 气浪柱。
 *
 * ── 这一条为什么必须存在 ──
 * 这三个特效从 `MeshBasicMaterial` 换成了自己写的 `ShaderMaterial`。
 * ShaderMaterial 是**懒编译**的：不画到屏幕上就不会编译，GLSL 里一个拼写
 * 错误在 node 里、在单元测试里、甚至在游戏加载时都不会报错 —— 它只在那一
 * 帧真的要画的时候炸，而症状是"这个特效不见了"，不是异常。
 *
 * 所以这里分两层：
 *   1. node 层（本脚本）：uniform 齐不齐、生命推进有没有真的改到值、
 *      池子会不会漏。这些不需要 GL。
 *   2. GL 层（scripts/shoot-vfx-shaders.mjs）：真浏览器里放一遍招式，
 *      确认零 shader 错误且画面上真的有东西。
 *
 * 用法: node scripts/verify-vfx-shaders.mjs
 */

import * as THREE from "three";
import { Vfx } from "../src/vfx.js";
import {
  createSlashMaterial, createRingMaterial, createPillarMaterial, advanceVfxMaterial,
} from "../src/vfxshaders.js";

let failed = false;
const check = (label, ok, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

/* ── 1. 三个材质都建得出来，uniform 齐全 ── */
console.log("── 材质构造 ──");
{
  const cases = [
    ["斩击弧", createSlashMaterial(1)],
    ["冲击环", createRingMaterial(2)],
    ["冲击环(热)", createRingMaterial(3, { hot: true })],
    ["气浪柱", createPillarMaterial(4)],
  ];
  for (const [name, material] of cases) {
    const u = material.uniforms;
    const ok = u && ["uT", "uSeed", "uStrength", "uColor", "uHot"].every((k) => k in u);
    check(`${name} uniform 齐全`, ok, ok ? "" : `缺 ${["uT","uSeed","uStrength","uColor","uHot"].filter((k) => !(k in (u ?? {}))).join(", ")}`);
    // 加法混合 + 不写深度：特效叠在场景上而不是参与排序，这是这一层的约定
    check(`${name} 是加法混合、不写深度`,
      material.blending === THREE.AdditiveBlending && material.depthWrite === false);
    /* 片元着色器里必须真的用到噪声。否则就是"换了个 ShaderMaterial 但
       画出来还是一整片纯色"，这次改动的意义全在那几个噪声调用上。 */
    check(`${name} 用到了程序化噪声`,
      /fbm3|ridged|snoise/.test(material.fragmentShader));
  }
}

/* ── 2. 生命推进真的改到了 uniform ──
 * advanceVfxMaterial 是特效池和材质之间唯一的接口。它要是没接上，
 * 所有特效会定格在 t=0 —— 画面上看是"特效卡住不消失"。 */
console.log("");
console.log("── 生命推进 ──");
{
  const material = createSlashMaterial(7);
  advanceVfxMaterial(material, 0.42, 0.8);
  check("uT 被推进", material.uniforms.uT.value === 0.42, `uT=${material.uniforms.uT.value}`);
  check("uStrength 被传入", material.uniforms.uStrength.value === 0.8);
  // 不该在没有 uniforms 的材质上抛错 —— 池子里混着旧的 MeshBasicMaterial
  let threw = false;
  try { advanceVfxMaterial(new THREE.MeshBasicMaterial(), 0.5); } catch { threw = true; }
  check("对普通材质调用不抛错（池子里混着旧材质）", !threw);
}

/* ── 3. 三个特效走完生命后池子清空 ──
 * ShaderMaterial 比 MeshBasicMaterial 重，泄漏的代价更大。
 * Burst.release 是递归 dispose 的，这里确认它真的把 items 清了。 */
console.log("");
console.log("── 池子回收 ──");
{
  const scene = new THREE.Scene();
  const vfx = new Vfx(scene);
  const at = new THREE.Vector3(0, 0, 0);
  const dir = new THREE.Vector3(0, 0, 1);

  vfx.slash(at, dir, 1);
  vfx.impact(at, 1.4);
  vfx.groundBurst(at, 1.2);
  const spawned = vfx.burst.items.length;
  check("三个特效都进了池子", spawned >= 6, `${spawned} 个`);

  // 跑够最长那个特效的寿命（groundBurst 的第三道波是 0.11 + 0.6）
  for (let i = 0; i < 120; i += 1) vfx.burst.update(1 / 60);
  check("走完生命后池子清空", vfx.burst.items.length === 0, `剩 ${vfx.burst.items.length} 个`);
}

/* ── 4. 动画回调不会抛 ──
 * Burst.update 里那个 try/catch 会把抛异常的特效**静默丢掉**（那是刻意的：
 * 一个特效坏了不该掀翻整帧）。代价是 GLSL 之外的错误也会被吞掉，
 * 所以这里显式跑一遍并盯着 console.warn。 */
console.log("");
console.log("── 动画回调 ──");
{
  const scene = new THREE.Scene();
  const vfx = new Vfx(scene);
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    vfx.slash(new THREE.Vector3(), new THREE.Vector3(0, 0, 1), 1);
    vfx.impact(new THREE.Vector3(), 1);
    vfx.groundBurst(new THREE.Vector3(), 1);
    vfx.pillar(new THREE.Vector3(), 1);
    vfx.sweepArc(new THREE.Vector3(), { radius: 1.6 });
    for (let i = 0; i < 90; i += 1) vfx.burst.update(1 / 60);
  } finally {
    console.warn = original;
  }
  const vfxWarnings = warnings.filter((w) => w.includes("[vfx]"));
  check("没有特效在动画中被丢弃", vfxWarnings.length === 0,
    vfxWarnings.length ? `\n    ${vfxWarnings.slice(0, 3).join("\n    ")}` : "");
}

/* ── 5. 预热期间不回收 ──
 *
 * 这一条挡的是一次**把游戏卡死在加载画面**的事故：
 * three 的 compileAsync 拿到材质清单后用 setTimeout 轮询 `program.isReady()`，
 * 而这些特效寿命只有 0.2~0.6 秒，主循环每帧都在回收过期的。材质一旦 dispose，
 * 下一次轮询取到 `currentProgram === undefined` 抛 TypeError —— 关键在于
 * 那个异常是从 setTimeout 里冒出来的，**不在 Promise 链上**，所以既 catch
 * 不到，那个 Promise 也永远不会落地。await 它的 preload() 就此挂死，
 * 加载画面永远停在"准备战斗特效…"。
 *
 * 所以预热期间 Burst 必须冻结回收。判据分两头：冻结时不掉、解冻后要掉 ——
 * 只测前一半的话，一个"永远不回收"的实现（内存泄漏）也能通过。 */
console.log("");
console.log("── 预热期间冻结回收 ──");
{
  const scene = new THREE.Scene();
  const vfx = new Vfx(scene);
  vfx.slash(new THREE.Vector3(), new THREE.Vector3(0, 0, 1), 1);
  vfx.impact(new THREE.Vector3(), 1);
  const spawned = vfx.burst.items.length;

  vfx.burst.frozen = true;
  for (let i = 0; i < 120; i += 1) vfx.burst.update(1 / 60);   // 远超所有寿命
  check("冻结时过期特效不被回收", vfx.burst.items.length === spawned,
    `${vfx.burst.items.length}/${spawned} still alive`);

  vfx.burst.frozen = false;
  vfx.burst.update(1 / 60);
  check("解冻后立刻回收干净", vfx.burst.items.length === 0,
    `剩 ${vfx.burst.items.length} 个`);
}

/* ── 6. seed 真的让每次都不一样 ──
 * "同一招连挥两下不会长得一模一样"是这次改动的卖点之一。
 * seed 没接上的话所有斩击弧会是同一个形状 —— 那和原来那个纯色环
 * 在观感上没有区别。 */
console.log("");
console.log("── 随机种子 ──");
{
  const scene = new THREE.Scene();
  const vfx = new Vfx(scene);
  const seeds = new Set();
  for (let i = 0; i < 8; i += 1) {
    vfx.slash(new THREE.Vector3(), new THREE.Vector3(0, 0, 1), 1);
    const item = vfx.burst.items[vfx.burst.items.length - 1];
    seeds.add(item.mesh.material.uniforms.uSeed.value);
  }
  check("八次斩击拿到八个不同的种子", seeds.size === 8, `${seeds.size} 个不同`);
}

console.log("");
if (failed) {
  console.log("✗ 程序化特效验收未通过");
  process.exit(1);
}
console.log("✓ vfx shader verification passed（GLSL 能否编译见 shoot-vfx-shaders.mjs）");
