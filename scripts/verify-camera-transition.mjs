/** 机甲 → 摩托镜头归正曲线校验。 */
import * as THREE from "three";
import { FollowCamera } from "../src/camera.js";

const camera = new FollowCamera(16 / 9);
camera.camera.position.set(3.8, 3.1, -0.6);
camera.camera.lookAt(0, 1.35, 0);
camera.camera.fov = 58;
camera.beginVehicleTransition(0.9);

const subject = new THREE.Vector3(0, 0, 0);
const previousPosition = camera.camera.position.clone();
const previousQuaternion = camera.camera.quaternion.clone();
const positionSteps = [];
const angleSteps = [];

for (let frame = 0; frame < 54; frame += 1) {
  camera.updateVehicle(subject, 0, 0, 1 / 60, 1 / 60);
  positionSteps.push(camera.camera.position.distanceTo(previousPosition));
  angleSteps.push(camera.camera.quaternion.angleTo(previousQuaternion));
  previousPosition.copy(camera.camera.position);
  previousQuaternion.copy(camera.camera.quaternion);
}

const expectedPosition = new THREE.Vector3(0, 2.02, -4.65);
const peakPositionStep = Math.max(...positionSteps);
const peakAngleStep = Math.max(...angleSteps);
const checks = [
  ["首帧位置没有硬切", positionSteps[0] < peakPositionStep * 0.08, `${positionSteps[0].toFixed(4)} / peak ${peakPositionStep.toFixed(4)}`],
  ["收尾位置平滑减速", positionSteps.at(-1) < peakPositionStep * 0.08, `${positionSteps.at(-1).toFixed(4)} / peak ${peakPositionStep.toFixed(4)}`],
  ["首帧朝向没有硬切", angleSteps[0] < peakAngleStep * 0.08, `${angleSteps[0].toFixed(5)} / peak ${peakAngleStep.toFixed(5)}`],
  ["收尾朝向平滑减速", angleSteps.at(-1) < peakAngleStep * 0.08, `${angleSteps.at(-1).toFixed(5)} / peak ${peakAngleStep.toFixed(5)}`],
  ["过渡结束精确落到低速追尾机位", camera.camera.position.distanceTo(expectedPosition) < 1e-6, camera.camera.position.toArray().map((v) => v.toFixed(3)).join(", ")],
];

let failures = 0;
for (const [label, ok, detail] of checks) {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}  ${detail}`);
}
if (failures) process.exitCode = 1;
else console.log("\n✓ 镜头归正缓入缓出曲线通过");
