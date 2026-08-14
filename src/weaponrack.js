import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { ARSENAL, BY_KEY, HAND_WEAPONS, BIKE_WEAPONS, ArsenalPiece, gripPoseFor } from "./arsenal.js";

/**
 * 武器架：管住"当前装备哪件、挂在哪、部署到什么程度"。
 *
 * ── 和 weapon.js 的关系 ──
 * weapon.js 是**单件**武器的骨骼挂载实现（socket→align→网格、背手切换、
 * 父链缩放补偿），那些经验全部有效，这里复用同一套结构。
 * 但它假设"只有一把剑、永远在那儿"，加不进"五件里选一件、还有两件挂在车上"。
 * 所以 WeaponRack 管**选择和部署**，ArsenalPiece 管单件的摆正和动画。
 *
 * ── 三个插槽 ──
 *   背       未出鞘的手持武器
 *   手       出鞘的手持武器（攻击时）
 *   车       摩托形态的浮游炮 / 炮台
 *
 * ── 部署动画是可逆的 ──
 * 每件武器一条一次性动画，正放 = 展开、倒放 = 收回。所以这里只需要维护
 * 一个 0~1 的 deploy 值并阻尼推进，不需要两条动画或两个状态机。
 * 折叠武器（朱雀戟）手里保持收纳态，出招才展开；背上永远折着。
 *
 * ── 千刃是特例：oneShot ──
 * 碎裂重组的首尾都是完整的刀，中段才散开。它不是"展开后停在那儿"的姿态，
 * 而是一次性的招式演出。所以它走独立的 burst 计时，播完自动回到握持态。
 */

/** 背上插槽的姿态意图，写在**角色坐标系**（+X 前 / +Y 上 / +Z 右）。
 *  和 weapon.js 用同一组数：那边实拍调过，斜挎在背后、柄在右肩上方。 */
const BACK_BLADE_DIR = new THREE.Vector3(-0.15, -0.86, -0.49);
const BACK_OFFSET = new THREE.Vector3(-0.12, 0.02, 0.10);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
// 复用的临时四元数：握姿每帧都可能重算，不在循环里 new
const _qTilt = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _aimOrigin = new THREE.Vector3();
const _aimWorld = new THREE.Vector3();
const _aimLocal = new THREE.Vector3();
const _aimParentQ = new THREE.Quaternion();
const _aimWantQ = new THREE.Quaternion();

const DEPLOY_RATE = 3.4;    // 部署/收回速度（每秒推进多少 deploy 值）

export class WeaponRack {
  constructor(scene) {
    this.scene = scene;
    this.pieces = new Map();
    this.loader = new GLTFLoader();
    this.ready = false;

    this.handKey = "qianren";     // 当前手持
    this.bikeKey = "fuyou";       // 当前车载
    this.wantHand = false;        // 玩法层：现在该不该握在手里
    this.blend = 0;               // 0 背上 1 手上
    this.burst = 0;               // 千刃碎裂演出的剩余时间
    this.bikeActive = false;      // 车载武器是否已部署

    this.backBone = null;
    this.handBone = null;
    this.modelQuat = new THREE.Quaternion();
    this._parentScale = new Map();

    /* 车载武器挂在自己的容器上，由 main 每帧同步到车的位置 ——
     * 不挂到骨骼上：摩托形态下活体角色是隐藏的，骨骼不再被动画驱动。 */
    this.bikeMount = new THREE.Group();
    this.bikeMount.name = "bike-weapon-mount";
    this.bikeMount.visible = false;
    scene.add(this.bikeMount);
    this.droneOrbit = 0;
  }

