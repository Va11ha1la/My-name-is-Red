import * as THREE from "three";
import { LevelArrival, arrivalPolicyFor } from "../src/levelarrival.js";

let failures = 0;
function ok(condition, label, detail = "") {
  if (!condition) failures += 1;
  console.log(`${condition ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
}

const bridgePolicy = arrivalPolicyFor({
  level: { id: "l4", kind: "mob" },
  stageId: "bridge",
});
ok(!bridgePolicy.walkCharacter && !bridgePolicy.hideCharacter,
  "悬空桥开场保留角色，但不再自动走位");

for (const [id, stageId] of [["b1", "bones"], ["b3", "altar"]]) {
  const policy = arrivalPolicyFor({ level: { id, kind: "boss" }, stageId });
  ok(policy.hideCharacter && !policy.walkCharacter,
    `${id} Boss 开场隐藏角色且不驱动角色走位`);
  ok(!policy.useIsometric,
    `${id} Boss 战结束建立镜头后不切哈迪斯俯视`);
}

const character = {
  root: new THREE.Group(),
  position: new THREE.Vector3(),
  velocity: new THREE.Vector3(),
  yaw: 0,
  modelYawOffset: 0,
  setRootLift() {},
  setGroundHeight() {},
};
const stage = {
  spec: { id: "bones" },
  groundHeightRaw() { return 0; },
};
const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 100);
const follow = {
  camera,
  locked: false,
  snapForArrival(subject) {
    camera.position.set(subject.x, subject.y + 2.2, subject.z + 6);
    camera.lookAt(subject.x, subject.y + 1.35, subject.z);
    camera.fov = 52;
  },
};

const arrival = new LevelArrival();
arrival.begin({
  stage,
  character,
  follow,
  hideCharacter: true,
  walkCharacter: false,
});
ok(character.root.visible === false,
  "Boss 建立镜头开始帧不显示角色模型");
arrival.update(arrival.duration);
ok(character.root.visible === true,
  "Boss 建立镜头结束后恢复角色模型");

arrival.begin({
  stage,
  character,
  follow,
  hideCharacter: true,
  walkCharacter: false,
});
arrival.cancel();
ok(character.root.visible === true,
  "Boss 建立镜头中途切关也会恢复角色模型");

const bridgeArrival = new LevelArrival();
bridgeArrival.begin({
  stage: { ...stage, spec: { id: "bridge" } },
  character,
  follow,
  walkCharacter: false,
});
const fixed = character.position.clone();
bridgeArrival.update(bridgeArrival.duration * 0.5);
ok(character.position.distanceToSquared(fixed) < 1e-12 && !bridgeArrival.walking,
  "悬空桥建立镜头推进时角色坐标保持不动",
  `(${character.position.x.toFixed(2)}, ${character.position.z.toFixed(2)})`);

if (failures) {
  console.error(`\n${failures} 项开场校验失败`);
  process.exitCode = 1;
} else {
  console.log("\n✓ 关卡建立镜头策略全部通过");
}
