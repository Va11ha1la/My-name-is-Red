/**
 * 场景件 GLB 的测量。
 *
 * measure-props.mjs（标定表）和 validate-arena.mjs（布局校验）共用这一份。
 * 两个脚本各抄一遍包围盒计算是这条管线上已经栽过的坑（诊断脚本自己复制
 * 一套 FK，两边一漂移，诊断结论就在毫无提示的情况下变成假的）。
 *
 * 归一化的 spec（basis / squashZ）不在这里定义 —— 它在 src/arena.js 里，
 * 由真正摆放的代码持有。这里只负责「量」，不负责「怎么归一」。
 */

import { readFileSync } from "node:fs";
import * as THREE from "three";

const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function parseGlbJson(path) {
  const buf = readFileSync(path);
  const total = buf.readUInt32LE(8);
  let offset = 12;
  let json = null;
  while (offset < total) {
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (type === 0x4e4f534a) json = JSON.parse(buf.subarray(offset, offset + length).toString("utf8"));
    offset += length;
  }
  if (!json) throw new Error(`${path}: 没有 JSON chunk`);
  return json;
}

/* 世界矩阵：沿父链左乘。场景件没有骨骼，但 Tripo 常把网格挂在一层带旋转的
   容器下，忽略节点变换会得到错误的包围盒。 */
function buildWorldMatrices(json) {
  const nodes = json.nodes ?? [];
  const parentOf = new Map();
  nodes.forEach((node, index) => {
    for (const child of node.children ?? []) parentOf.set(child, index);
  });

  const localMatrix = (index) => {
    const node = nodes[index];
    const m = new THREE.Matrix4();
    if (node.matrix) return m.fromArray(node.matrix);
    const t = new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]);
    const q = new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]);
    const s = new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]);
    return m.compose(t, q, s);
  };

  return nodes.map((_, index) => {
    const chain = [];
    let cursor = index;
    while (cursor !== undefined) {
      chain.unshift(cursor);
      cursor = parentOf.get(cursor);
    }
    const out = new THREE.Matrix4();
    for (const i of chain) out.multiply(localMatrix(i));
    return out;
  });
}

/** 原始包围盒 + 顶点/三角数。 */
export function measureGlb(path) {
  const json = parseGlbJson(path);
  const world = buildWorldMatrices(json);
  const box = new THREE.Box3();
  let vertices = 0;
  let triangles = 0;

  (json.nodes ?? []).forEach((node, index) => {
    if (node.mesh === undefined) return;
    for (const prim of json.meshes[node.mesh].primitives) {
      const accessor = json.accessors[prim.attributes.POSITION];
      vertices += accessor.count;
      triangles += prim.indices !== undefined
        ? json.accessors[prim.indices].count / 3
        : accessor.count / 3;

      // 用 accessor 的 min/max 八角点变换后并入 —— 不必读全部顶点数据。
      // 旋转过的容器会让八角点包围盒略大于真实包围盒，可以接受：
      // 标定偏大只会让件稍小，不会穿地。
      if (!accessor.min || !accessor.max) continue;
      const [nx, ny, nz] = accessor.min;
      const [xx, xy, xz] = accessor.max;
      for (const cx of [nx, xx]) {
        for (const cy of [ny, xy]) {
          for (const cz of [nz, xz]) {
            box.expandByPoint(new THREE.Vector3(cx, cy, cz).applyMatrix4(world[index]));
          }
        }
      }
    }
  });

  const size = box.getSize(new THREE.Vector3());
  return { box, size, vertices, triangles: Math.round(triangles) };
}

/**
 * 按 spec 归一化后的尺寸（基准维 = 1）。
 * 必须和 arena.js 的 makeTemplate 走同一个顺序：先压 Z，再按基准维求缩放。
 */
export function unitSizeFor(rawSize, spec) {
  const size = rawSize.clone();
  size.z *= spec.squashZ;
  const basisValue = spec.basis === "width" ? Math.max(size.x, size.z) : size.y;
  const unit = basisValue > 1e-6 ? 1 / basisValue : 1;
  return size.multiplyScalar(unit);
}