  async load() {
    const list = await Promise.all(
      ARSENAL.map(async (spec) => {
        const piece = new ArsenalPiece(spec);
        const ok = await piece.load(this.loader);
        return ok ? piece : null;
      })
    );
    for (const piece of list) {
      if (!piece) continue;
      this.pieces.set(piece.spec.key, piece);
      if (piece.spec.slot === "bike") {
        /* 浮游炮有四门：克隆三份。用 Object3D.clone() 是安全的 ——
         * 这些是**静态网格**不是 SkinnedMesh，没有共享骨架的问题
         * （enemy.js 那条"必须用 SkeletonUtils"的规矩只针对蒙皮网格）。
         * 但动画得各克隆一个 mixer，否则四门同步得像广播体操。 */
        piece.clones = [];
        const n = piece.spec.count ?? 1;
        for (let i = 1; i < n; i += 1) {
          const copy = piece.root.clone(true);
          const mixer = new THREE.AnimationMixer(copy);
          let action = null;
          if (piece.clip) {
            action = mixer.clipAction(piece.clip);
            action.setLoop(THREE.LoopOnce, 1);
            action.clampWhenFinished = true;
            action.play();
            action.paused = true;
          }
          piece.clones.push({ root: copy, mixer, action });
          this.bikeMount.add(copy);
        }
        this.bikeMount.add(piece.root);
      } else {
        piece.root.visible = false;
        this.scene.add(piece.root);
      }
    }
    this.ready = this.pieces.size > 0;
    console.info(
      `[rack] 武器库就绪：${[...this.pieces.keys()].join(" / ")}` +
        `（手持 ${HAND_WEAPONS.length} · 车载 ${BIKE_WEAPONS.length}）`
    );
    return this.ready;
  }

  get hand() {
    return this.pieces.get(this.handKey) ?? null;
  }

  get bike() {
    return this.pieces.get(this.bikeKey) ?? null;
  }

  /** 绑定骨骼。和 weapon.js 一样用实际骨名 Spine02 / R_Hand，不猜 */
  attach(character) {
    if (!character) return false;
    const bones = character.bones;
    this.backBone = bones.get("Spine02") ?? bones.get("Spine01") ?? null;
    this.handBone = bones.get("R_Hand") ?? null;
    character.model.updateWorldMatrix(true, false);
    this.modelQuat = character.model.getWorldQuaternion(new THREE.Quaternion());
    if (!this.backBone || !this.handBone) {
      console.warn(`[rack] 缺骨骼 back=${this.backBone?.name ?? "无"} hand=${this.handBone?.name ?? "无"}`);
      return false;
    }
    this.#poseHand(0);
    return true;
  }

  /** 切换手持武器。返回新武器的定义 */
  cycleHand(dir = 1) {
    const list = HAND_WEAPONS;
    const at = list.findIndex((w) => w.key === this.handKey);
    const next = list[(at + dir + list.length) % list.length];
    return this.selectHand(next.key);
  }

  selectHand(key) {
    if (!BY_KEY.has(key) || key === this.handKey) return BY_KEY.get(this.handKey);
    const old = this.pieces.get(this.handKey);
    if (old) {
      old.setBladeHeld(false, 0);
      old.root.visible = false;
      old.setDeploy(0);
    }
    this.handKey = key;
    this.burst = 0;
    const piece = this.hand;
    if (piece) {
      piece.root.visible = true;
      piece.setDeploy(0);
      // 换武器要重新算缩放：不同武器目标长度不同，而父骨骼可能也换了
      this._parentScale.clear();
      this.#poseHand(this.blend, true);
    }
    console.info(`[rack] 手持 → ${BY_KEY.get(key).label}`);
    return BY_KEY.get(key);
  }

  selectBike(key) {
    if (!BY_KEY.has(key) || key === this.bikeKey) return BY_KEY.get(this.bikeKey);
    const old = this.pieces.get(this.bikeKey);
    if (old) {
      old.root.visible = false;
      for (const c of old.clones ?? []) c.root.visible = false;
    }
    this.bikeKey = key;
    const piece = this.bike;
    if (piece) {
      piece.root.visible = true;
      for (const c of piece.clones ?? []) c.root.visible = true;
    }
    console.info(`[rack] 车载 → ${BY_KEY.get(key).label}`);
    return BY_KEY.get(key);
  }

  cycleBike(dir = 1) {
    const list = BIKE_WEAPONS;
    const at = list.findIndex((w) => w.key === this.bikeKey);
    return this.selectBike(list[(at + dir + list.length) % list.length].key);
  }

