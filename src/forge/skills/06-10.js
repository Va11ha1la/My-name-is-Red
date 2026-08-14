/**
 * 技能：电弧 / 雷池 / 熔核
 * 设计稿在 ../CATALOG.md。
 */

import { Vector3, IcosahedronGeometry } from "three";
import {
  createShardGeometry, createRingGeometry, createStrandGeometry,
  createDiscGeometry, createSpriteGeometry, withInstances, hash11, TAU,
} from "../kit.js";
import {
  createRingMaterial, createStrandMaterial, createDiscMaterial,
  createSpriteMaterial, createShellMaterial,
} from "../glow.js";
import { createSolidMaterial, setCharge } from "../solid.js";
import { seg } from "../ability.js";

const rand = (a, b) => a + Math.random() * (b - a);
const _v = new Vector3();

/* ══════════════════════════════════════��═══════════════════════════════
 * 电弧 · Arc Chain —— 链式 / 电
 *
 * 签名：**折角**。上游原话：噪声要用分段线性插值，
 * smoothstep 会把角磨圆，而**角就是它读成闪电而不是波浪管的全部原因**。
 *
 * 和疫种的区别：电弧**瞬间**跳完全部目标，疫种缓慢传染。
 * ══════════════════════════════════════════════════════════════════════ */
export const arcChain = {
  id: "arc", label: "电弧", duration: 0.9, palette: "arc",
  aim: { shape: "line", range: 20 },
  /** 跳几个目标。视觉和判定共用这个数。 */
  HOPS: 4,

  build(a) {
    /* 每一跳一组弧。分成多组而不是一组多条，是因为每跳的**起止点不同** ——
       起止点是 uniform，一组只能有一对。 */
    a.hops = [];
    for (let i = 0; i < arcChain.HOPS; i += 1) {
      const core = createStrandMaterial("arc", {
        mode: 0, count: 3, width: 0.055, jitter: 0.32 + i * 0.06, spread: 0.22, sag: 0.1,
      });
      const halo = createStrandMaterial("arc", {
        mode: 0, count: 5, width: 0.20, jitter: 0.34 + i * 0.06, spread: 0.5, sag: 0.1,
      });
      halo.uniforms.uIntensity.value = 0.45;
      a.glow(createStrandGeometry(40, 5), halo);
      a.glow(createStrandGeometry(40, 3), core);
      a.hops.push({ core, halo });
    }

    /* 命中电球 —— **照明**层。参考仓库的第一条规则：
       每层必须承担剪影 / 运动 / 照明 / 残留之一，
       否则它只是"又一个发光的东西"。 */
    a.ball = createShellMaterial("arc", { radius: 0.55, displace: 0.4, rim: 1.4 });
    a.balls = [];
    for (let i = 0; i < arcChain.HOPS; i += 1) {
      a.balls.push(a.glow(new IcosahedronGeometry(1, 4), a.ball));
    }
    // 残留层
    a.ion = createSpriteMaterial("arc", { mode: 1, count: 40, reach: 3.0, size: 0.07, rise: 2.0, shape: 1 });
    a.glow(createSpriteGeometry(40), a.ion, { y: 0.6 });
    a.scar = createDiscMaterial("arc", { radius: 3.0, mode: 0 });
    a.glow(createDiscGeometry(96, 12), a.scar);
  },

  spawn(a) {
    /* 跳跃路径。真实游戏里由判定层给出目标列表；这里按扇形铺开，
       每跳换个方向 —— 直线跳过去读不出"链"。 */
    a.path = [new Vector3(0, 1.2, 0)];
    let ang = 0;
    for (let i = 0; i < arcChain.HOPS; i += 1) {
      ang += rand(-0.9, 0.9);
      const step = a.length / arcChain.HOPS;
      const prev = a.path[i];
      a.path.push(new Vector3(
        prev.x + Math.sin(ang) * step * 0.55,
        1.0 + rand(-0.3, 0.4),
        prev.z + step * (0.75 + Math.cos(ang) * 0.25)));
    }
  },

  animate(a, t) {
    /* 瞬间跳完。每跳只亮很短一段，前一跳灭了后一跳才亮 ——
       同时全亮读成一张网，不是一条链。 */
    for (let i = 0; i < arcChain.HOPS; i += 1) {
      const on = seg(t, i * 0.11, i * 0.11 + 0.09) * (1 - seg(t, i * 0.11 + 0.30, i * 0.11 + 0.55));
      for (const m of [a.hops[i].core, a.hops[i].halo]) {
        m.uniforms.uFrom.value.copy(a.path[i]);
        m.uniforms.uTo.value.copy(a.path[i + 1]);
        m.uniforms.uIntensity.value = (m === a.hops[i].halo ? 0.5 : 1.7) * on;
      }
      const b = a.balls[i];
      b.position.copy(a.path[i + 1]);
      b.scale.setScalar(0.4 + on * 0.5);
      b.visible = on > 0.05;
    }
    a.ion.uniforms.u.value = t;
    a.scar.uniforms.u.value = seg(t, 0.15, 1);
  },

  focus(a, t) { return Math.min(1, t / 0.5) * a.length; },
};

