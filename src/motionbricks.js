import * as THREE from "three";

const PLANNER_FPS = 30;
const DEFAULT_ENDPOINT = "http://127.0.0.1:8765";
const RETRY_SECONDS = 2;

export const MOTIONBRICKS_MODES = [
  "idle",
  "slow walk",
  "walk",
  "run",
  "squat",
  "kneel two legs",
  "kneel one leg",
  "lying face down",
  "hand crawling",
  "idle boxing",
  "walk boxing",
  "left punch",
  "right punch",
  "random punches",
  "elbow crawling",
  "left hook",
  "right hook",
  "forward jump",
  "stealth walk",
  "injured walk",
  "ledge walking",
  "object carrying",
  "crouch walk",
  "happy dance walk",
  "zombie walk",
  "gun walk",
  "scared walk",
];

// G1 qpos: root(7) + 29 joints, following the MuJoCo body-tree order.
const J = Object.freeze({
  L_HIP_PITCH: 7,
  L_HIP_ROLL: 8,
  L_HIP_YAW: 9,
  L_KNEE: 10,
  L_ANKLE_PITCH: 11,
  L_ANKLE_ROLL: 12,
  R_HIP_PITCH: 13,
  R_HIP_ROLL: 14,
  R_HIP_YAW: 15,
  R_KNEE: 16,
  R_ANKLE_PITCH: 17,
  R_ANKLE_ROLL: 18,
  WAIST_YAW: 19,
  WAIST_ROLL: 20,
  WAIST_PITCH: 21,
  L_SHOULDER_PITCH: 22,
  L_SHOULDER_ROLL: 23,
  L_SHOULDER_YAW: 24,
  L_ELBOW: 25,
  L_WRIST_ROLL: 26,
  L_WRIST_PITCH: 27,
  L_WRIST_YAW: 28,
  R_SHOULDER_PITCH: 29,
  R_SHOULDER_ROLL: 30,
  R_SHOULDER_YAW: 31,
  R_ELBOW: 32,
  R_WRIST_ROLL: 33,
  R_WRIST_PITCH: 34,
  R_WRIST_YAW: 35,
});

// MotionBricks drives deltas around a settled G1 standing pose. The native
// clips remain the base layer, while conservative per-chain limits keep a
// stocky Tripo rig from inheriting impossible robot joint orientations.
const RETARGET_ORDER = [
  { bone: "Waist", segment: "torso", group: "torso", weight: 0.72, maxAngle: 0.34 },
  { bone: "L_Thigh", segment: "leftThigh", group: "leg", weight: 0.72, maxAngle: 0.62 },
  { bone: "L_Calf", segment: "leftCalf", group: "leg", weight: 0.64, maxAngle: 0.72 },
  { bone: "L_Foot", segment: "leftFoot", group: "leg", weight: 0.38, maxAngle: 0.34 },
  { bone: "R_Thigh", segment: "rightThigh", group: "leg", weight: 0.72, maxAngle: 0.62 },
  { bone: "R_Calf", segment: "rightCalf", group: "leg", weight: 0.64, maxAngle: 0.72 },
  { bone: "R_Foot", segment: "rightFoot", group: "leg", weight: 0.38, maxAngle: 0.34 },
  { bone: "L_Upperarm", segment: "leftUpperarm", group: "arm", weight: 0.88, maxAngle: 0.82 },
  { bone: "L_Forearm", segment: "leftForearm", group: "arm", weight: 0.76, maxAngle: 0.92 },
  { bone: "L_Hand", segment: "leftHand", group: "hand", weight: 0.35, maxAngle: 0.38 },
  { bone: "R_Upperarm", segment: "rightUpperarm", group: "arm", weight: 0.88, maxAngle: 0.82 },
  { bone: "R_Forearm", segment: "rightForearm", group: "arm", weight: 0.76, maxAngle: 0.92 },
  { bone: "R_Hand", segment: "rightHand", group: "hand", weight: 0.35, maxAngle: 0.38 },
];

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

function axis(axisVector, angle) {
  return new THREE.Quaternion().setFromAxisAngle(axisVector, Number.isFinite(angle) ? angle : 0);
}

function chain(...rotations) {
  const result = new THREE.Quaternion();
  for (const rotation of rotations) result.multiply(rotation);
  return result.normalize();
}

function clampMode(mode) {
  return Math.max(0, Math.min(MOTIONBRICKS_MODES.length - 1, Math.trunc(mode)));
}

