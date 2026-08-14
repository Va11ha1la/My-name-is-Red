import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { Poise, poiseDamageFor } from "./poise.js";
import {
  applyCombatStatus, combatAttackScale, combatAwarenessScale, combatDamageMultiplier,
  combatLift, combatMoveScale, initCombatStatuses, statusGlow, updateCombatStatuses,
} from "./combat-status.js";

/**
 * 敌人。
 *
 * 资产走的是「AI 角色资产到动捕动作管线」那一套：
 *   概念图 → 去背 → Tripo 图生 3D → Tripo animate_rig 绑定 + preset idle
 * 三个敌人各一个 GLB，实测每个 41 根骨骼、一条 `preset:biped:idle`。
 *
 * ── 为什么全部是「无腿悬浮」的设计 ──
 * 不是美术偏好，是**为了绕开动捕**。角色管线里最贵的一段是
 * 「真人视频 → 千面动捕 → BVH → 重定向到这具骨架」，每个敌人每个动作都要走
 * 一遍。而悬浮的东西压根不需要行走循环：位移由代码驱动，播一条 idle 就够，
 * 永远不会出现「脚在地上打滑」。设计上先把动画需求消掉，比事后补动画便宜得多。
 *
 * ── 单材质：贴图必须保留，不能像场景件那样剥掉 ──
 * 实测每个敌人只有 1 个材质 + 3 张贴图，没法按材质分区上色。
 * 但这次**不需要**分区：概念图本来就是照着黑白红画的（墨袍 / 骨白面 / 朱红灯），
 * 贴图烘出来就在三色板上。场景件当初要剥 albedo 是因为 Tripo 的贴图偏暗、
 * 乘上基色会读成深灰；这里贴图本身就是想要的结果。
 * 判据不同，结论就不同 —— 别把上一条管线的结论直接搬过来。
 *
 * ── 攻击预兆改成整体泛红 ──
 * 手搓版的预兆是「胸口红核鼓大」，现在没有可单独控制的红核了（单材质）。
 * 改成脉冲 material.emissive 到朱红：整只敌人在出手前烧红一次。
 * 在 npr.js 的三色化下红色是被保留的那一支，所以这个预兆不管光怎么打都读得到，
 * 而且比一个小红球更远、更早能看见。
 *
 * ── 克隆必须用 SkeletonUtils.clone ──
 * `Object3D.clone()` 对 SkinnedMesh 是**静默错的**：它复制网格但仍指向原骨架，
 * 于是 12 个敌人共用一具骨骼，全部同步做一样的动作、或者整个塌成一团。
 * 这个坑不报错，只是画面诡异。
 *
 * ── 复用场景的碰撞与地面 ──
 * 敌人走 stage.resolve() 和 stage.groundHeightRaw()，于是免费获得
 * 「被柱子挡住」「站在阶梯上」。groundHeightRaw 必须是**无平滑**的那个
 * 版本 —— groundHeightAt 的平滑状态存在闭包里，给敌人调用会污染玩家的高度。
 */

/**
 * 敌人种类。height 是**世界高度（米）**，运行时按实测包围盒缩放过去，
 * 不吃任何硬编码的模型尺寸 —— 重生一次资产就静默错位。
 *
 *   hp/spd  在 run.js 给的基础数值上再乘一道，让三种敌人手感不同
 *   reach   攻击距离加成（长枪比灯笼远）
 */
export const KINDS = {
  // 甲士俑：轻、快、成群。破损陶甲 + 骨白面甲 + 朱红束带
  terracotta: { file: "terracotta.glb", height: 1.85, hp: 0.85, spd: 1.15, reach: 0, poise: 0.65 },
  // 镇墓将：慢、硬、长射程。铆接白瓷甲 + 无五官铁面板 + 朱红长兵
  guardian: { file: "guardian.glb", height: 2.1, hp: 1.5, spd: 0.8, reach: 0.7, poise: 1.15 },
  // 碑灵：中庸。开裂石碑躯干 + 粗布下摆 + 朱红填纹
  stele: { file: "stele.glb", height: 1.95, hp: 1.15, spd: 0.95, reach: 0.25, poise: 0.9 },
};

const BODY_RADIUS = 0.5;
const ATTACK_RANGE = 2.05;    // 进入这个距离就起手
const STRIKE_RANGE = 2.6;     // 挥出时的实际判定距离，略大于起手距离
const SEPARATION = 1.15;      // 敌人之间的最小间距，防止叠成一坨

/**
 * 同时最多几个敌人能贴上来。这是**攻击名额**，动作游戏的标准做法。
 *
 * 没有它的话所有敌人都直奔 ATTACK_RANGE，三个就能把玩家挤在一个 2m 的圈里 ——
 * 实拍出来是两个敌人各占半个屏幕，画面全糊。而且那种难度不是「敌人强」，
 * 是「同时挨三下」，玩家学不到任何东西。
 *
 * 拿不到名额的在外圈绕圈等，压力来自波次和外圈的包围感，
 * 而不是来自一拥而上。顺带把「贴脸挡镜头」这个问题从根上解决了。
 */
const MAX_ENGAGED = 2;
const RING = 4.4;             // 外圈待机半径

const FLASH = 0xf2efe9;       // 受击闪白
const WINDUP_GLOW = 0xd42a18; // 起手泛红的 emissive 目标色

/* ── 敌人整体提亮 ──
 * Tripo 烘出来的贴图偏暗，在这套只有两盏灯 + 五级亮度量化的场景里，
 * 整张脸会掉进最暗那一档，剪影读得到但五官读不到。
 * 两条一起用，因为它们修的是两件不同的事：
 *   ALBEDO_GAIN   乘在 baseColor 上，把贴图本身抬进中间调
 *                 （three.js 的 color 允许 >1，就是个乘子）
 *   AMBIENT_LIFT  一层与光照无关的底光，背光面不再是纯黑
 * 只动敌人材质，**不动全局光照** —— 调灯会把场景和玩家一起改掉，
 * 而黑白红的三色目标是照着现在这套光标定的。 */
/* 两个值都调过一轮。第一版 1.6 / 0x24211f 在实拍里仍然「几乎看不出长啥样」——
   问题是 npr.js 的五级亮度量化：贴图落在第 1~2 档时，量化会把它压成同一个
   最暗色阶，于是所有结构细节（甲片分界、面甲、束带）合并成一团黑剪影。
   要读得出结构，材质必须先抬进第 3 档，量化才有两级以上的差可分。 */
const ALBEDO_GAIN = 2.5;
const AMBIENT_LIFT = new THREE.Color(0x4a453e);

const T_SPAWN = 0.55;
const T_WINDUP = 0.42;
const T_STRIKE = 0.2;
const T_RECOVER = 0.55;
const T_STAGGER = 0.42;   // 打断是攒出来的，所以给得起比原来（0.2）更长的窗口
const T_FLINCH = 0.16;    // 每次命中都读得到的短受击；破韧才给上面的完整硬直
const T_DIE = 0.55;

/**
 * 敌人的基础满韧性，再乘各 KINDS 的 poise 系数。
 *
 * 34 是照着轻击标定的：poiseDamageFor 给轻击 8 点，甲士俑（×0.75 = 25.5）
 * 要 4 下才打断，镇墓将（×1.6 = 54）要 7 下。重击一下扣 14，
 * 于是「重击起手」始终是比乱按快刀更划算的打断手段 —— 这正是想要的选择。
 */
