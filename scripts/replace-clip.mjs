/**
 * 把源 GLB 里的一条 clip 整段拷进目标 GLB，覆盖同名动画。
 * 只动 animations / accessors / bufferViews，不改网格和其它 clip。
 *
 * 用法:
 *   node scripts/replace-clip.mjs <源glb> <目标glb> <clip名>
 */
import { resolve } from "node:path";
import { readGlb, writeGlb, COMPONENT_BYTES, TYPE_COUNT } from "./lib/rig.mjs";

const [srcPath, dstPath, clipName] = process.argv.slice(2);
if (!srcPath || !dstPath || !clipName) {
  console.error("用法: node scripts/replace-clip.mjs <源glb> <目标glb> <clip名>");
  process.exit(1);
}

const src = readGlb(resolve(process.cwd(), srcPath));
const dst = readGlb(resolve(process.cwd(), dstPath));
const srcAnim = (src.json.animations ?? []).find((a) => a.name === clipName);
if (!srcAnim) {
  console.error(`源文件没有 clip "${clipName}"`);
  process.exit(1);
}

const dstNodeByName = new Map();
dst.json.nodes.forEach((node, index) => {
  if (node.name !== undefined) dstNodeByName.set(node.name, index);
});

dst.json.animations ??= [];
dst.json.accessors ??= [];
dst.json.bufferViews ??= [];

function importAccessor(accessorIndex, cache) {
  if (cache.has(accessorIndex)) return cache.get(accessorIndex);
  const accessor = src.json.accessors[accessorIndex];
  const view = src.json.bufferViews[accessor.bufferView];
  const elementBytes = COMPONENT_BYTES[accessor.componentType] * TYPE_COUNT[accessor.type];
  if (view.byteStride && view.byteStride !== elementBytes) {
    throw new Error(`accessor ${accessorIndex} 带非紧包 byteStride`);
  }
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const byteLength = elementBytes * accessor.count;
  const data = src.bin.subarray(start, start + byteLength);
  if (data.length !== byteLength) {
    throw new Error(`accessor ${accessorIndex} 越界`);
  }

  const pad = (4 - (dst.bin.length % 4)) % 4;
  if (pad) dst.bin = Buffer.concat([dst.bin, Buffer.alloc(pad, 0)]);
  const byteOffset = dst.bin.length;
  dst.bin = Buffer.concat([dst.bin, Buffer.from(data)]);
  dst.json.bufferViews.push({ buffer: 0, byteOffset, byteLength });
  const next = {
    bufferView: dst.json.bufferViews.length - 1,
    componentType: accessor.componentType,
    count: accessor.count,
    type: accessor.type,
  };
  if (accessor.normalized) next.normalized = true;
  if (accessor.min) next.min = accessor.min.slice();
  if (accessor.max) next.max = accessor.max.slice();
  dst.json.accessors.push(next);
  const index = dst.json.accessors.length - 1;
  cache.set(accessorIndex, index);
  return index;
}

const cache = new Map();
const samplers = srcAnim.samplers.map((sampler) => ({
  input: importAccessor(sampler.input, cache),
  output: importAccessor(sampler.output, cache),
  interpolation: sampler.interpolation ?? "LINEAR",
}));

const channels = [];
let dropped = 0;
for (const channel of srcAnim.channels) {
  const srcName = src.json.nodes[channel.target.node]?.name;
  const targetIndex = srcName === undefined ? undefined : dstNodeByName.get(srcName);
  if (targetIndex === undefined) {
    dropped += 1;
    continue;
  }
  channels.push({
    sampler: channel.sampler,
    target: { node: targetIndex, path: channel.target.path },
  });
}

dst.json.animations = dst.json.animations.filter((a) => a.name !== clipName);
dst.json.animations.push({ name: clipName, samplers, channels });
dst.json.buffers = [{ byteLength: dst.bin.length }];

const total = writeGlb(resolve(process.cwd(), dstPath), dst.json, dst.bin);
console.log(`覆盖 ${clipName} → ${dstPath}`);
console.log(`通道 ${channels.length}  丢弃 ${dropped}  大小 ${(total / 1024 / 1024).toFixed(2)} MB`);
console.log(`clip: ${dst.json.animations.map((a) => a.name).join(", ")}`);
