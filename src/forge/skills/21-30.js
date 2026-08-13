/**
 * 技能：玉衡 / 锁魂 / 冰莲 / 枯枝 / 环刃
 *
 * ══════════════════════════════════════════════════════════════════════
 * 这一批的规矩
 * ══════════════════════════════════════════════════════════════════════
 * 1. **零球壳**。早先一批用了十几个 IcosahedronGeometry，
 *    十几个技能的高潮帧全长得像。这一批全部用 `shapes.js` 的新拓扑：
 *    环面、螺旋管、晶簇、花瓣冠、链节、破片。
 * 2. **材料铺开**。八种材料各有自己的表面着色器，这一批把玉、木都用上。
 * 3. **每层必须有角色**（threejs-procedural-vfx 的第一条规则）：
 *    剪影 / 运动 / 照明 / 残留，四选一。凑不上角色的层就是多余的。
 */

import { Vector3, Quaternion } from "three";
import {
  createTorusGeometry, createHelixGeometry, createClusterGeometry,
  createLinkGeometry, createPetalCrownGeometry, createSliverGeometry,
} from "../shapes.js";
import {
  createRingGeometry, createStrandGeometry, createDiscGeometry,
  createSpriteGeometry, createTaperGeometry, withInstances, TAU,
} from "../kit.js";
import {
  createRingMaterial, createStrandMaterial, createDiscMaterial,
  createSpriteMaterial,
} from "../glow.js";
import { createSolidMaterial, setCharge, setBirth } from "../solid.js";
import { seg } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();
const _ax = new Vector3();
const _sc = new Vector3();
/* 两个四元数暂存量。`place()` 只读不改，所以调用方要自己 compose ——
   直接改 mesh.quaternion 再传给它会得到"这一帧的旋转叠在上一帧上"，
   表现为越转越快直到乱转。 */
const _q = new Quaternion();
const _q2 = new Quaternion();

/* ══════════════════════════════════════════════════════════════════════
 * 玉衡 · Jade Orbit —— 环绕 / 玉
 *
 * 签名：环是**实体**的 —— 有截面、会遮挡、能投影。
 * 发光的环是"法阵"，实体的环是"器物"，这一条区分了它和雷池。
 *
 * 它不是：不能有球。整个技能只有环和屑。
 * ══════════════════════════════════════════════════════════════════════ */