const POISE_BASE = 24;

/* ------------------------------------------------------------- 资产模板 */

/**
 * 模板缓存：一个 GLB 只加载一次，实例走 SkeletonUtils.clone。
 * 归一化和场景件的 makeTemplate 同一个思路：按实测包围盒缩到目标高度、
 * 底面压到 y=0、水平居中。**不吃任何硬编码尺寸** —— 重生资产就静默错位。
 */
const templates = new Map();
let loader = null;

/**
 * 模型的朝向修正：把它的 forward 轴旋到世界 +Z。
 *
 * ── 为什么必须实测，不能照抄角色的 −π/2 ──
 * 三个敌人是另一批 Tripo 资产、另一次自动绑定，forward 轴没有任何理由
 * 和角色一致，实测也确实不一样（−93.2° / −99.4° / −99.2°，各差好几度）。
 * 我第一版直接写了 `rotation.y = yaw`，等于假设 forward = +Z，
 * 而实测三个全是 **+X** —— 于是模型朝着行进方向的右手边 90°，
 * 画面上就是「斜着走、右边朝前」。
 *
 * 判据用解剖学基准，不依赖任何轴约定：**脚趾必在脚的前方**。
 * 这和 scripts/diagnose-rig.mjs 是同一套推导，那边给人看、这边给代码用。
 * 找不到脚骨时回退 0（宁可不转，也不要瞎转一个角度）。
 */
function forwardYawOffset(root) {
  const bones = new Map();
  root.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
  });
  const foot = bones.get("L_Foot");
  const toe = bones.get("L_ToeBase");
  if (!foot || !toe) {
    console.warn("[enemy] 找不到 L_Foot / L_ToeBase，朝向不做修正");
    return 0;
  }
  root.updateWorldMatrix(true, true);
  const a = foot.getWorldPosition(new THREE.Vector3());
  const b = toe.getWorldPosition(new THREE.Vector3());
  const forward = b.sub(a);
  // 只看水平分量：脚趾比脚踝低，竖直分量是噪声
  return -Math.atan2(forward.x, forward.z);
}

async function loadTemplate(name) {
  if (templates.has(name)) return templates.get(name);
  const kind = KINDS[name];
  if (!kind) return null;

  loader ??= new GLTFLoader();
  const promise = loader
    .loadAsync(`/models/enemies/${kind.file}`)
    .then((gltf) => {
      const root = gltf.scene;
      root.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const scale = size.y > 1e-4 ? kind.height / size.y : 1;

      /* 缩放和居中放在**外层容器**上，不动 root 自己的变换 ——
         root 上挂着骨架的绑定姿态，改它会让蒙皮和骨骼错位。 */
      const holder = new THREE.Group();
      root.scale.setScalar(scale);
      root.updateWorldMatrix(true, true);
      const scaled = new THREE.Box3().setFromObject(root);
      const center = scaled.getCenter(new THREE.Vector3());
      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= scaled.min.y;
      holder.add(root);

      holder.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        // 贴图**保留**（见文件头）。只压掉高光：Tripo 的 metalness 常偏高，
        // 在这套只有两盏灯的场景里会烧出一片死白
        o.material.metalness = Math.min(o.material.metalness ?? 0, 0.1);
        o.material.roughness = Math.max(o.material.roughness ?? 0.8, 0.75);
        // 贴图偏暗，用 baseColor 当乘子把它抬进中间调（见 ALBEDO_GAIN）
        o.material.color.multiplyScalar(ALBEDO_GAIN);
      });

      /* 四条 clip 按名字建索引。**不能按下标取** —— 合并顺序不保证，
         而且缺一条时按下标会静默拿到别的动作（比如把 hurt 当 walk 播）。 */
      const clips = {};
      for (const clip of gltf.animations ?? []) clips[clip.name] = clip;
      if (!clips.idle) console.warn(`[enemy] ${kind.file} 没有 idle clip`);

      return { holder, clips, rawSize: size, yawOffset: forwardYawOffset(root) };
    })
    .catch((error) => {
      console.error(`[enemy] ${kind.file} 加载失败：`, error);
      return null;
    });

  templates.set(name, promise);
  return promise;
}

/** 预热三个模板。房间开打前调用，避免第一波涌怪时卡一下。 */
export function preloadEnemies() {
  return Promise.all(Object.keys(KINDS).map(loadTemplate));
}

/**
 * 招式 → 命中参数。
 *
 * **不给 COMBAT 表新加字段。** 那张表里的 arc（斩击弧尺寸）和 shake（震屏强度）
 * 早就编码了「这一招多大、多重」，再写一遍 reach / damage 只会出现两份
 * 互相漂移的真相。从已有的数推导，一处调参全局生效。
 *
 *   arc 0.95（轻击）→ 2.6m / 71°     arc 2.2（蓄力爆发）→ 4.0m / 98°（能扫到侧后）
 *   多段招式按 √段数 分摊单段伤害，否则四连刺（4 段）会白拿四倍。
 */
export function hitSpecFor(move) {
  const arc = move.arc ?? 0;
  const shake = move.shake ?? 0;
  const count = Math.max(1, (move.hit ?? []).length);
  return {
    reach: 1.5 + arc * 1.15,
    half: THREE.MathUtils.degToRad(50 + arc * 22),
    damage: (5 + shake * 15) / Math.sqrt(count),
    // 韧性伤害同样从 shake 推，理由见 poise.js 的文件头
    poise: poiseDamageFor(move),
  };
}