function commandMode({ moving, run, style }) {
  if (style === "boxing") return moving ? 10 : 9;
  if (style === "crouch") return moving ? 22 : 4;
  if (style === "zombie") return 24;
  if (style === "stealth") return 18;
  if (style === "injured") return 19;
  if (style === "scared") return 26;
  if (!moving) return 0;
  return run ? 3 : 2;
}

function groupGain(mode, group) {
  if (mode === 0) return 0; // Preserve the authored idle pose exactly.
  if (mode === 9 || mode === 10 || (mode >= 11 && mode <= 16)) {
    if (group === "leg") return 0.06;
    if (group === "torso") return 0.34;
    return group === "arm" ? 0.58 : 0.28;
  }
  if (mode === 22) {
    if (group === "leg") return 0.3;
    if (group === "torso") return 0.34;
    return 0.24;
  }
  if (mode >= 17) {
    if (group === "leg") return 0.2;
    if (group === "torso") return 0.3;
    return group === "arm" ? 0.42 : 0.2;
  }
  if (mode === 3) return group === "leg" ? 0.12 : 0.2;
  return group === "leg" ? 0.08 : 0.15;
}

/**
 * Runtime bridge for the official MotionBricks/GEAR-SONIC kinematic planner.
 *
 * The neural model stays in a local Python process. This class sends compact
 * control requests, buffers the returned 30 fps G1 qpos frames, then retargets
 * the major G1 joints onto the Tripo rig after AnimationMixer sampling.
 */
export class MotionBricksDriver {
  constructor(character, { endpoint = DEFAULT_ENDPOINT } = {}) {
    this.character = character;
    this.endpoint = endpoint.replace(/\/$/, "");
    this.enabled = true;
    this.status = "connecting";
    this.mode = 0;
    this.modeName = MOTIONBRICKS_MODES[0];
    this.latencyMs = 0;
    this.inferMs = 0;
    this.provider = "";
    this.error = "";

    this.frames = [];
    this.playhead = 0;
    this.pending = false;
    this.replanElapsed = 99;
    this.retryElapsed = RETRY_SECONDS;
    this.strength = 0;
    this.seed = 1234;
    this.commandKey = "";
    this.command = { moving: false, run: false, style: "", targetVel: 0 };

    // MuJoCo: X forward, Y left, Z up. Tripo model: X forward, -Z left, Y up.
    this.sourceToModel = axis(AXIS_X, -Math.PI / 2);
    this.modelToSource = this.sourceToModel.clone().invert();
    this.neutralSegments = null;

    this._modelWorld = new THREE.Quaternion();
    this._modelWorldInv = new THREE.Quaternion();
    this._objectWorld = new THREE.Quaternion();
    this._parentModel = new THREE.Quaternion();
    this._desiredLocal = new THREE.Quaternion();
    this._desiredModel = new THREE.Quaternion();
    this._mapped = new THREE.Quaternion();
    this._deltaSource = new THREE.Quaternion();
    this._referenceInv = new THREE.Quaternion();
    this._limited = new THREE.Quaternion();
    this._identity = new THREE.Quaternion();
    this._baseLocal = new THREE.Quaternion();

    character.setOverlay((_bones, ctx) => this.apply(ctx.dt));
  }

  toggle() {
    this.enabled = !this.enabled;
    this.status = this.enabled ? (this.frames.length ? "live" : "connecting") : "disabled";
    this.replanElapsed = 99;
    return this.enabled;
  }

  setCommand({ move, run, style = "" }) {
    const moving = move.lengthSq() > 1e-4;
    const mode = commandMode({ moving, run, style });
    const targetVel = moving ? (run ? 3.8 : 1.7) : 0;
    const nextKey = `${mode}:${targetVel.toFixed(1)}`;
    if (nextKey !== this.commandKey) this.replanElapsed = 99;
    this.commandKey = nextKey;
    this.command = { moving, run, style, targetVel };
    this.mode = clampMode(mode);
    this.modeName = MOTIONBRICKS_MODES[this.mode];
  }

