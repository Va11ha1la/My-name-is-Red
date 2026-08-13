/** 炼狱机道攻击队列的轻量逻辑校验，不需要浏览器或 WebGL。 */
import * as THREE from "three";
import { buildInfernalHighway } from "../src/highway.js";

const DT = 1 / 120;
let failures = 0;

function check(label, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
}

{
  const scene = new THREE.Scene();
  const stage = buildInfernalHighway(scene, { quality: "low" });
  const camera = new THREE.PerspectiveCamera();
  const position = new THREE.Vector3();
  const speeds = [0, 300, 700, 899, 950, 1000];
  const counts = [];
  for (const kmh of speeds) {
    stage.update(position, camera, DT, kmh / 3.6);
    counts.push(scene.getObjectByName("highway-speed-lines")?.count ?? -1);
  }
  const monotone = counts.every((count, index) => index === 0 || count >= counts[index - 1]);
  check(
    "道路速度线随车速持续增密，并在 900 km/h 后进入爆发段",
    counts[0] === 0 && monotone && counts[4] - counts[3] >= 10 && counts[5] === 80,
    speeds.map((speed, index) => `${speed}:${counts[index]}`).join(" · ")
  );
  stage.dispose();
}

for (const speed of [0, 80, 1000 / 3.6]) {
  const scene = new THREE.Scene();
  const stage = buildInfernalHighway(scene, { quality: "low" });
  const hazardGroup = scene.getObjectByName("monster-hazards");
  const previous = new THREE.Vector3(50, 0, 0);
  const current = previous.clone();
  let closestLongitudinalGap = Infinity;
  let sideBySide = false;
  let sawShell = false;

  for (let elapsed = 0; elapsed < 10; elapsed += DT) {
    previous.copy(current);
    current.z += speed * DT;
    stage.rideHazards(previous, current, DT, speed);
    const visible = hazardGroup.children.filter((node) => node.name.startsWith("white-shell-") && node.visible);
    if (visible.length) sawShell = true;
    for (let a = 0; a < visible.length; a += 1) {
      for (let b = a + 1; b < visible.length; b += 1) {
        const gap = Math.abs(visible[a].position.z - visible[b].position.z);
        closestLongitudinalGap = Math.min(closestLongitudinalGap, gap);
        if (gap < 4 && Math.abs(visible[a].position.x - visible[b].position.x) > 1) sideBySide = true;
      }
    }
  }

  check(
    `${Math.round(speed * 3.6)} km/h 炮弹按纵向依次单发`,
    sawShell && !sideBySide,
    Number.isFinite(closestLongitudinalGap)
      ? `最近纵向间距 ${closestLongitudinalGap.toFixed(1)}m`
      : "同屏始终只有一发"
  );
  stage.dispose();
}

if (failures) {
  console.error(`\n✗ ${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log("\n✓ 炮弹队列全部通过");
}
