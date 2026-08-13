/**
 * 校验多个 animate_rig 产物的骨架是否完全一致。
 *
 * 这是「合并 clip」方案能不能成立的唯一前置条件：只有骨骼名、层级和
 * rest 变换都一致，才能把 A 模型的动画直接挂到 B 模型的骨架上。
 * 不一致就必须退回 retarget 路线。
 *
 * 用法: node scripts/check-skeletons.mjs
 */

import { readFileSync } from "node:fs";
import { resolve, basename } from "node:path";

const MODELS_DIR = resolve(import.meta.dirname, "../../tools/mocap/models");
const FILES = ["mecha-rigged.glb", "anim-walk.glb", "anim-run.glb", "anim-slash.glb", "anim-hurt.glb"];

/** 从 GLB 二进制容器里抽出 JSON chunk */
function readGlbJson(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path} 不是 GLB`);
  const total = buf.readUInt32LE(8);
  let offset = 12;
  while (offset < total) {
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (type === 0x4e4f534a) return JSON.parse(buf.subarray(offset, offset + length).toString("utf8"));
    offset += length;
  }
  throw new Error(`${path} 里没有 JSON chunk`);
}

const round = (n) => Math.round(n * 1e5) / 1e5;
const vec = (v, fallback) => (v ? v.map(round).join(",") : fallback);

/**
 * 骨架指纹：骨骼名 + 父骨名 + rest TRS。
 * 用父骨「名字」而不是索引 —— 节点索引可能因 mesh/material 数量不同而整体偏移，
 * 那是无关差异，按索引比会得到假的不一致。
 */
function skeletonSignature(gltf) {
  const nodes = gltf.nodes || [];
  const skin = (gltf.skins || [])[0];
  if (!skin) return null;

  const parentOf = new Map();
  nodes.forEach((node, index) => {
    for (const child of node.children || []) parentOf.set(child, index);
  });

  const rows = skin.joints.map((jointIndex) => {
    const node = nodes[jointIndex];
    const parentIndex = parentOf.get(jointIndex);
    const parentName = parentIndex === undefined ? "-" : nodes[parentIndex]?.name ?? "?";
    return [
      node.name,
      parentName,
      vec(node.translation, "0,0,0"),
      vec(node.rotation, "0,0,0,1"),
      vec(node.scale, "1,1,1"),
    ].join(" | ");
  });

  return { count: skin.joints.length, rows, text: rows.join("\n") };
}

function animationInfo(gltf) {
  return (gltf.animations || []).map((a) => ({
    name: a.name,
    channels: (a.channels || []).length,
    // 通道指向的骨骼名，用来确认动画作用在同一批骨骼上
    targets: new Set((a.channels || []).map((c) => gltf.nodes[c.target.node]?.name)).size,
  }));
}

let reference = null;
let referenceName = "";
let allMatch = true;

for (const file of FILES) {
  const path = resolve(MODELS_DIR, file);
  let gltf;
  try {
    gltf = readGlbJson(path);
  } catch (error) {
    console.log(`✗ ${file}: ${error.message}`);
    allMatch = false;
    continue;
  }

  const sig = skeletonSignature(gltf);
  const anims = animationInfo(gltf);
  const animText = anims.map((a) => `${a.name}(${a.channels}ch/${a.targets}骨)`).join(" ") || "无动画";

  if (!sig) {
    console.log(`✗ ${file}: 没有 skin`);
    allMatch = false;
    continue;
  }

  if (!reference) {
    reference = sig;
    referenceName = file;
    console.log(`● ${basename(file).padEnd(20)} 骨骼 ${sig.count} 根  ${animText}   ← 基准`);
    continue;
  }

  if (sig.text === reference.text) {
    console.log(`✓ ${basename(file).padEnd(20)} 骨骼 ${sig.count} 根  ${animText}`);
  } else {
    allMatch = false;
    console.log(`✗ ${basename(file).padEnd(20)} 骨骼 ${sig.count} 根  ${animText}  ← 与基准不一致`);
    const a = reference.rows;
    const b = sig.rows;
    let shown = 0;
    for (let i = 0; i < Math.max(a.length, b.length) && shown < 6; i += 1) {
      if (a[i] !== b[i]) {
        console.log(`    [${i}] 基准: ${a[i] ?? "(缺)"}`);
        console.log(`         本文件: ${b[i] ?? "(缺)"}`);
        shown += 1;
      }
    }
  }
}

console.log("");
if (allMatch) {
  console.log(`结论: 全部与 ${referenceName} 骨架一致 → 可以直接合并 clip，不需要 retarget。`);
} else {
  console.log("结论: 骨架不一致 → 合并 clip 不安全，必须走 retarget 路线。");
  process.exitCode = 1;
}