  apply(dt) {
    this.retryElapsed += dt;
    this.replanElapsed += dt;
    const targetStrength = this.enabled && this.frames.length && this.neutralSegments ? 1 : 0;
    this.strength = THREE.MathUtils.damp(this.strength, targetStrength, 10, dt);

    if (this.enabled) {
      const interval = this.command.run ? 0.32 : 0.72;
      if (!this.pending && this.replanElapsed >= interval && this.retryElapsed >= RETRY_SECONDS) {
        this.requestFrames();
      }
    }

    if (!this.frames.length || this.strength < 0.002) return;
    this.playhead = Math.min(this.playhead + dt * PLANNER_FPS, Math.max(0, this.frames.length - 1.001));
    const i0 = Math.floor(this.playhead);
    const i1 = Math.min(i0 + 1, this.frames.length - 1);
    const alpha = this.playhead - i0;
    const qpos = this.interpolateQpos(this.frames[i0], this.frames[i1], alpha);
    this.applyQpos(qpos, this.strength);
  }

  getModelQuaternion(object, target) {
    this.character.model.getWorldQuaternion(this._modelWorld);
    this._modelWorldInv.copy(this._modelWorld).invert();
    object.getWorldQuaternion(this._objectWorld);
    return target.copy(this._modelWorldInv).multiply(this._objectWorld).normalize();
  }

  interpolateQpos(a, b, alpha) {
    const out = new Array(36);
    for (let i = 0; i < 36; i += 1) out[i] = THREE.MathUtils.lerp(a[i], b[i], alpha);
    const root = new THREE.Quaternion(out[4], out[5], out[6], out[3]).normalize();
    out[3] = root.w;
    out[4] = root.x;
    out[5] = root.y;
    out[6] = root.z;
    return out;
  }

  sourceSegments(qpos) {
    const root = new THREE.Quaternion(qpos[4], qpos[5], qpos[6], qpos[3]).normalize();
    const yaw = Math.atan2(
      2 * (root.w * root.z + root.x * root.y),
      1 - 2 * (root.y * root.y + root.z * root.z)
    );
    const unheading = axis(AXIS_Z, -yaw);
    const canonical = (rotation) => unheading.clone().multiply(rotation).normalize();

    const leftThigh = chain(
      root,
      axis(AXIS_Y, qpos[J.L_HIP_PITCH]),
      axis(AXIS_X, qpos[J.L_HIP_ROLL]),
      axis(AXIS_Z, qpos[J.L_HIP_YAW])
    );
    const leftCalf = chain(leftThigh, axis(AXIS_Y, qpos[J.L_KNEE]));
    const leftFoot = chain(
      leftCalf,
      axis(AXIS_Y, qpos[J.L_ANKLE_PITCH]),
      axis(AXIS_X, qpos[J.L_ANKLE_ROLL])
    );

    const rightThigh = chain(
      root,
      axis(AXIS_Y, qpos[J.R_HIP_PITCH]),
      axis(AXIS_X, qpos[J.R_HIP_ROLL]),
      axis(AXIS_Z, qpos[J.R_HIP_YAW])
    );
    const rightCalf = chain(rightThigh, axis(AXIS_Y, qpos[J.R_KNEE]));
    const rightFoot = chain(
      rightCalf,
      axis(AXIS_Y, qpos[J.R_ANKLE_PITCH]),
      axis(AXIS_X, qpos[J.R_ANKLE_ROLL])
    );

    const torso = chain(
      root,
      axis(AXIS_Z, qpos[J.WAIST_YAW]),
      axis(AXIS_X, qpos[J.WAIST_ROLL]),
      axis(AXIS_Y, qpos[J.WAIST_PITCH])
    );
    const leftUpperarm = chain(
      torso,
      axis(AXIS_Y, qpos[J.L_SHOULDER_PITCH]),
      axis(AXIS_X, qpos[J.L_SHOULDER_ROLL]),
      axis(AXIS_Z, qpos[J.L_SHOULDER_YAW])
    );
    const leftForearm = chain(leftUpperarm, axis(AXIS_Y, qpos[J.L_ELBOW]));
    const leftHand = chain(
      leftForearm,
      axis(AXIS_X, qpos[J.L_WRIST_ROLL]),
      axis(AXIS_Y, qpos[J.L_WRIST_PITCH]),
      axis(AXIS_Z, qpos[J.L_WRIST_YAW])
    );
    const rightUpperarm = chain(
      torso,
      axis(AXIS_Y, qpos[J.R_SHOULDER_PITCH]),
      axis(AXIS_X, qpos[J.R_SHOULDER_ROLL]),
      axis(AXIS_Z, qpos[J.R_SHOULDER_YAW])
    );
    const rightForearm = chain(rightUpperarm, axis(AXIS_Y, qpos[J.R_ELBOW]));
    const rightHand = chain(
      rightForearm,
      axis(AXIS_X, qpos[J.R_WRIST_ROLL]),
      axis(AXIS_Y, qpos[J.R_WRIST_PITCH]),
      axis(AXIS_Z, qpos[J.R_WRIST_YAW])
    );

    return {
      root: canonical(root),
      leftThigh: canonical(leftThigh),
      leftCalf: canonical(leftCalf),
      leftFoot: canonical(leftFoot),
      rightThigh: canonical(rightThigh),
      rightCalf: canonical(rightCalf),
      rightFoot: canonical(rightFoot),
      torso: canonical(torso),
      leftUpperarm: canonical(leftUpperarm),
      leftForearm: canonical(leftForearm),
      leftHand: canonical(leftHand),
      rightUpperarm: canonical(rightUpperarm),
      rightForearm: canonical(rightForearm),
      rightHand: canonical(rightHand),
    };
  }