  /** 触发千刃的碎裂演出。只对 oneShot 武器有意义 */
  triggerBurst() {
    const piece = this.hand;
    if (!piece?.spec.oneShot || !piece.clip) return false;
    this.burst = piece.clip.duration;
    return true;
  }

  /**
   * 每帧推进。
   * @param inHand     玩法层判断"现在该握在手里吗"
   * @param riding     是否摩托形态
   * @param attacking  这一帧是不是正在出招（折叠武器只在这时展开）
   * @param glowing    是否进入真正的挥刃窗口（只在这段点亮刃缘）
   * @param bladeFx    当前招式的刃光颜色与亮度
   */
  update(dt, {
    inHand = false, riding = false, attacking = false, glowing = false, bladeFx = null,
  } = {}) {
    if (!this.ready) return;
    this.wantHand = inHand;

    // ── 手持 ──
    const hand = this.hand;
    if (hand) {
      // 摩托形态下手持武器整个隐掉：活体角色都藏起来了，剑浮在空中没有道理
      hand.root.visible = !riding;
      if (!riding && this.backBone) {
        const target = inHand ? 1 : 0;
        const k = 1 - Math.exp(-14 * dt);
        const next = this.blend + (target - this.blend) * k;
        const crossed = (this.blend > 0.5) !== (next > 0.5);
        if (crossed || Math.abs(next - target) > 1e-3) this.#poseHand(next);
        else this.blend = next;

        if (hand.spec.oneShot) {
          /* 碎裂：整条动画一次性播完，deploy 值跟着**时间**走而不是跟状态走。
           * 播完自动归零回到完整的刀。 */
          if (this.burst > 0) {
            this.burst = Math.max(0, this.burst - dt);
            const played = hand.clip.duration - this.burst;
            hand.setDeploy(played / hand.clip.duration);
          } else if (hand.deployT !== 0) {
            hand.setDeploy(0);
          }
        } else {
          /* 近战折叠武器（朱雀戟）：手里保持折叠，出招才展开。
           * 远程（贯日）端起来就该滑出枪管，不能跟戟共用这条规矩。 */
          const foldingMelee = hand.spec.kind === "melee";
          const want = inHand && (!foldingMelee || attacking) ? 1 : 0;
          if (hand.deployT !== want) {
            const step = DEPLOY_RATE * dt;
            hand.setDeploy(
              hand.deployT + THREE.MathUtils.clamp(want - hand.deployT, -step, step)
            );
          }
        }
      }
      /* 刃缘只在真正挥刀时亮。握持是机械本体，攻击窗口才出现能量刃与拖尾。 */
      const glow = !riding && inHand && this.blend > 0.5 && glowing;
      hand.setBladeHeld(glow, dt, bladeFx);
    }

    // ── 车载 ──
    this.bikeMount.visible = riding;
    const bikePiece = this.bike;
    if (bikePiece) {
      const want = riding ? 1 : 0;
      if (bikePiece.deployT !== want) {
        const step = DEPLOY_RATE * dt;
        const nextT = bikePiece.deployT + THREE.MathUtils.clamp(want - bikePiece.deployT, -step, step);
        bikePiece.setDeploy(nextT);
        for (const c of bikePiece.clones ?? []) {
          if (!c.action) continue;
          c.action.time = nextT * bikePiece.clip.duration;
          c.mixer.update(0);
        }
      }
      this.bikeActive = bikePiece.deployT > 0.85;
    }
  }