class Enemy {
  /**
   * @param template  loadTemplate 的产物 { holder, clip }
   * @param rand      用来给 idle 起一个随机相位
   */
  constructor(stats, kind, template, rand) {
    /* **必须** SkeletonUtils.clone：Object3D.clone() 对 SkinnedMesh 是静默错的，
       复制出来的网格仍指向原骨架，12 个敌人会共用一具骨骼一起抽。 */
    this.group = cloneSkinned(template.holder);

    /* 材质每个实例独立：受击闪白和遮挡淡出都要单独控制，
       共享材质会让全场一起闪、一起淡。贴图是共享的（引用同一个 Texture），
       所以这一份克隆只多几百字节，不复制显存。 */
    this.mats = [];
    this.group.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      o.material = o.material.clone();
      // 底光，不是特效 —— setGlow 会把受击/预兆的光**叠**在它上面
      o.material.emissive = AMBIENT_LIFT.clone();
      this.mats.push(o.material);
      o.castShadow = true;
      o.frustumCulled = false;   // 蒙皮变形后包围盒不准，会在屏幕边缘闪现消失
    });

    /* ── 动作表 ──
     * 四条 clip 全部建成 action，按状态切换。
     *
     * 这一版之前只播了 idle：敌人以 2.5 m/s 滑过来、腿一动不动，
     * 读起来就是「一尊没绑骨骼的雕像在平移」—— 用户报的「敌人没绑上骨骼」
     * 说的正是这个。骨骼一直是好的，是我没给它该播的动作。
     *
     * walk 是循环，slash / hurt 是一次性（clampWhenFinished 停在末帧，
     * 由状态机负责切回去）。
     */
    this.mixer = new THREE.AnimationMixer(this.group);
    this.actions = {};
    for (const [name, clip] of Object.entries(template.clips ?? {})) {
      const action = this.mixer.clipAction(clip);
      if (name === "slash" || name === "hurt") {
        action.setLoop(THREE.LoopOnce);
        action.clampWhenFinished = true;
      }
      this.actions[name] = action;
    }

    this.motion = null;
    // idle 每只错开相位。否则十几个敌人像广播体操一样完全同步，比没动画更假
    this.play("idle", 0, rand());

    /* 朝向修正量。yaw 是「世界里朝哪走」，rotation.y 是「模型转多少度」，
       两者差一个模型自身 forward 轴的偏角 —— 和角色的 modelYawOffset 同理。 */
    this.yawOffset = template.yawOffset ?? 0;

    this.kind = kind;
    this.maxHp = stats.hp;
    this.hp = stats.hp;
    this.damage = stats.damage;
    this.speed = stats.speed;
    /* 韧性：伤害照吃，但只有打空这条才进硬直（见 poise.js）。
       满值按种类分档 —— 镇墓将本来就是「慢、硬、绕不过去」的那个，
       它扛得住几刀正是它和甲士俑的区别所在。
       kind 传进来的是 KINDS 里的**对象**（不是名字），直接读它的字段。 */
    this.poise = new Poise(POISE_BASE * (kind?.poise ?? 1));
    this.bodyRadius = BODY_RADIUS;
    this.bodyHeight = kind?.height ?? 1.8;
    this.lastPoiseBreak = false;

    this.position = new THREE.Vector3();
    this.yaw = 0;
    this.state = "spawn";
    this.timer = T_SPAWN;
    this.struck = false;      // 本次挥击是否已经结算过伤害
    this.flash = 0;
    this.push = new THREE.Vector3();
    this.engaged = false;     // 是否拿到了攻击名额（见 MAX_ENGAGED）
    this.orbitDir = 1;        // 外圈绕行方向，出生时定
    initCombatStatuses(this);

    /* 导入技能的命中去重：castId → 下一次允许结算的场内时刻。
       瞬发招式写 Infinity（整段只结算一次），持续区域写「现在 + tick」。
       key 用 castId 而不是技能名 —— 同一个技能连放两次是两次伤害。 */
    this.castHits = new Map();
  }

  applyStatus(status) {
    return applyCombatStatus(this, status);
  }

  interruptByStatus(kind, duration) {
    if (!this.alive || this.state === "dying" || this.state === "dead") return;
    if (kind === "shock" || kind === "launch") {
      this.state = "stagger";
      this.timer = Math.max(this.timer, duration);
      this.play("hurt", 0, 0, true);
    }
  }

  applyForce(direction, strength) {
    if (!this.alive || !direction || !(strength > 0)) return;
    this.push.x += direction.x * strength;
    this.push.z += direction.z * strength;
  }

  applyPoiseDamage(amount) {
    if (!this.alive || !(amount > 0)) return false;
    const broke = this.poise.hit(amount);
    if (broke && this.state !== "strike") {
      this.state = "stagger";
      this.timer = T_STAGGER;
      this.play("hurt", 0, 0, true);
    }
    return broke;
  }

  get alive() {
    return this.state !== "dying" && this.state !== "dead";
  }

  /**
   * 受击。返回 true 表示这一下打死了。
   *
   * @param poiseDamage 韧性伤害。省略时按 amount 的一半估（导入技能那几条
   *                    判定没有招式表可查），给 0 表示这一下完全不撼动。
   */
  hurt(amount, fromX, fromZ, poiseDamage) {
    if (!this.alive) return false;
    this.hp -= amount;
    this.flash = 0.1;

    /* 韧性先结算，因为击退量要看破没破：
       没破 = 只是被蹭了一下，推 0.6；破了 = 真被打退，推 1.6。
       原来无论如何都推 1.6，于是「打不断」看起来仍然像被打断了。 */
    const broke = this.poise.hit(poiseDamage ?? amount * 0.5);
    this.lastPoiseBreak = broke;
    const dx = this.position.x - fromX;
    const dz = this.position.z - fromZ;
    const len = Math.hypot(dx, dz) || 1;
    const weight = THREE.MathUtils.clamp((poiseDamage ?? amount * 0.5) / 10, 0.72, 2.1);
    const knock = (broke ? 3.8 : 1.75) * weight;
    this.push.x += (dx / len) * knock;
    this.push.z += (dz / len) * knock;

    if (this.hp <= 0) {
      this.state = "dying";
      this.timer = T_DIE;
      // 死亡借用 hurt 的姿势，再叠代码驱动的前扑（见 update 里的 dying 分支）
      this.play("hurt", 0, 0, true);
      return true;
    }

    /* 打断现在要**攒**：韧性打空才进硬直。
     * 之前是「windup/chase 挨任何一下都断」，于是轻击连段能把敌人锁死到死，
     * 战斗没有来回。现在轻刀只是削韧性，重击/连段攒满了才换来这一次打断。
     * strike 段仍然打不断 —— 挥出去的刀收不回来，这条和原来一致。 */
    if (broke && this.state !== "strike") {
      this.state = "stagger";
      this.timer = T_STAGGER;
      // 硬切不淡入：受击反馈晚一帧就读不出来了
      this.play("hurt", 0, 0, true);
    } else if (this.state !== "strike" && this.state !== "spawn") {
      /* 不破韧也必须有动作反馈。短 flinch 只占 0.16 秒，负责让这一刀“打进去了”；
       * 真正能留出追击窗口的仍是上面的 stagger，所以不会把韧性系统变成摆设。 */
      this.state = "flinch";
      this.timer = T_FLINCH;
      this.play("hurt", 0, 0, true);
    }
    return false;
  }

  /**
   * 切动作。
   *
   * @param name   idle / walk / slash / hurt
   * @param fade   交叉淡入秒数。0 = 硬切（受击必须硬切，晚一帧就读不到反馈）
   * @param phase  0~1 的起始相位，只在 idle 出生时用来错开
   *
   * 同一个动作重复调用直接返回 —— 每帧 reset() 会让动画永远停在第一帧，
   * 这是状态机驱动动画时最常见的一个坑。
   */
  play(name, fade = 0.18, phase = 0, restart = false) {
    const action = this.actions[name];
    if (!action || (this.motion === name && !restart)) return;

    if (this.motion === name) {
      action.reset();
      action.time = phase * action.getClip().duration;
      action.setEffectiveWeight(1).play();
      return;
    }

    const previous = this.motion ? this.actions[this.motion] : null;
    action.reset();
    action.time = phase * action.getClip().duration;
    // 一次性动作要抢：起手被打断时必须立刻切到 hurt，不能等淡出
    action.setEffectiveWeight(1).play();
    if (previous && fade > 0) previous.crossFadeTo(action, fade, false);
    else if (previous) previous.stop();

    this.motion = name;
    // 验证脚本从这里读当前动作（scripts/verify-enemy-motion.mjs）
    this.group.userData.motion = name;
  }

  /**
   * 受光/受击/预兆全部走 emissive：贴图要保留，改 color 会把整张图染色。
   *
   * hex 是**特效光**，叠在 AMBIENT_LIFT 那层底光之上而不是替换它 ——
   * 直接 setHex(0x000000) 会把底光一起抹掉，敌人在收势和待机时又变回全黑。
   */
  setGlow(hex) {
    for (const m of this.mats) m.emissive.setHex(hex).add(AMBIENT_LIFT);
  }

  dispose() {
    this.mixer?.stopAllAction();
    // 只 dispose 克隆出来的材质。贴图是模板共享的，不能动
    for (const m of this.mats) m.dispose();
  }
}