  applyQpos(qpos, strength) {
    if (!this.neutralSegments) return;
    const segments = this.sourceSegments(qpos);
    const baseModels = new Map();
    const baseLocals = new Map();
    this.character.model.updateWorldMatrix(true, true);
    for (const { bone: boneName } of RETARGET_ORDER) {
      const bone = this.character.bones.get(boneName);
      if (!bone) continue;
      baseModels.set(boneName, this.getModelQuaternion(bone, new THREE.Quaternion()));
      baseLocals.set(boneName, bone.quaternion.clone());
    }

    for (const { bone: boneName, segment: segmentName, group, weight, maxAngle } of RETARGET_ORDER) {
      const bone = this.character.bones.get(boneName);
      const baseModel = baseModels.get(boneName);
      const reference = this.neutralSegments[segmentName];
      if (!bone || !baseModel || !reference || !bone.parent) continue;

      // World/model-space delta from the settled G1 standing pose. Applying a
      // delta (rather than the G1's absolute link orientation) is the key to
      // preserving the target rig's own A-pose and bone-roll conventions.
      this._referenceInv.copy(reference).invert();
      this._deltaSource.copy(segments[segmentName]).multiply(this._referenceInv).normalize();
      const angle = this._identity.angleTo(this._deltaSource);
      this._limited.copy(this._identity);
      if (angle > 1e-5) this._limited.slerp(this._deltaSource, Math.min(1, maxAngle / angle));

      this._mapped
        .copy(this.sourceToModel)
        .multiply(this._limited)
        .multiply(this.modelToSource)
        .normalize();
      this._desiredModel.copy(this._mapped).multiply(baseModel).normalize();
      this.getModelQuaternion(bone.parent, this._parentModel);
      this._desiredLocal.copy(this._parentModel).invert().multiply(this._desiredModel).normalize();
      this._baseLocal.copy(baseLocals.get(boneName));
      const blend = THREE.MathUtils.clamp(strength * weight * groupGain(this.mode, group), 0, 0.62);
      bone.quaternion.slerpQuaternions(this._baseLocal, this._desiredLocal, blend);
      bone.updateWorldMatrix(false, true);
    }
  }

  currentContext() {
    if (!this.frames.length) return null;
    const center = Math.floor(this.playhead);
    const context = [];
    for (let offset = -3; offset <= 0; offset += 1) {
      const index = Math.max(0, Math.min(this.frames.length - 1, center + offset));
      context.push(this.frames[index]);
    }
    return context;
  }

  async requestFrames() {
    this.pending = true;
    this.replanElapsed = 0;
    const started = performance.now();
    const payload = {
      mode: this.mode,
      targetVel: this.command.targetVel,
      movementDirection: [1, 0, 0],
      facingDirection: [1, 0, 0],
      randomSeed: this.seed++,
    };
    const context = this.currentContext();
    if (context) payload.context = context;

    try {
      const response = await fetch(`${this.endpoint}/motion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const result = await response.json();
      if (!Array.isArray(result.frames) || result.frames.length < 4) {
        throw new Error("planner returned no usable frames");
      }
      this.frames = result.frames;
      if (Array.isArray(result.neutralQpos) && result.neutralQpos.length === 36) {
        this.neutralSegments = this.sourceSegments(result.neutralQpos);
      }
      this.playhead = 0;
      this.status = "live";
      this.latencyMs = performance.now() - started;
      this.inferMs = result.inferMs || 0;
      this.provider = result.provider || "";
      this.error = "";
      this.retryElapsed = RETRY_SECONDS;
    } catch (error) {
      this.status = "offline";
      this.error = error?.message || String(error);
      this.retryElapsed = 0;
    } finally {
      this.pending = false;
    }
  }
}