  /**
   * 把车载武器同步到车上。
   * @param position 车的世界位置
   * @param yaw      车的朝向
   * @param scale    角色/车的缩放（modelScale）
   */
  placeOnBike(position, yaw, scale, dt) {
    if (!this.bikeMount.visible) return;
    this.bikeMount.position.copy(position);
    this.bikeMount.rotation.y = yaw;
    this.bikeMount.scale.setScalar(scale);

    const piece = this.bike;
    if (!piece) return;

    if (piece.spec.kind === "drone") {
      /* 浮游炮：绕车环绕。**在车的局部空间里排布**，所以 bikeMount 已经
       * 带着车的朝向了，这里只管相对位置 —— 车转弯时炮阵自然跟着转。
       *
       * 注意这里的数会再乘一道 modelScale（1.804）：r=0.62 实测在世界里是
       * 1.12m，而车全长才 1.5m —— 四门炮绕在车**外面**转，读起来不像挂载
       * 武器，像四个跟着你飞的独立单位。收到 0.34（世界 0.61m）贴着车身走。 */
      this.droneOrbit += dt * 1.15;
      const all = [piece.root, ...(piece.clones ?? []).map((c) => c.root)];
      const n = all.length;
      for (let i = 0; i < n; i += 1) {
        const a = this.droneOrbit + (Math.PI * 2 * i) / n;
        const r = 0.34;
        all[i].position.set(Math.cos(a) * r, 0.46 + Math.sin(a * 2) * 0.05, Math.sin(a) * r);
        // 炮口朝车头（局部 +X 是车头，见 transform.js）
        all[i].rotation.y = -a;
      }
    } else {
      // 炮台：架在车尾上方，压低一点免得挡住骑手视线
      piece.root.position.set(-0.30, 0.46, 0);
      piece.root.rotation.y = 0;
    }
  }

  /** 手持武器的刀刃两端，给刀光拖尾 */
  bladeEnds(base, tip) {
    const hand = this.hand;
    if (!hand || hand.spec.kind === "ranged") return null;
    return hand.bladeEnds(base, tip);
  }

  /** 远程武器的枪口世界位置 + 朝向。给弹道用 */
  muzzle(out = new THREE.Vector3(), dirOut = new THREE.Vector3()) {
    const hand = this.hand;
    if (!hand?.spec.ranged || !hand.align) return null;
    /* 武器的统一约定存在 align 空间：握点为原点、枪口沿 +X。
       oriented 是把原 GLB 主轴转进这套约定的内部校准层；从 oriented 自己的局部
       +X 取方向等于把校准旋转重复算了一次，会得到近乎垂直的假枪口。 */
    hand.align.updateWorldMatrix(true, false);
    out.set(hand.rawLength ?? 1, 0, 0).applyMatrix4(hand.align.matrixWorld);
    hand.align.getWorldPosition(dirOut);
    dirOut.subVectors(out, dirOut).normalize();
    return { position: out, direction: dirOut };
  }

  /**
   * 让远程武器的真实长轴指向目标。骨骼叠层负责把上身摆成射击姿态，这里再把枪身
   * 收到最后几度，避免“手看着在瞄准，子弹却从枪管侧面飞出去”。
   */
  aimAt(worldTarget, dt = 1 / 60) {
    const hand = this.hand;
    if (!hand?.spec.ranged || !hand.oriented || this.blend <= 0.5 || !hand.root.parent) {
      return false;
    }
    hand.root.parent.updateWorldMatrix(true, false);
    hand.oriented.getWorldPosition(_aimOrigin);
    _aimWorld.copy(worldTarget).sub(_aimOrigin);
    if (_aimWorld.lengthSq() < 1e-6) return false;
    _aimWorld.normalize();
    hand.root.parent.getWorldQuaternion(_aimParentQ).invert();
    _aimLocal.copy(_aimWorld).applyQuaternion(_aimParentQ).normalize();
    _aimWantQ.setFromUnitVectors(AXIS_X, _aimLocal);
    /* #poseHand 在武器尚未完全入手时每帧都会重写一次握姿。如果这里继续从那份
       握姿做小比例 slerp，枪管永远只能追到目标方向的三分之一，视觉上就会垂向
       地面。目标与手骨本身都已经由上层平滑，直接写闭环结果反而连续且准确。 */
    hand.root.quaternion.copy(_aimWantQ);
    hand.root.updateWorldMatrix(true, true);
    return true;
  }

  /** 车载武器的开火点（多门就轮流） */
  bikeMuzzles(list = []) {
    list.length = 0;
    const piece = this.bike;
    if (!piece || !this.bikeActive) return list;
    const all = [piece.root, ...(piece.clones ?? []).map((c) => c.root)];
    for (const node of all) {
      const p = new THREE.Vector3();
      node.getWorldPosition(p);
      list.push(p);
    }
    return list;
  }