/* ══════════════════════════════════════════════════════════════════════
 * 雷池 · Storm Pool —— 领域 / 电
 *
 * 签名：边界是**立起来的电栅**，不是画在地上的圈。
 * 那给它"进不去"的体积感。
 *
 * 和引力井的区别：雷池是**排斥**（进来就挨打），引力井是吸引。
 * ══════════════════════════════════════════════════════════════════════ */
export const stormPool = {
  id: "pool", label: "雷池", duration: 4.0, palette: "arc",
  aim: { shape: "zone", range: 20, radius: 3.4 },
  RADIUS: 3.4,

  build(a) {
    // 地面电网：残留层
    a.mesh = createDiscMaterial("arc", { radius: stormPool.RADIUS, mode: 0 });
    a.glow(createDiscGeometry(96, 14), a.mesh);

    /* 边界电栅：一圈**竖直**的短弧。这是剪影层 ——
       它是"栅"而不是"圈"的全部来源。 */
    a.fence = [];
    for (let i = 0; i < 10; i += 1) {
      const ang = (i / 10) * TAU;
      const m = createStrandMaterial("arc", {
        mode: 0, count: 2, width: 0.05, jitter: 0.16, spread: 0.1,
        from: new Vector3(Math.cos(ang) * stormPool.RADIUS, 0.05, Math.sin(ang) * stormPool.RADIUS),
        to: new Vector3(Math.cos(ang) * stormPool.RADIUS, 1.7, Math.sin(ang) * stormPool.RADIUS),
      });
      a.glow(createStrandGeometry(20, 2), m);
      a.fence.push(m);
    }

    /* 游走细弧：运动层。**低频** —— 一直劈的话眼睛会累，
       而领域要能存在好几秒。 */
    a.wander = [];
    for (let i = 0; i < 4; i += 1) {
      const m = createStrandMaterial("arc", { mode: 0, count: 2, width: 0.045, jitter: 0.5, spread: 0.3 });
      a.glow(createStrandGeometry(28, 2), m);
      a.wander.push({ m, phase: i * 0.25 });
    }

    // 雾是遮挡层，不是电光层。用冷白灰 + 正常混合，避免 NPR 压成红球。
    a.mist = createSpriteMaterial("mist", { mode: 1, count: 34, reach: 3.2, size: 0.16, rise: 2.4, shape: 0 });
    a.glow(createSpriteGeometry(34), a.mist);
    a.pulse = createRingMaterial("arc", { reach: stormPool.RADIUS, thickness: 0.5, grow: 1, lift: 0.06 });
    a.glow(createRingGeometry(96), a.pulse);
  },

  animate(a, t) {
    const on = seg(t, 0, 0.12) * (1 - seg(t, 0.86, 1));
    a.mesh.uniforms.u.value = t * 0.4;   // 慢一点，领域不该急着淡出
    a.mesh.uniforms.uIntensity.value = 0.9 * on;

    a.fence.forEach((m, i) => {
      // 相位错开：一圈栅同时闪读成一个环，不是一排柱
      m.uniforms.uIntensity.value = on * (0.7 + 0.9 * (Math.sin(t * 9 + i * 1.7) * 0.5 + 0.5));
    });

    a.wander.forEach(({ m, phase }, i) => {
      const cyc = (t * 1.6 + phase) % 1;
      const bucket = Math.floor(t * 1.6 + phase);
      const ang = hash11(bucket * 7.3 + i) * TAU;
      const ang2 = hash11(bucket * 11.9 + i) * TAU;
      const R = stormPool.RADIUS * 0.8;
      m.uniforms.uFrom.value.set(Math.cos(ang) * R * 0.7, 0.1, Math.sin(ang) * R * 0.7);
      m.uniforms.uTo.value.set(Math.cos(ang2) * R, 1.5, Math.sin(ang2) * R);
      m.uniforms.uIntensity.value = on * 1.5 * Math.max(0, 1 - cyc * 3);
    });

    a.mist.uniforms.u.value = t;
    // 脉冲环："这里在持续放电"的节拍
    a.pulse.uniforms.u.value = (t * 5) % 1;
    a.pulse.uniforms.uIntensity.value = on * 0.8;
  },
};

