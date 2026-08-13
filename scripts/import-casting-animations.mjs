import { mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const project = resolve(import.meta.dirname, "..");
const sourceDir = resolve(project, "third_party/casting-source/linear/models");
const workDir = resolve(project, "tmp/casting-bvh");
const blender = process.env.BLENDER || "C:/Program Files (x86)/Steam/steamapps/common/Blender/blender.exe";
const clean = process.argv.includes("--clean");

if (clean) rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });

function run(command, args) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd: project, stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/**
 * 每段动作额外的偏航补偿（度，正 = 往右扳）。
 *
 * ── 为什么需要 ──
 * retarget-bvh 对原地动作用「起手时的身体朝向」做对齐基准。那条规矩是为
 * **挥剑**定的：按下键的瞬间角色不能突然扭一下，所以宁可让出手方向偏一点。
 *
 * 但施法动作的起手是**拧身蓄力**——身体朝一边、手往另一边推。用身体朝向对齐
 * 的结果是法术明显朝侧前方飞。实测（量重定向后发力帧的「肩→腕」水平朝向）：
 *   cast1  偏左 64.1°
 *   cast2  偏右 38.2°
 *   cast3  偏左 46.3°
 *
 * 施法要的是**手推的方向**和瞄准线一致，所以按实测值反向补偿回来。
 * 这不是拍脑袋的口味旋钮：数值来自度量，改完可以用同一段度量复验。
 */
const YAW_FIX = { 1: -64, 2: 38, 3: -46 };

for (const index of [1, 2, 3]) {
  const raw = resolve(workDir, `cast${index}.raw.bvh`);
  const normalized = resolve(workDir, `cast${index}.bvh`);
  run(blender, [
    "--background",
    "--python", resolve(project, "scripts/export-casting-bvh.py"),
    "--", resolve(sourceDir, `cast${index}.fbx`), raw,
  ]);
  run(process.execPath, [resolve(project, "scripts/normalize-mixamo-bvh.mjs"), raw, normalized]);
  run(process.execPath, [
    resolve(project, "scripts/retarget-bvh.mjs"), normalized,
    "--fps", "60", "--dir", "forward",
    "--yaw", String(YAW_FIX[index] ?? 0),
    "--clip", `ext_cast${index}=0,999`,
  ]);
}

run(process.execPath, [resolve(project, "scripts/verify-casting-animations.mjs")]);
console.log("\nCasting animations imported successfully.");