export class EnemyField {
  constructor(threeScene, rand = Math.random) {
    this.threeScene = threeScene;
    this.rand = rand;
    this.group = new THREE.Group();
    this.group.name = "enemies";
    threeScene.add(this.group);
    /** 最后一次命中的世界坐标（胸口高度）。冲击放射线从这里往外炸。
        复用一个 Vector3，不在每次命中时 new —— strike 是高频路径。 */
    this.lastHitPoint = new THREE.Vector3();
    this.onHit = null;
    this.hitSerial = 0;
    this.lastHitState = "";

    this.list = [];
    /* 已经加载好的模板。和 templates（模块级、存 Promise）分开：
       这里存的是已 resolve 的结果，#spawn 是同步的，不能 await。 */
    this.ready = new Map();
    this.roster = [];
    this.stage = null;
    this.plan = null;
    this.spawnTimer = 0;
    this.wave = 0;
    this.pending = 0;
    this._tmp = new THREE.Vector3();
    /* 额外的受击目标（Boss）。它不归 EnemyField 管生命周期 ——
       生成、更新、销毁全在 main.js，这里只借用 strike() 的扇形判定，
       让玩家的每一招自动能打到它。 */
    this.extra = null;
  }

  /** 挂/摘额外受击目标。传 null 摘掉。 */
  setExtraTarget(target) {
    this.extra = target;
  }

  /** 玩法层的命中反馈出口。EnemyField 只报告事实，不直接依赖 VFX/HUD。 */
  setHitFeedback(callback) {
    this.onHit = typeof callback === "function" ? callback : null;
  }

