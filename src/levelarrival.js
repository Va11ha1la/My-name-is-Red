import * as THREE from "three";

/*
 * 新关卡建立镜头。
 *
 * 这些不是用场地半径套公式算出来的“八张全景图”。每一项都对应概念图的一种
 * 构图：低机位正面、斜向长焦、桥端广角、前景压石……镜头只在末段共同交接到
 * FollowCamera，开场机位和运动路径彼此独立。
 *
 * 坐标是相对场景原点的世界坐标。walkFrom / walkTo 同时决定角色入场步线；
 * 若上一关以摩托结束，主循环会传 onBike=true，此时保留终点站位、不播放 walk。
 */
const SHOTS = Object.freeze({
  arena: {
    // 图二：镜头贴近地面朝红环上缘仰拍，人物从环前正面走入；第一关另行隐藏武器。
    camera: [1.7, 0.42, 1.45],
    look: [-1.25, 2.65, -7.3],
    controlA: [1.7, 0.55, 1.55],
    controlB: [2.25, 3.25, 4.15],
    fov: 48,
    hold: 0.32,
    walkFrom: [0, 0, -1.8],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  torii: {
    // 鸟居列从左前方切入，钟与月亮落在纵深另一侧。
    camera: [8.5, 3.55, 9.5],
    look: [-3.2, 2.45, -5.2],
    controlA: [8.8, 4.0, 9.8],
    controlB: [6.8, 5.4, 5.0],
    fov: 50,
    hold: 0.20,
    walkFrom: [0.8, 0, -3.4],
    walkTo: [0, 0, 0],
    walkYaw: -0.23,
  },
  bridge: {
    // 从桥的一端斜看整条断桥，让桥面形成概念图中的强对角透视。
    camera: [-18.0, 6.7, 10.5],
    look: [2.5, 1.35, -0.4],
    controlA: [-18.5, 7.1, 10.8],
    controlB: [-10.0, 7.0, 6.2],
    fov: 49,
    hold: 0.19,
    walkFrom: [-3.6, 0, -0.8],
    walkTo: [0, 0, 0],
    walkYaw: Math.PI / 2,
  },
  garden: {
    // 枯山水的巨石必须压在前景，不能抬成沙盘俯拍。
    camera: [0.8, 2.85, 11.5],
    look: [-0.7, 1.45, -4.2],
    controlA: [0.5, 3.2, 11.8],
    controlB: [-3.6, 5.2, 6.8],
    fov: 51,
    hold: 0.22,
    walkFrom: [0, 0, -3.0],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  snowfield: {
    // 近地正面轴线：碑林分列两侧，红日压住地平线。
    camera: [0.0, 4.1, 21.5],
    look: [0.0, 8.0, -15.0],
    controlA: [-1.4, 4.8, 18.0],
    controlB: [-4.8, 6.1, 7.0],
    fov: 52,
    hold: 0.24,
    walkFrom: [0, 0, -3.5],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  belfry: {
    // 舞台式中景：两侧齿轮夹出中央钟楼，不做场地鸟瞰。
    camera: [0.7, 8.5, 23.5],
    look: [0.0, 3.6, -2.8],
    controlA: [2.5, 9.3, 20.0],
    controlB: [5.8, 7.2, 8.2],
    fov: 46,
    hold: 0.20,
    walkFrom: [0, 0, -3.1],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  expanse: {
    // 加长场地从断墙间贴地望入，不把空台面摊成一张俯视地图。
    camera: [4.0, 3.2, 9.5],
    look: [-1.0, 1.3, -6.0],
    controlA: [4.2, 3.6, 9.8],
    controlB: [5.0, 5.8, 6.5],
    fov: 48,
    hold: 0.20,
    walkFrom: [0, 0, -3.4],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  altar: {
    // 环形阶梯祭坛的正面对称构图，前景坡道只从一侧切入。
    camera: [-5.0, 9.2, 23.0],
    look: [0.0, 2.2, -1.8],
    controlA: [-5.2, 9.8, 20.0],
    controlB: [-6.0, 7.2, 8.0],
    fov: 47,
    hold: 0.21,
    walkFrom: [0, 0, -3.2],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  bones: {
    // 肋骨是镜框、巨兽头骨是消失点；低机位沿中轴穿进去。
    camera: [0.0, 4.4, 28.0],
    look: [0.0, 2.9, -8.0],
    controlA: [1.2, 4.8, 25.0],
    controlB: [5.0, 6.0, 7.0],
    fov: 38,
    hold: 0.23,
    walkFrom: [0, 0, -3.2],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
  highway: {
    // 人形从机道深处走向镜头；巨兽留在镜头背后，避免进场首帧只剩一张巨脸。
    camera: [4.5, 2.8, 8.5],
    look: [0.0, 1.2, -0.5],
    controlA: [4.5, 3.1, 8.7],
    controlB: [2.0, 4.5, 4.2],
    fov: 50,
    hold: 0.17,
    walkFrom: [0, 0, -3.6],
    walkTo: [0, 0, 0],
    walkYaw: 0,
  },
});

const FALLBACK = SHOTS.arena;
const clamp01 = (x) => THREE.MathUtils.clamp(x, 0, 1);
const smoother = (x) => {
  const t = clamp01(x);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

function setVector(out, value) {
  return out.set(value[0], value[1], value[2]);
}

function cubic(out, a, b, c, d, t) {
  const s = 1 - t;
  return out.set(0, 0, 0)
    .addScaledVector(a, s * s * s)
    .addScaledVector(b, 3 * s * s * t)
    .addScaledVector(c, 3 * s * t * t)
    .addScaledVector(d, t * t * t);
}

/** 关卡开场的玩法策略集中在这里，避免主循环和建立镜头各自猜一次。 */
export function arrivalPolicyFor({ level = null, stageId = "", freeRoam = false } = {}) {
  const bossLevel = !freeRoam && level?.kind === "boss";
  const staticBridgeArrival = stageId === "bridge";
  return Object.freeze({
    bossLevel,
    walkCharacter: !staticBridgeArrival && !bossLevel,
    hideCharacter: bossLevel,
    useIsometric: !bossLevel,
  });
}

export class LevelArrival {
  constructor() {
    this.playing = false;
    this.walking = false;
    this.onBike = false;
    this.time = 0;
    this.duration = 7.4;
    this.token = null;
    this.stageId = null;
    this.stage = null;
    this.character = null;
    this.follow = null;
    this.camera = null;
    this.shot = null;
    this.wasLocked = false;
    this.hiddenCharacter = null;
    this.hiddenCharacterWasVisible = true;
    this.callbacks = [];

    this.start = new THREE.Vector3();
    this.controlA = new THREE.Vector3();
    this.controlB = new THREE.Vector3();
    this.end = new THREE.Vector3();
    this.startLook = new THREE.Vector3();
    this.endLook = new THREE.Vector3();
    this.position = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.walkFrom = new THREE.Vector3();
    this.walkTo = new THREE.Vector3();
    this.savedPosition = new THREE.Vector3();
    this.savedQuaternion = new THREE.Quaternion();
    this.endQuaternion = new THREE.Quaternion();
    this.startFov = 46;
    this.endFov = 52;
  }

  begin({
    stage,
    character,
    follow,
    token,
    onBike = false,
    walkCharacter = true,
    hideCharacter = false,
  }) {
    if (!stage || !character || !follow?.camera) return false;
    if (token != null && token === this.token && this.playing) return false;

    this.cancel(false);
    this.token = token ?? Symbol("level-arrival");
    this.stageId = stage.spec?.id ?? "unknown";
    this.stage = stage;
    this.character = character;
    this.follow = follow;
    this.camera = follow.camera;
    this.shot = SHOTS[this.stageId] ?? FALLBACK;
    this.onBike = Boolean(onBike);
    this.walking = !this.onBike && Boolean(walkCharacter);
    this.time = 0;
    const previewArrival = typeof location !== "undefined"
      && new URLSearchParams(location.search).has("arrivalPreview");
    this.duration = (typeof navigator !== "undefined" && navigator.webdriver && !previewArrival)
      ? 0.08
      : 7.4;
    this.playing = true;

    setVector(this.start, this.shot.camera);
    setVector(this.startLook, this.shot.look);
    setVector(this.controlA, this.shot.controlA);
    setVector(this.controlB, this.shot.controlB);
    setVector(this.walkFrom, this.shot.walkFrom);
    setVector(this.walkTo, this.shot.walkTo);

    character.velocity.set(0, 0, 0);
    character.setRootLift(0);
    character.yaw = this.shot.walkYaw ?? 0;
    character.root.rotation.y = character.yaw + character.modelYawOffset;
    if (this.walking) character.position.copy(this.walkFrom);
    else character.position.copy(this.walkTo);
    character.setGroundHeight(stage.groundHeightRaw(character.position.x, character.position.z));

    /* Boss 建立镜头只展示场景和 Boss，不让玩家模型从画面中央穿过。
       显隐由 LevelArrival 自己持有，确保正常收尾和中途切关都会恢复。 */
    if (!this.onBike && hideCharacter && character.root) {
      this.hiddenCharacter = character;
      this.hiddenCharacterWasVisible = character.root.visible;
      character.root.visible = false;
    }

    // 先让正式相机按最终站位求出交接姿态，再将镜头放回本关的概念图机位。
    follow.snapForArrival(this.walkTo, Math.PI);
    this.end.copy(this.camera.position);
    this.endQuaternion.copy(this.camera.quaternion);
    this.endFov = this.camera.fov;
    this.endLook.set(this.walkTo.x, this.walkTo.y + 1.35, this.walkTo.z);
    this.wasLocked = follow.locked;

    this.startFov = this.shot.fov ?? 46;
    this.camera.position.copy(this.start);
    this.camera.lookAt(this.startLook);
    this.camera.fov = this.startFov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    return true;
  }

  /* Boss 在建立镜头期间锁定时，重新采一次真实玩法交接机位。 */
  #refreshEndPose() {
    if (!this.playing || this.wasLocked === this.follow.locked) return;
    this.wasLocked = this.follow.locked;
    this.savedPosition.copy(this.camera.position);
    this.savedQuaternion.copy(this.camera.quaternion);
    const savedFov = this.camera.fov;
    this.follow.snapForArrival(this.walkTo, Math.PI);
    this.end.copy(this.camera.position);
    this.endQuaternion.copy(this.camera.quaternion);
    this.endFov = this.camera.fov;
    this.camera.position.copy(this.savedPosition);
    this.camera.quaternion.copy(this.savedQuaternion);
    this.camera.fov = savedFov;
    this.camera.updateProjectionMatrix();
  }

  update(dt) {
    if (!this.playing) return false;
    this.#refreshEndPose();
    this.time += Math.max(0, dt);
    const raw = clamp01(this.time / this.duration);
    const hold = this.shot.hold ?? 0.2;
    const cameraT = smoother((raw - hold) / (1 - hold));
    cubic(this.position, this.start, this.controlA, this.controlB, this.end, cameraT);
    this.look.lerpVectors(this.startLook, this.endLook, smoother((raw - hold * 0.8) / 0.74));

    if (this.walking) {
      // 动画和位移从同一帧起步，避免先播 walk、角色却在原地踏步。
      const walkT = clamp01(raw / 0.78);
      this.character.position.lerpVectors(this.walkFrom, this.walkTo, walkT);
      this.character.setGroundHeight(this.stage.groundHeightRaw(
        this.character.position.x,
        this.character.position.z
      ));
      this.walking = walkT < 0.999;
    }

    this.camera.position.copy(this.position);
    this.camera.lookAt(this.look);
    this.camera.fov = raw < 0.76
      ? THREE.MathUtils.lerp(this.startFov, 43, smoother(raw / 0.76))
      : THREE.MathUtils.lerp(43, this.endFov, smoother((raw - 0.76) / 0.24));
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    if (raw < 1) return true;
    this.character.position.copy(this.walkTo);
    this.character.setGroundHeight(this.stage.groundHeightRaw(this.walkTo.x, this.walkTo.z));
    this.character.velocity.set(0, 0, 0);
    this.walking = false;
    this.camera.position.copy(this.end);
    this.camera.quaternion.copy(this.endQuaternion);
    this.camera.fov = this.endFov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    this.playing = false;
    this.#restoreCharacterVisibility();
    const callbacks = this.callbacks.splice(0);
    for (const callback of callbacks) callback();
    return false;
  }

  after(callback) {
    if (typeof callback !== "function") return;
    if (this.playing) this.callbacks.push(callback);
    else callback();
  }

  cancel(snap = false) {
    if (snap && this.playing && this.camera) {
      if (this.character && this.stage) {
        this.character.position.copy(this.walkTo);
        this.character.setGroundHeight(this.stage.groundHeightRaw(this.walkTo.x, this.walkTo.z));
        this.character.velocity.set(0, 0, 0);
      }
      this.camera.position.copy(this.end);
      this.camera.quaternion.copy(this.endQuaternion);
      this.camera.fov = this.endFov;
      this.camera.updateProjectionMatrix();
    }
    this.playing = false;
    this.walking = false;
    this.#restoreCharacterVisibility();
    this.callbacks.length = 0;
  }

  #restoreCharacterVisibility() {
    if (!this.hiddenCharacter?.root) return;
    this.hiddenCharacter.root.visible = this.hiddenCharacterWasVisible;
    this.hiddenCharacter = null;
  }

  get progress() {
    return this.duration > 0 ? clamp01(this.time / this.duration) : 1;
  }
}