/* ══════════════════════════════════════════════════════════════════════
 * 熔核 · Molten Core —— 蓄力 / 火
 *
 * 签名：蓄力过程中裂缝**变宽变亮**。那是"快撑不住了"的预告。
 *
 * 它不是：不是瞬发（蓄力是它的一半内容）。炸开也不是球形 ——
 * 是**向上喷**的柱状，因为熔岩有重量会落回来。
 * ══════════════════════════════════════════════════════════════════════ */
export const moltenCore = {
  id: "molten", label: "熔核", duration: 2.8, palette: "ash",
  aim: { shape: "zone", range: 20, radius: 3.6 },
  CHARGE: 0.57,

  build(a) {
    // 熔核球：剪影层，蓄力时长大
    a.coreMat = createSolidMaterial({ material: "char", charged: 0.4, seed: 7 });
    a.core = a.solid(withInstances(
      createShardGeometry({ seed: 23, cuts: 11, cutDepth: 0.26, lumpiness: 0.3 }), 1), a.coreMat);

    // 外层热壳：照明层，随蓄力变亮
    a.shell = createShellMaterial("ash", { radius: 1, displace: 0.28, rim: 1.2 });
    a.shellMesh = a.glow(new IcosahedronGeometry(1, 4), a.shell, { y: 1.3 });

    // 蓄力吸入的火星（mode 2 = 向内）
    a.suck = createSpriteMaterial("ash", { mode: 2, count: 40, reach: 2.8, size: 0.1, rise: 2.6, shape: 1 });
    a.glow(createSpriteGeometry(40), a.suck, { y: 1.3 });

    /* 炸开：**向上喷**的柱状。用焰舌模式但方向压到竖直
       （curl 小、reach 大）—— 球形喷发读成爆炸，柱状才是熔岩。 */
    a.jet = createStrandMaterial("ash", { mode: 1, count: 26, reach: 4.4, width: 0.36, curl: 0.25 });
    a.jetMesh = a.glow(createStrandGeometry(22, 26), a.jet, { y: 0.4 });

    // 落回的熔岩滴：残留层
    a.drops = a.pool(
      [0, 1].map((v) => withInstances(
        createShardGeometry({ seed: 31 + v * 9, cuts: 7, cutDepth: 0.4 }), 9)),
      createSolidMaterial({ material: "char", charged: 0.95, seed: 17 }),
      18,
      Array.from({ length: 18 }, (_, i) => ({
        ang: (i / 18) * TAU + rand(0, 0.4),
        rad: rand(0.8, 3.4),
        size: rand(0.10, 0.24),
        spin: rand(-6, 6),
        tilt: rand(0, Math.PI),
        delay: rand(0, 0.12),
      })));

    a.scorch = createDiscMaterial("ash", { radius: 3.6, mode: 0 });
    a.glow(createDiscGeometry(96, 12), a.scorch);
    a.blast = createRingMaterial("ash", { reach: 3.8, thickness: 1.1, grow: 0.45, lift: 0.08 });
    a.glow(createRingGeometry(128), a.blast);
  },

  animate(a, t) {
    const C = moltenCore.CHARGE;
    const charge = seg(t, 0, C);
    const blow = seg(t, C, 1);

    // 蓄力：球长大、裂缝变宽变亮
    const size = 0.35 + charge * 0.55;
    _v.set(0, 1.3, 0);
    a.core.visible = blow <= 0;
    a.place(a.core, _v, size);
    setCharge(a.coreMat, 0.35 + charge * 0.65);
    a.shellMesh.visible = blow <= 0;
    a.shellMesh.scale.setScalar(size * 1.25);
    a.shell.uniforms.uIntensity.value = 0.8 + charge * 1.6;
    a.suck.uniforms.u.value = charge;
    a.suck.uniforms.uIntensity.value = charge * 1.2;

    // 炸开
    a.jetMesh.visible = blow > 0;
    a.jet.uniforms.u.value = blow;
    a.jet.uniforms.uIntensity.value = 1.6 * (1 - seg(blow, 0.55, 1));
    a.blast.uniforms.u.value = blow;
    a.scorch.uniforms.u.value = blow;

    a.fill(a.drops, (d) => {
      const fly = seg(blow, d.delay, 1);
      if (fly <= 0) return null;
      // 抛物线：喷上去再落下 —— 熔岩有重量
      const y = Math.sin(fly * Math.PI) * 3.2 + 0.15;
      const r = d.rad * fly;
      _v.set(Math.cos(d.ang) * r, y, Math.sin(d.ang) * r);
      return { pos: _v, scale: d.size, spin: fly * d.spin * 5,
               axis: _v.clone().set(Math.cos(d.tilt), 0.7, Math.sin(d.tilt)) };
    });
  },
};

export const BATCH_2 = [arcChain, stormPool, moltenCore];