  #hurtTarget(target, amount, fromX, fromZ, poiseDamage, meta = {}) {
    const scaledAmount = amount * combatDamageMultiplier(target, meta.damageKind);
    this.lastHitPoint.set(
      target.position.x,
      target.position.y + (target.bodyHeight ?? target.kind?.height ?? target.spec?.height ?? 1.8) * 0.55,
      target.position.z
    );
    const killed = target.hurt(scaledAmount, fromX, fromZ, poiseDamage);
    this.hitSerial += 1;
    this.lastHitState = target.state;
    this.onHit?.({
      target,
      point: this.lastHitPoint,
      fromX,
      fromZ,
      killed,
      skillId: meta.skillId,
      status: meta.status,
      staggered: Boolean(target.lastPoiseBreak || target.state === "stagger"),
    });
    return killed;
  }

  get alive() {
    return this.list.filter((e) => e.alive).length;
  }

  /** 这一间是否已经打完：波次放完了，场上也没活的了。 */
  get cleared() {
    return Boolean(this.plan) && this.wave >= this.plan.waves && this.pending === 0 && this.alive === 0;
  }

  get waveLabel() {
    if (!this.plan) return "—";
    return `${this.wave}/${this.plan.waves}`;
  }

  /** 换房：清掉上一间的敌人，接上新场景，装载新的遭遇。 */
  begin(stage, plan) {
    this.clear();
    this.stage = stage;
    this.plan = plan;
    this.wave = 0;
    this.pending = 0;
    // 第一波不立刻涌上来 —— 玩家刚进门，得有一拍看清场地
    this.spawnTimer = 1.1;

    /* 这一间出哪些种类。run.js 按房间 role 给，缺省三种都出。
       模板是懒加载的：现在开始拉，第一波涌怪时通常已经好了；
       没好的话 #spawn 返回 false，spawnTimer 下一帧再试。 */
    this.roster = plan?.kinds ?? Object.keys(KINDS);
    for (const name of this.roster) {
      loadTemplate(name).then((t) => {
        if (t) this.ready.set(name, t);
      });
    }
  }

  clear() {
    this.#drop();
    this.plan = null;
    this.pending = 0;
    /* 必须摘掉：Boss 由 main.js 在换房时 dispose，留着引用就是
       在一个已经销毁的对象上做扇形判定。 */
    this.extra = null;
  }

  /**
   * 调试用：立刻打完这一间。
   * plan **必须保留** —— cleared 的判据之一是 plan 存在，清掉它门就永远不升。
   */
  forceClear() {
    this.#drop();
    this.pending = 0;
    if (this.plan) this.wave = this.plan.waves;
  }

  #drop() {
    for (const e of this.list) {
      this.group.remove(e.group);
      e.dispose();
    }
    this.list.length = 0;
  }

  /**
   * 挑一个出生点：在场地里随机取，然后用场景自己的 resolve 推出障碍。
   *
   * 判据只有两条 —— 离玩家够远、推出障碍后没被挪动太多（挪太多说明
   * 采样点本来就埋在柱子里）。拒绝采样比手写「哪些位置能站」可靠得多，
   * 而且换场景不用改一行。
   */
  #pickSpawn(playerPos) {
    const ground = this.stage.spec.ground;
    const isRect = ground.kind === "rect";
    const margin = (ground.margin ?? 0.9) + BODY_RADIUS;

    for (let attempt = 0; attempt < 24; attempt += 1) {
      let x;
      let z;
      if (isRect) {
        x = (this.rand() * 2 - 1) * (ground.halfX - margin);
        z = (this.rand() * 2 - 1) * (ground.halfZ - margin);
      } else {
        // √u 才是圆盘上的均匀分布；直接用 u 会把点堆在圆心
        const r = Math.sqrt(this.rand()) * (ground.radius - margin);
        const a = this.rand() * Math.PI * 2;
        x = Math.sin(a) * r;
        z = Math.cos(a) * r;
      }
      const p = this._tmp.set(x, 0, z);
      this.stage.resolve(p, BODY_RADIUS);
      const moved = Math.hypot(p.x - x, p.z - z);
      const far = Math.hypot(p.x - playerPos.x, p.z - playerPos.z);
      // 后几次尝试放宽距离要求，免得小场地（26×5.5 的桥）永远挑不出点
      const need = attempt < 16 ? 7 : 4.5;
      if (moved < 0.8 && far > need) return { x: p.x, z: p.z };
    }
    // 兜底：场地边缘的随机方位。宁可站得近，也不要一个都不刷
    const r = (ground.kind === "rect" ? Math.min(ground.halfX, ground.halfZ) : ground.radius) - margin;
    const a = this.rand() * Math.PI * 2;
    return { x: Math.sin(a) * r, z: Math.cos(a) * r };
  }

  /**
   * 发攻击名额。
   *
   * 已经在出手流程里的（windup/strike/recover）**保留**名额 ——
   * 中途收回会让敌人举着刀突然后退，读起来像 bug。剩下的名额给最近的几个。
   */
  #assignTokens(playerPos) {
    const active = this.list.filter((e) => e.alive && e.state !== "spawn");
    for (const e of active) e.engaged = false;

    const committed = active.filter(
      (e) => e.state === "windup" || e.state === "strike" || e.state === "recover"
    );
    for (const e of committed) e.engaged = true;

    const free = MAX_ENGAGED - committed.length;
    if (free <= 0) return;

    active
      .filter((e) => !e.engaged)
      .sort(
        (a, b) =>
          Math.hypot(a.position.x - playerPos.x, a.position.z - playerPos.z) -
          Math.hypot(b.position.x - playerPos.x, b.position.z - playerPos.z)
      )
      .slice(0, free)
      .forEach((e) => { e.engaged = true; });
  }

  #spawn(stats, playerPos) {
    /* 从这一间允许的种类里抽一个。模板还没加载完就跳过这次涌怪 ——
       spawnTimer 会在下一帧再试，玩家只会觉得这一只出得稍晚。 */
    const names = this.roster.length ? this.roster : Object.keys(KINDS);
    const name = names[Math.floor(this.rand() * names.length)];
    const template = this.ready.get(name);
    if (!template) return false;

    const kind = KINDS[name];
    const at = this.#pickSpawn(playerPos);
    // 种类系数叠在 run.js 给的基础数值上，三种敌人手感才会不一样
    const enemy = new Enemy(
      {
        hp: Math.round(stats.hp * kind.hp),
        damage: stats.damage,
        speed: stats.speed * kind.spd,
      },
      kind,
      template,
      this.rand
    );
    enemy.position.set(at.x, this.stage.groundHeightRaw(at.x, at.z), at.z);
    enemy.yaw = Math.atan2(playerPos.x - at.x, playerPos.z - at.z);
    enemy.orbitDir = this.rand() < 0.5 ? -1 : 1;
    enemy.group.position.copy(enemy.position);
    // 从地下升起来。凭空出现在身后是最廉价的不公平
    enemy.group.position.y -= 1.9;
    enemy.group.rotation.y = enemy.yaw + enemy.yawOffset;
    this.group.add(enemy.group);
    this.list.push(enemy);
    return true;
  }

  /**
   * 玩家攻击结算：正面扇形内的敌人全部吃伤害。
   * 返回 { hits, kills } 给演出层加料（击杀多给一点顿帧和白闪）。
   */
  strike(origin, yaw, spec, powerScale = 1, reachBonus = 0) {
    const reach = spec.reach + reachBonus;
    // 韧性伤害来自招式重量，和实际伤害是两条独立的量（见 poise.js）
    const poiseDamage = spec.poise;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const cosHalf = Math.cos(spec.half);
    let hits = 0;
    let kills = 0;

    /* Boss 走**同一次扇形遍历**，不在 main.js 里单开一份判定。
       玩家的每一招都要能打到 Boss，而 strike() 有 5 个调用点（轻击连段、
       重击、爆发、导入技能……）—— 在每个调用点各写一遍 Boss 判定，
       迟早会漏掉一个，表现是「某一招打 Boss 没伤害」。
       它的碰撞半径比杂兵大得多（1.35 vs 0.5），所以半径单独取。 */
    const targets = this.extra?.alive
      ? [...this.list, this.extra]
      : this.list;

    for (const e of targets) {
      if (!e.alive) continue;
      const dx = e.position.x - origin.x;
      const dz = e.position.z - origin.z;
      const dist = Math.hypot(dx, dz);
      if (dist > reach + (e.bodyRadius ?? BODY_RADIUS)) continue;
      // 贴身时方向没有意义（dist→0 时点积会抖），直接算命中
      if (dist > 0.35 && (dx * fx + dz * fz) / dist < cosHalf) continue;
      hits += 1;
      /* 记下**最后一个被打中的目标在哪**（胸口高度，不是脚下）。
         冲击放射线要从撞击点往外炸（见 impactlines.js）——
         从画面中心炸的话谁挨打都长一样，指向不了"打在了那里"。
         只存一个：多个目标时取最后一个，那通常是最靠后的，
         而放射线是整屏效果，差几十厘米看不出来。 */
      if (this.#hurtTarget(
        e, spec.damage * powerScale, origin.x, origin.z, poiseDamage
      )) kills += 1;
    }
    return { hits, kills };
  }

  /* ------------------------------------------------------- 导入技能的判定
   *
   * ── 为什么不复用 strike() ──
   * strike() 的模型是「以角色为原点、沿朝向的扇形，立刻结算」。导入的十个技能
   * 没有一个符合：冰枪沿一条**线段**推进、雷网覆盖一个**远处的圆**、
   * 四个轨迹技能沿**玩家画的曲线**扫过去。硬塞进 strike() 只会让它变成
   * 三个互不相干的分支。
   *
   * ── 伤害规则留在这一层，不进上游 VFX 类 ──
   * 上游的能力类是纯视觉沙盒，它们只报告「我推进到哪了」。把伤害写进去等于
   * 让粒子数量和帧率决定伤害，而且以后升级上游代码会把玩法一起冲掉。
   *
   * ── castId 去重是必须的 ──
   * 这些技能是**持续**的：光束烧 1.15 秒、冰墙站 4.2 秒。每帧调用一次判定，
   * 不去重的话一个技能能打出七十次伤害。瞬发招式记 Infinity（整段一次），
   * 持续区域记「下一次允许结算的时刻」，按固定 tick 走。
   */

  /**
   * 一个敌人这一帧能不能吃这个 cast 的伤害。
   * @param tick 秒。0/未给 = 瞬发，整段只结算一次
   */
  #consumeCast(enemy, castId, now, tick) {
    const next = enemy.castHits.get(castId);
    if (next !== undefined && now < next) return false;
    enemy.castHits.set(castId, tick > 0 ? now + tick : Infinity);
    return true;
  }

  /** 所有可被施法影响的目标；Boss 作为 extra 加入，但生命周期仍由 main.js 管。 */
  combatTargets() {
    const targets = this.list.filter((e) => e.alive);
    if (this.extra?.alive) targets.push(this.extra);
    return targets;
  }

  applyStatus(target, status) {
    return target?.applyStatus?.(status) ?? false;
  }

  applyForce(target, direction, strength) {
    target?.applyForce?.(direction, strength);
  }

  /** 连锁：由调用方传每一跳的衰减，返回实际跳中的目标。 */
  chainFrom(source, {
    damage, count = 3, radius = 6, falloff = [], skillId = "", damageKind = "shock", statuses = [], exclude = [],
  } = {}) {
    let current = source;
    const visited = new Set([source, ...exclude]);
    const targets = [];
    for (let i = 0; i < count; i += 1) {
      let nearest = null;
      let nearestDist = radius;
      for (const candidate of this.combatTargets()) {
        if (visited.has(candidate)) continue;
        const dist = candidate.position.distanceTo(current.position);
        if (dist < nearestDist) {
          nearest = candidate;
          nearestDist = dist;
        }
      }
      if (!nearest) break;
      visited.add(nearest);
      const scale = falloff[i] ?? Math.pow(0.7, i + 1);
      const killed = this.#hurtTarget(
        nearest, damage * scale, current.position.x, current.position.z,
        damage * scale * 0.7, { skillId, damageKind, status: "chain" }
      );
      for (const status of statuses) nearest.applyStatus?.(status);
      targets.push({ target: nearest, killed, from: current });
      current = nearest;
    }
    return targets;
  }

  /** 一次 cast 结束时清掉它的命中记录，免得 Map 无界增长 */
  releaseCast(castId) {
    for (const e of this.combatTargets()) e.castHits?.delete(castId);
  }

  /**
   * 线段判定：从 from 到 to 的胶囊，半径 radius。
   * 冰枪、雷矛、陨石、光束用这个 —— 它们都是沿一条线推进的。
   */
  strikeSegment(from, to, {
    radius = 1.2, damage = 10, poise, castId, tick = 0, now = 0,
    skillId = "", damageKind = "", pass = "main", allowTarget = null,
  } = {}) {
    const ax = from.x;
    const az = from.z;
    const bx = to.x - ax;
    const bz = to.z - az;
    const lenSq = bx * bx + bz * bz;
    const targets = [];
    let kills = 0;

    for (const e of this.combatTargets()) {
      const px = e.position.x - ax;
      const pz = e.position.z - az;
      const t = lenSq > 1e-8 ? THREE.MathUtils.clamp((px * bx + pz * bz) / lenSq, 0, 1) : 0;
      const closest = this._tmp.set(ax + bx * t, e.position.y, az + bz * t).clone();
      const dx = px - bx * t;
      const dz = pz - bz * t;
      if (Math.hypot(dx, dz) > radius + (e.bodyRadius ?? BODY_RADIUS)) continue;
      if (allowTarget && !allowTarget(e)) continue;
      if (castId && !this.#consumeCast(e, castId, now, tick)) continue;
      const killed = this.#hurtTarget(e, damage, closest.x, closest.z, poise, {
        skillId, damageKind, status: pass,
      });
      if (killed) kills += 1;
      targets.push({ target: e, killed, closest, pass });
    }
    return { hits: targets.length, kills, targets };
  }

  /** 圆形区域判定。 */
  strikeZone(center, {
    radius = 4, damage = 10, poise, castId, tick = 0, now = 0,
    skillId = "", damageKind = "", pass = "main", allowTarget = null,
  } = {}) {
    const targets = [];
    let kills = 0;
    for (const e of this.combatTargets()) {
      const dist = Math.hypot(e.position.x - center.x, e.position.z - center.z);
      if (dist > radius + (e.bodyRadius ?? BODY_RADIUS)) continue;
      if (allowTarget && !allowTarget(e)) continue;
      if (castId && !this.#consumeCast(e, castId, now, tick)) continue;
      const killed = this.#hurtTarget(e, damage, center.x, center.z, poise, {
        skillId, damageKind, status: pass,
      });
      if (killed) kills += 1;
      targets.push({ target: e, killed, closest: center.clone(), distance: dist, pass });
    }
    return { hits: targets.length, kills, targets };
  }

  /**
   * 曲线扫掠判定。返回这一帧实际新命中的目标以及最近路径点，状态层据此施力。
   */
  strikeCurve(points, count, {
    radius = 1.4, damage = 10, poise, castId, tick = 0, now = 0,
    skillId = "", damageKind = "", pass = "main", allowTarget = null,
  } = {}) {
    const n = Math.min(count ?? points.length, points.length);
    if (n < 2) return { hits: 0, kills: 0, targets: [] };

    const targets = [];
    let kills = 0;
    const touched = new Set();

    for (let i = 1; i < n; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const bx = b.x - a.x;
      const bz = b.z - a.z;
      const lenSq = bx * bx + bz * bz;

      for (const e of this.combatTargets()) {
        if (touched.has(e)) continue;
        const px = e.position.x - a.x;
        const pz = e.position.z - a.z;
        const t = lenSq > 1e-8 ? THREE.MathUtils.clamp((px * bx + pz * bz) / lenSq, 0, 1) : 0;
        const dx = px - bx * t;
        const dz = pz - bz * t;
        if (Math.hypot(dx, dz) > radius + (e.bodyRadius ?? BODY_RADIUS)) continue;
        if (allowTarget && !allowTarget(e)) continue;
        if (castId && !this.#consumeCast(e, castId, now, tick)) continue;
        touched.add(e);
        const closest = new THREE.Vector3(a.x + bx * t, e.position.y, a.z + bz * t);
        const direction = new THREE.Vector3(bx, 0, bz).normalize();
        const killed = this.#hurtTarget(e, damage, closest.x, closest.z, poise, {
          skillId, damageKind, status: pass,
        });
        if (killed) kills += 1;
        targets.push({ target: e, killed, closest, direction, pass });
      }
    }
    return { hits: targets.length, kills, targets };
  }

  /**
   * @param onPlayerHit  敌人挥中玩家时调用，参数是伤害值。
   *                     返回 true 表示这一下真的打中了（没被无敌帧吃掉），
   *                     用来决定要不要放受击演出 —— 判定归玩法层，不归敌人。
   */
  update(dt, playerPos, onPlayerHit) {
    if (!this.stage || dt <= 0) return;

    // ── 涌怪 ──
    if (this.plan) {
      if (this.pending > 0) {
        this.spawnTimer -= dt;
        if (this.spawnTimer <= 0) {
          // 模板没加载好时 #spawn 返回 false，不扣 pending，下一帧再试
          if (this.#spawn(this.plan.stats, playerPos)) this.pending -= 1;
          this.spawnTimer = this.plan.spawnInterval ?? 0.12;
          // 同一波快速铺开，密度来自人数；攻击名额仍限制同时出手数。
        }
      } else if (this.wave < this.plan.waves) {
        this.spawnTimer -= dt;
        // 上一波清干净才放下一波，否则会越积越多变成无解
        if (this.spawnTimer <= 0 && this.alive === 0) {
          this.wave += 1;
          this.pending = Math.min(this.plan.perWave, this.plan.cap);
          this.spawnTimer = 0;
        }
      }
    }

    this.#assignTokens(playerPos);

    /* Boss 的持续状态也由 EnemyField 推进：这样燃烧击杀会走同一个 #hurtTarget，
       正常触发死亡反馈、朱红掉落和 Boss 血条，而不是绕过玩法出口直接减血。 */
    if (this.extra?.alive) {
      updateCombatStatuses(this.extra, dt, (amount, status) => {
        if (!this.extra?.alive) return;
        this.#hurtTarget(this.extra, amount, this.extra.position.x, this.extra.position.z, 0, {
          skillId: status.sourceSkill ?? "burn",
          damageKind: "burn",
          status: "dot",
        });
      });
    }

    // ── 个体 ──
    for (const e of this.list) {
      e.timer -= dt;
      /* mixer 在死亡阶段仍然要跑：死亡播的是 hurt（一次性、停在末帧），
         停掉 mixer 会让它冻在「刚被打中」那一帧再平移下去，很假。
         hurt 播完自然停住，正好当倒地姿势。 */
      e.mixer?.update(dt);

      e.poise.update(dt);
      updateCombatStatuses(e, dt, (amount, status) => {
        if (!e.alive) return;
        this.#hurtTarget(e, amount, e.position.x, e.position.z, 0, {
          skillId: status.sourceSkill ?? "burn",
          damageKind: "burn",
          status: "dot",
        });
      });

      if (e.flash > 0) {
        e.flash -= dt;
        e.setGlow(e.flash > 0 ? FLASH : statusGlow(e));
      }

      if (e.state === "dying") {
        const k = Math.max(0, e.timer / T_DIE);
        /* 死亡：往前扑倒 + 下沉。**不缩小** —— 缩小读起来像「跑远了」，
           而绕 X 轴倒下是真的「倒了」，剪影一看就懂。 */
        e.group.rotation.x = (1 - k) * 1.35;
        e.group.position.y = e.position.y - (1 - k) * 0.9;
        e.setGlow(0x000000);
        if (e.timer <= 0) e.state = "dead";
        continue;
      }

      const dx = playerPos.x - e.position.x;
      const dz = playerPos.z - e.position.z;
      const dist = Math.hypot(dx, dz);

      // 出生上升期间不动、不打，也不该被算成威胁
      if (e.state === "spawn") {
        const k = 1 - Math.max(0, e.timer / T_SPAWN);
        e.group.position.y = e.position.y - (1 - k) * 1.9;
        if (e.timer <= 0) e.state = "chase";
        continue;
      }

      // 除了挥击的瞬间，一直转向玩家
      if (e.state !== "strike" && dist > 1e-3) {
        const want = Math.atan2(dx, dz);
        let delta = ((want - e.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (delta < -Math.PI) delta += Math.PI * 2;
        e.yaw += delta * (1 - Math.exp(-7 * dt));
      }

      const curSpeed = e.speed * combatMoveScale(e);
      let step = 0;
      if (e.state === "chase") {
        if (e.engaged) {
          if (dist > ATTACK_RANGE * combatAwarenessScale(e)) step = curSpeed * dt;
          else {
            e.state = "windup";
            e.timer = T_WINDUP;
            e.struck = false;
            /* slash 直接从头播，覆盖整个 windup + strike。
               timeScale 让它的时长对上 T_WINDUP + T_STRIKE —— 预设动作
               是按自己的节奏烘的，不缩放的话「挥出」的那一帧会和判定错开，
               看起来就是刀还没落下人已经掉血了。 */
            const slash = e.actions.slash;
            if (slash) {
              slash.timeScale = slash.getClip().duration / (T_WINDUP + T_STRIKE);
              e.play("slash", 0.08);
            }
          }
        } else {
          /* 没名额：在 RING 半径上绕圈等。
             ±0.5 的死区是必须的 —— 少了它，敌人会在「太近要退」和
             「太远要进」之间每帧翻转，读出来是原地高频抖动。 */
          if (dist > RING + 0.5) step = curSpeed * 0.85 * dt;
          else if (dist < RING - 0.5) step = -curSpeed * 0.7 * dt;   // 负值 = 后退
          // 切向漂移。外圈站桩会显得敌人「卡住了」，绕圈才有包围感
          if (dist > 1e-3) {
            const drift = curSpeed * 0.45 * dt * e.orbitDir;
            e.position.x += (-dz / dist) * drift;
            e.position.z += (dx / dist) * drift;
          }
        }
      } else if (e.state === "windup") {
        if (combatAttackScale(e) <= 0) {
          e.state = "stagger";
          e.timer = Math.max(0.18, e.statuses.get("silence")?.time ?? e.statuses.get("shock")?.time ?? 0.18);
          e.play("hurt", 0, 0, true);
          continue;
        }
        /* 预兆：整只烧红 + 略微后仰。
           手搓版的预兆是「胸口红核鼓大」，现在只有一个材质、没有可单独控制的
           红核了，所以改成脉冲整体 emissive。反而更好：红色是 npr.js 三色化里
           被保留的那一支，所以这个预兆不管光怎么打、从哪个角度看都读得到，
           而且比一个小红球更远就能看见。
           后仰是第二重保险 —— 万一玩家在色弱模式下也能靠姿态读出来。 */
        const k = 1 - Math.max(0, e.timer / T_WINDUP);
        e.setGlow(new THREE.Color(WINDUP_GLOW).multiplyScalar(k * 0.85).getHex());
        e.group.rotation.x = -k * 0.16;
        if (e.timer <= 0) {
          e.state = "strike";
          e.timer = T_STRIKE;
        }
      } else if (e.state === "strike") {
        // 挥出瞬间前倾，配合前冲。红光留一点残余，命中帧才刚灭
        const k = Math.max(0, e.timer / T_STRIKE);
        e.group.rotation.x = 0.2 * (1 - k);
        e.setGlow(new THREE.Color(WINDUP_GLOW).multiplyScalar(k * 0.5).getHex());
        step = 5.5 * dt;                      // 挥击带一点前冲
        if (!e.struck && e.timer <= T_STRIKE * 0.6) {
          e.struck = true;
          if (dist <= STRIKE_RANGE) onPlayerHit?.(e.damage);
        }
        if (e.timer <= 0) {
          e.state = "recover";
          e.timer = T_RECOVER;
        }
      } else if (e.state === "recover") {
        // 收势：姿态和红光都归零，回到 idle 的样子
        e.group.rotation.x *= Math.exp(-8 * dt);
        if (e.flash <= 0) e.setGlow(statusGlow(e));
        if (e.motion === "slash") e.play("idle", 0.2);
        if (e.timer <= 0) e.state = "chase";
      } else if (e.state === "stagger" || e.state === "flinch") {
        e.group.rotation.x *= Math.exp(-8 * dt);
        if (e.flash <= 0) e.setGlow(statusGlow(e));
        /* hurt 至少保持到受击窗口末尾，不能下一帧就开始淡回 idle。
         * 最后 0.05 秒再收势，短 flinch 也能清楚读到一次后仰。 */
        if (e.timer <= 0.05 && e.motion === "hurt") e.play("idle", 0.08);
        if (e.timer <= 0) e.state = "chase";
      }

      if (step !== 0 && dist > 1e-3) {
        e.position.x += (dx / dist) * step;
        e.position.z += (dz / dist) * step;
      }

      /* ── 移动 → walk，站定 → idle ──
       * **这就是「敌人像没绑骨骼」的真正原因。** 骨架一直是好的、mixer 也一直
       * 在跑，但我只给了 idle：敌人以 2.5 m/s 滑过来而腿一动不动，
       * 读起来就是一尊在平移的雕像。
       *
       * 判据用「这一帧实际动了多少」而不是 e.state：外圈绕行的敌人 state 也是
       * chase，但它可能正停在环上只做切向漂移，那时候该播 idle。
       * chase 之外的状态（windup/strike/hurt）有自己的动作，不参与。
       */
      if (e.state === "chase") {
        const currentSpeed = e.speed * combatMoveScale(e);
        const drift = e.engaged ? 0 : Math.abs(currentSpeed * 0.45 * dt);
        const moved = Math.abs(step) + drift;
        // 阈值取「半帧的步长」：低于它说明基本站着，抖动不会来回切动作
        e.play(moved > currentSpeed * dt * 0.35 ? "walk" : "idle");
      }

      /* walk 的播放速度跟着实际移速走。预设 walk 是按自己的节奏烘的，
         不对齐就会出现「脚步频率和位移不匹配」的滑步 —— 那是角色管线里
         记的第一条教训，敌人身上同样成立。
         1.35 m/s 是这条 clip 的名义步速（实测 Hip 漂移 1.54 单位 / 时长）。 */
      if (e.motion === "walk" && e.actions.walk) {
        const nominal = 1.35;
        e.actions.walk.timeScale = THREE.MathUtils.clamp((e.speed * combatMoveScale(e)) / nominal, 0.05, 2.2);
      }

      // 击退衰减
      if (e.push.lengthSq() > 1e-5) {
        e.position.x += e.push.x * dt;
        e.position.z += e.push.z * dt;
        e.push.multiplyScalar(Math.exp(-7 * dt));
      }
    }

    // ── 互相分离 ──
    // 少了这一步，所有敌人会精确重合成一个 —— 它们的目标完全相同。
    // 14 个敌人最多 91 对，直接两两算，不值得上空间划分。
    for (let i = 0; i < this.list.length; i += 1) {
      const a = this.list[i];
      if (!a.alive || a.state === "spawn") continue;
      for (let j = i + 1; j < this.list.length; j += 1) {
        const b = this.list[j];
        if (!b.alive || b.state === "spawn") continue;
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const d = Math.hypot(dx, dz);
        if (d >= SEPARATION) continue;
        // 完全重合时给一个确定的方向，不用随机 —— 随机会让它们抖
        const nx = d > 1e-4 ? dx / d : 1;
        const nz = d > 1e-4 ? dz / d : 0;
        const push = (SEPARATION - d) / 2;
        a.position.x -= nx * push;
        a.position.z -= nz * push;
        b.position.x += nx * push;
        b.position.z += nz * push;
      }
    }

    // ── 收尾：场景碰撞 + 地面高度 + 写回 three 对象 ──
    for (const e of this.list) {
      if (e.state === "dying" || e.state === "dead") continue;
      this.stage.resolve(e.position, BODY_RADIUS);
      e.position.y = this.stage.groundHeightRaw(e.position.x, e.position.z);
      if (e.state !== "spawn") {
        e.group.position.copy(e.position);
        e.group.position.y += combatLift(e);
      } else e.group.position.set(e.position.x, e.group.position.y, e.position.z);
      e.group.rotation.y = e.yaw + e.yawOffset;
    }

    // 死透的移出场景
    for (let i = this.list.length - 1; i >= 0; i -= 1) {
      if (this.list[i].state !== "dead") continue;
      this.group.remove(this.list[i].group);
      this.list[i].dispose();
      this.list.splice(i, 1);
    }
  }

  /**
   * 挡在镜头和角色之间的敌人淡出。
   *
   * 敌人会**从各个方向围上来**，包括正后方 —— 那一个会整只糊在镜头前，
   * 把角色完全盖住。实拍两次才把这件事看清：
   *
   *   第一版按「离镜头多近」淡出（< 3.2m），实测完全没用 ——
   *   正后方的敌人站在角色身后 2m，离镜头有 3m，压根没进阈值，
   *   可它在屏幕上就是盖住了角色。**「离镜头近」和「挡住角色」是两件事。**
   *
   * 判据只有一条：**比角色更靠近镜头就淡出，越近淡得越狠。**
   *
   * 中间试过「投影到视线上，横向偏移小于 0.7m 才算挡」，实测也不对：
   * 米做的横向阈值在近处根本不成立 —— 同样 1.5m 的偏移，在 2m 处糊满屏幕、
   * 在 12m 处只是个小点。而且真正遮挡最狠的那个敌人是**贴在角色侧后方**的，
   * 它沿视线的投影和角色几乎一样，「更近」这个条件差之毫厘就整个失效。
   * 干脆去掉横向判据：比角色近而又偏出画面的敌人，淡了也没人看得见，
   * 白淡一个不要紧；漏掉一个挡住角色的才要紧。
   *
   * 淡出而不是推开或缩小：那两种都会改战斗判定，凭空给玩家一个背后安全区。
   *
   * 墨色和朱红**分开淡**：身体淡到 0.1（不挡视线），红腰环和红核只淡到 0.35。
   * 于是「背后有一个敌人、而且它正在起手」这条信息仍然读得到 ——
   * 全部淡掉等于把背后偷袭变成无法预警。
   */
  fadeOccluders(camera, playerPos) {
    const camDistPlayer = Math.hypot(
      playerPos.x - camera.position.x,
      playerPos.z - camera.position.z
    );

    for (const e of this.list) {
      const camDist = Math.hypot(
        e.position.x - camera.position.x,
        e.position.z - camera.position.z
      );

      let kInk = 1;
      let kRed = 1;
      // 贴到镜头跟前（< 1.3m）连鬼影都是满屏一片，直接整只隐掉
      const hidden = camDist < 1.3;
      if (!hidden && camDist < camDistPlayer - 0.25) {
        /* 幂次而不是线性。线性太温柔：站在角色正后方 2m 的敌人
           （camDist 3 / 角色 5）线性只淡到 0.52，实拍看还是一块板。
           2.2 次方把它压到 0.26，而快贴到角色的那些几乎不受影响。 */
        const t = THREE.MathUtils.clamp(
          (camDist - 1.3) / Math.max(0.8, camDistPlayer - 1.3), 0, 1
        );
        const ramp = t ** 2.2;
        kInk = 0.1 + 0.9 * ramp;
        kRed = 0.35 + 0.65 * ramp;
      }

      e.group.visible = !hidden;
      if (hidden) continue;
      /* 只有一个材质，没法把「墨色身体」和「朱红读点」分开淡。
         取两者中间偏保守的那档：淡到 0.25 而不是 0.1，
         这样贴图上的红件（腰带 / 圆珠 / 填朱碑文）还留得住，
         背后偷袭仍然有预警。 */
      const k = kInk * 0.35 + kRed * 0.65;
      for (const m of e.mats) {
        const want = k < 0.99;
        // transparent 变化要重编 shader，只在真的翻转时才置 needsUpdate，
        // 否则每帧重编，掉帧比遮挡还严重
        if (m.transparent !== want) {
          m.transparent = want;
          m.needsUpdate = true;
        }
        m.opacity = k;
        // 半透明件写深度会让 npr.js 的深度边缘检测描出一圈假轮廓
        m.depthWrite = k > 0.9;
      }
    }
  }

  /**
   * 离玩家最近那个敌人的韧性，给调试面板用。
   * 调参时必须看得到「还差几刀破防」，否则只能靠数挥刀次数猜。
   */
  poiseSample(from) {
    const e = this.nearest(from, 6);
    if (!e) return null;
    // kind 是 KINDS 的对象，没有名字字段 —— 从文件名取，直接塞进模板会印出 [object Object]
    const name = e.kind?.file?.replace(/\.glb$/, "") ?? "?";
    return { kind: name, ratio: e.poise.ratio, value: e.poise.value, max: e.poise.max };
  }

  /** 离玩家最近的活敌人（在半径内）。攻击时的自动转向用它。 */
  nearest(from, radius) {
    let best = null;
    let bestDist = radius;
    for (const e of this.list) {
      if (!e.alive || e.state === "spawn") continue;
      const d = Math.hypot(e.position.x - from.x, e.position.z - from.z);
      if (d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }

  dispose() {
    this.clear();
    this.threeScene.remove(this.group);
  }
}
