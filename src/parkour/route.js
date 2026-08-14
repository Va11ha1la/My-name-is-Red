import * as THREE from "three";

/*
 * 跑酷关的视觉路线。
 *
 * 判定仍然沿一维 distance 推进，但几何、角色和镜头都通过这里映射到世界。
 * 这样弯道不会复制出第二套节奏/碰撞数据；它只负责把“第几米”弯成一条路。
 * 每一段都用 smoothstep 累加位移，段首/段尾导数为 0，镜头不会在接缝打折。
 */
export const ROUTE_BENDS = Object.freeze([
  { start: 18, end: 48, delta: 6 },
  { start: 48, end: 82, delta: -10 },
  { start: 82, end: 116, delta: 8 },
  { start: 116, end: 150, delta: -11 },
  { start: 150, end: 188, delta: 12 },
  { start: 188, end: 226, delta: -13 },
  { start: 226, end: 276, delta: 10 },
]);

export const ROUTE_RISES = Object.freeze([
  { start: 8, end: 30, delta: 1.6 },
  { start: 30, end: 58, delta: -1.6 },
  { start: 66, end: 92, delta: 2.2 },
  { start: 92, end: 120, delta: -2.2 },
  { start: 120, end: 146, delta: 1.7 },
  { start: 146, end: 176, delta: -1.7 },
  { start: 178, end: 252, delta: 2.4 },
  { start: 252, end: 276, delta: -2.4 },
]);

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (t) => t * t * (3 - 2 * t);
const smoothDerivative = (t) => 6 * t * (1 - t);

/* ── 生成段（无尽模式）──
 * 参考片只在 0–276m 有弯道，终点前最后一段是直走廊 —— 那是参考关
 * 的视觉身份，不能动。所以生成件从**参考赛道终点 276m** 才开始：
 * 276 处两边的导数都是 0（作者件 t=1、生成件 t=0），接缝不打折。
 * （276 即 courseLength，由 verify ① 的"总时长贴近 19.3 秒"锁着。）
 *
 * 弯道每 60m 一个 ±8m 周期（净位移为零，横向漂移有界 ±4m）；
 * 起伏每 160m 一个 +1.5/−1.5/−1.5/+1.5 周期。全部确定性重复。
 *
 * 缓存增长而不是每帧拼数组：sampleRoute 会被 rush 每帧调几百次，
 * 逐次分配会有 GC 毛刺。 */
const GENERATED_START = 276;
const GENERATED_BEND_SPAN = 30;
const GENERATED_BEND_DELTA = 8;
const GENERATED_RISE_SPAN = 40;
const GENERATED_RISE_DELTAS = [1.5, -1.5, -1.5, 1.5];
const generatedBends = [];
const generatedRises = [];
let bendCoverage = 0;
let riseCoverage = 0;

function ensureGeneratedPieces(distance) {
  while (bendCoverage < distance) {
    const i = generatedBends.length;
    generatedBends.push({
      start: GENERATED_START + i * GENERATED_BEND_SPAN,
      end: GENERATED_START + (i + 1) * GENERATED_BEND_SPAN,
      delta: i % 2 === 0 ? GENERATED_BEND_DELTA : -GENERATED_BEND_DELTA,
    });
    bendCoverage = generatedBends[generatedBends.length - 1].end;
  }
  while (riseCoverage < distance) {
    const i = generatedRises.length;
    generatedRises.push({
      start: GENERATED_START + i * GENERATED_RISE_SPAN,
      end: GENERATED_START + (i + 1) * GENERATED_RISE_SPAN,
      delta: GENERATED_RISE_DELTAS[i % GENERATED_RISE_DELTAS.length],
    });
    riseCoverage = generatedRises[generatedRises.length - 1].end;
  }
}

function accumulate(distance, pieces) {
  let value = 0;
  let slope = 0;
  for (const piece of pieces) {
    /* 件按 start 排序；start ≥ distance 的件贡献为 0，直接停 ——
       这保证 72km 长的生成件列表里每次采样只扫 1–2 件。 */
    if (piece.start >= distance) break;
    const span = piece.end - piece.start;
    const t = clamp01((distance - piece.start) / span);
    value += piece.delta * smooth(t);
    if (t > 0 && t < 1) slope += piece.delta * smoothDerivative(t) / span;
  }
  return { value, slope };
}

/** 把 distance 采样成路线局部坐标系。out 可复用，避免每帧分配。 */
export function sampleRoute(distance, out = {}) {
  ensureGeneratedPieces(distance);
  const lateral = accumulate(distance, ROUTE_BENDS);
  const lateralGen = accumulate(distance, generatedBends);
  const height = accumulate(distance, ROUTE_RISES);
  const heightGen = accumulate(distance, generatedRises);
  /* value/slope 都是对件线性求和 —— 作者件与生成件分开累加再相加，
     和"先拼接再累加"严格相等。 */
  const valueX = lateral.value + lateralGen.value;
  const slopeX = lateral.slope + lateralGen.slope;
  const valueY = height.value + heightGen.value;
  const slopeY = height.slope + heightGen.slope;
  out.distance = distance;
  out.x = valueX;
  out.y = valueY;
  out.yaw = Math.atan2(slopeX, 1);
  out.pitch = Math.atan2(slopeY, Math.hypot(1, slopeX));
  out.turn = THREE.MathUtils.clamp(out.yaw / THREE.MathUtils.degToRad(22), -1, 1);
  return out;
}

/**
 * 路线局部点 → 世界点。
 * localX 是横跨跑道的左右，localY 是离路面的高度，distance 是前进轴。
 */
export function routePoint(localX, localY, distance, target = new THREE.Vector3(), frame = null) {
  const f = sampleRoute(distance, frame ?? {});
  const cos = Math.cos(f.yaw);
  const sin = Math.sin(f.yaw);
  target.set(
    f.x + cos * localX,
    f.y + localY,
    distance - sin * localX
  );
  return target;
}
