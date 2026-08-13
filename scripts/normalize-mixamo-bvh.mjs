import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const RENAME = new Map([
  ["mixamorig:Hips", "hips"],
  ["mixamorig:Spine", "Chest"],
  ["mixamorig:Spine1", "Chest2"],
  ["mixamorig:Spine2", "Chest3"],
  ["mixamorig:Neck", "Neck"],
  ["mixamorig:Head", "Head"],
  ["mixamorig:LeftShoulder", "LeftCollar"],
  ["mixamorig:LeftArm", "LeftShoulder"],
  ["mixamorig:LeftForeArm", "LeftElbow"],
  ["mixamorig:LeftHand", "LeftWrist"],
  ["mixamorig:LeftUpLeg", "LeftHip"],
  ["mixamorig:LeftLeg", "LeftKnee"],
  ["mixamorig:LeftFoot", "LeftAnkle"],
  ["mixamorig:LeftToeBase", "LeftToe"],
  ["mixamorig:RightShoulder", "RightCollar"],
  ["mixamorig:RightArm", "RightShoulder"],
  ["mixamorig:RightForeArm", "RightElbow"],
  ["mixamorig:RightHand", "RightWrist"],
  ["mixamorig:RightUpLeg", "RightHip"],
  ["mixamorig:RightLeg", "RightKnee"],
  ["mixamorig:RightFoot", "RightAnkle"],
  ["mixamorig:RightToeBase", "RightToe"],
]);

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("用法: node scripts/normalize-mixamo-bvh.mjs <input.bvh> <output.bvh>");
  process.exit(1);
}

const source = resolve(process.cwd(), input);
const target = resolve(process.cwd(), output);
let text = readFileSync(source, "utf8");
const replacements = [...RENAME].sort(([a], [b]) => b.length - a.length);
for (const [from, to] of replacements) {
  text = text.replaceAll(from, to);
  text = text.replaceAll(from.replace(":", ""), to);
}

const joints = [...text.matchAll(/^\s*(?:ROOT|JOINT)\s+(\S+)/gm)].map((match) => match[1]);
const required = [
  "hips", "Chest", "Chest2", "Chest3", "Neck", "Head",
  "LeftCollar", "LeftShoulder", "LeftElbow", "LeftWrist",
  "RightCollar", "RightShoulder", "RightElbow", "RightWrist",
  "LeftHip", "LeftKnee", "LeftAnkle", "LeftToe",
  "RightHip", "RightKnee", "RightAnkle", "RightToe",
];
const missing = required.filter((name) => !joints.includes(name));
if (missing.length) {
  console.error(`[mixamo-bvh] ${basename(source)} 缺少骨骼: ${missing.join(", ")}`);
  process.exit(1);
}

writeFileSync(target, text);
console.log(`[mixamo-bvh] ${basename(source)} → ${basename(target)} · ${joints.length} joints`);