  #toBoneSpace(bone, vecInModel, asPosition) {
    bone.updateWorldMatrix(true, false);
    const boneQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const v = new THREE.Vector3()
      .copy(vecInModel)
      .applyQuaternion(this.modelQuat)
      .applyQuaternion(boneQ.invert());
    if (asPosition) v.multiplyScalar(this._parentScale.get(bone) ?? 1);
    return v;
  }

  /**
   * 手持武器的姿态。blend 0 = 背上，1 = 手上。
   *
   * 挂父节点这件事**只在这里做**。weapon.js 踩过的坑：attach() 里先 add 了
   * 一次，于是这里的"父节点变了"分支判为假，整个分支被跳过 —— 而缩放补偿
   * 就写在那个分支里，结果剑是原始尺寸 × 骨骼缩放 = 3.4 米。
   */
  #poseHand(blend, force = false) {
    const piece = this.hand;
    if (!piece || !this.backBone || !this.handBone) return;
    const b = THREE.MathUtils.clamp(blend, 0, 1);
    const wantHand = b > 0.5;
    const parent = wantHand ? this.handBone : this.backBone;

    if (piece.root.parent !== parent || force) {
      parent.add(piece.root);
      /* 父骨骼的世界缩放要除掉：骨骼在 character.model 里面，那一层带着
       * 把模型归一化到 1.8m 的缩放（实测 ×1.804）。不除的话武器会大一倍。 */
      let inv = this._parentScale.get(parent);
      if (inv === undefined) {
        parent.updateWorldMatrix(true, false);
        const s = parent.getWorldScale(new THREE.Vector3());
        const mean = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
        inv = 1 / Math.max(1e-6, mean);
        this._parentScale.set(parent, inv);
      }
      piece.applyScale(1 / inv);
    }

    if (wantHand) {
      /* 手上：**按武器类型分档**握持（GRIP_POSE 在 arsenal.js）。
       *
       * 基准仍是「武器长轴沿手骨局部 +Y」（Blender 约定骨骼沿自身 +Y 生长），
       * 刀就用这个基准；长柄和枪械在此基础上叠一层俯仰/滚转和握点偏移 ——
       * 一根 2.15m 的戟和一把枪不可能和刀用同一个姿势，
       * 之前三件共用一组数正是「武器浮空」的来源。 */
      const pose = gripPoseFor(piece.spec);
      const [ox, oy, oz] = pose.offset;
      /* offset 写的是**米**，但这里是骨骼局部空间，父链带着 ×1.804 的
         模型归一化缩放 —— 不换算的话 −0.16 实际只挪 −0.089m。
         背上插槽的 #toBoneSpace(..., true) 做的是同一件事。 */
      const k = this._parentScale.get(parent) ?? 1;
      piece.root.position.set(ox * k, oy * k, oz * k);
      piece.root.quaternion.setFromUnitVectors(AXIS_X, AXIS_Y);
      /* tilt 绕手骨 Z、roll 绕武器自身长轴。两者都在**基准之后**乘，
         顺序不能反：先摆正到 +Y，再在那个姿态上微调。 */
      if (pose.tilt) piece.root.quaternion.multiply(_qTilt.setFromAxisAngle(AXIS_Z, pose.tilt));
      if (pose.roll) piece.root.quaternion.multiply(_qRoll.setFromAxisAngle(AXIS_Y, pose.roll));
    } else {
      /* 背上：用**角色坐标系的意图方向**反解局部四元数，不写欧拉角。
       * 猜欧拉角的下场是剑横在头顶上 —— weapon.js 第一版就是那样。 */
      piece.root.position.copy(this.#toBoneSpace(this.backBone, BACK_OFFSET, true));
      const dir = this.#toBoneSpace(this.backBone, BACK_BLADE_DIR, false).normalize();
      piece.root.quaternion.setFromUnitVectors(AXIS_X, dir);
    }
    this.blend = b;
  }
}