export const jadeOrbit = {
  id: "orbit", label: "玉衡", duration: 2.2, palette: "bone",
  aim: { shape: "zone", range: 3, radius: 2.8 },

  build(a) {
    /* 三个环各自一个 mesh：它们的**转轴不同**，
       共用一个 mesh 就只能一起转。剪影层。 */
    a.ringMat = createSolidMaterial({ material: "jade", charged: 0.4, seed: 3 });
    a.rings = [];
    for (let i = 0; i < 3; i += 1) {
      const mesh = a.solid(
        withInstances(createTorusGeometry({
          major: 40, minor: 8, tube: 0.10 + i * 0.02, twist: i, lumps: 0.06, seed: 5 + i,
        }), 1), a.ringMat);
      a.rings.push({ mesh, axis: i, speed: 1.4 + i * 0.55 });
    }

    // 玉屑：残留层。破片不是碎块 —— 玉碎是**片状**的
    a.shardMat = createSolidMaterial({ material: "jade", charged: 0.7, seed: 11 });
    a.shards = a.pool(
      [0, 1, 2].map((v) => withInstances(
        createSliverGeometry({ seed: 21 + v * 7, corners: 5 + v, thick: 0.04 }), 7)),
      a.shardMat, 21,
      Array.from({ length: 21 }, (_, i) => ({
        ang: (i / 21) * TAU + rand(0, 0.3),
        rad: rand(0.6, 1.0),
        h: rand(0.4, 2.0),
        size: rand(0.18, 0.42),
        spin: rand(-7, 7),
        tilt: rand(0, Math.PI),
      })));

    a.trace = createRingMaterial("bone", { reach: 2.8, thickness: 0.3, wobble: 0.04, grow: 1, lift: 0.05 });
    a.glow(createRingGeometry(96), a.trace);
    a.dust = createSpriteMaterial("bone", { mode: 1, count: 30, reach: 2.8, size: 0.09, rise: 2.0, shape: 1 });
    a.glow(createSpriteGeometry(30), a.dust);
  },

  animate(a, t) {
    const gather = seg(t, 0.45, 0.66);       // 三环叠合
    const burst = seg(t, 0.66, 1);           // 炸开

    a.rings.forEach(({ mesh, axis, speed }) => {
      mesh.visible = burst < 0.15;
      const R = 2.4 * (1 - gather * 0.75) * (1 + burst * 0.6);
      // 三个正交轴
      _ax.set(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0);
      _sc.setScalar(R);
      _q.setFromAxisAngle(_ax, t * speed * TAU * 0.5);
      a.place(mesh, _v.set(0, 1.2, 0), _sc, _q);
    });
    setCharge(a.ringMat, 0.3 + gather * 0.7);

    a.fill(a.shards, (d) => {
      if (burst <= 0) return null;
      const r = d.rad * (0.4 + burst * 3.0);
      _v.set(Math.cos(d.ang) * r, 1.2 + d.h * burst - burst * burst * 1.4, Math.sin(d.ang) * r);
      _ax.set(Math.cos(d.tilt), 0.6, Math.sin(d.tilt));
      return { pos: _v, scale: d.size * (1 - burst * 0.35), spin: burst * d.spin * 5, axis: _ax };
    });
    setBirth(a.shardMat, 1 - seg(burst, 0, 0.3));

    a.trace.uniforms.u.value = t;
    a.dust.uniforms.u.value = burst;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 锁魂 · Soul Chain —— 缠绕 / 铁
 *
 * 签名：链节的**交替正交**。所有节同向的话读成一条带子。
 * 和荆锁的区别：荆锁是有机的藤（会弯），锁链是刚性的（只能折）。
 * ══════════════════════════════════════════════════════════════════════ */
export const soulChain = {
  id: "chain", label: "锁魂", duration: 2.5, palette: "iron",
  aim: { shape: "zone", range: 11, radius: 2.0 },
  CHAINS: 4,
  LINKS: 9,

  build(a) {
    a.linkMat = createSolidMaterial({ material: "iron", charged: 0.5, seed: 15 });
    /* 一个池子装所有链节。摆放时按 (chain, index) 算位置 ——
       每条链是一串，而不是各自一个 mesh。剪影层。 */
    a.links = a.pool(
      [0, 1].map((v) => withInstances(
        createLinkGeometry({ major: 18, minor: 6, tube: 0.10, stretch: 1.6 + v * 0.2 }),
        Math.ceil(soulChain.CHAINS * soulChain.LINKS / 2))),
      a.linkMat, soulChain.CHAINS * soulChain.LINKS,
      Array.from({ length: soulChain.CHAINS * soulChain.LINKS }, (_, i) => ({
        chain: Math.floor(i / soulChain.LINKS),
        idx: i % soulChain.LINKS,
      })));

    a.mark = createDiscMaterial("iron", { radius: 2.2, mode: 1 });
    a.glow(createDiscGeometry(64, 4), a.mark);
    a.sparks = createSpriteMaterial("iron", { mode: 1, count: 30, reach: 2.0, size: 0.07, rise: 1.6, shape: 1 });
    a.glow(createSpriteGeometry(30), a.sparks);
    a.snap = createRingMaterial("iron", { reach: 2.4, thickness: 0.4, grow: 0.42, lift: 0.9 });
    a.glow(createRingGeometry(96), a.snap);
  },

  animate(a, t) {
    const rise = seg(t, 0, 0.4);
    // 收紧：越到后面越急 —— 匀速收读不出"勒紧"
    const grip = Math.pow(seg(t, 0.38, 0.7), 1.5);

    a.fill(a.links, (d) => {
      const f = d.idx / (soulChain.LINKS - 1);
      const grown = seg(rise, f * 0.5, f * 0.5 + 0.5);
      if (grown <= 0) return null;

      const a0 = (d.chain / soulChain.CHAINS) * TAU;
      // 从地面窜出，绕向中心并收紧
      const r = 1.9 * (1 - grip * 0.68) * (1 - f * 0.35);
      const ang = a0 + f * 2.2 + grip * 0.8;
      const y = f * 1.9 * grown;
      _v.set(Math.cos(ang) * r, y, Math.sin(ang) * r);

      /* **交替正交**：奇数节绕链轴转 90°。
         这是锁链的签名 —— 全同向读成一条带子。 */
      _ax.set(Math.cos(ang), 0, Math.sin(ang)).normalize();
      const roll = (d.idx % 2) * Math.PI / 2;
      // 0.24 的链节实拍里是一串小点；0.42 才看得出是"环"
      return { pos: _v, scale: 0.42 * grown, spin: ang + roll, axis: _ax };
    });
    setCharge(a.linkMat, 0.35 + grip * 0.6);

    a.mark.uniforms.u.value = seg(t, 0, 0.4);
    a.sparks.uniforms.u.value = t;
    a.snap.uniforms.u.value = seg(t, 0.66, 0.95);
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 冰莲 · Frost Bloom —— 召唤 / 冰
 *
 * 签名：**绽开**。瓣要有面积才能绽 —— 用尖刺做不出这个动作。
 * ══════════════════════════════════════════════════════════════════════ */
export const frostBloom = {
  id: "bloom", label: "冰莲", duration: 2.4, palette: "bone",
  aim: { shape: "zone", range: 12, radius: 3.0 },

  build(a) {
    a.petalMat = createSolidMaterial({ material: "ice", charged: 0.2, seed: 19 });
    /* 三层花瓣，层间**错开角度** —— 对齐的话读成一个多边形，
       错开才有"一层压一层"的花的结构。剪影层。 */
    a.crowns = [];
    for (let i = 0; i < 3; i += 1) {
      const mesh = a.solid(withInstances(createPetalCrownGeometry({
        petals: 6 + i, seed: 23 + i * 7, lean: 0.55 - i * 0.15, len: 1, ribs: 3,
      }), 1), a.petalMat);
      a.crowns.push({ mesh, scale: 1.4 - i * 0.35, delay: i * 0.09, roll: i * 0.4 });
    }

    // 中心晶簇：照明层（出生闪光从内部发亮）
    a.coreMat = createSolidMaterial({ material: "ice", charged: 0.45, seed: 29 });
    a.core = a.solid(withInstances(createClusterGeometry({
      spikes: 9, sides: 5, seed: 31, spread: 0.5, minLen: 0.5,
    }), 1), a.coreMat);

    a.frost = createDiscMaterial("bone", { radius: 3.0, mode: 2, fill: 0.6 });
    a.glow(createDiscGeometry(96, 12), a.frost);
    a.mist = createSpriteMaterial("bone", { mode: 1, count: 34, reach: 3.0, size: 0.22, rise: 2.0, shape: 0 });
    a.glow(createSpriteGeometry(34), a.mist);
  },

  animate(a, t) {
    a.crowns.forEach(({ mesh, scale, delay, roll }) => {
      /* 绽开：先快后缓，末段微微回收 —— 花开到极致会有一点回弹。
         纯单调的曲线读成机械展开。 */
      const o = seg(t, delay, delay + 0.42);
      const e = o < 0.85 ? Math.pow(o / 0.85, 0.6) * 1.05 : 1.05 - (o - 0.85) / 0.15 * 0.05;
      mesh.visible = o > 0;
      _v.set(0, 0.06, 0);
      _sc.setScalar(scale * e);
      _q.setFromAxisAngle(_ax.set(0, 1, 0), roll);
      a.place(mesh, _v, _sc, _q);
    });
    setBirth(a.petalMat, 1 - seg(t, 0, 0.5));

    const up = seg(t, 0.28, 0.62);
    a.core.visible = up > 0;
    _v.set(0, 0.1, 0);
    _sc.setScalar(0.9 * Math.pow(up, 0.55));
    a.place(a.core, _v, _sc);
    setBirth(a.coreMat, 1 - up);

    a.frost.uniforms.u.value = t * 0.85;
    a.mist.uniforms.u.value = t;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 枯枝 · Deadwood —— 召唤 / 木
 *
 * 签名：**分叉**。木头的生长是分叉的，石头的生长是层叠的 ——
 * 这一条区分了它和石林。
 * ══════════════════════════════════════════════════════════════════════ */
export const deadwood = {
  id: "wood", label: "枯枝", duration: 2.2, palette: "bone",
  aim: { shape: "zone", range: 12, radius: 3.2 },

  build(a) {
    /* 主枝用螺旋管：枝条是**扭的**，直的读成柱子。
       三个变体的扭转圈数不同，剪影才不一样。 */
    a.woodMat = createSolidMaterial({ material: "wood", charged: 0.3, seed: 47 });
    a.branches = a.pool(
      [0, 1, 2].map((v) => withInstances(createHelixGeometry({
        turns: 0.7 + v * 0.35, steps: 60, sides: 5,
        radius: 0.16 + v * 0.05, tube: 0.1, height: 1, taper: 0.7, seed: 51 + v * 7,
      }), 4)),
      a.woodMat, 11,
      Array.from({ length: 11 }, () => ({
        ang: rand(0, TAU),
        rad: rand(0.3, 2.6),
        h: rand(1.2, 2.8),
        delay: rand(0, 0.28),
        lean: rand(0.1, 0.4),
        roll: rand(0, TAU),
      })));

    // 末端的尖：分叉出来的细枝 —— 这是签名
    a.twigMat = createSolidMaterial({ material: "wood", charged: 0.55, seed: 53 });
    a.twigs = a.pool(
      [0, 1].map((v) => withInstances(createTaperGeometry({
        sides: 4, nodes: 8, seed: 57 + v * 3, profile: (x) => Math.pow(1 - x, 1.6) * 0.4 + 0.02,
      }), 11)),
      a.twigMat, 22,
      Array.from({ length: 22 }, (_, i) => ({
        parent: i % 11,
        fork: (i < 11 ? 1 : -1) * rand(0.4, 0.9),
        len: rand(0.4, 0.9),
      })));

    a.split = createDiscMaterial("ash", { radius: 3.2, mode: 0 });
    a.glow(createDiscGeometry(96, 12), a.split);
    a.leaves = createSpriteMaterial("ash", { mode: 2, count: 34, reach: 3.0, size: 0.13, rise: 2.6, shape: 1 });
    a.glow(createSpriteGeometry(34), a.leaves);
  },

  animate(a, t) {
    a.fill(a.branches, (d) => {
      const up = seg(t, d.delay, d.delay + 0.35);
      if (up <= 0) return null;
      _v.set(Math.cos(d.ang) * d.rad, 0, Math.sin(d.ang) * d.rad);
      _ax.set(Math.cos(d.roll) * d.lean, 1, Math.sin(d.roll) * d.lean).normalize();
      _sc.set(1, d.h * Math.pow(up, 0.6), 1);
      return { pos: _v, scale: _sc, spin: 0, axis: _ax };
    });
    setBirth(a.woodMat, 1 - seg(t, 0, 0.5));

    a.fill(a.twigs, (d) => {
      const p = a.branches.dice[d.parent];
      const up = seg(t, p.delay + 0.18, p.delay + 0.5);
      if (up <= 0) return null;
      const top = p.h * Math.pow(seg(t, p.delay, p.delay + 0.35), 0.6);
      _v.set(Math.cos(p.ang) * p.rad, top, Math.sin(p.ang) * p.rad);
      // 分叉：从主枝顶端斜着长出去
      _ax.set(Math.cos(p.roll + d.fork), 0.6, Math.sin(p.roll + d.fork)).normalize();
      return { pos: _v, scale: d.len * up, spin: -Math.PI / 2, axis: _ax };
    });

    a.split.uniforms.u.value = seg(t, 0, 0.8);
    a.leaves.uniforms.u.value = t;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 环刃 · Ring Blade —— 飞射 / 铁
 *
 * 签名：**去而复返**。单程的读成飞镖，回旋才是环刃。
 * ══════════════════════════════════════════════════════════════════════ */
export const ringBlade = {
  id: "blade", label: "环刃", duration: 1.8, palette: "iron",
  aim: { shape: "line", range: 16 },

  build(a) {
    /* floor 拉到 0.42：环刃是**镂空**的，中间没有像素，
       只有细环带本身可见，而环带高速自转时大部分时间背光。
       实测本体均亮只有 0.21，低于可辨认下限 —— 这不是"暗部有层次"，
       是整圈看不清。镂空几何比实心的更需要保底自发光。 */
    a.bladeMat = createSolidMaterial({ material: "iron", charged: 0.85, seed: 59, floor: 0.42 });
    /* 环刃：扁的环面 + 强扭转 —— 扭转让截面转起来像带齿的锯。
       lumps 给一点，边缘不齐才有"刃"的感觉。剪影层。 */
    a.blade = a.solid(withInstances(createTorusGeometry({
      major: 44, minor: 6, tube: 0.14, twist: 6, lumps: 0.09, seed: 61,
    }), 1), a.bladeMat);

    a.trail = createStrandMaterial("iron", { mode: 1, count: 12, reach: 1.0, width: 0.08, curl: 0.3 });
    a.trailMesh = a.glow(createStrandGeometry(12, 12), a.trail);
    a.spark = createSpriteMaterial("iron", { mode: 1, count: 28, reach: 1.2, size: 0.07, rise: 1.2, shape: 1 });
    a.sparkMesh = a.glow(createSpriteGeometry(28), a.spark);
    a.cut = createRingMaterial("iron", { reach: 2.0, thickness: 0.35, grow: 0.45, lift: 1.1 });
    a.cutMesh = a.glow(createRingGeometry(96), a.cut);
  },

  animate(a, t) {
    /* 去而复返：0→0.5 出去，0.5→1 回来。
       用 sin 让两端**减速**，中段最快 —— 匀速往返读成钟摆。 */
    const go = Math.sin(Math.min(1, t) * Math.PI);
    const z = go * a.length;

    _v.set(0, 1.25, z);
    /* 0.75 太小 —— 实拍里环刃只有几十像素，读不出带齿的边。
       环刃是"一个飞过来的大圆盘"，直径要接近人的身高才有威胁感。 */
    _sc.setScalar(1.45);
    // 立起来（绕 X 转 90°）+ 沿自身轴高速自转
    _q.setFromAxisAngle(_ax.set(1, 0, 0), Math.PI / 2);
    _q2.setFromAxisAngle(_ax.set(0, 1, 0), t * 40);
    a.place(a.blade, _v, _sc, _q.multiply(_q2));
    setCharge(a.bladeMat, 0.5 + go * 0.45);

    a.trailMesh.position.copy(_v);
    a.sparkMesh.position.copy(_v);
    a.trail.uniforms.u.value = t;
    a.trail.uniforms.uIntensity.value = 1.2 * go;
    a.spark.uniforms.u.value = t;

    // 最远处的一击
    a.cutMesh.position.set(0, 1.25, a.length);
    a.cut.uniforms.u.value = seg(t, 0.42, 0.68);
    a.cutMesh.visible = t > 0.42 && t < 0.72;
  },

  focus(a, t) { return Math.sin(Math.min(1, t) * Math.PI) * a.length; },
};

export const BATCH_5 = [jadeOrbit, soulChain, frostBloom, deadwood, ringBlade];
