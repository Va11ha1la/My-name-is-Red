import "./style.css";
import * as THREE from "three";
import { loadCharacter } from "./character.js";
import { InputController } from "./controller.js";
import { FollowCamera } from "./camera.js";
import { NprRenderer } from "./npr.js";
import { Debug } from "./debug.js";
import { MotionBricksDriver } from "./motionbricks.js";
import { Vfx } from "./vfx.js";
import { VortexRebuild } from "./vortex.js";
import { BikeTransform } from "./transform.js";
import { BikeVehicle } from "./vehicle.js";
import { TireTrail } from "./tiretrail.js";
import { WallRunner, findWall } from "./wallrun.js";
import { WeaponRack } from "./weaponrack.js";
import { ARSENAL, BY_KEY, HAND_WEAPONS, BIKE_WEAPONS } from "./arsenal.js";
import { MovePanel } from "./movepanel.js";
import { buildStage } from "./stage.js";
import { buildInfernalHighway } from "./highway.js";
import { nextSceneId, prevSceneId, resolveSceneId, SCENE_BY_ID, DEFAULT_SCENE } from "./scenes/index.js";
import { Campaign, LEVELS, PLAYABLE_COUNT } from "./campaign.js";
import { EnemyField, hitSpecFor } from "./enemy.js";
import { Boss, loadBoss, bossSpecFor } from "./boss.js";
import { Poise } from "./poise.js";
import { ExitField } from "./gate.js";
import { RideOutro } from "./rideoutro.js";
import { Director, GRADE } from "./director.js";
import { Autopilot } from "./autopilot.js";
import { SHOT_KEYS, SHOTS } from "./cinema.js";
import { Hud } from "./hud.js";
import { ImportedCasting } from "./casting/bridge/ImportedCasting.js";
import { CastingDamage } from "./casting/bridge/damage.js";
import { CastingTargeting } from "./casting/bridge/targeting.js";
import { CastingRide } from "./casting/bridge/ride.js";
import { LINEAR_SKILLS, AVATAR_SKILLS, FORGE_SKILLS, skillById } from "./casting/bridge/skills.js";
import { ForgeCasting } from "./forge/index.js";
import { SfxDirector } from "./sfx.js";

const stage = document.getElementById("stage");
const loading = document.getElementById("loading");
const debugEl = document.getElementById("debug");
const hintEl = document.getElementById("hint");
const motionDebugParams = new URLSearchParams(location.search);
const sfx = new SfxDirector({ debug: motionDebugParams.get("sfxDebug") === "1" });
if (motionDebugParams.get("sfxDebug") === "1") window.__sfx = sfx;
const autoRide = motionDebugParams.get("autoRide") === "1";
/* 导入技能的预热闸门。
 *
 * **初值必须是 true。** 面板在角色加载完成之前就渲染好了，按钮那一刻就能点；
 * 而预热要等 casting 构造出来（角色就位之后）才开始。初值给 false 的话
 * 这中间有一个窗口，玩家点下去正好撞上整段着色器编译 —— 实测第一发卡了
 * 29.7 秒，比不做预热还糟。
 *
 * 现在预热整段都在加载画面里做（见 preload()），揭幕时就已经落回 false；
 * 这个标志剩下的作用是**兜住加载失败**：casting 建不起来时技能本来也用不了，
 * 一直关着是对的。
 */
const castRuntime = {
  warming: true,
};

/**
 * ?peace=1 —— 不刷敌人。
 *
 * 调技能和特效时最需要的一个开关：十个导入技能连着放一遍要三十多秒，
 * 而遭遇战不会等你，人在施法硬直里就被打死了，截出来全是败北画面。
 * 场景、门、角色、技能全都照常，只是这一间没有敌人。
 */
const peaceMode = motionDebugParams.get("peace") === "1";
const forcedMotionStyle = motionDebugParams.get("mbStyle") || "";
const forcedMotionMove = motionDebugParams.get("mbMove") === "1";
const debugForward = new THREE.Vector2(0, 1);
const zeroMove = new THREE.Vector2(0, 0);   // 败北后喂给角色的空输入

if (matchMedia("(pointer: coarse)").matches) document.body.classList.add("touch");

/* --------------------------------------------------------------- 渲染器 */
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NoToneMapping;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a0a);

/* 给无头验证脚本用的抓手（scripts/verify-enemy-motion.mjs）。
   「动画有没有在跑」是**时间上**的判据，截图证明不了 —— 一张静止的图里，
   播着 idle 的敌人和一尊雕像长得一模一样，这正是「敌人像没绑骨骼」那次
   误判的由来。所以留个口子让脚本能隔帧采样骨头的世界坐标。
   只在 dev 挂：生产构建里 import.meta.env.DEV 是 false，整段会被摇掉。 */
if (import.meta.env.DEV) {
  window.__scene = scene;
  window.__THREE = THREE;
  /* 着色器程序清单。「第一次做某个动作卡一下」的成因只有两种：
     现编着色器，还是现拉资源。renderer.info.programs 的长度能直接分辨 ——
     动作前后数字涨了就是在编译。没有这个口子只能靠猜。 */
  window.__renderer = renderer;
  /* 玩法状态的只读抓手。「卡死」有四种成因（渲染循环挂了 / 动画卡住 /
     位移被锁 / 输入被吞），截图下来全都长一样 —— 一张静止的图分不出是哪一种。
     要分开就得在时间上采样这些标志，见 scripts/probe-spell.mjs。
     用 getter 而不是直接赋值：character 等对象是加载完才创建的。 */
  window.__dbg = {
    get character() { return character; },
    get show() { return show; },
    get invuln() { return invuln; },
    get rack() { return rack; },
    get morph() { return morph; },
    /* 相机和载具。演出类验证要同时读「镜头在哪」和「车在哪」——
       两者的**相对关系**才是判据（镜头抬高 = camY 高于 bikeY 一大截），
       单独读任何一个都说明不了问题。 */
    get camera() { return follow; },
    get vehicle() { return vehicle; },
    /* 分镜导演。**演出是时间上的量** —— 一张静止的图里，「慢镜头正在放」
       和「游戏卡住了」长得一模一样（这条教训在 README 里写过一次了）。
       要分开只能隔帧采样 timeScale 和 playing。 */
    get director() { return director; },
    /* 锁定和自动走位。同样是时间上的量：「镜头锁着没有」只能靠
       连续采样朝向和目标的夹角来判，单帧截图里锁定和碰巧对着看
       长得一模一样。 */
    get autopilot() { return autopilot; },
    /* 韧性是**时间上**的量：一张静止的图里，「打不断」和「没打中」长得一样。
       要验证只能隔次采样，所以把玩家韧性和敌人列表都开个只读口子。
       见 scripts/verify-poise.mjs 的同类判据。 */
    get poise() { return playerPoise; },
    get enemies() { return enemies; },
    get sfx() { return sfx; },
    /* Boss 的朝向修正量。验证脚本用它做**判据自检**：
       解剖学量出的面朝角应当等于 rotation.y − yawOffset。
       不等说明判据本身错了（比如拿摆动中的脚趾当基准），
       而不是 Boss 转错了 —— 这个区分很关键，否则会去"修"没坏的东西。 */
    get boss() { return boss; },
    get bossYawOffset() { return boss?.yawOffset ?? 0; },
    /* 导入技能的活动状态。调色验收要区分两件在截图里长得一模一样的事：
       「技能放出来了但颜色不对」和「技能压根没放出来」。
       第一版只数像素，遇到瞄偏（射线擦地平线解不出落点）就把"没放出来"
       报成了"颜色没变"，然后差点去改本来没问题的调色板。 */
    get casting() { return casting?.skillState ?? null; },
    /* 自研技能的活动状态。和上面同一个理由：实拍验收要区分
       「技能放出来了但看不见」和「根本没放出来」，截图里两者一模一样。 */
    get forge() { return forge?.skillState ?? []; },
    /* 瞄准状态。武装了却放不出来时，卡在哪一步只能从这里看：
       armed 有值说明武装成功，valid=false 说明瞄准点被判为无效（太近/没打到地面），
       两者都对却不出手才轮到怀疑施法动作那一段。 */
    get aim() {
      const t = targeting;
      const a = casting?.aim;
      return t ? {
        mode: t.mode, armed: t.armed,
        aimArmed: a?.isArmed, valid: a?.valid, distance: a?.distance,
        element: a?.element, shape: a?.shape,
      } : null;
    },
    /* 施法层的**活对象**，不是快照。
       起点偏移那类问题必须在同一帧里同时读角色位置、瞄准 origin、
       ability.origin 和 group 的世界矩阵 —— 快照对象拿不到后两个，
       而三段里到底哪一段在漂，只有并排比才分得出来。 */
    get castingRaw() { return casting ?? null; },
    /* 当前场景对象。**给魔神攻击轮转的验证用**（scripts/verify-monster-model.mjs）。
       三招只在骑行时推进，而无头环境里变形演出走不完（trigger 返回 true、
       playing 变成 "toBike"，但 state 停在 "human"）—— 拿不到骑行状态就
       验不到激光起点。开这个口子让验证脚本能直接推 rideHazards，
       测的仍是真代码，只是绕开了变形那一段。 */
    get stage() { return activeStage ?? null; },
  };

  /* 战役状态的只读抓手（scripts/verify-campaign.mjs）。
     关卡进度是**逻辑量**，截图证明不了：HUD 上写着「2 / 9」不代表 loadScene
     真的换了场景。所以判据直接读这里，而不是读 HUD 文字。
     全部用 getter —— run 在这一段之后才声明，直接赋值会撞上暂时性死区。 */
  /**
   * ── 分镜看片的抓手（scripts/shoot-cinema.mjs）──
   *
   * seek 是关键：把镜头的时间指针**直接放到**某个进度再渲一帧。
   * 不能靠「起镜头然后等到 40%」—— 软件光栅下帧率个位数，等出来的是
   * 一个别的进度（rideoutro 那次就栽在这：用 sleep 等演出，测出
   * camY=4.16 判定抬升失败，而实际抬升是好的，只是还没走到）。
   * seek 之后拍到的一定是那个进度。
   */
  window.__cinema = {
    SHOTS,
    keys: SHOT_KEYS,
    /** 起一个镜头并跳到指定进度（0~1）。 */
    seek(key, p = 0) {
      if (!previewShot(key)) return false;
      const cc = director.cinema;
      cc.time = cc.duration * Math.max(0, Math.min(1, p));
      /* 立刻按新时间摆一次相机 —— 不然要等下一帧主循环才生效，
         而截图可能就发生在这一帧。 */
      cc.update(0, follow.camera);
      return true;
    },
    progress() { return director.cinema.progress; },
    playing() { return director.cinema.playing; },
    stop() { director.cinema.stop(); },
  };

  /** 弹簧头看片抓手（scripts/shoot-spring.mjs）。见 boss.js 的 springHold。 */
  window.__spring = {
    /** 把弹簧钉在某个伸长量（−1 压到底 ~ +1 全伸）。 */
    set(v) {
      if (!boss?.spring?.ok) return null;
      boss.springHold = Math.max(-1, Math.min(1, v));
      return boss.springHold;
    },
    /** 放开，交还给状态机。 */
    release() {
      if (boss) boss.springHold = null;
      return true;
    },
    get() { return boss?.spring?.extend ?? null; },
    reach() { return boss?.spring?.reachMeters ?? null; },
  };

  window.__campaign = {
    get index() { return run.index; },
    get level() { return run.level; },
    get sceneId() { return run.sceneId; },
    get displayIndex() { return run.displayIndex; },
    get dead() { return run.dead; },
    get cleared() { return run.cleared; },
    get freeRoam() { return freeRoam; },
    get rideDistance() { return run.rideDistance; },
    get rideGoal() { return run.level?.rideDistance ?? 0; },
    /* 离场演出的状态。**必须暴露** —— 「演出在放」和「演出已经结束但
       场景还没换」在截图里都是一片黑，分不出是哪一种。 */
    get outro() {
      return {
        playing: rideOutro.playing,
        time: rideOutro.time,
        fade: Number(rideOutro.overlay.style.opacity || 0),
        visible: rideOutro.overlay.style.display === "block",
      };
    },
    /* 把里程直接推到终点。验证用 —— 真跑 3 公里在软件光栅下要好几分钟，
       而要测的是"跑满之后会发生什么"，不是"跑得动吗"。 */
    skipRideTo(meters) {
      run.rideDistance = meters;
      return run.rideDistance;
    },
    /* 传送到某个坐标。**验证走进出口用的** —— 模拟按键走过去要好几秒，
       中途会被敌人碰撞和地形推开，测出来的是"走路能不能到"而不是
       "进门会不会跳关"。传送把这两件事分开。 */
    teleport(x, z) {
      if (!character) return false;
      character.position.x = x;
      character.position.z = z;
      character.velocity.set(0, 0, 0);
      return true;
    },
  };
}

const follow = new FollowCamera(innerWidth / innerHeight);
scene.add(follow.camera);

/* 摩托公路专用 HUD。用 DOM 只显示速度和状态，不把驾驶信息塞进战斗 HUD。 */
const rideHud = document.createElement("section");
rideHud.id = "ride-hud";
rideHud.innerHTML =
  `<span class="ride-kicker">炼狱机道 // INFERNAL EXPRESS</span>` +
  `<strong data-ride-speed>000</strong><em>km/h</em>` +
  `<span data-ride-state>按 7 裂变为摩托</span>` +
  `<div class="ride-dist"><i></i></div>`;
document.getElementById("app").append(rideHud);
const rideSpeedEl = rideHud.querySelector("[data-ride-speed]");
const rideStateEl = rideHud.querySelector("[data-ride-state]");
const rideDistEl = rideHud.querySelector(".ride-dist > i");

/* 驾驶关的离场演出（跑满里程 → 镜头抬高 → 车驶远 → 没入黑暗）。
   黑场用一个盖在画布上的 div，不走 NPR 后处理 —— 理由见 rideoutro.js 文件头。 */
const rideFade = document.createElement("div");
rideFade.id = "ride-fade";
document.getElementById("app").append(rideFade);
const rideOutro = new RideOutro(rideFade);

/* Boss 战的分镜导演。画面边缘的红光用 DOM，理由和 rideFade 一样：
   NPR 链最后一道是三色化，往里插 pass 要改 composer 顺序，而这只是个边框。 */
const tellRing = document.createElement("div");
tellRing.id = "tell-ring";
document.getElementById("app").append(tellRing);
const director = new Director(tellRing);

/* Boss 战自动走位。前后由它接管（维持交战距离），左右留给玩家 ——
   见 autopilot.js 文件头。只在 Boss 战开，杂鱼关和驾驶关全手动。 */
const autopilot = new Autopilot();

/**
 * ── 分镜预览 ──
 *
 * `Alt+1..7` 直接放第 n 个镜头，`?cinema=brush` 进场就放。
 * **这是 cinema.js 从 director.js 拆出来的全部理由** —— 镜头语言要反复调，
 * 而每次调都要打到 Boss 起手、按对防御、才能看一眼 1.15 秒的镜头，
 * 那就永远调不好。有了这个入口，改一个数、刷新、按一下键，一秒一次迭代。
 *
 * 主体和目标：玩家和 Boss。Boss 不在场（杂鱼关、还在加载）时用玩家前方
 * 4 米的一个虚拟点 —— 镜头库里所有机位都是在「主体-目标连线」的基里
 * 表达的，给个假目标就能预览构图，不必非得有 Boss。
 */
const _previewTarget = new THREE.Vector3();
function previewShot(key) {
  if (!character) return false;
  const target = boss?.position ?? _previewTarget.set(
    character.position.x + Math.sin(character.yaw) * 4,
    character.position.y,
    character.position.z + Math.cos(character.yaw) * 4
  );
  const ok = director.cinema.play(key, follow.camera, character.position, target);
  console.info(ok ? `[cinema] ${SHOTS[key].name}（${key}）` : `[cinema] 没有这个镜头：${key}`);
  return ok;
}

/* ----------------------------------------------------------------- 光照 */
// Tripo 出的是 PBR 材质，没有光会全黑。半球光给基调，平行光给方向和阴影。
scene.add(new THREE.HemisphereLight(0xf2efe9, 0x1a1a1a, 1.15));

const sun = new THREE.DirectionalLight(0xffffff, 2.1);
// 方向仍是 4.5:7.5:3.5（灯光观感不变），但距离拉到 4 倍。
// 原来灯只在 9.4 单位外，阴影框撑到 ±18 之后台面边缘的柱子会掉到 near 平面前面被裁掉。
sun.position.set(18, 30, 14);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
// 阴影框按台面半径 14 撑开。代价是阴影贴图密度从 128 texel/m 掉到约 57 texel/m，
// 在五级量化 + 轮廓线下看不出来；撑不开的代价是远处柱子完全没有阴影，
// 而阴影在这套 NPR 里是深度边缘的一部分，缺了非常明显。
sun.shadow.camera.left = -18;
sun.shadow.camera.right = 18;
sun.shadow.camera.top = 18;
sun.shadow.camera.bottom = -18;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 80;
sun.shadow.bias = -0.0012;
scene.add(sun);

// 红色补光只用来压住背光面纯黑。强度不能高 —— 0.9 会把全场染成暗红褐色，
// 和「黑白红」的三色目标正好相反（第一版就是这么翻的车）。
const rim = new THREE.DirectionalLight(0xe0301e, 0.22);
rim.position.set(-5, 2.5, -4);
scene.add(rim);

/* ----------------------------------------------------------------- 玩法层
 * 线性战役：11 关固定顺序（5 杂鱼区 + 3 过渡 + 3 Boss），关卡表在 campaign.js。
 * 一关 = 一个场景 + 一场遭遇，打完升起出口，走进去进下一关。
 *
 * 场景之间**没有几何连接**。buildStage + dispose 本来就是「换一间独立关卡」，
 * 接上一个触发器就成了关卡跳转。
 *
 * run 是唯一跨场景存活的对象：血和进度都在它身上。
 * 挂在 stage 上会在换关的那一帧连着房间一起被 dispose 掉。
 *
 * 变量名保留 `run` 而不是改成 `campaign`：它在 main.js 和 hud.js 里有近 50 处
 * 引用，且语义没变（"这一趟游戏的状态"）。改名只会制造一次纯噪声的大 diff。
 */
const seedParam = Number.parseInt(motionDebugParams.get("seed") ?? "", 10);
const run = new Campaign(Number.isFinite(seedParam) ? seedParam : 0x9ed10);
// 传包装函数而不是 run.rand 本身：enter() 会重建 rand，直接传会一直用旧的
const enemies = new EnemyField(scene, () => run.rand());
const gates = new ExitField(scene);
const hud = new Hud(document.getElementById("hud"), document.getElementById("hud-center"));
let roomCleared = false;

/**
 * 大场 Boss。
 *
 * 只有 role: "grand" 的房间（altar，每 5 层一座）才生成，其余房间恒为 null。
 * 和 enemies 并存而不是取代它 —— Boss 战里仍然有杂兵，压力来自
 * 「要躲 Boss 的大招，同时不能被小怪缠住」，这比单挑一个大血条有层次。
 *
 * 开门的判据因此要**同时**看两边：enemies.cleared && !boss.alive。
 */
let boss = null;
/* Boss 是否已经真的入场过。**开门判据必须看它** —— Boss 关没有杂兵，
   判据只剩"Boss 死了"，而 GLB 加载那几秒 boss 还是 null，
   不区分"还没来"和"已经死了"的话，门会在 Boss 入场之前就升起来。 */
let bossExpected = false;
let invuln = 0;          // 无敌帧剩余秒数
let deathHold = 0;       // 死亡后的输入缓冲，防止连按 Enter 直接跳过败北画面

/**
 * 玩家韧性。挨打照样掉血，但只有把这条打空才会被打断当前招式。
 *
 * 满值 96，是敌人基准（34）的近 3 倍 —— 玩家韧性该更高，理由有两条：
 *   1. 敌人是一群，玩家只有一个。同样的韧性下，两个敌人轮流平A 就能把玩家
 *      永远锁在受击动作里，那不是难度，是没得玩。
 *   2. 玩家被打断的是一整套连段 + 镜头会晃，一次的代价本来就比敌人大。
 * 敌人一拳按 damage×0.5 折算韧性伤害（见 Enemy#hurt 的默认值），
 * 第 1 层敌人 ~9 伤害 = 4.5 韧性，要连挨 21 下才破 —— 换句话说，
 * 玩家的招式基本不会被杂兵打断，但被围住持续挨打仍然会破防。
 */
const playerPoise = new Poise(96);

/** 把战役状态里能改角色运动参数的量同步到角色上。
 *  目前只有 haste（恒为 0，见 campaign.js 的说明），留着是为了以后按章节调强度。 */
function syncBoons() {
  if (character) character.speedScale = 1 + run.haste;
}

/* ----------------------------------------------------------------- 场地 */
// 场景是数据驱动的：spec 在 src/scenes/*.js，装配器在 src/stage.js。
// 加载完成前 activeStage 为 null，循环里不做碰撞 —— 角色此时还没进场，不会有问题。
// 变量名不能叫 stage：那个已经是 DOM 里的画布容器了。
let activeStage = null;
let sceneId = resolveSceneId(motionDebugParams.get("scene"));
let sceneLoading = false;

function loadScene(id) {
  if (sceneLoading) return;
  sceneLoading = true;
  const previous = activeStage;
  activeStage = null;
  /* 上一间的敌人和门立刻清掉，不等新场景装好。
     它们持有的是**旧** stage 的 resolve/groundHeightRaw，
     留到下一帧就是在一个已经 dispose 的房间里做碰撞。 */
  enemies.clear();
  gates.clear();
  /* Boss 和敌人同理：它持有的是**旧** stage 的 resolve/groundHeightRaw，
     留到下一帧就是在一个已经 dispose 的房间里做碰撞。 */
  if (boss) {
    scene.remove(boss.group);
    boss.dispose();
    boss = null;
  }
  bossExpected = false;
  roomCleared = false;
  /* 锁定和自动走位是**跟着 Boss 的**，换关必须解掉 ——
     不解的话相机会继续朝着一个已经 dispose 的对象的坐标看，
     而那个坐标不再更新，表现是镜头僵在某个方向。 */
  follow.setLock(null);
  autopilot.enabled = false;
  autopilot.reset();
  /* 换房时在飞的技能必须一起清掉。它们的判定记在**上一间**的敌人身上，
     而那批敌人刚被 clear 掉了；留着的话下一间开局就会挨一发上一间的技能。 */
  targeting?.cancel("room");
  castingDamage?.clear();
  casting?.clear();
  forge?.clear();
  sfx.reset();
  ride?.cancel();
  /* 演出还在放的时候换场景 = 它是被打断的（调试翻场景、败北重来），
     不是正常收尾。正常收尾走的是 hold()，那时 playing 已经是 false，
     这一句不会误伤它保持的黑场。 */
  if (rideOutro.playing) rideOutro.end();
  /* 分镜同理：窗口和演出都记在**上一个** Boss 身上，留着的话
     下一关开局会顶着一个永远等不到挥出的窗口（时间被压在 0.82）。 */
  director.reset();
  // 火痕的点是**世界坐标**：不清的话换房后它会从新场地的原点拖一条线
  // 回到上一间的坐标去，横穿整个房间
  tireTrail.clear();
  pendingCast = null;
  castCooldowns.clear();
  const build = SCENE_BY_ID[id]?.rideOnly
    ? Promise.resolve(buildInfernalHighway(scene, {
        quality: motionDebugParams.get("roadQuality") ?? "high",
      }))
    : buildStage(scene, SCENE_BY_ID[id]);
  build
    .then((built) => {
      // 新场景装好之后才拆旧的，避免中间有一帧空场
      previous?.dispose();
      activeStage = built;
      sceneId = id;
      sceneLoading = false;

      /* 魔神巨手砸地 → 喷火球。
       *
       * 火球复用**玩家技能的 MeteorAbility**（体积火拖尾那套），不另做一份：
       * 场景里已经有一套完整的火焰视觉，再写第二套就是两份互相漂移的真相 ——
       * 这条管线上「同一个事实存两份」翻过好几次车。
       *
       * 从手掌位置往玩家方向丢，距离按当前间距算。casting 还没就绪时
       * （开局预热期）静默跳过：少一发火球比开局卡一下好。 */
      built.setSlamHandler?.((at) => {
        if (!casting || !character) return;
        const origin = new THREE.Vector3(at.x, 2.4, at.z);
        const toPlayer = new THREE.Vector3()
          .subVectors(character.position, origin)
          .setY(0);
        const distance = THREE.MathUtils.clamp(toPlayer.length(), 8, 42);
        if (toPlayer.lengthSq() < 1e-6) toPlayer.set(0, 0, -1);
        toPlayer.normalize();
        casting.castLinear(origin, toPlayer, distance, "meteor");
        show.shake = Math.max(show.shake, 1.2);
      });
      /* 出生点回到场心。**必须重置** —— 玩家是走到边缘的门里进来的，
         不重置就会顶着新场地的边界出生，而下一间的边界形状可能完全不同
         （r14 圆盘 → 26×5.5 走廊），直接出生在场外。
         场心是安全的：validate-stages.mjs 的判据之一就是出生点 2m 内无物。 */
      if (character) {
        character.position.set(0, 0, 0);
        character.velocity.set(0, 0, 0);
        character.setRootLift(0);
        character.setGroundHeight(built.groundHeightRaw(0, 0));
      }
      vehicle.setRoadMode(Boolean(built.spec.rideOnly));
      // plan 为 null = 这一关不打架。纯驾驶关本来就走这条路，?peace=1 复用它
      const plan = (built.spec.rideOnly || peaceMode) ? null : run.encounter();
      if (plan) enemies.begin(built, plan);

      /* 大场才有 Boss。
         异步加载，装好之前 boss 仍是 null，循环里所有分支都做了空判 ——
         Boss 晚一秒入场没关系（本来就有 T_SPAWN 的入场演出），
         但**必须校验场景没被换掉**：加载期间玩家可能已经走进下一间了，
         那时把 Boss 加进新房间就是凭空刷一个大怪。 */
      /* 每个场景都有自己的 Boss（图鉴见 boss.js 的 BOSSES）。
         原来只在 role === "grand" 时生成 —— 那是只有祭主一个 Boss 时的写法。
         bossSpecFor 返回 null 表示这一间没有（highway 就没有）。 */
      /* ── 哪些关有 Boss ──
       * 八个场景的 Boss 图鉴（boss.js 的 BOSSES）**全部保留**，一个都没删。
       * 但战役流程里只有 kind: "boss" 的三关会刷它 —— 杂鱼区遇到 Boss
       * 就不是杂鱼区了。
       *
       * 调试入口（?scene=xxx / Alt+, / Alt+.）**不受此限**：那条路走 freeRoam，
       * 八个 Boss 随便看。这正是「先不选 Boss」要的东西 —— 战役里挂三个，
       * 其余五个仍然能单间进去比较。 */
      /* **不再看 plan**：Boss 关的 encounter() 返回 null（那一关没有杂兵，
         见 campaign.js），拿 plan 当前置条件会让 Boss 一起消失。
         驾驶关靠 rideOnly 排除 —— 机道上没有 Boss 图鉴条目，
         bossSpecFor 自己会返回 null。 */
      const wantsBoss = freeRoam || Boolean(run.level?.boss);
      if (!built.spec.rideOnly && !peaceMode && wantsBoss && bossSpecFor(id)) {
        const forScene = id;
        /* ── 这里**不等预热** ──
         * 一度写成 `Promise.all([loadBoss(), warmupReady])`，想躲开
         * 「compileAsync 轮询期间改 scene 会整页挂掉」那个竞态。
         * 但技能预热的超时上限是 180s（软件光栅下真会用满），等于把 Boss 入场
         * 押在它后面 —— 实测等 110 秒验证脚本仍然报「场景里没有 boss」，
         * 一个渲染优化把玩法内容锁住了，这个耦合本身就是错的。
         *
         * 竞态在**源头**修掉了：preload() 里的 parked 把懒加载容器摘出场景，
         * compileAsync 压根遍历不到会变的东西。Boss 只要不在那两段编译的
         * 同一帧加进去就没事，而它的加载路径（5MB GLB + 场景装配）
         * 天然比编译起步晚得多。 */
        loadBoss(forScene).then((tpl) => {
          if (!tpl || sceneId !== forScene || activeStage !== built) return;
          boss = new Boss(tpl, run.bossStats());
          /* 出生在场地后方，不是场心 —— 场心是玩家的出生点，
             叠在一起会把玩家卡进 1.35m 的碰撞体里。 */
          boss.position.set(0, built.groundHeightRaw(0, -8), -8);
          /* 面朝场心（玩家的出生点）。
             yaw 的惯例是「0 = +Z」，前进向量 = (sin yaw, cos yaw) ——
             Boss 站在 z=−8，场心在 z=0，所以朝 **+Z**，yaw = 0。
             这里原本写的是 Math.PI，那是朝 −Z，等于**背对**玩家出场：
             入场演出（T_SPAWN 1.6s，期间不转向）整段都在给玩家看后脑勺，
             然后才尴尬地转过来。 */
          boss.yaw = 0;
          scene.add(boss.group);
          /* 挂进 EnemyField 的扇形判定，玩家的每一招自动能打到它 ——
             不必在 5 个 strike 调用点各写一遍。 */
          enemies.setExtraTarget(boss);
          bossExpected = true;
          /* ── Boss 入场即锁定 + 开自动走位 ──
           * 两条都只在**战役的 Boss 关**开：自由模式（?scene=）是看资产用的，
           * 锁死镜头会让人没法绕着看模型。
           *
           * 锁定传的是 **boss.position 这个对象本身**（活引用），
           * 相机每帧读它 —— 传快照的话 Boss 一动镜头就不跟了。
           * 高度传图鉴里的 spec.height，因为八个 Boss 3.3~4.5 各不相同，
           * 而构图要按它留出上方空间。 */
          const bossLevel = freeRoam ? false : Boolean(run.level?.boss);
          if (bossLevel) {
            follow.setLock(boss.position, boss.spec.height ?? 3.6);
            autopilot.enabled = true;
            autopilot.reset();
            console.info(`[lock] 锁定 ${boss.spec.name}（高 ${boss.spec.height}m）· 自动走位开`);
          }
          console.info(`[boss] ${boss.spec.name}入场 · ${forScene} · HP ${boss.maxHp}`);
        });
      }
      /* 驾驶关的黑场揭幕。**必须在这里而不是演出结束时** —— loadScene 是
         异步的（场景装配 + GLB），演出一放完就揭幕会让玩家看到旧场景闪一下。
         非驾驶关进来时 overlay 本来就是隐藏的，reveal 只是空转一次。 */
      if (rideOutro.overlay.style.display === "block") rideOutro.reveal();

      syncBoons();
      const tag = freeRoam ? "自由" : `${run.displayIndex}/${PLAYABLE_COUNT} ${run.level?.name ?? ""}`;
      console.info(
        `[level] ${tag} · ${built.spec.name}（${built.spec.id}/${built.spec.role}）` +
          ` · 碰撞体 ${built.colliders.length}` + (plan ? ` · 遭遇 ${JSON.stringify(plan)}` : " · 自由驾驶")
      );
    })
    .catch((error) => {
      sceneLoading = false;
      activeStage = previous ?? null;
      // 场景件加载失败不该拖垮角色调试
      console.error(`[stage] ${id} 装配失败：`, error);
    });
}

/* ── 从哪一关开始 ──
 *
 * 三个入口，优先级从高到低：
 *   ?scene=xxx  单间调试。**进入自由模式**（freeRoam）—— 不走战役流程：
 *               八个 Boss 都会刷、Alt+, / Alt+. 可以随便翻场景、
 *               打完不跳关。这是看资产用的，不是玩游戏用的。
 *   ?level=b1   从战役的某一关开始。调试 Boss 战和后段关卡的正规入口。
 *   都不给      从第一关开始，正常流程。
 */
const freeRoam = Boolean(motionDebugParams.get("scene"));
if (freeRoam) {
  console.info(`[level] 自由模式 · ${sceneId} —— 不走战役流程`);
} else {
  const levelParam = motionDebugParams.get("level");
  if (levelParam && !run.enterById(levelParam)) {
    console.warn(`[level] 没有这一关：${levelParam}，从头开始`);
  }
  // pending 的关没有场景，往后找第一个能进的
  while (run.level && !run.sceneId) run.advance();
  sceneId = run.sceneId ?? DEFAULT_SCENE;
}
// loadScene 会清理施法/骑乘状态；这些状态在文件后半段声明。
// 推迟到模块初始化结束，避免初次进入同步公路时触发词法暂时性死区。
queueMicrotask(() => loadScene(sceneId));

// 网格给运动一个参照，用来分辨「原地跑」和「真位移」。
// 石台有放射裂缝可以当参照，所以默认关掉，需要时按 / 键。
const grid = new THREE.GridHelper(120, 120, 0x0a0a0a, 0x9d968a);
grid.material.opacity = 0.34;
grid.material.transparent = true;
grid.position.y = 0.008;
grid.visible = false;
scene.add(grid);

/* --------------------------------------------------------------- 装配 */
// 数字键 1..9 的预览顺序。手写而非跟 clipNames，合并顺序变了键位不该跟着变。
// m_* 是动捕来的（真人剑术视频 → 千面动捕 → retarget）；
// atk1/atk2/heavy 是程序生成的第一版，留着对比，挂在 6/7/8。
const PREVIEW_ORDER = [
  "idle", "walk", "run",
  "m_slash_h", "m_slash_d", "m_chop_x", "m_parry",
  "atk1", "heavy",
];

/**
 * 招式表。动捕素材是真人按练习节奏做的，比游戏攻击偏慢，timeScale 收紧。
 *
 * 特效时间点写成**占 clip 时长的比例**（0~1）而不是绝对秒数 ——
 * 这样 timeScale 怎么调都不影响触发点，调手感时不用同步改两处。
 *
 *   hit    命中时刻（比例），可多个；回旋斩就是两下
 *   stop   命中顿帧秒数。顿帧是最便宜也最有效的打击感来源
 *   shake  震屏强度 0~1
 *   flash  白闪强度 0~1
 *   trail  刀光亮起区间 [起, 止]（比例）
 *   charge 蓄力粒子区间 [起, 止]（比例），技能用
 *   arc    斩击弧尺寸倍率，0 = 不出弧
 *   fallback  新动捕 clip 还没进来时顶着用的旧 clip
 */
const COMBAT = {
  light: [
    { clip: "m_slash_h", timeScale: 1.35, hit: [0.45], stop: 0.045, shake: 0.35, flash: 0.22, trail: [0.15, 0.72], arc: 0.95,
      push: { at: [0.18, 0.5], dist: 0.34 } },
    { clip: "m_slash_d", timeScale: 1.3, hit: [0.5], stop: 0.045, shake: 0.35, flash: 0.22, trail: [0.18, 0.75], arc: 0.95,
      push: { at: [0.2, 0.55], dist: 0.34 } },
  ],
  heavy: { clip: "m_heavy", fallback: "heavy", timeScale: 1.15, hit: [0.62], stop: 0.095, shake: 0.85, flash: 0.55, trail: [0.35, 0.92], arc: 1.5,
    push: { at: [0.3, 0.66], dist: 0.45 }, land: 0.62, landScale: 0.9, landShake: 0.85, landFlash: 0.35,
    fx: [
      { at: 0.58, kind: "crescent", scale: 1.7 },
      { at: 0.62, kind: "scar", length: 2.2, width: 0.8 },
    ] },
  guard: { clip: "m_parry", fallback: "parry", timeScale: 1.4, hit: [], stop: 0.06, shake: 0.4, flash: 0.3, trail: [0, 0.35], arc: 0 },
  /* 突进刺：整段素材换掉了。原来那段 mv-lunge 有两个救不回来的毛病 ——
   * 动捕开了 standPose（根位移被整段剥离），而且重建出的前脚整段悬空 28cm。
   * 现在用新生成的 nv-thrust：干净的侧身弓步突刺，带 0.62m 真实前冲。
   * 源数据里「行进方向」和「肩→手出招方向」互相差 33°（单目深度在相机轴方向
   * 失准），刚性旋转无法同时对齐，所以烘制时用 --yaw 17 把误差对半分：
   * 行进偏 +17°、出招偏 -16°，两个都小到读不出来。 */
  lunge: { clip: "m_lunge", fallback: "m_slash_d", timeScale: 1.9, hit: [0.62], stop: 0.075, shake: 0.65, flash: 0.45, trail: [0.3, 0.85], arc: 1.2 },
  /* 从同一段 nv-combo3 里切出来的两记快招。原视频是「三连斩」，但动捕出来
   * 三下分散在 0.73s / 2.00s / 5.33s，整整 6 秒 —— 那正是「小气拖沓」。
   * 与其硬压 timeScale 把它挤成连段，不如切成两条干脆的单击。 */
  slashX: { clip: "m_slash_x", fallback: "m_slash_h", timeScale: 1.45, hit: [0.45], stop: 0.05, shake: 0.4, flash: 0.25, trail: [0.1, 0.8], arc: 1.05,
    push: { at: [0.15, 0.48], dist: 0.4 },
    fx: [{ at: 0.42, kind: "crescent", scale: 1.45, tilt: 1.45 }] },
  chopX: { clip: "m_chop_x", fallback: "m_heavy", timeScale: 1.5, hit: [0.5], stop: 0.1, shake: 0.9, flash: 0.6, trail: [0.2, 0.9], arc: 1.6,
    push: { at: [0.2, 0.54], dist: 0.5 }, land: 0.5, landScale: 1.0, landShake: 0.9, landFlash: 0.4,
    fx: [
      { at: 0.46, kind: "crescent", scale: 2.1 },
      { at: 0.50, kind: "scar", length: 2.8, width: 0.95 },
      { at: 0.50, kind: "pillar", scale: 0.85 },
    ] },
  /* 极速连刺：原地四连突刺。命中点是从「手臂完全伸展」的局部极大值里认出来的，
   * 不是我编的比例 —— 突刺的命中就是伸展到底那一帧。
   * 出招方向靠 --yaw 61 修正过：原地动作没有行进方向要兼顾，瞄准就该压到 0°。 */
  flurry: { clip: "m_flurry", fallback: "m_triple", timeScale: 1.8, hit: [0.11, 0.47, 0.56, 0.96], stop: 0.035, shake: 0.3, flash: 0.2, trail: [0.05, 0.98], arc: 0.7,
    /* 四连刺的前压给得最长（整段 0.6m）：连刺就该是一路压着对手往前捅，
     * 原地捅四下是最典型的「小气」—— 敌人在半米外，你捅了四刀一动不动。 */
    push: { at: [0.08, 0.9], dist: 0.6 }, ghost: [0.05, 0.95],
    /* 四个火花锥各对一记命中（hit 数组同样是四个），加两批速度线。
     * 连刺要的是「密」，所以每一下都给即时反馈，而不是最后来个大的。 */
    fx: [
      { at: 0.10, kind: "rush", scale: 0.8 },
      { at: 0.11, kind: "spark", scale: 1 },
      { at: 0.47, kind: "spark", scale: 1 },
      { at: 0.56, kind: "spark", scale: 1.1 },
      { at: 0.90, kind: "rush", scale: 0.9 },
      { at: 0.96, kind: "spark", scale: 1.3, shake: 0.5 },
    ] },
  /* 侧空翻：横向 1.04m。脚在翻转中朝天（实测脚高冲到 0.936），落地锁定自动
   * 改成手/肩撑地，不穿模。
   * **不加 air** —— 查过曲线，髋部竖直分量全程为负（起手站立、收势低蹲，
   * 一路下沉 0.45 单位），从没高过起始高度，加 air 只会被 max(0,…) 吃掉。 */
  /* 侧空翻。**重新动捕过**（tools/mocap/in/nv-sideflip.mp4 → 千面 → retarget）。
   *
   * 旧素材其实是一个侧向倒地动作：up 峰值 0.000、末帧 −0.447，当时要靠
   * fix-jump-clips.mjs 手工覆盖一条正弦弧才有腾空感。新素材源头就对了 ——
   * 重定向报 上 0.560，视频里是真的横转腾空、落地站定不倒。
   *
   * liftScale 1.9：新曲线的峰值(0.181)比跳跃(0.253)低，乘上去两者的
   * 视觉高度才接近。侧翻走横向弧线，抬得比跳跃略低是对的。 */
  sideflip: { clip: "m_sideflip", fallback: "m_back", timeScale: 1.4, air: true, liftScale: 1.9,
    hit: [], stop: 0, shake: 0.35, flash: 0, trail: [0.2, 0.6], arc: 0,
    ghost: [0.05, 0.9], land: 0.95, landScale: 0.6, landShake: 0.35, landFlash: 0.08 },
  spin: { clip: "m_spin", fallback: "m_slash_h", timeScale: 1.2, hit: [0.42, 0.68], stop: 0.055, shake: 0.7, flash: 0.35, trail: [0.2, 0.95], arc: 1.35,
    push: { at: [0.25, 0.7], dist: 0.35 }, ghost: [0.3, 0.75],
    /* 回旋斩的「一圈扫过去」全靠 sweep：两记命中各一圈，第二圈半径更大、
     * 转 1.4 圈（超过一整圈才有甩出去的余劲）。turns 就是这个效果的全部。 */
    fx: [
      { at: 0.40, kind: "sweep", radius: 1.75, turns: 1, scale: 1 },
      { at: 0.44, kind: "spark", scale: 0.9 },
      { at: 0.66, kind: "sweep", radius: 2.0, turns: 1.4, scale: 1.1, shake: 0.5 },
    ] },
  /* 蓄力爆发是最重的一招，落地冲击给到 2.6 倍 —— 全场最大的一圈冲击波。
   * 顿帧 0.14s + 震屏满值 + 白闪 0.9 本来就到顶了，再往上加只能靠地面。 */
  burst: { clip: "m_burst", fallback: "heavy", timeScale: 1.0, hit: [0.72], stop: 0.14, shake: 1, flash: 0.9, trail: [0.6, 0.98], charge: [0.05, 0.6], arc: 2.2,
    push: { at: [0.6, 0.8], dist: 0.4 }, land: 0.72, landScale: 2.0, landShake: 1, landFlash: 0.5,
    /* 全场最重的一招，特效结构是「三段收束 → 一次爆发」：
     * 蓄力段三圈由大到小往里收（converge 是向内的，向外扩读起来是释放不是积蓄），
     * 释放那一帧同时上光柱、巨型斩面、环扫。
     * 磅礴感主要来自光柱 —— 横向的环再大也只是铺开，竖直的东西才压得住人。 */
    fx: [
      { at: 0.10, kind: "converge", radius: 3.2, scale: 1.2 },
      { at: 0.34, kind: "converge", radius: 2.3, scale: 1.0 },
      { at: 0.56, kind: "converge", radius: 1.5, scale: 0.85 },
      { at: 0.72, kind: "pillar", scale: 2.0 },
      { at: 0.72, kind: "crescent", scale: 2.3 },
      { at: 0.78, kind: "sweep", radius: 1.9, turns: 1, scale: 1.05 },
    ] },
  /* ══════════════════════════════════════════════════════════════════
   * 法术三条。
   *
   * ── spell 字段：法术的**结算**发生在什么时候、做什么 ──
   * 普通招式的判定是 hit 数组（一个锥形范围立刻结算）。法术不一样：
   *   bolt   在角色前方 targetAt 米处落雷，范围结算
   *   cast   放一颗飞行弹，弹到点了才结算（延迟的，可能落空）
   *   ward   完全不结算伤害，给的是无敌帧
   * 所以 spell 不是"另一种 hit"，它需要自己的字段。硬塞进 hit 里会让
   * fireHit 变成一个带三个分支的函数，而那三个分支互相没有共同点。
   *
   * 美术方向是**符咒 / 水墨**而不是火球闪电：这套渲染只有朱红和纸白两个颜色，
   * 一枚符印用现有语言就能成立，一团橙黄火焰会立刻显得是外来贴图。
   *
   * ── spell.at 是**量出来的**，不是估的 ──
   * scan-cast-moment.mjs 从骨骼里找每种法术真正的"出手"那一帧：
   *   推掌 → 右手水平伸展最大        进度 0.48（掌指向 1.5°，正对前方）
   *   下压 → 双手高度下落最快        进度 0.56
   *   结印 → 两手首次合拢到最近      进度 0.68
   * 我原先估的是 0.52 / 0.58 / 0.45 —— 结印那条差了 0.23，按估的写会在
   * 手还没合拢时就把护盾亮出来。凡是"第几帧"的问题都得从数据里量。
   * ══════════════════════════════════════════════════════════════════ */
  spellBolt: { clip: "m_cast_slam", fallback: "m_chop_x", timeScale: 1.45,
    sound: "spellBolt", hit: [], stop: 0.1, shake: 0.9, flash: 0.5, trail: [], arc: 2.0,
    /* seek：自动索敌半径。落雷直接劈在最近的敌人头上，玩家不用先转身对准。
       12 米比原来的 targetAt 3.4 米远得多 —— 它现在是「找得到多远的目标」，
       而 targetAt 退成没敌人时的空放落点。 */
    spell: { kind: "bolt", at: 0.56, targetAt: 3.4, seek: 12, count: 3, spread: 1.5, damage: 1.35 },
    fx: [
      { at: 0.10, kind: "sigil", radius: 2.4, life: 0.9 },
      { at: 0.34, kind: "converge", radius: 2.6, scale: 0.9 },
    ],
    sfx: [{ at: 0.10, cue: "spellBolt.charge", gain: 0.85 }],
  },
  spellCast: { clip: "m_cast_push", fallback: "m_lunge", timeScale: 1.5,
    hit: [], stop: 0.05, shake: 0.35, flash: 0.2, trail: [], arc: 1.6,
    push: { at: [0.3, 0.6], dist: 0.25 },
    /* 追踪弹。turnRate 是弧度/秒，和 speed 一起决定最小转弯半径：
       17 m/s ÷ 3.2 rad/s ≈ 5.3 米。所以贴脸的敌人它反而会绕过去一点再拐
       回来 —— 那是应该存在的手感，不是缺陷；瞬间对准就成了锁定射线。
       range 从 9.5 提到 14，否则追着跑动目标绕两下就耗光射程了。 */
    spell: { kind: "cast", at: 0.48, speed: 17, range: 14, damage: 1.1,
             seek: 14, turnRate: 3.2, hitRadius: 1.1 },
    fx: [
      { at: 0.08, kind: "sigil", radius: 1.5, life: 0.55, spin: 2.2 },
      { at: 0.48, kind: "crescent", scale: 1.2, tilt: 1.45 },
    ] },
  spellWard: { clip: "m_cast_seal", fallback: "m_parry", timeScale: 1.35,
    hit: [], stop: 0, shake: 0.3, flash: 0.25, trail: [], arc: 0,
    spell: { kind: "ward", at: 0.68, invuln: 1.5 },
    fx: [
      { at: 0.12, kind: "sigil", radius: 1.8, life: 0.7 },
      { at: 0.68, kind: "ward", radius: 1.4, life: 1.5 },
    ] },

  hit: { clip: "hit", timeScale: 1, hit: [], stop: 0.05, shake: 0.5, flash: 0.18, trail: [], arc: 0 },

  /* ── 补齐的四条（nv2 批次）──
   * downed/getup 是之前一直缺的：有败北状态却没有倒地动画，角色只是站着定格。
   * 实测姿势对得上：downed 从站立（头 0.836）演到躺平（头 0.108），
   * getup 从躺平（头 0.360）演回站立（头 0.836），而 downed 的末帧髋高 0.128
   * 和 getup 的首帧髋高 0.127 几乎相同 —— 两条能直接接起来。
   *
   * downed 带 0.61m 后退位移（被打退），backdash 带 0.56m（--dir back 烘的，
   * 所以 forward 是负值，运行时不需要特殊处理）。 */
  downed: { clip: "m_downed", fallback: "hit", timeScale: 1.25, hit: [0.42], stop: 0.12, shake: 1, flash: 0.3, trail: [], arc: 0,
    // 摔在地上要扬一圈尘：败北是玩家看得最久的一幕，值得这一下
    land: 0.55, landScale: 1.1, landShake: 0.7, landFlash: 0.1 },
  getup: { clip: "m_getup", fallback: "dodge", timeScale: 1.3, hit: [], stop: 0, shake: 0.2, flash: 0, trail: [], arc: 0 },
  /* 上挑：低位起手、沿对角线上撩到过头顶。
   * 「出手方向」判据对它无意义 —— 手主要在竖直面里走，水平分量全是噪声
   * （lib/clips.mjs 里记过这个失效模式）。所以按行进方向对齐就够。 */
  launch: { clip: "m_launch", fallback: "m_chop_x", timeScale: 1.5, hit: [0.55], stop: 0.09, shake: 0.8, flash: 0.5, trail: [0.3, 0.95], arc: 1.45,
    /* tilt -1.25 让斩面从低位往上斜，和这条动作的对角线撩击对上；
     * 光柱是「把对手挑起来」最直接的读法。 */
    fx: [
      { at: 0.52, kind: "crescent", scale: 1.6, tilt: -1.25 },
      { at: 0.55, kind: "pillar", scale: 0.95 },
    ] },
  backdash: { clip: "m_backdash", fallback: "m_back", timeScale: 1.6, hit: [], stop: 0, shake: 0.25, flash: 0, trail: [0, 0.35], arc: 0 },
  dodge: { clip: "m_dodge", fallback: "dodge", timeScale: 1.15, hit: [], stop: 0, shake: 0.22, flash: 0, trail: [], arc: 0 },

  /* 滑铲。**跑动中按空格**触发（站着按仍然是闪避）——见 runDodge。
   *
   * 不占新键：键位清点过第五次，字母只剩 WASD（移动占着）、数字全满。
   * 而"跑起来才能滑铲"本来就是这个动作的物理前提，用速度当条件比
   * 硬塞一个偏键自然得多，也和主流动作游戏一致。
   *
   * carry: false —— 和跳跃相反，滑铲的位移**就是动作本身**（铲出去多远由
   * 动作决定，不是玩家推摇杆推出来的），所以走 applyRootMotion 接管。
   * 曲线峰值会远超 0.12 的门槛，自动归到"位移招式"那一簇。
   *
   * 无敌帧：和闪避/翻滚同一档 —— 滑铲要能钻过敌人的横扫才有存在意义，
   * 否则它只是一个走得比较低的位移。见 hurtPlayer 里的 evading 判断。 */
  slide: { clip: "m_slide", fallback: "m_roll", timeScale: 1.45,
    hit: [], stop: 0, shake: 0.3, flash: 0, trail: [], arc: 0,
    ghost: [0.12, 0.75], rush: [0.15, 0.7], rushScale: 1.0,
    fx: [
      { at: 0.18, kind: "spark", scale: 0.7 },     // 入铲擦地
      { at: 0.62, kind: "spark", scale: 0.5 },     // 滑行尾段
    ] },

  /* ── 带位移的招式 ──
   * 位移由动捕提取的曲线驱动（public/models/root-motion.json），不烘进网格。
   *
   * **不要**再加 motionScale 打折。曲线的量就是动画自身的步幅，两者相等时
   * 脚才不打滑；打七折就等于让角色滑行三成路程。要改快慢改 timeScale ——
   * 它同时缩放动画和位移，接触关系不变。
   * 曲线方向已在烘制时和四肢一起旋正（--dir），所以 lateral 恒 ≈0，
   * 只有 sidestep 例外：它烘的是 --dir right，位移本来就在侧向。
   *
   * air: true = 用曲线的竖直分量真的把角色抬离地面（只有跃击需要）。
   */
  dash: { clip: "m_dash", fallback: "m_lunge", timeScale: 1.6, sound: "dash", hit: [0.71], stop: 0.08, shake: 0.75, flash: 0.45, trail: [0.35, 0.95], arc: 1.3,
    ghost: [0.12, 0.8], rush: [0.15, 0.75], rushScale: 1.2,
    fx: [
      { at: 0.18, kind: "scar", length: 4.6, width: 0.62 },
      { at: 0.71, kind: "crescent", scale: 1.85 },
      { at: 0.71, kind: "spark", scale: 1.1 },
    ],
    sfx: [
      { at: 0.08, cue: "dash.servo", gain: 0.8 },
      { at: 0.38, cue: "dash.whoosh", gain: 1.0 },
    ],
  },
  leap: { clip: "m_leap", fallback: "m_heavy", timeScale: 1.7, air: true, liftScale: 1.9, hit: [0.8], stop: 0.12, shake: 1, flash: 0.6, trail: [0.15, 0.95], arc: 1.8,
    ghost: [0.12, 0.83], land: 0.83, landScale: 1.3, landShake: 0.8, landFlash: 0.3,
    fx: [
      { at: 0.78, kind: "crescent", scale: 2.0 },
      { at: 0.83, kind: "scar", length: 2.0, width: 0.9 },
    ] },
  roll: { clip: "m_roll", fallback: "m_dodge", timeScale: 1.7, hit: [], stop: 0, shake: 0.3, flash: 0, trail: [], arc: 0,
    ghost: [0.08, 0.88], rush: [0.15, 0.7], rushScale: 0.8 },
  sidestep: { clip: "m_back", fallback: "m_dodge", timeScale: 1.5, hit: [], stop: 0, shake: 0.25, flash: 0, trail: [0, 0.3], arc: 0,
    ghost: [0.05, 0.7] },
  triple: { clip: "m_triple", fallback: "m_lunge", timeScale: 1.5, hit: [0.3, 0.5, 0.7], stop: 0.05, shake: 0.45, flash: 0.3, trail: [0.2, 0.9], arc: 0.85,
    ghost: [0.1, 0.85], rush: [0.15, 0.8] },
  kick: { clip: "m_kick", fallback: "m_spin", timeScale: 1.4, hit: [0.58], stop: 0.085, shake: 0.8, flash: 0.5, trail: [], arc: 1.2,
    push: { at: [0.25, 0.6], dist: 0.3 } },

  /* ── 跳跃三条（nv3 批次）──
   *
   * 之前整个游戏**没有跳跃**：空格是闪避，全场最高的腾空是跃击的 0.43 米 ——
   * 一台 1.8 米高的机甲跳 0.43 米，看着像崴了脚。这三条把纵向补齐：
   *
   *   jump      纵跃。源素材是真跳（脚离地 0.60m，实测腾空 1.07s）
   *   plunge    高跃下砸。源素材腾空 0.94m、落地单膝插剑，是三条里最壮观的
   *   aircombo  空中连斩。腾空中两记横斩，带 2.28m 前冲
   *
   * liftScale 见 stepRootMotion 里的说明：去趋势后的曲线峰值是
   * jump 0.82m / plunge 0.85m / aircombo 0.48m（模型单位 ×1.804），
   * 乘上倍率后分别到 1.6m / 2.2m / 1.2m —— 机甲该有的高度。
   *
   * land 是落地冲击的触发进度，**从曲线量出来的**（抬升回落到峰值 12% 的那一帧），
   * 不是我估的：jump 79% / plunge 62% / aircombo 88%。plunge 落地那么早是因为
   * 它后面还有单膝跪地 + 起身收招，那段占了将近四成时长。 */
  /* 纯跳跃。三个字段决定了它的手感，缺一个都不成立：
   *   carry     跳跃期间不接管水平位移 → 站着按是原地纵跃，跑着按是向前跳
   *   jump      标记它是跳跃，runJump 靠它判断「现在是不是在空中」
   * timeScale 比之前快一档（1.45 → 1.6）：跳跃是高频动作，起跳要脆。 */
  jump: { clip: "m_jump", fallback: "m_leap", timeScale: 1.6, air: true, liftScale: 1.95,
    jump: true, carry: true,
    hit: [], stop: 0, shake: 0.28, flash: 0, trail: [], arc: 0,
    /* 比例**从重新动捕的曲线量的**（46 帧 / 1.53s）：
     *     起跳 0.07 · 峰值 0.73 · 落地 1.00
     * 新素材是助跑起跳，蹬地发生得很早（旧素材有 10 帧下蹲预备，所以是 0.35）。
     * land 取 0.95 而不是 1.00 —— 冲击特效要在触地**前**一两帧起，
     * 等真的贴地了才放已经晚了半拍。 */
    ghost: [0.1, 0.95], land: 0.95, landScale: 0.8, landShake: 0.45, landFlash: 0.12,
    fx: [
      { at: 0.08, kind: "ground", scale: 0.5 },              // 起跳蹬地
      { at: 0.95, kind: "spark", scale: 0.6 },               // 落地火花
    ] },
  /* 墙跑。位移完全由 wallrun.js 接管（carry），所以这里只管动画和特效。
   * timeScale 1.9：素材是原地高抬腿冲刺，腿频拉快才配得上 6.6m/s 的贴墙速度。
   * ghost / rush 全程开着 —— 墙跑是全场最快的动作，残影和速度线是主要的速度读法，
   * 也顺便盖掉脚在墙面上的滑动（那个滑动是素材决定的，见 README 里的记录）。 */
  wallrun: { clip: "m_wallrun", fallback: "run", timeScale: 1.9, carry: true,
    hit: [], stop: 0, shake: 0.22, flash: 0, trail: [], arc: 0,
    ghost: [0, 1], ghostStep: 0.42, rush: [0.05, 0.95], rushScale: 1.15 },

  plunge: { clip: "m_plunge", fallback: "m_leap", timeScale: 1.7, sound: "plunge", air: true, liftScale: 2.6,
    hit: [0.62], stop: 0.17, shake: 1, flash: 0.9, trail: [0.12, 0.66], arc: 2.4,
    ghost: [0.09, 0.62], rush: [0.35, 0.6], rushScale: 1.3,
    land: 0.62, landScale: 1.7, landShake: 1, landFlash: 0.6,
    fx: [
      { at: 0.58, kind: "crescent", scale: 2.3 },
      { at: 0.62, kind: "pillar", scale: 1.6 },
      { at: 0.62, kind: "scar", length: 2.4, width: 1.1 },
    ],
    sfx: [
      { at: 0.18, cue: "plunge.descent", gain: 0.9 },
      { at: 0.62, cue: "plunge.land", gain: 1.0 },
    ],
  },
  aircombo: { clip: "m_aircombo", fallback: "m_spin", timeScale: 1.7, air: true, liftScale: 2.5,
    hit: [0.45, 0.63], stop: 0.055, shake: 0.6, flash: 0.35, trail: [0.25, 0.82], arc: 1.3,
    ghost: [0.06, 0.88], rush: [0.1, 0.5],
    land: 0.88, landScale: 1.1, landShake: 0.6, landFlash: 0.18,
    fx: [
      { at: 0.44, kind: "sweep", radius: 1.6, turns: 1, scale: 1 },
      { at: 0.62, kind: "sweep", radius: 1.9, turns: 1.3, scale: 1.1 },
      { at: 0.88, kind: "spark", scale: 0.8 },
    ] },
};
let lightIndex = -1;

/* COMBAT 的**反查表**：招式对象 → 它在表里的键。
   playMove 收到的是对象（`playMove(COMBAT.dodge)`），而"这是不是防御招式"
   要按名字判。用 Map 而不是给每个招式加一个 id 字段：加字段等于把同一个
   事实存两份（键名 + id），而这条管线上"存两份然后漂移"已经翻过好几次车。
   COMBAT.light 是数组（连段两下），单独展开。 */
const MOVE_KEY_OF = new Map();
for (const [key, value] of Object.entries(COMBAT)) {
  if (Array.isArray(value)) for (const v of value) MOVE_KEY_OF.set(v, key);
  else MOVE_KEY_OF.set(value, key);
}

/**
 * 招式总表：**键盘和点击面板的唯一来源**。
 *
 * 之前同一份清单散在三个地方 —— COMBAT 表、一长串 if(input.consume(...))、
 * index.html 里手写的提示文字。加一个动作要改三处，忘一处就不一致。
 * 这条管线上「一个事实存两份然后漂移」已经翻过好几次车，所以合并成一份：
 * 键位循环遍历它，面板按钮由它生成，提示文字也由它拼。
 *
 *   key   KeyboardEvent.code
 *   badge 面板和提示里显示的键名
 *   combat true = 摩托形态下要屏蔽（隐形机甲挥剑没意义）
 */
const MOVES = [
  { id: "light", key: "KeyJ", badge: "J", label: "轻攻击连段", group: "近战", combat: true,
    run: () => { lightIndex = (lightIndex + 1) % COMBAT.light.length; playMove(COMBAT.light[lightIndex]); } },
  { id: "slashX", key: "Digit1", badge: "1", label: "疾横斩", group: "近战", combat: true, move: "slashX" },
  { id: "heavy", key: "KeyK", badge: "K", label: "重击", group: "近战", combat: true, move: "heavy" },
  { id: "chopX", key: "Digit2", badge: "2", label: "重下劈", group: "近战", combat: true, move: "chopX" },
  { id: "spin", key: "KeyO", badge: "O", label: "回旋斩（两段）", group: "近战", combat: true, move: "spin" },
  { id: "kick", key: "Semicolon", badge: ";", label: "回旋踢", group: "近战", combat: true, move: "kick" },
  { id: "flurry", key: "Digit3", badge: "3", label: "极速连刺（四连）", group: "近战", combat: true, move: "flurry" },

  { id: "lunge", key: "KeyI", badge: "I", label: "突进刺", group: "位移", combat: true, move: "lunge" },
  { id: "dash", key: "KeyG", badge: "G", label: "前冲斩", group: "位移", combat: true, move: "dash" },
  { id: "leap", key: "KeyE", badge: "E", label: "跃击", group: "位移", combat: true, move: "leap" },
  { id: "triple", key: "KeyY", badge: "Y", label: "三连刺", group: "位移", combat: true, move: "triple" },
  { id: "roll", key: "KeyR", badge: "R", label: "前滚翻", group: "位移", combat: true, move: "roll" },
  { id: "sidestep", key: "KeyT", badge: "T", label: "侧闪", group: "位移", combat: true, move: "sidestep" },
  { id: "sideflip", key: "Digit4", badge: "4", label: "侧空翻", group: "位移", combat: true, move: "sideflip" },
  /* 空格一键两用：站着 = 闪避，跑动中 = 滑铲。见 runDodge 和 COMBAT.slide。
   * 面板上分成两个按钮，各自直接播对应的招式 —— 面板是"我要看这个动作"的
   * 入口，不该被速度条件卡住（点了没反应的按钮比没有按钮更糟）。 */
  { id: "dodge", key: "Space", badge: "␣", label: "闪避 / 跑动中滑铲", group: "位移", combat: true,
    run: () => runDodge() },
  { id: "slide", badge: "点", label: "滑铲", group: "位移", combat: true, move: "slide" },

  { id: "launch", key: "Digit8", badge: "8", label: "上挑斩", group: "近战", combat: true, move: "launch" },
  { id: "backdash", key: "Digit9", badge: "9", label: "后跃拉开", group: "位移", combat: true, move: "backdash" },

  /* 空中三条。键位取 B / N / M 是**物理上相邻**的三个键 —— 空战是一组连着用的
   * 动作（跳起来、空中砍、砸下去），键挨着才按得出来。
   * 没占空格：空格已经是闪避，改掉会毁掉现有肌肉记忆。 */
  /* 跳跃走 runJump 而不是 playMove：它是唯一有状态的招式（要判断在不在空中、
   * 是第几段）。面板上标注二段跳，因为「空中再按一次」不看说明是想不到的。 */
  { id: "jump", key: "KeyN", badge: "N", label: "跳跃 / 空中再按 = 二段跳", group: "空中", combat: true,
    run: () => runJump() },
  { id: "aircombo", key: "KeyB", badge: "B", label: "空中连斩（两段）", group: "空中", combat: true, move: "aircombo" },
  /* 墙跑**不占独立键**：靠墙时按 N 自动变成墙跑（runJump 里判断）。
   * 面板上单列一条是为了可发现性 —— 「靠墙按跳跃会墙跑」不写出来没人会试。
   * needsWall 让它在附近没墙时自动灰掉，点不动也就不会以为是 bug。 */
  { id: "wallrun", badge: "N", label: "墙跑 · 落地翻滚", group: "空中", combat: true, needsWall: true,
    run: () => { if (!tryWallRun()) console.info("[wall] 附近没有可跑的墙"); } },
  { id: "plunge", key: "KeyM", badge: "M", label: "高跃下砸", group: "空中", combat: true, move: "plunge" },

  { id: "guard", key: "KeyL", badge: "L", label: "格挡", group: "防御 / 受击", combat: true, move: "guard" },
  { id: "hit", key: "KeyU", badge: "U", label: "受击", group: "防御 / 受击", combat: true, move: "hit" },
  /* 这两条**只挂面板、不占键**。X/C 已经是 MotionBricks 的风格键，
   * 而且倒地/起身本来就是状态驱动的（败北自动播倒地、重开自动播起身），
   * 手动触发只在调试时需要 —— 这正是要面板的原因：招式比键多。 */
  { id: "downed", badge: "点", label: "倒地（被击倒）", group: "防御 / 受击", combat: true, move: "downed" },
  { id: "getup", badge: "点", label: "起身", group: "防御 / 受击", combat: true, move: "getup" },

  /* 法术三条。键取 , . / —— 和空中三招的 B N M 在键盘上紧邻，
   * 右下角连成一整块「空中 + 法术」，起跳接法术不用挪手。
   * 原来占着这三个键的调试功能已经搬进 Alt 层。 */
  { id: "spellCast", key: "Comma", badge: ",", label: "朱雀符（追踪弹）", group: "法术", combat: true, move: "spellCast" },
  { id: "spellBolt", key: "Period", badge: ".", label: "落雷符（索敌三道）", group: "法术", combat: true, move: "spellBolt" },
  { id: "spellWard", key: "Slash", badge: "/", label: "墨盾（1.5s 无敌）", group: "法术", combat: true, move: "spellWard" },

  { id: "burst", key: "KeyP", badge: "P", label: "蓄力爆发", group: "技能 / 形态", combat: true, move: "burst" },
  { id: "vortex", key: "Digit5", badge: "5", label: "裂变重组", group: "技能 / 形态", combat: true,
    run: () => startVortex() },
  { id: "morph", key: "Digit7", badge: "7", label: "变形：人 ⇄ 车", group: "技能 / 形态",
    run: () => startMorph(),
    dynamicLabel: ({ bikeState }) => (bikeState === "bike" ? "变回人形" : "变形：人 ⇄ 车") },

  /* ── 武器库 ──
   *
   * 五件武器各一个按钮，点了就换。**不占字母键** —— 字母和数字键在加空中三招、
   * 加法术、加导入技能时清点过三次，三次都是零空位。武器切换本来就是
   * "偶尔换一次"的操作，不是战斗中的高频键，挂面板正合适。
   *
   * 三件手持和两件车载分成两组：它们不是同一个插槽，混在一起会让人以为
   * 五件里只能选一件。实际是"手上一件 + 车上一件"同时装备。
   *
   * combat: false —— 换武器在摩托形态下也该能用（换的是车载那件）。
   */
  ...HAND_WEAPONS.map((w) => ({
    id: `arm_${w.key}`,
    badge: "换",
    label: `${w.label}（${w.kind === "ranged" ? "远程" : "近战"} · ${w.deploy}）`,
    group: "武器 · 手持",
    run: () => rack.selectHand(w.key),
    dynamicLabel: () =>
      `${rack.handKey === w.key ? "▶ " : ""}${w.label}（${w.kind === "ranged" ? "远程" : "近战"} · ${w.deploy}）`,
  })),
  ...BIKE_WEAPONS.map((w) => ({
    id: `arm_${w.key}`,
    badge: "换",
    label: `${w.label}（${w.deploy}）`,
    group: "武器 · 车载",
    run: () => rack.selectBike(w.key),
    dynamicLabel: () => `${rack.bikeKey === w.key ? "▶ " : ""}${w.label}（${w.deploy}）`,
  })),
  /* 千刃的碎裂演出：它是 oneShot，不是"展开后停住"的姿态。
   * 只有装备千刃时才有意义，所以按钮在别的武器下灰掉（needsQianren）。 */
  { id: "shatter", key: "Digit6", badge: "6", label: "千刃 · 刀化万千", group: "武器 · 手持",
    combat: true, needsQianren: true,
    run: () => {
      if (!rack.triggerBurst()) return;
      // 碎裂本身是一次范围攻击：碎片绕着人转一圈
      const spec = hitSpecFor({ arc: 2.0, shake: 0.8, hit: [0.5] });
      if (activeStage && !run.dead && character) {
        enemies.strike(character.position, character.yaw, { ...spec, half: Math.PI }, run.power, run.reach);
      }
      vfx?.sigil(character.position, { radius: 2.1, life: 0.8, spin: 2.2 });
      vfx?.sparkCone(character.position, facingVector(), 1.6);
      show.shake = Math.max(show.shake, 0.9);
      flash(0.4);
    } },
  /* 开火：**按住鼠标右键**。
   *
   * 不占键盘键 —— 清点过第四次，字母键只剩 WASD（移动占着），数字键只剩
   * Digit6（刚给了碎裂）。而开火本来就该是鼠标操作：右键是因为左键已经
   * 是拖拽转视角了（画布的 pointerdown）。
   * 面板这个按钮点一下开一发，给不想用鼠标的情况留一个入口。 */
  { id: "fire", badge: "右键", label: "开火（远程 / 车载）", group: "武器 · 手持",
    combat: false, run: () => { fireRequest = true; } },

  /* ── 导入技能：十条，全部走面板 ──
   *
   * **不占键。** 字母和数字键早就满了（加空中三招时清点过一次，加法术时又清点过
   * 一次，两次都是零空位）。为十个新技能硬挤十个偏键，等于十个没人会按的键。
   *
   * 而且这些技能本来就**需要两步**：先武装、再瞄准/画线确认。点一下按钮武装，
   * 然后鼠标操作，这个流程和 MOBA 完全一致，比"按住某个偏键再点鼠标"自然得多。
   *
   * badge 写"点"和已有的 downed/getup 一致 —— 那两条也是只挂面板不占键的。
   */
  ...LINEAR_SKILLS.map((skill) => ({
    id: `cast_${skill.id}`,
    badge: "点",
    label: `${skill.label}（${skill.shape === "zone" ? "落点" : "直线"}）`,
    group: "导入技能 · 瞄准",
    combat: true,
    run: () => armImportedSkill(skill),
  })),
  ...AVATAR_SKILLS.map((skill) => ({
    id: `cast_${skill.id}`,
    badge: "画",
    label: `${skill.label}（画线）`,
    group: "导入技能 · 轨迹",
    combat: true,
    run: () => armImportedSkill(skill),
  })),

  /* 自研四条。单独分一组是因为它们和上游那十条**不是一回事** ——
     玩家应该看得出哪些是这个项目自己的东西。武装流程完全一致。 */
  ...FORGE_SKILLS.map((skill) => ({
    id: `cast_${skill.id}`,
    badge: "点",
    label: `${skill.label}（${skill.selfCentered ? "自身" : skill.shape === "zone" ? "落点" : "直线"}）`,
    group: "自研技能",
    combat: true,
    run: () => armImportedSkill(skill),
  })),

  /* 气盾骑乘：画同一条线，但骑上去而不是放技能。
   * 和摩托互斥（canRide 里判），因为两者都要接管 root 的位移 ——
   * 同时开的话两个控制器每帧互相覆盖，人会在两个位置之间闪。 */
  { id: "cast_ride", badge: "画", label: "气盾骑乘（画线滑行）", group: "导入技能 · 轨迹", combat: true,
    run: () => armRide(),
    dynamicLabel: ({ gliding }) => (gliding ? "下车" : "气盾骑乘（画线滑行）") },
];
// move 字段是「直接播 COMBAT 里的某一招」的简写，展开成统一的 run
for (const entry of MOVES) {
  if (!entry.run && entry.move) entry.run = () => playMove(COMBAT[entry.move]);
}

/* 哪些招式算「防御」。踩在防御窗口里按下这几个，才会打出慢镜头演出。
   五个都是**已经有无敌帧**的招式（见 hurtPlayer 的 evading 判断）+ 格挡 ——
   语义一致：它们本来就是"用一个动作换一次不挨打"，
   演出只是把"贴着躲过去"这一档单独拎出来奖励。 */
const DEFENSIVE = new Set(["guard", "dodge", "roll", "sideflip", "slide"]);

function playMove(move) {
  if (!move || !character) return;

  /* ── 防御窗口判定 ──
   * 放在 playMove 的**最前面**，在 clip 回退之前 —— 判的是"玩家按了防御"
   * 这个意图，而不是"动画播出来了没有"。clip 缺失时动作可能回退甚至不播，
   * 但玩家确实按对了拍子，演出不该因此消失。
   *
   * 这里不判是不是 Boss 关：窗口只有 Boss 起手时才开（director.openWindow
   * 的唯一调用点在 boss.js），杂鱼关按防御时 windowOpen 恒为 false。 */
  if (director.windowOpen && DEFENSIVE.has(MOVE_KEY_OF.get(move))) {
    const grade = director.press();
    if (grade) {
      director.begin(grade, follow.camera, character.position, boss?.position ?? character.position);
      /* 演出起手的一下反馈：白闪 + 轻震。**不给顿帧** ——
         顿帧会把慢镜头的第一帧冻住，两种时间处理撞在一起最难看。 */
      flash(grade === GRADE.perfect ? 0.55 : 0.25);
      show.shake = Math.max(show.shake, grade === GRADE.perfect ? 0.5 : 0.25);
      sfx.play(grade === GRADE.perfect ? "dash.hit" : "dash.whoosh", character.position);
      console.info(`[director] ${grade} · ${director.label}`);
    }
  }

  // 新动捕 clip 没进来时回退到旧的，键位不会失灵
  const clip = character.animator.has(move.clip)
    ? move.clip
    : move.fallback && character.animator.has(move.fallback)
      ? move.fallback
      : null;
  if (!clip) return;

  /* 起手自动转向最近的敌人。
     没有锁定系统，而攻击方向就是角色朝向 —— 少了这一步，站着不动按 J
     会朝着「上一次移动的方向」挥空，而那个方向和镜头、和敌人都无关。
     只对有判定的招式做（move.hit 非空）：闪避和翻滚要往玩家自己选的方向走。 */
  if ((move.hit?.length ?? 0) > 0) {
    const target = enemies.nearest(character.position, 4.5);
    if (target) {
      character.yaw = Math.atan2(
        target.position.x - character.position.x,
        target.position.z - character.position.z
      );
    }
  }

  character.animator.clearForce();
  character.animator.play(clip, { timeScale: move.timeScale ?? 1 });
  show.move = move;
  show.fired = 0;
  show.motion = rootMotion[clip] ?? null;
  show.motionIndex = 0;
  show.landed = false;
  show.pushDone = 0;
  show.rushCool = 0;
  show.fxFired = 0;
  show.sfxFired = 0;
  show.spellFired = false;
  show.jumps = 0;
}

/** 附近有没有能跑的墙。面板拿它来决定按钮灰不灰 —— 点了没反应的按钮比没按钮更糟 */
function wallInReach() {
  if (!character || !activeStage) return false;
  const facing = facingVector();
  return findWall(activeStage.colliders, character.position, facing) !== null;
}

/** 起墙跑。成功返回 true（调用方就不要再当普通跳处理了） */
function tryWallRun() {
  if (!character || !activeStage || wallRunner.active) return false;
  const info = wallRunner.start(character, activeStage.colliders);
  if (!info) return false;
  playMove(COMBAT.wallrun);
  if (!show.move) {                      // clip 缺失，回退成普通跳
    wallRunner.cancel(character);
    return false;
  }
  console.info(`[wall] 起跑 ${info.kind} 墙在${info.side}侧 距离 ${info.dist.toFixed(2)}m`);
  show.shake = Math.max(show.shake, 0.3);
  return true;
}

/**
 * 跳跃。这是唯一一个有状态的招式，所以单独写而不是走 playMove 简写。
 *
 * ── 纯起跳 / 向前跳是同一条 clip ──
 * 关键在 COMBAT.jump 上的 `carry: true`：跳跃期间**不接管水平位移**，
 * 玩家的移动输入照常生效（见 stepRootMotion 里 carry 的处理）。
 * 于是站着按 = 原地纵跃，跑着按 = 向前跳，跳多远由你自己的速度决定 ——
 * 不需要两条动作，也不需要判断"玩家是不是在跑"。
 *
 * 冲刺、翻滚那些位移招式反过来必须接管（applyRootMotion 会压制输入），
 * 否则推摇杆会和曲线叠加成瞬移。跳跃不需要接管，因为它的水平位移
 * 本来就该由玩家控制，曲线里那 0.23m 前冲反而是多余的。
 *
 * ── 没有二段跳 ──
 * 做过，去掉了。实现是重播同一条 clip、把当前高度记进 liftBase 当基座、
 * 新曲线叠上去。问题不在这个混合方式，在**源素材本身**：动捕录的是连续
 * 两跳，曲线第 48 帧谷底 0.249、第 56 帧回弹到 0.333，下落到一半又往上弹。
 * 两条这样的曲线叠起来就是"抽搐"。
 *
 * 我试过在运行时用 smootherstep 平滑基座衰减，实测最大二阶差分
 * 0.01972 → 0.01924 —— 几乎没变，因为抖动不在基座在曲线里，运行时救不回来。
 * 后来把下落段换成真抛物线才治本（回弹 0 帧、二阶差分 −41%）。
 * 既然一次跳跃已经干净，二段跳就是多出来的复杂度：它需要额外的基座曲线、
 * 落地翻滚衔接、以及"第三下不给"的计数，而这三样都是它自己带来的。
 */
/**
 * 空格：站着闪避，跑动中滑铲。
 *
 * 判据是**当前实际速度**，不是"有没有按住 Shift" —— 按着 Shift 但刚起步
 * 的时候人还没跑起来，那时滑铲会从站姿突然铲出去，读起来像瞬移。
 * 阈值取 walk 上限（character.js 的 WALK_SPEED = 2.6）的八成：
 * 走路不触发，小跑以上才触发。
 */
const SLIDE_MIN_SPEED = 2.1;

function runDodge() {
  if (!character) return;
  const speed = Math.hypot(character.velocity.x, character.velocity.z);
  playMove(speed >= SLIDE_MIN_SPEED ? COMBAT.slide : COMBAT.dodge);
}

function runJump() {
  if (!character) return;
  /* 靠墙时按跳跃 = 墙跑，不是跳。这是不加新键的唯一办法（26 个字母键和
   * 10 个数字键早就占满了），而且和主流动作游戏的做法一致：墙跑本来就是
   * 「在墙边起跳」的语义延伸，玩家不用学新键。
   * 已经在墙上时再按 = 蹬墙跃出，提前结束并接翻滚。 */
  if (wallRunner.gluing) {
    wallRunner.kickOff(character);
    playMove(COMBAT.roll);
    console.info("[wall] 蹬墙跃出 → 衔接 roll");
    return;
  }
  if (!wallRunner.active && tryWallRun()) return;

  // 空中不能再跳（没有二段跳，见上面的说明）
  if (show.move?.jump && show.jumps > 0 && !show.landed) return;

  playMove(COMBAT.jump);
  if (!show.move) return;                        // clip 缺失，playMove 没接住
  show.jumps = 1;
}

const _facing = new THREE.Vector3();
const _bladeBase = new THREE.Vector3();
const _bladeTip = new THREE.Vector3();
/** 角色正前方的世界向量。yaw 到 forward 的换算和 applyRootMotion 里同源 */
function facingVector() {
  return _facing.set(Math.sin(character.yaw), 0, Math.cos(character.yaw));
}

/**
 * 法术结算。
 *
 * ── 为什么不塞进 fireHit ──
 * fireHit 的模型是「以角色为原点、沿朝向的一个锥形，立刻结算」。三条法术
 * 没有一条符合这个模型：落雷在**远处**结算、飞行弹**延迟**结算（还可能落空）、
 * 护盾**根本不结算伤害**。硬塞进去只会让 fireHit 变成三个互不相干的分支。
 *
 * ── 伤害沿用 hitSpecFor，不新开一张表 ──
 * hitSpecFor 从 arc / shake / 段数推导 reach / half / damage，
 * 法术的 arc 和 shake 已经表达了"这一发多大多重"。再写一份法术伤害表
 * 就会出现两份互相漂移的真相 —— 这条管线上这个错犯过好几次了。
 * spell.damage 只是一个倍率，不是第二套数值。
 */
/**
 * 朱雀符 / 落雷符的自动索敌。
 *
 * ── 为什么这两条要自动瞄 ──
 * 它们原本按「角色朝向」结算：飞行弹沿正前方飞，落雷劈在正前方 3.4 米。
 * 那意味着玩家得先把角色转到敌人身上再按键，而这套第三人称的转向是靠
 * 移动输入带的 —— 想原地转身对准就得先走两步。近战招式有 nearest() 做
 * 自动转向兜着，法术没有，于是这两条在实战里经常打空。
 *
 * ── 为什么用 nearest() 而不是自己写一个 ──
 * 攻击时的自动转向已经在用它。再写一份"法术索敌"就是第二个目标选择规则，
 * 两边迟早会对不上（一个算死人一个不算、一个带 spawn 状态一个不带）。
 *
 * 半径给得比法术射程略大：射程内没人时也允许锁一个刚出圈的，
 * 追踪弹飞过去的路上对方多半又进来了。
 */
function spellTarget(radius) {
  if (!activeStage || run.dead) return null;
  return enemies.nearest(character.position, radius) ?? null;
}

function fireSpell(move) {
  const spell = move.spell;
  if (!spell || !character) return;
  const forward = facingVector().clone();
  const spec = hitSpecFor(move);
  spec.damage *= spell.damage ?? 1;

  if (spell.kind === "ward") {
    // 护盾不打人，给的是无敌帧。invuln 是玩法层已有的机制，直接抬高它
    invuln = Math.max(invuln, spell.invuln ?? 1.2);
    show.shake = Math.max(show.shake, 0.35);
    return;
  }

  if (spell.kind === "bolt") {
    /* 落雷：劈在**最近的敌人**头上，count 道绕着它散开。
     * 每道自己带一点横向散布，读起来是"一串雷"而不是"一根雷劈三次"。
     * 范围结算用 half = π（整圈）—— 雷从天上下来，没有朝向的道理。
     *
     * 没有敌人时退回原来的「前方 targetAt 米」：空放也该有个落点，
     * 否则按下去什么都不发生，玩家分不清是没敌人还是技能坏了。 */
    const count = spell.count ?? 1;
    const target = spellTarget(spell.seek ?? 12);
    const anchor = target
      ? _seek.set(target.position.x, 0, target.position.z)
      : _seek.copy(character.position).addScaledVector(forward, spell.targetAt ?? 3).setY(0);
    /* 散布方向：锁到人时绕**玩家→目标**这条线摆开，没锁到时沿角色朝向的
       侧向。两种情况下"三道雷"的排布都和它指向的东西保持一致。 */
    _side.copy(anchor).sub(character.position).setY(0);
    if (_side.lengthSq() < 1e-6) _side.copy(forward);
    _side.normalize().set(-_side.z, 0, _side.x);

    sfx.play("spellBolt.release", { gain: 0.9 });
    let boltHits = 0;
    let boltKills = 0;
    for (let i = 0; i < count; i += 1) {
      const lateral = count > 1 ? ((i / (count - 1)) * 2 - 1) * (spell.spread ?? 1.2) : 0;
      const at = anchor.clone().addScaledVector(_side, lateral);
      at.y = 0;
      vfx?.bolt(at, { height: 7.5 });
      if (activeStage && !run.dead) {
        const result = enemies.strike(at, character.yaw, { ...spec, half: Math.PI }, run.power, run.reach);
        boltHits += result.hits;
        boltKills += result.kills;
      }
    }
    sfx.play("spellBolt.impact", { gain: 0.92 + Math.min(0.18, count * 0.04) });
    sfx.playHit("spellBolt", { hits: boltHits, kills: boltKills });
    show.stop = Math.max(show.stop, move.stop ?? 0);
    show.shake = Math.max(show.shake, move.shake ?? 0);
    flash(move.flash ?? 0);
    return;
  }

  if (spell.kind === "cast") {
    /* 飞行弹：结算推迟到它飞到点。onArrive 里做的事和落雷一样是范围结算，
     * 但位置由飞行弹给 —— 特效层只报"我到这儿了"，判定规则留在这里。
     *
     * ── 追踪 ──
     * 目标在**出手那一刻**锁定，之后每帧问它现在在哪。这样敌人跑动时弹丸
     * 会跟着拐，但不会中途改换目标 —— 换目标的话弹丸会在两个敌人之间来回
     * 摆，看起来像失控而不是制导。
     *
     * 传的是取位函数不是敌人对象：特效层不该认识"敌人"。目标死了或出界
     * 就返回 null，弹丸自动退化成直线弹飞完剩下的射程。 */
    const locked = spellTarget(spell.seek ?? 14);
    const track = locked
      ? () => (locked.alive ? locked.position : null)
      : null;
    // 锁到人就把出手方向也拧过去，省掉弹丸出膛后那一下大转弯
    const launch = locked
      ? _seek.copy(locked.position).sub(character.position).setY(0).normalize()
      : forward;
    vfx?.cast(character.position, launch, {
      speed: spell.speed ?? 16,
      range: spell.range ?? 9,
      scale: 1.1,
      track,
      turnRate: spell.turnRate ?? 3.2,
      hitRadius: spell.hitRadius ?? 1.1,
      onArrive: (at) => {
        vfx?.groundBurst(at, 1.25);
        vfx?.sparkCone(at, forward, 1.4);
        show.shake = Math.max(show.shake, 0.7);
        flash(0.35);
        if (activeStage && !run.dead) {
          const result = enemies.strike(at, character.yaw, { ...spec, half: Math.PI }, run.power, run.reach);
          // 打到了才给顿帧 —— 和 fireHit 里那条「空挥不给顿帧」同一个道理
          if (result.hits > 0) show.stop = Math.max(show.stop, 0.08);
        }
      },
    });
  }
}
const _side = new THREE.Vector3();
/* 自动索敌的暂存量。和 _side 一样是模块级复用，别在 fireSpell 里 new ——
   落雷一次就要算 count 次散布，连发时会给 GC 添无谓的压力。 */
const _seek = new THREE.Vector3();

/* ================================================================ 武器开火
 *
 * 远程武器（贯日 / 浮游炮 / 镇岳炮台）共用一条发射函数。
 *
 * ── 复用 vfx.cast，不新写弹道系统 ──
 * 法术的飞行弹已经有完整的一套：投射物池、飞行、到点回调。武器子弹和它
 * 只差参数（更快、更小、伤害不同）。再写一份"武器弹道"就是第二个投射物
 * 系统，两边各自演化，命中判定迟早对不上。
 *
 * ── 伤害同样走 hitSpecFor ──
 * 和法术一条规矩：从 arc / shake 推导，武器表里的 damage 只是倍率。
 * 不新开一张武器伤害表 —— 那会变成第三份互相漂移的真相。
 */
let fireRequest = false;   // 面板按钮点了一下（鼠标右键走 input.firing）
let aiming = false;        // 端着远程武器：装备了远程武器且按住右键

const _muzzle = new THREE.Vector3();
const _muzzleDir = new THREE.Vector3();
const _bikeMuzzles = [];

/**
 * 打一发。
 * @param spec    武器定义（arsenal.js）
 * @param from    枪口世界位置
 * @param dir     发射方向（已归一化）
 */
function fireShot(spec, from, dir) {
  const r = spec.ranged;
  if (!r || !vfx) return;
  // 散布：给一点随机横向偏角，否则连发像一条激光柱
  const aim = dir.clone();
  if (r.spread > 0) {
    aim.x += (Math.random() - 0.5) * r.spread * 2;
    aim.z += (Math.random() - 0.5) * r.spread * 2;
    aim.normalize();
  }
  const hitSpec = hitSpecFor({ arc: 0.5, shake: 0.25, hit: [0.5] });
  hitSpec.damage = r.damage;
  hitSpec.half = Math.PI;      // 子弹到点是范围结算，没有朝向的道理

  vfx.cast(from, aim, {
    speed: r.speed,
    range: r.speed * r.life,
    scale: spec.kind === "turret" ? 1.35 : 0.7,
    onArrive: (at) => {
      vfx.groundBurst(at, spec.kind === "turret" ? 1.4 : 0.6);
      vfx.sparkCone(at, aim, spec.kind === "turret" ? 1.5 : 0.8);
      if (activeStage && !run.dead) {
        enemies.strike(at, character.yaw, hitSpec, run.power, run.reach);
      }
    },
  });
  show.shake = Math.max(show.shake, spec.kind === "turret" ? 0.55 : 0.16);
}

/** 每帧处理开火请求。riding 决定用车载武器还是手持武器 */
function stepFiring(dt, riding) {
  fireCool.hand = Math.max(0, fireCool.hand - dt);
  fireCool.bike = Math.max(0, fireCool.bike - dt);
  const wants = input.firing || fireRequest;
  fireRequest = false;
  if (!wants || run.dead || !character) return;

  if (riding) {
    const spec = BY_KEY.get(rack.bikeKey);
    if (!spec?.ranged || fireCool.bike > 0 || !rack.bikeActive) return;
    rack.bikeMuzzles(_bikeMuzzles);
    if (!_bikeMuzzles.length) return;
    const dir = facingVector().clone();
    if (spec.kind === "drone") {
      // 浮游炮：四门齐射，每门从自己的位置打
      for (const p of _bikeMuzzles) fireShot(spec, p, dir);
    } else {
      fireShot(spec, _bikeMuzzles[0], dir);
    }
    fireCool.bike = spec.ranged.cooldown;
    return;
  }

  const spec = BY_KEY.get(rack.handKey);
  if (!spec?.ranged || fireCool.hand > 0) return;
  /* 枪口位置要等武器真的握到手上 —— blend < 0.5 时它还在背上，
   * 从背后发射子弹会穿过自己的身体。 */
  const muzzle = rack.muzzle(_muzzle, _muzzleDir);
  const from = muzzle && rack.blend > 0.5 ? muzzle.position : character.position.clone().setY(character.position.y + 1.1);
  fireShot(spec, from, facingVector().clone());
  fireCool.hand = spec.ranged.cooldown;
}

/* ================================================================ 导入技能
 *
 * 两个上游沙盒（LinearAbilityCasting / AvatarCastingAbilities）的十个技能。
 * 视觉、几何、Shader、粒子全部是上游原件，这里只负责三件事：
 *   1. 武装 → 瞄准/画线 → 确认（targeting.js 做输入仲裁）
 *   2. 播对应的施法动作，动作到点了才真正 spawn 效果
 *   3. 把 spawn 出来的能力登记给伤害桥（damage.js 做判定和去重）
 *
 * ── 为什么施法要等动作到点 ──
 * 和 COMBAT 里的 `spell.at` 同一条规矩：点下去效果立刻出现，读起来是
 * 「技能自己放的」；等到抬手那一帧才出，读起来才是「角色放的」。
 * 十个技能共用一个触发点（0.45），因为三段施法动作的发力点都在那附近。
 */

/** 施法动作的触发进度。三段 cast 动作的抬手都落在这一带。 */
const CAST_RELEASE_AT = 0.45;

/** 冷却。key 是技能 id，值是剩余秒数。 */
const castCooldowns = new Map();

/** 已武装但还没确认的技能；确认后挪进 pendingCast 等动作到点 */
let pendingCast = null;
/* 出手时重解起点用的暂存量。每次施法都新建 Vector3 是没必要的分配 ——
   施法在战斗里每几秒就发生一次。 */
const _castOrigin = new THREE.Vector3();
const _castDir = new THREE.Vector3();

/**
 * 武装一个导入技能。面板按钮直接调它。
 *
 * 冷却中、摩托形态、演出中、败北都不给武装 —— 和其它招式一致，
 * 而且面板会把按钮灰掉，所以正常情况下点不到。
 */
function armImportedSkill(skill) {
  if (!character || !targeting || run.dead) return;
  if (castRuntime.warming) { console.info("[cast] 着色器预热中，稍等一下"); return; }
  if (morph?.state === "bike" || morph?.playing) return;
  if ((castCooldowns.get(skill.id) ?? 0) > 0) {
    console.info(`[cast] ${skill.label} 冷却中 ${(castCooldowns.get(skill.id)).toFixed(1)}s`);
    return;
  }
  // 再点一次同一个技能 = 收起来，和 MOBA 一致
  if (targeting.armed === skill.id) {
    targeting.cancel("toggle");
    return;
  }
  /* 按**瞄准方式**分流，不是按 family。
     早先这里写的是 `family === "linear"`，于是非 linear 的技能全被送进
     画线分支 —— 玩家点一下按钮、移动鼠标、再点一下，而画线要的是"按住拖"，
     所以什么都不会发生。零报错，debug 面板里 mode 显示 draw-path 才看得出来。
     真正决定用哪种瞄准的是 shape：avatar 那四条是 'path'，其余都是线/区域。 */
  if (skill.shape === "path") targeting.armPath(skill.id);
  else targeting.armLine(skill.id);
}

/**
 * 确认之后：转身、播施法动作，把参数存起来等动作到点。
 *
 * ── 锁的是**落点**，不是起点 ──
 * 早先这里把 origin / direction / distance 三样一起在确认那一刻锁死，
 * 出手时原样交给 spawn。但出手不在确认那一帧 —— 它在施法动作的 45% 处，
 * 中间隔着约 0.4 秒。玩家这 0.4 秒里只要在跑，技能就从**他已经离开的
 * 那个位置**发出去，看起来像是从背后飘出来的。
 *
 * 实测（probe-cast-origin.mjs，跑动中施法）：
 *   Frost Lance  2.44 m      Nova Beam  1.14 m      Storm Lance  0.89 m
 * 站着不动时三者都是 0 —— 所以这个 bug 只在移动施法时出现，
 * 站桩测试永远测不到，这也是它一直没被发现的原因。
 *
 * 修法不是"改成出手时重新瞄一遍"（那样玩家瞄的点会被无视），而是：
 * **锁玩家真正选中的那个东西 —— 落点**。起点在出手时取角色当时的脚下，
 * 方向和距离由「当前位置 → 锁定落点」现算。于是技能永远从手上出去，
 * 而且仍然打在瞄准圈标出来的地方，两头都对。
 */
function beginImportedCast(skill, params) {
  if (!character) return;

  /* 落点 = 确认时的 origin + direction × distance。
     存进 params 而不是替换掉三个原值：区域技能的落点就是它本身，
     出手时对这两类要做不同的事，原值留着才分得清。 */
  if (params.kind === "line") {
    params.impact = params.origin.clone().addScaledVector(params.direction, params.distance);
  }

  // 面朝目标。轨迹技能朝曲线起点，线技能朝瞄准方向。
  if (params.kind === "line") {
    character.yaw = Math.atan2(params.direction.x, params.direction.z);
  } else if (params.points && params.pointCount > 1) {
    const a = params.points[0];
    const b = params.points[Math.min(3, params.pointCount - 1)];
    character.yaw = Math.atan2(b.x - a.x, b.z - a.z);
  }

  const clip = skill.animation;
  if (character.animator.has(clip)) {
    character.animator.clearForce();
    character.animator.play(clip, { timeScale: 1.15 });
  }

  show.move = null;          // 导入技能不走 COMBAT 那套进度驱动
  show.motion = null;
  pendingCast = { skill, params, fired: false };
  castCooldowns.set(skill.id, skill.cooldown ?? 0.8);
}

/**
 * 武装气盾骑乘。走的是同一套画线输入，只是画完之后骑上去而不是放技能。
 *
 * 用一个哨兵 id（"ride"）复用 armPath —— 它只认 id 字符串，不查技能表。
 */
function armRide() {
  if (!character || !targeting || !ride || run.dead) return;
  if (castRuntime.warming) { console.info("[cast] 着色器预热中，稍等一下"); return; }
  if (morph?.state === "bike" || morph?.playing) return;
  if (ride.active) { ride.cancel(); return; }
  if (targeting.armed === "ride") { targeting.cancel("toggle"); return; }
  targeting.armPath("ride");
}

/**
 * 出手瞬间重解起点：从**角色当前脚下**指向确认时锁定的落点。
 *
 * 这是"起点偏移"那个 bug 的修复点。确认和出手之间隔着施法动作的前 45%
 * （约 0.4 秒），玩家在这段时间里跑掉的距离就是偏移量。原来直接用确认时
 * 的 origin，技能便从身后飘出来。
 *
 * 距离要**重新 clamp 到技能射程**：玩家可能朝落点跑近了（距离变短，没问题），
 * 也可能背着落点跑远了（距离超出射程）。不 clamp 的话第二种情况会打出一条
 * 超射程的线 —— 那是比偏移更糟的 bug，因为它影响的是平衡不只是观感。
 *
 * 就地改写 params，让视觉和判定拿到**同一组**数值。分别算两次是这条链路上
 * 最容易埋雷的写法：一旦哪次改动只动了其中一边，就会变成"看着打到了但没掉血"。
 *
 * @returns {boolean} 是否重解成功。落点和角色重合（玩家正好跑到落点上）时
 *   方向无解，此时保留确认时的参数 —— 那一帧的偏移最多就是那一小段距离。
 */
function resolveCastFromCurrentPosition(skill, params) {
  if (params.kind !== "line" || !params.impact) return false;

  _castOrigin.set(character.position.x, 0, character.position.z);
  _castDir.copy(params.impact).setY(0).sub(_castOrigin);
  const raw = _castDir.length();
  if (raw < 1e-3) return false;

  _castDir.multiplyScalar(1 / raw);
  const range = skill.range ?? raw;
  params.origin.copy(_castOrigin);
  params.direction.copy(_castDir);
  params.distance = Math.min(raw, range);
  // 角色也转过去对准新方向，否则技能会从侧面甩出去
  character.yaw = Math.atan2(_castDir.x, _castDir.z);
  return true;
}

/** 动作到点：真正 spawn 上游效果，并登记判定 */
function releaseImportedCast() {
  if (!pendingCast || pendingCast.fired || !casting || !character) return;
  const { skill, params } = pendingCast;
  pendingCast.fired = true;

  // 起点跟到角色当前位置（落点不变）。见函数注释里的实测偏移量。
  resolveCastFromCurrentPosition(skill, params);

  let ability = null;
  if (skill.family === "forge") {
    /* 自研技能（src/forge/）。走的是**同一个** register —— 它们的相位字符串、
       u、isActive、castId 和上游完全一致，所以判定层一行都不用改。
       这是把它们登记进同一张技能表的全部理由。 */
    ability = forge?.cast(skill.id, params.origin, params.direction, params.distance);
    castingDamage?.register({
      ability, elementId: skill.id,
      origin: params.origin, direction: params.direction, distance: params.distance,
    });
  } else if (params.kind === "line") {
    ability = casting.castLinear(params.origin, params.direction, params.distance, skill.id);
    castingDamage?.register({
      ability, elementId: skill.id,
      origin: params.origin, direction: params.direction, distance: params.distance,
    });
  } else {
    ability = casting.castPath(params.curve, skill.id);
    castingDamage?.register({
      ability, elementId: skill.id,
      points: params.points, pointCount: params.pointCount,
    });
  }

  if (!ability) return;
  if (skill.id === "thunder" && params.kind === "line") {
    sfx.beginStormLance({
      ability,
      distance: params.distance,
      maxRange: skill.range,
    });
  }
  // 出手的一下：震屏和白闪走现有演出通道，和近战法术同一套手感
  show.shake = Math.max(show.shake, 0.35);
  flash(0.15);
}

/**
 * 招式特效事件表。COMBAT 里写 `fx: [{ at: 0.7, kind: "pillar", scale: 2 }]`，
 * 进度过线就放一次。
 *
 * ── 为什么是「事件 + 原语」而不是给招式加字段 ──
 * 每加一种特效就往 COMBAT 加一组字段（landScale / landShake / landFlash…）
 * 的话，表会迅速长成一面墙，而且「重下劈也来一发光柱」这种纯粹的**数据**
 * 改动要改代码。事件列表把「放什么、什么时候放、多大」全压进数据里，
 * 想给哪条招式加什么就写一行。
 *
 * 每个 kind 只允许读 ctx 里已经算好的东西（位置、朝向、手骨），
 * 不许自己去摸角色状态 —— 否则特效层就悄悄变成第二个玩法层了。
 */
const FX_KINDS = {
  pillar: (v, ctx, e) => v.pillar(ctx.position, e.scale ?? 1),
  sweep: (v, ctx, e) => v.sweepArc(ctx.position, {
    radius: e.radius ?? 1.7, y: e.y ?? 0.95, turns: e.turns ?? 1, strength: e.scale ?? 1,
  }),
  converge: (v, ctx, e) => v.converge(ctx.position, { radius: e.radius ?? 2.6, strength: e.scale ?? 1 }),
  crescent: (v, ctx, e) => v.crescent(ctx.position, ctx.forward, e.scale ?? 1, e.tilt ?? 0),
  scar: (v, ctx, e) => v.groundScar(ctx.position, ctx.forward, { length: e.length ?? 3.4, width: e.width ?? 0.5 }),
  ground: (v, ctx, e) => v.groundBurst(ctx.position, e.scale ?? 1),
  spark: (v, ctx, e) => v.sparkCone(ctx.hand ?? ctx.position, ctx.forward, e.scale ?? 1),
  rush: (v, ctx, e) => v.rushLines(ctx.position, ctx.forward, e.scale ?? 1),
  sigil: (v, ctx, e) => v.sigil(ctx.position, { radius: e.radius ?? 1.9, life: e.life ?? 0.75, spin: e.spin ?? 1.6 }),
  ward: (v, ctx, e) => v.ward(ctx.position, { radius: e.radius ?? 1.35, life: e.life ?? 1.0 }),
  bolt: (v, ctx, e) => v.bolt(ctx.position, { height: e.height ?? 7, life: e.life ?? 0.22 }),
};

const _fxCtx = { position: null, forward: null, hand: null };
/** 按进度推进 fx 事件列表。已放过的用 show.fxFired 计数闩住，整段只放一次 */
function stepFx(move, p) {
  const list = move.fx;
  if (!list || !vfx || show.fxFired >= list.length) return;
  while (show.fxFired < list.length && p >= list[show.fxFired].at) {
    const event = list[show.fxFired];
    show.fxFired += 1;
    const handler = FX_KINDS[event.kind];
    if (!handler) {
      console.warn(`[fx] 未知的特效 kind: ${event.kind}`);
      continue;
    }
    _fxCtx.position = character.position;
    _fxCtx.forward = facingVector();
    _fxCtx.hand = character.bones.get("R_Hand")?.getWorldPosition(new THREE.Vector3()) ?? null;
    handler(vfx, _fxCtx, event);
    if (event.shake) show.shake = Math.max(show.shake, event.shake);
    if (event.flash) flash(event.flash);
    if (event.stop) show.stop = Math.max(show.stop, event.stop);
  }
}

/** 音效和特效共用同一条动画进度时间轴，但分别闩住，避免任一列表改动影响另一边。 */
function stepSfx(move, p) {
  const list = move.sfx;
  if (!list || show.sfxFired >= list.length) return;
  while (show.sfxFired < list.length && p >= list[show.sfxFired].at) {
    const event = list[show.sfxFired];
    show.sfxFired += 1;
    sfx.play(event.cue, { gain: event.gain ?? 1, rate: event.rate ?? 1 });
  }
}

/**
 * 攻击前压：原地招式在发力段顺势往前蹭一小段。
 *
 * ── 为什么要它 ──
 * 22 条 clip 里有 12 条净位移是 0（所有基础攻击都是原地挥）。原地挥在动捕素材
 * 里是对的（演员站桩练招），但在游戏里读起来就是「小气」：敌人在半米外，
 * 你挥了一刀，人一动不动。真正的动作游戏每一击都带一小段前压。
 *
 * ── 为什么这不违反「不许给位移曲线打折」那条规矩 ──
 * 那条规矩说的是**不能把动捕曲线乘个系数**，因为曲线的量等于动画自身的步幅，
 * 打折就等于让脚滑行。这里是反过来：给一条本来**没有**曲线的原地动作外加位移。
 * 代价诚实地记在这：前压确实会有轻微脚滑，所以量必须小（0.2~0.5m），
 * 而且只压在发力段（起手和收招不压），这样滑动被挥击的动势盖住，读不出来。
 *
 * 累计量用 show.pushDone 存**已经施加的比例**而不是上一帧的 p ——
 * 顿帧会让 p 停住好几帧，用 p 差值会在顿帧结束时补出一个跳跃。
 */
function stepPush(move, p) {
  const push = move.push;
  if (!push || !character) return;
  const [a, b] = push.at ?? [0.15, 0.55];
  const t = THREE.MathUtils.clamp((p - a) / Math.max(1e-3, b - a), 0, 1);
  const eased = t * t * (3 - 2 * t);
  if (eased <= show.pushDone) return;
  character.nudgeForward(push.dist * (eased - show.pushDone));
  show.pushDone = eased;
}

/**
 * 按 clip 进度推进根位移。曲线是**累计位移**（相对首帧），所以每帧取
 * 相邻两个采样的差值送给角色 —— 直接用累计值会让角色每帧从原点重新跳。
 */
/**
 * 裂变重组。第一次按会先拉 5.5MB 的拆分模型，所以 await 之后要再确认一次
 * 角色还在、演出没被别的东西抢走。
 */
async function startVortex() {
  if (!character || vortex?.active) return;
  const ok = await vortex.load();
  if (!ok || !character || vortex.active) return;
  // 打断当前招式，回到干净状态再解体
  character.animator.clearForce();
  show.move = null;
  show.motion = null;
  character.setRootLift(0);
  if (!vortex.trigger(character)) return;
  character.model.visible = false;
  // 解体瞬间给一下震屏和白闪，交代「炸开了」
  show.shake = Math.max(show.shake, 0.9);
  flash(0.5);
}

function stepRootMotion(shot) {
  const curve = show.motion;
  if (!curve || !curve.samples.length || !character) return;
  const total = curve.samples.length - 1;
  const target = Math.min(total, Math.floor((shot.time / shot.duration) * total));
  if (target <= show.motionIndex) return;
  const a = curve.samples[show.motionIndex];
  const b = curve.samples[target];
  show.motionIndex = target;
  const forward = b.forward - a.forward;
  const lateral = b.lateral - a.lateral;
  /* 只有**真的靠位移定义**的招式才走 applyRootMotion —— 它会清零速度并置
   * rootMotionActive，把这一帧的移动输入整段压制掉。
   *
   * ── 门槛不能是 1e-6 ──
   * 第一版写的是 1e-6，本意是"零位移曲线不要压制移动"。但动捕曲线**没有
   * 真正的零**：三条法术的峰值位移只有 0.032~0.094 模型单位（6~17cm），
   * 那是单目动捕的抖动噪声，不是设计出来的位移。于是施法的整整 1.8 秒里
   * 每一帧都判定"有位移"、每一帧都压制输入 —— 表现就是**放个法术人就钉死**。
   *
   * 把 32 条曲线的峰值排出来，数据自己分成两簇，中间有 1.9 倍的空隙：
   *     原地招式  ≤ 0.094（全部法术、三条导入施法、m_chop_x、m_flurry…）
   *     位移招式  ≥ 0.176（m_jump 0.18 · m_lunge 0.35 · m_roll 1.96 · m_dash 2.59）
   * 门槛取 0.12 落在空隙正中，两边都有一倍以上余量 —— 不是拍脑袋的数。
   *
   * 注意这里比的是**整条曲线的峰值**而不是本帧增量：按增量判会在慢速段
   * 掉到门槛以下，同一招式忽而压制忽而不压制，手感会抖。
   * carry 的招式（跳跃）水平位移交给玩家，见 runJump 的说明。 */
  if (!show.move?.carry && (curve.peak ?? 0) > ROOT_MOTION_MIN) {
    character.applyRootMotion({ forward, lateral });
  }
  /* 竖直用累计值（绝对高度），不用增量 —— 见 Character.setRootLift。
   *
   * liftScale 是**故意放大**动捕的腾空高度。原始曲线最高的一条（跃击）只有
   * 0.24 模型单位 ≈ 0.43 米：真人穿着训练服在摄影棚里能跳这么高就不错了，
   * 但一台 1.8 米的机甲跳 0.43 米看着像崴了脚。没有重力和碰撞系统，抬多高
   * 完全由曲线说话，所以直接乘一个倍率就是最省的解法。
   *
   * 这**不是**给位移曲线打折的那个错误的镜像 —— 水平位移打折会脚滑，
   * 因为脚和地面有接触关系；而腾空段脚本来就离地，没有接触关系可破坏，
   * 放大高度只会让抛物线更高，起落时刻不变。 */
  /* 腾空高度直接来自曲线。**没有基座项** —— 那是二段跳用的，二段跳已经去掉
   * （见 runJump 的说明）。曲线本身在 fix-jump-clips.mjs 里被整过：
   * 下落段换成真抛物线，末帧精确归零，所以落地一定贴地。 */
  if (show.move?.air) {
    character.setRootLift(b.up * (show.move.liftScale ?? 1));
  }
}

/* 招式面板：MOVES 的可点版本。放在 input 之前构造没关系，它只吃 MOVES 和画布。 */
const movePanel = new MovePanel(document.getElementById("moves"), MOVES, renderer.domElement);

const input = new InputController(renderer.domElement);
const debug = new Debug(debugEl);
let npr = null;
let character = null;
let skeletonHelper = null;
let motionbricks = null;
let vfx = null;
let vortex = null;
let morph = null;
/* 导入技能的三件套。都要等 npr（深度贴图）和角色就位才能构造，
   所以和 vfx / vortex 一样是 null 起步 —— 之前所有调用点都带 ?. */
let casting = null;
let castingDamage = null;
/* 自研技能（src/forge/）。和 casting 并列而不是塞进它 —— 那一层是
   两个上游沙盒的适配器，把自己写的东西塞进适配器只会让两者都难读。 */
let forge = null;
let targeting = null;
let ride = null;
/* 预热期间技能按钮要灰掉。着色器还没编译完就点，玩家会撞上那一下几百毫秒的
   编译卡顿 —— 那正是预热要消灭的东西，没道理在它做完之前放行。 */
const vehicle = new BikeVehicle();
/* 后轮火痕。不需要等角色/npr —— 它只吃一个世界坐标和时间，
   没有落点时自己藏起来，所以可以直接构造。 */
const tireTrail = new TireTrail(scene);
const _rearContact = new THREE.Vector3();
const wallRunner = new WallRunner();
const rack = new WeaponRack(scene);
/** 远程武器的开火冷却（秒）。手持和车载各一份 —— 两者可以同时冷却 */
const fireCool = { hand: 0, bike: 0 };

/* --------------------------------------------------------- 战斗演出状态
 * 顿帧、震屏、白闪都在这里集中管理。顿帧的实现是把 dt 乘 0 —— 动画、
 * 移动、特效全部一起冻住，只有相机震动继续走，这样打击感最强。
 */
const show = {
  stop: 0,          // 剩余顿帧时间
  shake: 0,         // 当前震屏强度，指数衰减
  move: null,       // 当前招式定义
  fired: 0,         // 已触发到第几个 hit
  motion: null,     // 当前招式的根位移曲线
  motionIndex: 0,   // 曲线已推进到第几个采样
  landed: false,    // 落地冲击是否已放过（整段只放一次）
  pushDone: 0,      // 前压已施加的比例，0~1
  rushCool: 0,      // 速度线的下一批倒计时
  fxFired: 0,       // fx 事件列表已放到第几个
  sfxFired: 0,      // sfx 事件列表已放到第几个
  spellFired: false, // 法术是否已结算（整段一次）
  jumps: 0,         // 本次腾空已经跳了几段（1 = 单跳，2 = 二段跳）
  chain: null,      // 待衔接的下一招（二段跳落地 → 前滚翻）
};

const flashEl = document.createElement("div");
flashEl.id = "flash";
document.getElementById("app").appendChild(flashEl);

// 受伤的朱红边缘渐晕。和 #flash 分开：打中别人（纸白过曝）和被别人打中
// 如果闪同一个颜色，玩家分不清刚才是赚了还是亏了。
const hurtEl = document.createElement("div");
hurtEl.id = "hurt";
document.getElementById("app").appendChild(hurtEl);

/* 根位移曲线。retarget-bvh.mjs 提取，按 clip 名索引。
   加载失败不致命 —— 没有曲线的招式退化成原地动作。 */
let rootMotion = {};

/**
 * 抬升曲线去趋势：把 up 的首末线性漂移减掉，让它首末都精确为 0。
 *
 * ── 为什么必须做 ──
 * `up` 量的是**髋部高度差**，不是「离地高度」。m_plunge 起手是前倾下压、
 * 收招是直立站好，髋部本身就高了 24cm，所以曲线末帧是 +0.344 模型单位
 * （0.62 米）。而招式结束时 setRootLift(0) 会把角色从这个高度硬拽回地面 ——
 * 62 厘米的突跳，非常明显。m_jump 是 +0.139（25cm），m_getup 更极端：+0.674。
 *
 * ── 为什么减掉线性趋势是对的，而不是"篡改测量值" ──
 * clip 本身是**逐帧落地锁定**过的（最低骨骼压在 y=0），也就是说每一帧的姿势
 * 已经站在地上了，起手的下压和收招的直立都由骨骼自己表达。这时 up 里的单调
 * 漂移就是被重复计算的那一份 —— 把一个已经贴地的姿势再抬起 62cm，纯粹是错。
 * 留下来的那个「鼓包」才是骨骼表达不了的东西：整个人离了地。
 *
 * 顺带验证了一条旧结论：m_sideflip 去趋势后峰值只剩 0.039（7cm），
 * 和 COMBAT 表里「侧空翻不加 air，因为髋部全程在下沉」那条注释一致。
 * 而 m_aircombo 反过来 —— 原始峰值 0.128 看着像没腾空，去趋势后是 0.265，
 * 因为那条动作抬的是腿不是髋，体态漂移把真正的鼓包压掉了一半。
 */
function detrendLift(data) {
  let fixed = 0;
  let drift = 0;
  for (const curve of Object.values(data)) {
    const s = curve?.samples;
    if (!Array.isArray(s) || s.length < 2) continue;
    const n = s.length - 1;
    const a = s[0].up ?? 0;
    const b = s[n].up ?? 0;
    if (Math.abs(a) + Math.abs(b) < 1e-9) continue;
    for (let i = 0; i <= n; i += 1) s[i].up -= a + (b - a) * (i / n);
    fixed += 1;
    drift = Math.max(drift, Math.abs(b));
  }
  console.info(`[lift] 抬升曲线去趋势 ${fixed} 条（最大体态漂移 ${drift.toFixed(3)} 模型单位）`);
  return data;
}

/**
 * 位移门槛（模型单位）。曲线峰值低于它的招式算「原地招式」，
 * 不走 applyRootMotion，于是施法/挥砍期间玩家仍能操控。
 *
 * 0.12 不是拍脑袋：32 条曲线的峰值排出来自己分成两簇，
 * 原地簇最大 0.094（m_cast_slam），位移簇最小 0.176（m_jump），
 * 中间 1.9 倍空隙，0.12 落在正中。见 stepRootMotion 里的详细说明。
 */
const ROOT_MOTION_MIN = 0.12;

/** 给每条曲线预先算好水平位移峰值。每帧现算是白费 —— 曲线是常量 */
function markPeaks(data) {
  const inplace = [];
  for (const [name, curve] of Object.entries(data)) {
    const s = curve?.samples;
    if (!Array.isArray(s) || !s.length) continue;
    let peak = 0;
    for (const x of s) peak = Math.max(peak, Math.hypot(x.forward ?? 0, x.lateral ?? 0));
    curve.peak = peak;
    if (peak <= ROOT_MOTION_MIN) inplace.push(name);
  }
  console.info(
    `[mecha] 原地招式 ${inplace.length} 条（峰值 ≤ ${ROOT_MOTION_MIN}，施法期间可自由移动）:`,
    inplace
  );
  return data;
}

fetch("/models/root-motion.json")
  .then((r) => (r.ok ? r.json() : {}))
  .then((data) => {
    rootMotion = markPeaks(detrendLift(data));
    console.info(`[mecha] 根位移曲线 ${Object.keys(data).length} 条:`, Object.keys(data));
  })
  .catch(() => { rootMotion = {}; });

function flash(strength) {
  if (strength <= 0) return;
  flashEl.style.opacity = String(Math.min(1, strength));
  // 归零交给 CSS transition 做衰减，不每帧写样式
  requestAnimationFrame(() => { flashEl.style.opacity = "0"; });
}

function hurtFlash(strength) {
  hurtEl.style.opacity = String(Math.min(1, strength));
  requestAnimationFrame(() => { hurtEl.style.opacity = "0"; });
}

/**
 * 命中：先结算伤害，再按「有没有打到」决定演出强度。
 *
 * **空挥不给顿帧。** 这是这次接线里唯一改动原有手感的地方，而且是必须改的：
 * 顿帧是「刀切进东西里」的触觉，对着空气冻一帧读起来是掉帧。
 * 震屏留一半（挥这一刀本身有重量），白闪和顿帧都归零。
 */
function fireHit(move) {
  let hits = 0;
  let kills = 0;
  if (activeStage && !run.dead) {
    const result = enemies.strike(
      character.position, character.yaw, hitSpecFor(move), run.power, run.reach
    );
    hits = result.hits;
    kills = result.kills;
  }

  const hand = character.bones.get("R_Hand");
  if (vfx && hand) {
    const at = hand.getWorldPosition(new THREE.Vector3());
    if (move.arc > 0) {
      // 弧朝角色正面：root 的朝向就是移动/面朝方向
      const forward = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), character.yaw);
      vfx.slash(at, forward, move.arc);
    }
    vfx.impact(at, move.shake);
  }

  const connected = hits > 0;
  sfx.playHit(move.sound, { hits, kills });
  show.stop = Math.max(show.stop, connected ? move.stop ?? 0 : 0);
  show.shake = Math.max(show.shake, (move.shake ?? 0) * (connected ? 1 : 0.5));
  if (connected) flash(move.flash ?? 0);
  // 击杀额外加料：这是玩家唯一需要的「打死了」反馈，比血条数字直接
  if (kills > 0) {
    show.shake = Math.max(show.shake, 1);
    show.stop = Math.max(show.stop, 0.09);
    flash(0.75);
  }
}

/**
 * 玩家受击。返回 true 表示真的吃到了伤害。
 *
 * 闪避/翻滚/侧空翻期间免疫 —— 没有这个，那五个位移招式在战斗里就只是
 * 换个姿势挪动，玩家没有任何理由按它们。无敌帧才是它们存在的理由。
 *
 * ── 韧性 ──
 * 伤害、闪白、震屏**永远**照常发生 —— 挨打必须有反馈，这一条不能被韧性吃掉。
 * 韧性只决定一件事：这一下**要不要打断当前招式**（见 poise.js）。
 * 玩家韧性高，所以挥刀挥到一半被杂兵蹭一下会继续挥完；被围住连续挨打
 * 才会破防进受击动作。
 */
function hurtPlayer(amount, poiseDamage) {
  if (run.dead || invuln > 0) return false;
  /* 滑铲和闪避/翻滚/侧空翻同档：都是"用一个动作换一段无敌"。
   * 滑铲少了这个就只是走得比较低的位移，没人会用它去钻横扫。 */
  const evading = show.move === COMBAT.dodge || show.move === COMBAT.roll
    || show.move === COMBAT.sideflip || show.move === COMBAT.slide;
  if (evading) return false;

  invuln = 0.7;
  run.hurt(amount);
  hurtFlash(0.85);
  const broke = playerPoise.hit(poiseDamage ?? amount * 0.5);
  // 破防了才给满震屏；扛住的那一下震轻一点，两者手感必须分得开
  show.shake = Math.max(show.shake, broke ? 0.7 : 0.32);
  /* 挨打就打断**瞄准**。举着瞄准圈挨了一拳还举着，读起来像没受伤。
     这条不看韧性：瞄准是玩家主动举着的一个状态，还没变成招式。 */
  if (targeting?.isArmed) targeting.cancel("hurt");

  /* ── 但已经确认的施法**要看韧性** ──
   * 玩家已经点下确认、角色正在做施法起手，这时它和挥刀是同一类东西：
   * 一个进行中的招式。近战招式挨一下不破防会挥完，施法没有理由不一样 ——
   * 否则「韧性 96」这个数值对法术完全不生效，杂兵蹭一下就哑火，
   * 而玩家看到的是角色做完了整套施法动作却什么都没飞出去。
   *
   * 破防才丢：那时 COMBAT.hit 会盖掉施法动作，起手被打断，不该再出手。 */
  if (broke) pendingCast = null;
  // 骑乘中挨打就摔下来 —— 顶着一发正面伤害继续悠闲滑行是最出戏的画面之一
  if (ride?.active) ride.cancel();
  if (run.dead) {
    /* 倒地。之前这里只是冻住角色站着 —— 有败北状态却没有倒地动画。
     * deathHold 从 0.9 提到 1.6：倒地 clip 是 2.9s÷1.25≈2.3s，
     * 缓冲太短会让玩家在人还没躺下时就按 Enter 跳过。 */
    deathHold = 1.6;
    show.shake = Math.max(show.shake, 1);
    /* 死了就没有分镜了。**必须清** —— 窗口的 0.82 倍速会让整个败北演出
       慢放，而倒地本来就有自己的节奏。 */
    director.reset();
    playMove(COMBAT.downed);
    playerPoise.reset();
  } else if (broke) {
    // 韧性被打空才真的进受击动作，否则当前招式继续走完
    playMove(COMBAT.hit);
  }
  return true;
}

/**
 * 人形 ⇄ 摩托变形。素材是 Blender 编排好的双向片段，状态机在 src/transform.js。
 * 这里只负责：打断当前招式 → 触发 → 隐藏活体角色。
 * 变形期间和摩托状态下都由 morph 接管显示，角色的 model 一直是隐藏的。
 */
async function startMorph() {
  if (!character || !morph || morph.playing) return;
  const ok = await morph.load();
  if (!ok || !character || morph.playing) return;
  const dir = morph.state === "human" ? "toBike" : "toHuman";
  character.animator.clearForce();
  show.move = null;
  show.motion = null;
  character.setRootLift(0);
  if (!morph.trigger(character, dir)) return;
  character.model.visible = false;
  show.shake = Math.max(show.shake, 0.55);
  flash(0.28);
}

const clock = new THREE.Clock();

/**
 * 揭幕前的最后一段：把「第一次用到会卡」的东西全部备齐。
 *
 * ── 为什么全挪到这里 ──
 * 之前这些成本是散落在游玩过程里的：
 *   - 技能着色器：进场第 60 帧才开始编译，玩家正好在走动
 *   - 变形模型 (mecha-bike-transform-operable.glb)：第一次按变车才拉
 *   - 拆分模型 (mecha-split.glb, 5.5MB)：第一次按裂变才拉
 *   - 近战特效着色器：第一次挥刀 / 砸地那一帧现编
 * 每一条单独看都有道理（"不该拖慢开局"），合起来的结果是**开局之后
 * 每个第一次都卡一下**。而加载画面本来就是玩家愿意等的那段时间，
 * 把成本挪进去是纯赚：总时长没变，但卡顿从游玩中间移到了黑屏里。
 *
 * ── 顺序是有讲究的 ──
 * 先拉模型（网络 I/O，可以并行）再编译着色器（占主线程）。反过来的话
 * 编译期间网络请求发不出去，两段时间不重叠，总时长变长。
 *
 * ── 单条失败不能卡住揭幕 ──
 * 每一项都 catch 掉自己的错误。变形模型拉不到只是"变不了车"，
 * 不该变成"永远停在加载画面"—— 那是把一个功能缺失升级成了整个游戏打不开。
 */
async function preload() {
  const t0 = performance.now();

  /* ── 预热必须在**离屏目标**上编译 ──
   * three 把「输出色彩空间」写进 program 的 cacheKey：直出画布是 `srgb`，
   * 渲染到 render target 是 `srgb-linear`（见 WebGLPrograms.getParameters 里
   * `currentRenderTarget === null ? renderer.outputColorSpace : Linear...`）。
   * 而这个游戏的画面走 NPR 后处理 —— 每一帧都渲进 composer 的 target。
   *
   * 不设 target 就预热的话，编出来的全是 `srgb` 变体，游戏一帧都用不上：
   * 实测揭幕后 99 个 program，第一次挥刀仍然 +2、卡 1763ms，而那两个新 key
   * 和已有的**只差 outputColorSpace 一个字段**。这个坑很隐蔽，因为预热确实
   * "成功"了，只是编了一份平行宇宙的产物。
   *
   * ── 为什么把它传下去，而不是在这里设一次 ──
   * 主循环在预热期间照常跑，每帧 `npr.render()` 都会设完再清掉 render target。
   * 在这里设一次，下一帧就被复位了。所以必须**紧贴每次 compileAsync**去设，
   * 那是唯一能保证中间不插进一帧的地方。 */
  const compileTarget = npr?.composer?.renderTarget1 ?? null;

  /* 给每一步加一个上限。
   *
   * 这不是"以防万一"的保险，是**踩过的坑**：three 的 compileAsync 内部用
   * setTimeout 轮询编译状态，那个回调里抛异常的话，返回的 Promise 既不
   * resolve 也不 reject —— catch 拦不住，await 它的人永远醒不过来。
   * 实测就是加载画面永远停在"准备战斗特效…"，游戏根本进不去。
   *
   * 根因已经修了（预热期间冻结特效回收，见 Vfx.warmup），但**加载画面
   * 挂死的代价太高**：预热失败最多是第一次放技能顿一下，而挂死是玩不了。
   * 所以这里再兜一层，任何一步超时就放弃它继续往下走。 */
  const cap = (promise, seconds, what) => Promise.race([
    Promise.resolve(promise).catch((e) => { console.warn(`[preload] ${what}:`, e); }),
    new Promise((resolve) => setTimeout(() => {
      console.warn(`[preload] ${what} 超过 ${seconds}s，跳过（首次使用可能卡顿）`);
      resolve();
    }, seconds * 1000)),
  ]);

  /* 0) 音频。
   * 这一条不是"顺手加的"：profile 显示第一次轻攻击卡的 1389ms 里，
   * 1408ms 花在 `#ensureContext` —— 新建 AudioContext 本身就要一秒多，
   * 而它是第一次播音效时才懒建的。和着色器毫无关系，却和着色器卡顿
   * 长得一模一样（都是"第一次做某动作顿一下"）。
   * 放在最前面：它是纯 I/O + 音频图初始化，可以和后面的网络请求重叠。 */
  loading.textContent = "准备音效…";
  /* 上限 90s 而不是 30s：14 个 mp3 要 fetch + decodeAudioData，软件光栅的
     机器上解码也慢，实测 30s 会被跳过 —— 而跳过的代价正是这一步要消除的
     那 1.4 秒卡顿。这一步和后面的网络请求是并行的，给宽一点不拖长总时间。 */
  const primed = cap(sfx.prime(), 90, "音效预热");

  // 1) 网络：两个懒加载模型并行拉
  loading.textContent = "准备变形与裂变…";
  await cap(Promise.all([primed, morph?.load(), vortex?.load()]), 60, "变形/拆分模型");

  /* 拉下来还不够：模型的材质要**编译过**才不卡。
   * 这两个 root 平时 visible = false，而 three 的 compile 走的是 traverse
   * （不看 visible），所以只要它们挂在场景里就能被收进材质清单。
   * 实测不做这一步：第一次变车 +1 个 physical program、卡 755ms，
   * 第一次裂变 +1 个、卡 262ms。 */
  /* **只编译这两个模型**，不要 compileAsync(scene)。
   *
   * 全场景编译在软件光栅下超过 90s 被 cap 跳过，而被跳过的那个轮询**并没有
   * 停** —— 它还在 setTimeout 里查材质，等后面某个一次性特效被 dispose 时
   * 取到 undefined 抛 TypeError，整页挂掉。表现是"技能一个都放不出来"，
   * 而真正的原因在几十秒之前的一次超时。
   *
   * 当时变贵的原因是有一组技能网格在 preload 之前就挂进了场景，而 compile
   * 走 traverse **不看 visible**，全场景编译把它们也算了进去 —— 那本该是
   * 那一组自己 warmup 那一步的事。
   *
   * 收窄之后既快又不重叠。灯光仍然从真实场景取（第三个参数），
   * 否则会编出零光变体，见 ImportedCasting._compile 的注释。 */
  await cap(
    (() => {
      const probe = new THREE.Group();
      probe.children = ["transform-root", "vortex-root"]
        .map((name) => scene.getObjectByName(name))
        .filter(Boolean);
      if (!probe.children.length) return Promise.resolve();
      renderer.setRenderTarget(compileTarget);      // 见 compileTarget 的注释
      const done = renderer.compileAsync(probe, follow.camera, scene);
      renderer.setRenderTarget(null);               // 只需要在**发起**时绑上
      // children 是借来的，用完立刻还 —— 留着会让这两个 root 认错父节点
      return done.finally(() => { probe.children = []; });
    })(),
    90, "变形/裂变材质编译"
  );

  /* 编译**不等于**贴图已经上传。
   *
   * compileAsync 只建 program，贴图是第一次真正绘制那个网格时才 texSubImage2D
   * 到显存。所以"零个新 program"和"不卡"是两回事 —— 实测第一次变车
   * program 一个没涨，仍然卡 310ms，profile 出来 529ms 全在 texSubImage2D。
   * 这个区分很关键：只看 program 计数会得出"已经修好了"的错误结论。
   *
   * initTexture 就是干这个的：把贴图立刻推到 GPU。 */
  const uploaded = new Set();
  for (const name of ["transform-root", "vortex-root"]) {
    scene.getObjectByName(name)?.traverse((node) => {
      for (const material of [node.material].flat()) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value?.isTexture && !uploaded.has(value)) {
            uploaded.add(value);
            try { renderer.initTexture(value); } catch { /* 单张失败不影响其它 */ }
          }
        }
      }
    });
  }
  if (uploaded.size) console.info(`[preload] 预上传 ${uploaded.size} 张贴图`);

  /* ── 编译期间把懒加载模型的容器摘出场景 ──
   *
   * 上面的 cap() 有超时：软件光栅下 11.5MB 的变形模型经常拉不完就被跳过，
   * 于是它**在预热进行中才加载完成**，把新 mesh 挂进已在 scene 里的
   * `transform-root`。而 compileAsync 正拿着一份材质清单用 setTimeout 轮询
   * `program.isReady()`，遍历时撞上这个刚进来、材质还没建好的对象，抛
   *   Cannot read properties of undefined (reading 'isReady')
   * 异常在 setTimeout 里，catch 拦不住，是 unhandled rejection —— **整页挂掉**。
   * 实测表现是 altar 房截图全黑，而且日志里异常紧跟在「[transform] v7 就绪」后面。
   *
   * 这是同一个坑的第三次出现（前两次是一次性特效被 dispose、
   * 见 Vfx.warmup 和 ImportedCasting._compile 的注释）。共同形状是：
   * **compileAsync 轮询期间，scene 的内容不能变。**
   *
   * 两个容器本来就 visible=false，摘掉期间没有任何视觉副作用；
   * 编译完再挂回去，模型什么时候加载完都不影响。 */
  const parked = [];
  for (const name of ["transform-root", "vortex-root"]) {
    const node = scene.getObjectByName(name);
    if (node?.parent) { parked.push([node, node.parent]); node.parent.remove(node); }
  }
  const unpark = () => { for (const [node, parent] of parked) parent.add(node); parked.length = 0; };

  /* 2) 近战特效着色器。
     斩击弧 / 冲击环 / 气浪柱现在是 ShaderMaterial，第一次绘制才编译 ——
     不预热的话第一次挥刀、第一次砸地各顿一下。 */
  loading.textContent = "准备战斗特效…";
  await cap(vfx.warmup(renderer, follow.camera, compileTarget), 60, "近战特效预热");

  /* 3) 导入技能的 55 个 ShaderMaterial。
     这是最贵的一段（软件光栅下要几十秒，真实 GPU 快一个数量级），
     所以放最后 —— 前面那些便宜的先完成，进度提示才不会长时间停在同一句。
     上限给得宽：这一步慢是正常的，砍早了等于没预热。 */
  loading.textContent = "准备技能特效…";
  await cap(casting?.warmup(renderer, follow.camera, compileTarget), 180, "技能预热");
  await cap(forge?.warmup(renderer, follow.camera, compileTarget), 60, "自研技能预热");
  // 编译结束，把摘出去的容器挂回场景（见上面 parked 的注释）
  unpark();
  castRuntime.warming = false;

  console.info(`[preload] 全部就绪，用时 ${((performance.now() - t0) / 1000).toFixed(1)}s`);
}

loadCharacter("/models/mecha.glb", (p) => {
  loading.textContent = `加载模型… ${Math.round(p * 100)}%`;
})
  .then((c) => {
    character = c;
    scene.add(character.root);

    skeletonHelper = new THREE.SkeletonHelper(character.model);
    skeletonHelper.visible = false;
    scene.add(skeletonHelper);

    npr = new NprRenderer(renderer, scene, follow.camera);
    motionbricks = new MotionBricksDriver(character);
    vfx = new Vfx(scene);
    /* 残影要用角色的蒙皮网格（共享 geometry + 冻结骨架），所以必须等角色加载完。
     * 只有 1 个蒙皮网格 × 4 个残影槽 = 4 个额外 draw call，可以放心开。 */
    vfx.bindAfterimage(character.skinnedMeshes);

    /* 武器库：五件（近战 ×2 / 远程 ×1 / 车载 ×2），菜单里切。
     * 懒加载不了 —— 手持那件平时就该在背上可见，所以角色一就位就拉。
     * 拉失败不致命：rack.ready 为 false 时后面所有调用都是空操作。 */
    rack.load().then((ok) => {
      if (ok && character) rack.attach(character);
    });

    /* ── 导入技能 ──
     * 必须在 npr 之后构造：上游的软粒子要采样场景深度，而深度贴图是 npr 的
     * render target 持有的。传 null 的话粒子会在几何体边缘硬切一条线。
     *
     * shake / flash 直接桥到现有演出通道，不引入第二套震屏和白闪 ——
     * 两套各自衰减的话，同时触发会互相打断，读起来是抖动而不是冲击。 */
    /* ── 深度贴图**不能**交给技能材质 ──
     * 上游的软粒子要采样「不透明场景的深度」，他们有一个独立的深度预 pass 供它读。
     * 本项目没有：npr 的 depthTexture 是主 RenderPass **正在写入**的那张深度附件。
     * 把它同时绑成采样源，就是在同一次绘制里既读又写同一块显存 —— WebGL 报
     * `Feedback loop formed between Framebuffer and active Texture`，实测每帧刷屏
     * 220 次，而且该次绘制的结果是未定义的。
     *
     * 传 null：softFade() 拿不到深度就退化成「不做深度淡入」，代价是粒子和几何体
     * 相交处会有一条硬边。那是可以接受的 —— 这套 NPR 本来就在给所有东西描边，
     * 硬边混在轮廓线里几乎读不出来，而 feedback loop 是会让画面出错的真缺陷。 */
    casting = new ImportedCasting({
      scene,
      camera: follow.camera,
      renderer,
      depthTexture: null,
      shake: {
        add: (amount) => { show.shake = Math.max(show.shake, amount); },
        rumble: (amount, dt) => { show.shake = Math.max(show.shake, amount * dt * 3); },
        reset: () => { show.shake = 0; },
      },
      flash: {
        trigger: (color, strength) => flash(strength),
        reset: () => {},
      },
    });
    casting.setViewport(innerWidth, innerHeight, renderer.getPixelRatio());

    /* 自研技能。构造得很简单是因为它不需要适配 —— 四个能力类本来就是照着
       这个项目的契约写的。ImportedCasting 那一坨参数（shake/flash/depth）
       全是在翻译上游的假设。 */
    forge = new ForgeCasting({ scene });
    forge.setViewport(innerWidth, innerHeight, renderer.getPixelRatio());

    /* 伤害桥。onFeedback 只负责演出 —— 命中数和击杀数已经在里面算好了，
       这里不重复判定。规矩和 fireHit 一致：空放不给顿帧，击杀额外加料。 */
    castingDamage = new CastingDamage(enemies, ({ hits, kills, shake, stop, skill, castId }) => {
      if (hits <= 0) return;
      if (skill?.id === "thunder") {
        sfx.playHitOnce(castId, "stormLance.hit", {
          gain: Math.min(1.25, 0.82 + hits * 0.08 + (kills > 0 ? 0.18 : 0)),
        });
      }
      show.stop = Math.max(show.stop, stop);
      show.shake = Math.max(show.shake, shake);
      if (kills > 0) {
        show.shake = Math.max(show.shake, 1);
        show.stop = Math.max(show.stop, 0.09);
        flash(0.75);
      }
    });

    /* 输入仲裁。它在 capture 阶段监听，会赶在 InputController 之前拿到事件，
       但**只在武装时**才拦 —— 平时左键拖镜头的行为一点不变。 */
    targeting = new CastingTargeting(renderer.domElement, casting, {
      onLineCast: (origin, direction, distance, id) => {
        /* 用 skillById 查**全表**，不要只查 LINEAR_SKILLS。
           自研四条也走这条瞄准回调（它们的 shape 是 LINE/ZONE），
           只查上游那张表的话 find 返回 undefined，整个 cast 被静默丢掉 ——
           表现是"按钮能武装、鼠标能瞄、点下去什么都不发生"，零报错。 */
        const skill = skillById(id);
        if (skill) beginImportedCast(skill, { kind: "line", origin, direction, distance });
        else console.warn(`[cast] 未知技能 id: ${id}`);
      },
      onPathCast: (curve, points, count, id) => {
        // 同一条画线，两种用法：骑上去，或者把技能扔出去
        if (id === "ride") {
          if (!ride?.begin(curve)) console.info("[ride] 线太短或太长，骑不上去");
          return;
        }
        const skill = AVATAR_SKILLS.find((s) => s.id === id);
        // points 是 PathDrawer 的复用缓冲区，拷一份再交出去
        if (skill) {
          const copy = [];
          for (let i = 0; i < count; i += 1) copy.push(points[i].clone());
          beginImportedCast(skill, { kind: "path", curve, points: copy, pointCount: count });
        }
      },
      onReject: () => { console.info("[cast] 目标太近，重新瞄"); },
    });

    /* 技能着色器的预热在下面的 preload() 里做 —— 加载画面还在的时候。
       这里只把闸门关上，避免那一小段窗口里按钮可点。 */
    castRuntime.warming = true;

    /* 气盾骑乘。canRide 挡住摩托形态 —— 两者都要写 root 的位移，
       同时开的话每帧互相覆盖，人会在两个位置之间闪。 */
    ride = new CastingRide(character, casting, {
      canRide: () => morph?.state !== "bike" && !morph?.playing && !run.dead,
      onLand: () => { show.shake = Math.max(show.shake, 0.3); },
      onDismount: () => { show.shake = Math.max(show.shake, 0.25); },
    });

    /* 裂变重组：解体 → 旋涡 → 重组。
     * 交接回来时把角色显示出来 —— 演出期间 character.update() 不跑，
     * 所以 mixer 不前进、姿势冻住，交接必然对得上，不会跳帧。
     * 模型由下面的 preload() 在加载画面里一并拉好，不再等第一次按键。 */
    vortex = new VortexRebuild(scene);
    morph = new BikeTransform(scene);
    morph.onFinish = (state) => {
      // 变回人形才把活体角色交还出来；摩托状态下角色一直隐藏
      character.model.visible = state === "human";
      if (state === "human") character.animator.clearForce();
      // 进摩托状态：载具从角色当前位置和朝向起步，速度归零
      if (state === "bike") {
        vehicle.reset(character.position, character.yaw);
        if (activeStage?.spec.rideOnly) follow.beginVehicleTransition();
      }
    };
    vortex.onHandoff = () => { character.model.visible = true; };

    console.info(
      `[mecha] 骨骼 ${character.bones.size} 根 · 动画 ${character.animator.clipNames.length} 条:`,
      character.animator.clipNames
    );
    console.info(
      `[mecha] 原始高度 ${character.rawHeight.toFixed(4)} → 缩放 ×${character.modelScale.toFixed(4)}`
    );

    /* 剩下的东西也在加载画面里备齐，备完才揭幕。见 preload() 的注释。 */
    return preload();
  })
  .then(() => {
    loading.classList.add("done");
    // 自动巡行是公路压力测试入口。必须等 preload 之后 —— 变形模型那时才在手上
    if (autoRide && activeStage?.spec.rideOnly) queueMicrotask(() => startMorph());
    /* ?cinema=brush 进场直接放一个镜头。调分镜的主入口之一 ——
       另一个是 Alt+1..7（见 previewShot）。等一拍再放：
       角色刚揭幕时位置还在归位，立刻取会拿到出生点而不是站定的位置。 */
    const cinemaParam = motionDebugParams.get("cinema");
    if (cinemaParam) setTimeout(() => previewShot(cinemaParam), 400);
  })
  .catch((error) => {
    console.error(error);
    loading.classList.add("error");
    loading.textContent = `模型加载失败：${error?.message || error}`;
  });

/* ----------------------------------------------------------------- 循环 */
function frame() {
  requestAnimationFrame(frame);
  const realDt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;
  sfx.update();

  /* ── 时间缩放：顿帧和慢镜头是**两回事** ──
   *
   * 顿帧（show.stop）把 dt 归零，画面**冻住** —— 那是打击感，0.05 秒的"卡肉"。
   * 慢镜头（director）让画面**继续走但变慢** —— 那是分镜，1 秒多的"看清楚"。
   * 混成一个东西的话，慢镜头会看起来像卡顿（这正是要分开的原因）。
   *
   * 顺序：先算慢放，再让顿帧覆���。顿帧优先是对的 —— 命中的那一下
   * 就该是硬停，哪怕正在慢镜头里。 */
  const slow = director.timeScale;
  let dt = realDt * slow;
  if (show.stop > 0) {
    show.stop -= realDt;
    dt = 0;
  }

  input.sample();
  const lookDelta = input.takeLook();
  // 炼狱机道必须始终看向高速行驶方向；其余场景（包括摩托形态）都允许自由环视。
  if (!activeStage?.spec.rideOnly) follow.look(lookDelta);

  /* HUD 在所有分支**之前**更新。
     裂变重组、变形、摩托这三个分支都会 early-return，放在后面就得写四遍；
     用上一帧的状态画 HUD 差一帧，肉眼看不出来。 */
  if (character) {
    const nearGate = run.dead ? null : gates.nearest(character.position);
    hud.update({
      run,
      sceneName: activeStage?.spec.name ?? "装载中",
      alive: enemies.alive,
      waveLabel: enemies.waveLabel,
      cleared: roomCleared,
      nearGate,
      ride: Boolean(activeStage?.spec.rideOnly),
      total: PLAYABLE_COUNT,
      freeRoam,
    });
    // Boss 血条。没有 Boss 或已打死时传 null，条子自己淡出
    // 名字从 Boss 自己的图鉴条目取，八个各不相同
    hud.setBoss(boss?.alive ? boss.hpRatio : null, boss?.spec?.name);
    const rideScene = Boolean(activeStage?.spec.rideOnly);
    const onBikeNow = morph?.state === "bike";
    /* 离场演出期间**把所有 HUD 藏掉**。镜头已经抬到 26 米高在目送摩托远去，
       画面右下角还挂着"1000 km/h"和里程条，那是把一个分镜降级成了游戏截图。
       演出是电影，电影里没有仪表盘。 */
    const inOutro = rideOutro.playing;
    document.body.classList.toggle("in-cinematic", inOutro);
    rideHud.classList.toggle("on", rideScene && !inOutro);
    rideHud.classList.toggle("ready", rideScene && !onBikeNow && !inOutro);
    document.body.classList.toggle("ride-scene", rideScene);
    if (rideScene) {
      rideSpeedEl.textContent = String(Math.round(Math.abs(vehicle.speed) * 3.6)).padStart(3, "0");
      const attackWarning = activeStage?.rideWarning?.() ?? "";
      /* 里程条 + 剩余公里数。驾驶关没有敌人可数，"还要跑多久"必须看得见 ——
         否则玩家不知道这一段是三公里还是没有尽头，而"没有尽头"会让
         爽感变成焦虑。自由模式没有目标里程，条子留空。 */
      const goal = run.level?.rideDistance ?? 0;
      if (goal) {
        rideDistEl.style.width = `${(run.rideProgress * 100).toFixed(1)}%`;
      }
      const left = goal ? Math.max(0, goal - run.rideDistance) : 0;
      const distText = goal ? `剩余 ${(left / 1000).toFixed(2)} km` : "";
      rideStateEl.textContent = onBikeNow
        ? (attackWarning || distText || (autoRide ? "自动巡行 // VISUAL STRESS RUN" :
          (vehicle.wheelie > 0.001 ? "鬼火抬头 // 900+ km/h" :
            (vehicle.boosting ? "鬼火增压 // 900 km/h 后抬头" : "W 油门 · A/D 躲避 · Shift 增压"))))
        : "按 7 裂变为摩托";
    }
  }

  if (invuln > 0) invuln -= realDt;
  if (deathHold > 0) deathHold -= realDt;
  /* 韧性回复走 realDt 而不是 dt：顿帧期间时间该照常走，
     否则打得越狠（顿帧越多）韧性回得越慢，正好反了。 */
  playerPoise.update(realDt);

  /* 败北重来。**重来的是当前这一关，不是整个战役** ——
     线性关卡的失败代价只该是"这一关重打"，从头开始是肉鸽的规矩。
     retry() 会满血重置并重建这一关的随机流，所以敌人站位和上次不同。 */
  if (run.dead && deathHold <= 0 && input.consume("Enter", "NumpadEnter")) {
    run.retry();
    playerPoise.reset();
    if (character) {
      character.speedScale = 1;
      character.animator.clearForce();
      show.move = null;
      show.motion = null;
      character.setRootLift(0);
      // 从躺着起身，而不是凭空站起来。downed 的末姿势和 getup 的首姿势
      // 髋高只差 0.001，接得上
      playMove(COMBAT.getup);
    }
    // 自由模式下 run.sceneId 是 null（没有战役关卡），原地重载当前场景
    loadScene(freeRoam ? sceneId : run.sceneId);
  }

  /* ── Alt = 调试层 ──
   *
   * 起因很硬：加空中三招时清点了一遍键位，**26 个字母键和 10 个数字键全被占满**，
   * 一个空位都没有。而占着 N / B / M 的是三个调试开关（NPR、骨骼线、MotionBricks），
   * 核心动作不该给调试工具让位，所以调试整体挪到 Alt 层。
   *
   * 为什么是 Alt 不是 Shift：Shift 是疾跑键。跑动中起跳（Shift+N）是最常用的
   * 组合之一，挂在 Shift 上等于「一边跑一边跳」会去切 NPR —— 那种 bug 找起来
   * 要命。Alt 在这个游戏里没有任何用途，且浏览器对 Alt+字母 不做默认处理。
   *
   * 招式派发那边有对称的一条：Alt 按住时不派发任何招式，两层互不串。 */
  const altLayer = input.isDown("AltLeft") || input.isDown("AltRight");
  if (altLayer && input.consume("KeyN") && npr) npr.enabled = !npr.enabled;
  if (input.consume("KeyH")) {
    movePanel.toggle();
    debug.toggle();
    hintEl.classList.toggle("hidden");
  }
  if (altLayer && input.consume("KeyB") && skeletonHelper) skeletonHelper.visible = !skeletonHelper.visible;
  /* 换场景 / 网格 / 立刻清场，全部搬进 Alt 层。
   *
   * 原来它们占着 , . / ` 四个裸键。加法术时又一次清点键位，**字母和数字仍然
   * 全满**，而 , . / 在键盘上正好紧邻空中三招的 B N M —— 右下角连成一块
   * 「空中 + 法术」，手不用挪位就能连招。调试键让位给核心动作，
   * 和之前把 NPR/骨架/MotionBricks 移进 Alt 层是同一条规矩。 */
  if (altLayer && input.consume("Comma")) loadScene(prevSceneId(sceneId));
  if (altLayer && input.consume("Period")) loadScene(nextSceneId(sceneId));
  if (altLayer && input.consume("Slash")) grid.visible = !grid.visible;
  if (altLayer && input.consume("Backquote")) enemies.forceClear();
  /* Alt+E：清掉 Boss。
     和 Alt+` 是一对：那个清杂兵，这个清 Boss。
     Boss 血厚（620+）、韧性是杂兵的 6 倍，光靠打很久才能清场，
     而调场景、试走位、看门开不开的时候不想跟它耗。 */
  if (altLayer && input.consume("KeyE") && boss) {
    console.info(`[debug] 清除 ${boss.spec.name}`);
    scene.remove(boss.group);
    enemies.setExtraTarget(null);
    boss.dispose();
    boss = null;
  }
  if (altLayer && input.consume("KeyM") && motionbricks) motionbricks.toggle();

  /* Alt+1..7 逐个预览分镜。见 previewShot 的注释 —— 这是调镜头语言的主入口。
     数字键在 Alt 层是空的（Shift+数字 是动画预览，裸数字是招式）。 */
  if (altLayer) {
    for (let i = 0; i < SHOT_KEYS.length && i < 9; i += 1) {
      if (input.consume(`Digit${i + 1}`)) previewShot(SHOT_KEYS[i]);
    }
  }

  if (character) {
    /* ── 演出分支的技能收尾 ──
     * 下面三个分支（变形 / 裂变 / 骑车）都会 early-return。技能在那之前必须：
     *   取消武装 —— 半举着的瞄准圈跟着进演出，退出来还在，读起来像卡住；
     *   继续推进 —— 已经飞出去的效果不能凭空消失，那比放不出来更出戏。
     * 所以是「断输入、不断视觉」。伤害照常结算：技能已经放了，敌人就该挨。 */
    const inCutscene = Boolean(morph?.playing) || (morph?.straighten ?? 0) > 0 || Boolean(vortex?.active);
    const onBike = morph?.state === "bike";
    if (inCutscene || onBike) {
      if (targeting?.isArmed) {
        targeting.cancel(inCutscene ? "cutscene" : "bike");
        pendingCast = null;
      }
      // 骑乘和摩托互斥：变形键按下去的那一刻就该从球上下来
      if (ride?.active) ride.cancel();
    }

    /* ── 裂变重组演出期间接管一切 ──
     * 角色的 update 不跑（姿势冻结，交接零跳变）、战斗键位屏蔽、移动屏蔽，
     * 只有相机继续跟随。演出自己推进。 */
    if (morph?.playing || morph?.straighten > 0) {
      /* 变形演出期间同样接管一切：角色 update 不跑、战斗和移动屏蔽，
       * 只有相机继续跟随（跟的是角色 position，变形是原地的，够用）。 */
      morph.update(realDt, character);
      follow.update(character.position, realDt);
      show.shake *= Math.exp(-9 * realDt);
      if (show.shake > 0.002) {
        const a = show.shake * 0.12;
        follow.camera.position.x += (Math.random() - 0.5) * a;
        follow.camera.position.y += (Math.random() - 0.5) * a;
        follow.camera.position.z += (Math.random() - 0.5) * a;
      }
      vfx?.update(dt, null);
      /* 已经飞出去的技能继续走完 —— 演出/骑车期间让它凭空消失比放不出来更出戏 */
      if (casting) {
        casting.update(dt, { time });
        forge?.update(dt, { time });
        castingDamage?.update(dt, time, { power: run.power, reach: run.reach });
      }
      if (npr) npr.render(time);
      else renderer.render(scene, follow.camera);
      debug.update(dt, {
        character, camera: follow, npr: npr ? npr.enabled : false,
        clipNames: character.animator.clipNames, motionbricks, vortex, morph,
      });
      input.endFrame();
      return;
    }

    if (vortex?.active) {
      vortex.update(realDt);
      follow.update(character.position, realDt);
      show.shake *= Math.exp(-9 * realDt);
      if (show.shake > 0.002) {
        const a = show.shake * 0.12;
        follow.camera.position.x += (Math.random() - 0.5) * a;
        follow.camera.position.y += (Math.random() - 0.5) * a;
        follow.camera.position.z += (Math.random() - 0.5) * a;
      }
      vfx?.update(dt, null);
      /* 已经飞出去的技能继续走完 —— 演出/骑车期间让它凭空消失比放不出来更出戏 */
      if (casting) {
        casting.update(dt, { time });
        forge?.update(dt, { time });
        castingDamage?.update(dt, time, { power: run.power, reach: run.reach });
      }
      if (npr) npr.render(time);
      else renderer.render(scene, follow.camera);
      debug.update(dt, {
        character, camera: follow, npr: npr ? npr.enabled : false,
        clipNames: character.animator.clipNames, motionbricks, vortex,
        scene: activeStage?.spec.name ?? sceneId,
      });
      input.endFrame();
      return;
    }

    // 模型朝向修正：Tripo 的 forward 不保证是 -Z，用 [ ] 现场校准
    if (altLayer && input.consume("BracketLeft")) character.modelYawOffset -= Math.PI / 12;
    if (altLayer && input.consume("BracketRight")) character.modelYawOffset += Math.PI / 12;

    /* 数字键从「clip 预览」改成**招式第二排** —— 招式多起来之后字母键不够用了。
     * 预览挪到 Shift+数字：Shift 是疾跑，但疾跑只在推方向键时才有意义，
     * 站着按 Shift+数字不冲突。
     * 走 force() 而不是 play() —— play() 对 locomotion clip 会拒绝，
     * 那样 idle/walk/run 三个键会毫无反应。 */
    for (let i = 0; i < PREVIEW_ORDER.length; i += 1) {
      if (input.isDown("ShiftLeft") || input.isDown("ShiftRight")) {
        if (input.consume(`Digit${i + 1}`)) character.animator.force(PREVIEW_ORDER[i]);
      }
    }
    // 一移动就退出预览，交还速度混合；也可以按 0 手动退出
    if (input.consume("Digit0") || input.move.lengthSq() > 1e-4) {
      character.animator.clearForce();
    }

    /* 摩托形态下屏蔽战斗键位 —— 活体角色是隐藏的，让它在车里挥剑毫无意义，
     * 而且 root motion 会把车拖着漂移。移动和变形键（7）仍然可用。 */
    const riding = morph?.state === "bike";
    // 按钮的灰化跟着同一个判断走 —— 点了没反应的按钮比没有按钮更糟
    movePanel.update({
      riding, morphing: Boolean(morph?.playing) || (morph?.straighten ?? 0) > 0,
      bikeState: morph?.state ?? "human",
      wallReady: wallInReach(),
      // 导入技能的冷却：按钮灰掉并显示剩余秒数。id 形如 cast_ice
      cooldownOf: (move) => (move.id.startsWith("cast_")
        ? (castCooldowns.get(move.id.slice(5)) ?? 0)
        : 0),
      gliding: Boolean(ride?.active),
      warming: castRuntime.warming,
      handKey: rack.handKey,
    });

    /* 骑车分支会在通用招式派发前结束本帧，所以反向变形键必须在这里先消费。
     * Shift+7 已被上面的动画预览消费，不会误触变形。 */
    /* 离场演出期间**吞掉变形键**：镜头已经抬到 26 米高看着车驶远，
       这时变回人形会让车凭空消失、人掉在路中间。演出是不可打断的。 */
    if (riding && !altLayer && !rideOutro.playing && input.consume("Digit7")) startMorph();

    /* ── 摩托形态：走载具控制器，绕开角色的移动 ──
     * 和角色移动的三处本质区别：油门有惯性、停着打把不转、转弯半径随速度变化。
     * 转向是**车身相对**的（A/D 打把），不是相机相对的 —— 开车不该按镜头方向走。
     * 角色的 position/yaw 仍然跟着车同步，这样变回人形时落点和朝向都对得上。 */
    if (riding) {
      /* 离场演出期间**接管油门和转向**：全速直行。
         玩家松了油门、正在打把、甚至在刹车 —— 演出一起，这些都不该再生效，
         否则镜头抬起来看到的是一辆减速歪停的车，那正好毁掉"驶远"。 */
      const outroDriving = rideOutro.playing;
      const autoDrive = autoRide || outroDriving;
      const rideThrottle = autoDrive ? 1 : input.move.y;
      /* 演出期间复用 autoRide 的循迹控制器（不是白写的：它已经在
         ?autoRide=1 的压力测试里跑过整条机道）。少了它，车会沿着演出开始
         那一帧的朝向直着冲出路面 —— 而机道是有弯的。 */
      const guide = autoDrive
        ? activeStage?.drivingGuide?.(vehicle.position, Math.max(18, Math.abs(vehicle.speed) * 0.75))
        : null;
      const guideYawError = guide
        ? Math.atan2(Math.sin(vehicle.yaw - guide.yaw), Math.cos(vehicle.yaw - guide.yaw))
        : 0;
      const guideLateralError = guide ? vehicle.position.x - guide.x : 0;
      const rideSteer = autoDrive
        ? THREE.MathUtils.clamp(guideYawError * 2.4 + guideLateralError * 0.12, -0.72, 0.72)
        : input.move.x;
      const rideBoost = autoDrive ? true : input.run;
      const rideStart = vehicle.position.clone();
      vehicle.update(dt, rideThrottle, rideSteer, rideBoost);
      character.position.copy(vehicle.position);
      character.yaw = vehicle.yaw;
      character.velocity.set(0, 0, 0);
      character.root.rotation.y = vehicle.yaw + character.modelYawOffset;
      /* 演出期间不吃路障。镜头已经抬到 26 米高在看车驶远，这时来一发
         震屏 + 白闪 + 掉速，读起来是"演出坏了"而不是"撞到了"。 */
      const hazardHit = rideOutro.playing
        ? null
        : activeStage?.rideHazards?.(rideStart, character.position, dt, vehicle.speed);
      if (hazardHit?.hit) {
        const shellHit = hazardHit.type === "shell";
        /* 巨手是三招里最重的一下：被一只盖住半边赛道的手拍中，
         * 该比挨一发炮弹更狠。掉速最多、顿帧最长、震屏最大。
         * 这些数不是拍的 —— 它们的相对关系就是三招的威胁排序：
         * 手 > 炮弹 > 激光，而玩家能读出这个排序才会认真躲手。 */
        const handHit = hazardHit.type === "hand";
        vehicle.applyImpact(handHit
          ? { retain: 0.14, minLoss: 95, recovery: 0.85 }
          : shellHit
            ? { retain: 0.22, minLoss: 68, recovery: 0.68 }
            : { retain: 0.3, minLoss: 55, recovery: 0.52 });
        character.position.x += hazardHit.pushX ?? 0;
        show.stop = Math.max(show.stop, handHit ? 0.14 : shellHit ? 0.09 : 0.065);
        show.shake = Math.max(show.shake, handHit ? 2.1 : shellHit ? 1.55 : 1.25);
        hurtFlash(1);
        flash(handHit ? 0.85 : shellHit ? 0.62 : 0.78);
        follow.impact(handHit ? 1.8 : shellHit ? 1.4 : 1.15, Math.sign(hazardHit.pushX ?? 0));
        if (vfx) {
          const impactAt = character.position.clone();
          impactAt.y += shellHit ? 1.2 : 0.85;
          vfx.impact(impactAt, shellHit ? 2.05 : 1.65);
          vfx.groundBurst(character.position, shellHit ? 1.8 : 1.45);
        }
      }
      // 障碍碰撞照旧走场景的解算器；被推开就削一半速度，免得贴着柱子全速刮
      const before = character.position.clone();
      activeStage?.resolve(character.position);
      // 炼狱机道的 resolve 只是把车约束回路肩，不是撞上实体；高速弯道不能因此反复腰斩速度。
      if (!activeStage?.spec.rideOnly && before.distanceToSquared(character.position) > 4e-4) {
        vehicle.speed *= 0.5;
      }
      vehicle.position.copy(character.position);
      if (activeStage) {
        if (activeStage.spec.rideOnly) {
          // 公路跳台的高度由载具抛物线掌管，不能再被角色的地面吸附归零。
          character.airLift = 0;
          character.groundY = 0;
          character.position.y = vehicle.position.y;
        } else {
          character.setGroundHeight(activeStage.groundHeightAt(character.position, realDt));
        }
      }
      /* v6 的驾驶接口：位置/朝向/压弯 + **带符号速度和转向输入**。
       *
       * 轮胎滚动角不再由 vehicle 累加后传进去 —— v6 的前后轮半径不同
       * （0.2167 / 0.2197，差 1.4%），资产自带 extras.radius_m，
       * 让 transform 用各自半径分别算才是对的。vehicle 只负责物理量，
       * "轮子转多少度"是视觉层的事。 */
      morph.drive(
        character.position,
        character.root.rotation.y,
        vehicle.lean,
        vehicle.speed,
        vehicle.steerInput,
        vehicle.wheelie,
        dt
      );
      /* ── 后轮火痕 ──
       * 必须在 morph.drive() **之后**：那一步才把车身摆到这一帧的最终位姿，
       * 提前取后轮世界坐标会拿到上一帧的位置，痕迹整条滞后一帧、
       * 转弯时明显甩在车外侧。
       *
       * 强度按速度给：低速几乎不留痕（推着车走不该烧地），
       * 到 40 m/s 以上烧满。这样"痕迹有多亮"本身就是一个速度表。
       * 用 realDt 无关的绝对速度，不做平滑 —— 撞击瞬间掉速，
       * 痕迹跟着暗一下正好是反馈。 */
      const trailPower = THREE.MathUtils.clamp((Math.abs(vehicle.speed) - 6) / 34, 0, 1);
      tireTrail.update(morph.rearContact(_rearContact), time, trailPower);

      /* ── 里程与离场演出 ──
       *
       * 累加的是**每帧真实位移**而不是 speed×dt：撞了障碍掉速、被推回路肩
       * 都该反映在里程上，用速度积分会把"撞得七荤八素但时间过去了"
       * 也算成前进。rideStart 是这一帧位移解算之前的位置，正好是所需的量。
       *
       * 只在**战役的驾驶关**计数（自由模式 ?scene=highway 没有目标里程，
       * addRideDistance 自己会因为 goal=0 直接返回 false）。 */
      if (!rideOutro.playing && !run.dead) {
        const stepped = rideStart.distanceTo(character.position);
        if (run.addRideDistance(stepped)) {
          console.info(`[level] 里程达成 ${Math.round(run.rideDistance)}m → 离场演出`);
          rideOutro.begin(follow.camera, character.position, vehicle.yaw);
        }
      }

      /* 演出期间**镜头完全交给 rideOutro**，跳过 follow 的三种跟随模式。
       * 车继续全速跑（上面的 vehicle.update 照常执行）—— 减速会把"驶远"
       * 变成"停下"，那是两种完全不同的情绪。 */
      if (rideOutro.playing) {
        if (rideOutro.update(realDt, follow.camera, character.position)) {
          const next = run.advance();
          /* **保持全黑**直到下一关装好 —— 演出一结束就揭幕的话，
             玩家会看到旧场景闪一下再进新场景。loadScene 是异步的，
             揭幕挂在它的 then 上（见 loadScene 里的 rideOutro.reveal）。 */
          rideOutro.hold();
          if (next) {
            console.info(`[level] 过关 → ${run.displayIndex}/${PLAYABLE_COUNT} ${next.name}`);
            loadScene(run.sceneId);
          } else {
            console.info("[level] 战役通关");
            rideOutro.reveal();
          }
        }
      } else if (activeStage?.spec.rideOnly) {
        follow.updateVehicle(character.position, vehicle.yaw, vehicle.speed, dt, realDt);
      } else {
        follow.updateVehicleOrbit(character.position, vehicle.yaw, vehicle.speed, dt);
      }
      activeStage?.update?.(character.position, follow.camera, dt, vehicle.speed);
      // 悬挂件摆动（钟/铁链/布幔）。机道有自己的 update，普通场景走这里
      activeStage?.animate?.(time);
      activeStage?.faceCamera(follow.camera);
      show.shake *= Math.exp(-9 * realDt);
      if (show.shake > 0.002) {
        const a = show.shake * 0.12;
        follow.camera.position.x += (Math.random() - 0.5) * a;
        follow.camera.position.y += (Math.random() - 0.5) * a;
        follow.camera.position.z += (Math.random() - 0.5) * a;
      }
      vfx?.update(dt, null);
      /* 已经飞出去的技能继续走完 —— 演出/骑车期间让它凭空消失比放不出来更出戏 */
      if (casting) {
        casting.update(dt, { time });
        forge?.update(dt, { time });
        castingDamage?.update(dt, time, { power: run.power, reach: run.reach });
      }
      if (npr) npr.render(time);
      else renderer.render(scene, follow.camera);
      debug.update(dt, {
        character, camera: follow, npr: npr ? npr.enabled : false,
        clipNames: character.animator.clipNames, motionbricks, vortex, morph, vehicle,
      });
      input.endFrame();
      return;
    }

    // 败北后冻住输入（镜头仍可转），只等 Enter 重开
    const dead = run.dead;

    /* ── 招式派发：键盘和点击面板走**同一个 MOVES 表** ──
     * 之前是一长串 if(input.consume("KeyX")) playMove(...)，和面板、提示文字
     * 各存一份清单。合并之后加一个动作只改 MOVES 一处。
     * 伤害结算仍在 fireHit 里（按 hit 比例触发），连段状态机仍然没有。 */
    if (!dead) {
      const shiftHeld = input.isDown("ShiftLeft") || input.isDown("ShiftRight");
      for (const entry of MOVES) {
        // Shift+数字 是逐条播 clip 的预览，不能和招式抢键
        if (!entry.key) continue;                       // 只挂面板的招式没有键
        if (shiftHeld && entry.key.startsWith("Digit")) continue;
        // Alt 是调试层（见上面那段说明），按住时不派发招式
        if (altLayer) continue;
        // 摩托形态下屏蔽战斗招式（隐形机甲挥剑没意义，root motion 还会把车拖着漂）
        if (riding && entry.combat) continue;
        /* 骑乘中同样屏蔽 —— 招式的 root motion 会和曲线抢位移，
           两个都在写 position，结果是人一边滑行一边被拽回去，读起来像卡帧。
           但要放行 cast_ride 本身：那是「再按一次下车」。 */
        if (ride?.active && entry.combat && entry.id !== "cast_ride") continue;
        if (input.consume(entry.key)) entry.run();
      }
      // 刀刃轴现场校准：角色没有剑网格，刀光方向只能从手骨局部轴推，
      // 猜错会让拖尾从手腕横着飞出去 —— 按 \ 循环 ±X/±Y/±Z 直到对
      if (input.consume("Backslash") && vfx) {
        console.info(`[vfx] 刀刃轴 → ${vfx.trail.cycleAxis()}`);
      }
    }

    // ── 招式进度驱动特效 ──
    const shot = character.animator.oneShotInfo();
    if (show.move && shot && shot.duration > 0) {
      const p = shot.time / shot.duration;
      const move = show.move;

      // 按比例触发命中，逐个只放一次
      const hits = move.hit ?? [];
      while (show.fired < hits.length && p >= hits[show.fired]) {
        fireHit(move);
        show.fired += 1;
      }

      stepRootMotion(shot);

      const inRange = (range) => range && range.length === 2 && p >= range[0] && p <= range[1];
      vfx?.setTrail(inRange(move.trail) ? 1 : 0, realDt);
      vfx?.setCharge(inRange(move.charge) ? Math.min(1, (p - move.charge[0]) / Math.max(1e-3, move.charge[1] - move.charge[0])) : 0);
      // 残影。位移招式读起来「快」，一半是残影给的 —— 同一段动画，
      // 有残影和没残影的观感差别比把 timeScale 再调快 20% 大得多
      /* 残影和速度线用 **dt**（顿帧时为 0），不是 realDt。
       * 顿帧期间姿势是冻住的，用 realDt 会在同一个姿势上连拍三四张残影，
       * 叠在一起越来越亮 —— 顿帧本来是「时间停住」，那一下反而在发光。
       * 拖尾例外，它用 realDt：拖尾是亮度阻尼，冻住会突然断掉。 */
      vfx?.setGhost(inRange(move.ghost), dt, character.position, {
        minStep: move.ghostStep ?? 0.34, life: 0.22,
      });
      // 速度线：隔一小段撒一批。每帧都撒会糊成一片白，反而看不出速度
      if (inRange(move.rush)) {
        show.rushCool -= dt;
        if (show.rushCool <= 0) {
          show.rushCool = 0.045;
          vfx?.rushLines(character.position, facingVector(), move.rushScale ?? 1);
        }
      }
      /* 落地冲击：整段只放一次，用 show.landed 闩住。
       * 判据是进度过线而不是「y 回到 0」—— 后者要等曲线末尾，而曲线末尾
       * 常有几厘米噪声（单目动捕的高度估计不可靠），闩不准就会连放两次。 */
      if (move.land !== undefined && !show.landed && p >= move.land) {
        show.landed = true;
        vfx?.groundBurst(character.position, move.landScale ?? 1);
        show.shake = Math.max(show.shake, move.landShake ?? 0.8);
        flash(move.landFlash ?? 0.28);
        /* 落地衔接。原来只在二段跳时接前滚翻（"冲量太大站不住"的表达），
         * 二段跳去掉之后这条就没有触发者了 —— 单跳落地直接站住，接翻滚会拖沓。
         * 保留 landRoll 字段和这段派发，是因为**墙跑落地**仍然要用（那才是
         * 真有冲量的情况），只是不再由跳跃触发。 */
        if (move.landRoll && move.landRollAlways) {
          show.chain = COMBAT[move.landRoll];
          console.info(`[jump] 落地 → 衔接 ${move.landRoll}`);
        }
      }
      stepFx(move, p);
      stepSfx(move, p);
      stepPush(move, p);
      // 法术结算：整段只放一次，和 hit 一样按进度闩住
      if (move.spell && !show.spellFired && p >= move.spell.at) {
        show.spellFired = true;
        fireSpell(move);
      }
    } else {
      // 招式结束：腾空必须落回地面，否则角色会永远停在半空（没有重力）
      if (show.move?.air) character.setRootLift(0);
      vfx?.setGhost(false, realDt, null);
      show.move = null;
      show.motion = null;
      show.jumps = 0;
      vfx?.setTrail(0, realDt);
      vfx?.setCharge(0);
    }

    // 衔接招式（目前只有二段跳落地 → 前滚翻）。放在块外，避免改到上面正在读的状态
    if (show.chain) {
      const next = show.chain;
      show.chain = null;
      playMove(next);
    }

    let motionStyle = "";
    if (input.isDown("KeyZ")) motionStyle = "zombie";
    else if (input.isDown("KeyX")) motionStyle = "boxing";
    else if (input.isDown("KeyC")) motionStyle = "crouch";
    else if (input.isDown("KeyV")) motionStyle = "stealth";
    else if (input.isDown("KeyF")) motionStyle = "injured";
    else if (input.isDown("KeyQ")) motionStyle = "scared";
    if (forcedMotionStyle) motionStyle = forcedMotionStyle;

    /* ── 自动走位 ──
     * Boss 战里前后由系统接管（维持交战距离），左右仍是玩家的决策。
     * 见 autopilot.js —— 用户要的是「不需要一直按着方向」，
     * 但保留左右和闪避。
     *
     * 输出的仍然是一个**移动意图**，走 character.setIntent 那条老路，
     * 所以 locomotion 混合、根位移、碰撞一行都不用改。
     *
     * 起手期间（director.windowOpen）传 danger=true：太近会坚决后撤。
     * 那不是替玩家躲（躲还是要按闪避），只是不让自动走位把人送进嘴里。 */
    const autoMove = dead
      ? zeroMove
      : autopilot.compute(
          character.position,
          autopilot.enabled ? (boss?.alive ? boss.position : null) : null,
          follow.moveYaw,
          input.move,
          realDt,
          director.windowOpen,
          /* 理想交战距离**跟着 Boss 自己的起手距离走** ——
             两个模块各存一份「该站多远」会叠加出一个谁也不动的平衡点
             （实测过：两人稳定在 9.5 米外互相看着）。 */
          boss?.engageRange ?? 0
        );
    const commandedMove = dead ? zeroMove : forcedMotionMove ? debugForward : autoMove;
    motionbricks?.setCommand({ move: commandedMove, run: input.run, style: motionStyle });

    /* ── 墙跑：贴墙期间完全接管位移 ──
     * 必须**跳过 resolve 和地面吸附**：
     *   resolve 的职责就是把角色推离碰撞体，不关掉的话角色会被自己贴着的墙弹开；
     *   setGroundHeight 会把 y 拉回 airLift+地面，而贴墙的高度是墙跑自己算的。
     * 位移接管了，但动画还要走，所以调 updateFrozen 而不是 update。 */
    const wallPhase = wallRunner.active ? wallRunner.update(dt, character) : "idle";
    if (ride?.active) {
      /* ── 气盾骑乘：和墙跑同一条规矩 ──
       * 位移由曲线接管，所以同样要跳过 resolve（会把人从空中推回地面附近）
       * 和 setGroundHeight（会把 y 拽回地面，而座位高度是骑乘自己算的）。
       * 动画还要走，所以是 updateFrozen 不是 update。 */
      ride.update(dt);
      character.updateFrozen(dt);
      // 坐姿必须在 mixer 之后叠加，否则下一帧采样会把它覆盖掉
      ride.applyPose();
    } else if (wallRunner.gluing) {
      character.updateFrozen(dt);
    } else {
      character.setIntent({ move: commandedMove, run: !dead && input.run });
      character.update(dt, follow.moveYaw);
      // 碰撞在 character.update 之后、follow.update 之前：
      // 先让角色按意图走完这一帧，再把它推出障碍，最后相机才跟到最终位置。
      // 反过来（先推出再 update）会被下一帧的速度直接推回障碍里。
      activeStage?.resolve(character.position);
      /* 竖直位置最后定：阶梯场景要按脚下的台阶抬起来。
       * 平地场景 groundHeightAt 恒返回 0，等于什么都没做。
       * 下落阶段（刚脱离墙面）也不能碰：那 0.22 秒的高度由墙跑压着往下走。 */
      if (activeStage && wallPhase !== "drop") {
        character.setGroundHeight(activeStage.groundHeightAt(character.position, realDt));
      }
    }
    /* 武器插槽：**用 arc 判断该不该握在手里**，不新加字段。
     * arc 是斩击弧的尺寸，它本来就编码了"这一招用不用剑"：
     * 挥剑的招式 arc > 0，闪避/翻滚/跳跃/受击 arc = 0，法术也是 0
     * （法术是空手推掌和结印，正好不该握剑）。
     * 再给 COMBAT 加一个 usesWeapon 字段就是第二份真相。
     *
     * 远程武器例外：贯日不是"挥出去才拿出来"的东西，瞄准状态就该端着。
     * 这不是新字段，是 kind 已经写在武器表里的分类。 */
    const handSpec = BY_KEY.get(rack.handKey);
    /* 瞄准 = 装备远程武器 + 按住右键。松手之后端一小会儿再收 ——
     * 点射时武器在背/手之间来回抽会看得人眼晕。 */
    aiming = handSpec?.kind === "ranged" && (input.firing || fireCool.hand > 0);
    const wantInHand = handSpec?.kind === "ranged" ? aiming : (show.move?.arc ?? 0) > 0;
    rack.update(realDt, { inHand: wantInHand, riding });
    stepFiring(realDt, riding);
    if (riding) {
      // 车载武器挂在自己的容器上（活体角色隐藏时骨骼不再被驱动），每帧同步到车
      rack.placeOnBike(character.position, character.root.rotation.y, character.modelScale, realDt);
    }

    // 脱离墙面的那一帧接前滚翻 —— 和二段跳落地同一条规矩
    if (wallPhase === "exit") {
      playMove(COMBAT.roll);
      console.info("[wall] 墙跑结束 → 衔接 roll");
    }

    /* ── 遭遇循环：涌怪 → 追击 → 清场 → 升门 → 走进门换房 ──
     * 用 dt 而不是 realDt：顿帧期间敌人必须和角色一起冻住，
     * 否则命中的那 0.1 秒里敌人还在推进，打击感会变成「打了它反而贴上来」。
     * enemies.update 自己在 dt <= 0 时直接返回。 */
    if (activeStage && !dead && !activeStage.spec.rideOnly) {
      enemies.update(dt, character.position, hurtPlayer);
      /* Boss 走和敌人同一条 dt（顿帧时一起停），也复用同一个 hurtPlayer，
         所以无敌帧、闪避判定、韧性全部自动生效，不需要 Boss 专属的一套。 */
      boss?.update(dt, character.position, activeStage, () => run.rand(), (damage) => {
        /* ── 挥出的那一刻 ──
         * 演出接住了（perfect / good）= **玩家贴着攻击躲过去了**，不吃伤害。
         * 这是"按对了才有演出"的另一面：演出不只是好看，它就是躲开本身。
         * 没接住才真的挨打。 */
        if (director.consumeDodge()) return;
        hurtPlayer(damage);
        // Boss 的一击必须比杂兵更沉：额外补一次震屏
        show.shake = Math.max(show.shake, 0.9);
      }, (move, lead) => {
        /* 起手推进到防御窗口。**现在按动作进度给，将来按拍点给** ——
           换成音乐驱动时只有 boss.js 里那一处调用要改，这里不用动。 */
        director.openWindow(move, lead);
      });

      /* ── 开门判据 ──
       * 杂鱼关：杂兵清完。
       * Boss 关：**没有杂兵**（encounter 返回 null，见 campaign.js），
       *          所以 enemies.cleared 恒为 false —— 拿它当条件门永远不开。
       *          Boss 关的判据是 Boss 死了，而且必须**确认它出现过**
       *          （bossExpected），否则 GLB 还在加载的那几秒 boss 是 null，
       *          门会在 Boss 入场之前就升起来。 */
      const bossLevel = !freeRoam && Boolean(run.level?.boss);
      const fieldDone = bossLevel ? (bossExpected && !boss?.alive) : enemies.cleared;
      /* Boss 死了就解锁 —— 尸体还在场上（倒地演出 2.2 秒），
         继续锁着的话玩家想走向出口时镜头一直把他往回拽。
         自动走位同理：没有交战对象，「维持交战距离」没有意义。 */
      if (follow.locked && !boss?.alive) {
        follow.setLock(null);
        autopilot.enabled = false;
      }

      if (!roomCleared && fieldDone && !boss?.alive) {
        roomCleared = true;
        /* 自由模式不升门 —— 那条路没有"下一关"可去，升一扇走进去没反应的门
           比没有门更糟（和面板上灰按钮同一条规矩）。 */
        if (!freeRoam) {
          // 终局那关门楣写「终」：玩家该知道这是最后一扇
          const last = run.index >= LEVELS.length - 1;
          gates.present(activeStage, last ? "终" : "进");
        }
      }

      if (!freeRoam && gates.update(dt, character.position)) {
        const next = run.advance();
        if (next) {
          console.info(`[level] 过关 → ${run.displayIndex}/${PLAYABLE_COUNT} ${next.name}`);
          gates.clear();
          loadScene(run.sceneId);
        } else {
          /* 通关。**先把门清掉**：advance() 返回 null 时不换场景，
             门还立在那儿，玩家会一直踩在触发区里反复触发这一支。 */
          console.info("[level] 战役通关");
          gates.clear();
        }
      }
    }

    /* ── 镜头 ──
     * 分镜（cinema）在放的时候由它直接写位姿，跳过 follow。
     * FollowCamera 的三个模式都是「每帧朝目标阻尼」，而分镜要的是
     * 「这一秒镜头就在这个位置」—— 在那个类里加第四个模式会让它同时
     * 负责「跟着」和「不跟着」。和 rideoutro.js 同一条规矩。
     *
     * 判据用 cinema.playing 而不是 director.ownsCamera：
     * **分镜可以脱离演出单独放**（Alt+1..7 预览、以后的过场），那时
     * director 根本没在演出，但镜头确实被接管了。少了这一条，
     * 预览会和 follow 每帧打架，表现是镜头疯狂抖动。
     *
     * **follow.update 仍然要调**（只是不在接管时）：镜头结束后要能自己
     * 阻尼回跟随位，那正是 follow 一直在做的事。 */
    const cinemaOn = director.cinema.playing;
    director.update(realDt, follow.camera);
    if (!cinemaOn) follow.update(character.position, dt);
    activeStage?.update?.(character.position, follow.camera, dt, 0);
    // 悬挂件摆动（钟/铁链/布幔）。用 time 而不是累加 dt —— 顿帧时 dt 为 0，
    // 累加会让全场的钟在命中瞬间一起僵住，那看起来像卡顿而不是打击感
    activeStage?.animate?.(time);
    activeStage?.faceCamera(follow.camera);
    // 必须在 follow.update 之后：用的是这一帧最终的镜头位置。
    // 也放在 dead 分支之外 —— 败北画面里敌人是冻住的，一样会挡镜头。
    enemies.fadeOccluders(follow.camera, character.position);

    // 震屏。用真实 dt 衰减 —— 顿帧时画面必须还在抖，否则顿帧看起来像卡顿
    show.shake *= Math.exp(-9 * realDt);
    if (show.shake > 0.002) {
      const a = show.shake * 0.12;
      follow.camera.position.x += (Math.random() - 0.5) * a;
      follow.camera.position.y += (Math.random() - 0.5) * a;
      follow.camera.position.z += (Math.random() - 0.5) * a;
    }

    /* 刀光用**真武器的刀尖**。rack.bladeEnds() 在武器不在手上、还没加载完
       或者拿的是远程武器时自己返回 null，vfx 那边会退回猜的虚拟刀刃，
       所以这里不需要再判一次状态。 */
    vfx?.update(
      dt,
      character.bones.get("R_Hand"),
      rack.bladeEnds(_bladeBase, _bladeTip)
    );

    /* 下车之后火痕不落新点，但**必须继续更新**：已经烧出来的那一段要
       接着老化直到熄灭。不调的话它会整条冻在原地，永远挂在场上。 */
    tireTrail.update(null, time, 1);

    /* ── 导入技能 ──
     * 瞄准指示器用 **realDt**：它是 UI，顿帧时该继续动，冻住会读成掉帧。
     * 技能推进和伤害用 **dt**：顿帧时特效和伤害必须和敌人一起停，
     * 否则命中的那 0.1 秒里技能还在往前走，打击感会散掉。 */
    targeting?.update(realDt, character.position);
    if (casting) {
      casting.update(dt, { time });
      forge?.update(dt, { time });
      castingDamage?.update(dt, time, { power: run.power, reach: run.reach });
    }

    // 施法动作到点 → 真正 spawn 效果
    if (pendingCast && !pendingCast.fired) {
      const castShot = character.animator.oneShotInfo();
      const clip = pendingCast.skill.animation;
      if (castShot && castShot.name === clip && castShot.duration > 0) {
        if (castShot.time / castShot.duration >= CAST_RELEASE_AT) releaseImportedCast();
      } else if (!character.animator.has(clip)) {
        // 动作没导入成功：立刻放，宁可少一段起手也不能让技能哑火
        releaseImportedCast();
      }
    }
    if (pendingCast?.fired) pendingCast = null;

    // 冷却用 realDt：顿帧不该延长冷却，那是玩家的等待时间不是演出
    for (const [id, remaining] of castCooldowns) {
      if (remaining > 0) castCooldowns.set(id, Math.max(0, remaining - realDt));
    }
  }

  if (npr) npr.render(time);
  else renderer.render(scene, follow.camera);

  if (character) {
    debug.update(dt, {
      character,
      camera: follow,
      npr: npr ? npr.enabled : false,
      clipNames: character.animator.clipNames,
      motionbricks,
      director,
      autopilot,
      poise: playerPoise,
      enemyPoise: enemies.poiseSample(character.position),
      scene: activeStage?.spec.name ?? sceneId,
    });
  }

  input.endFrame();
}
frame();

/* --------------------------------------------------------------- 尺寸 */
addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  follow.resize(innerWidth / innerHeight);
  if (npr) npr.setSize(innerWidth, innerHeight);
  /* 技能材质拿分辨率做屏幕空间采样（软粒子的深度查询）。不同步的话
     改窗口大小之后所有软粒子的淡入边界会错位 —— 表现是特效边缘突然出现硬边。
     depthTexture 对象本身没换（npr.setSize 是原地改尺寸），所以只要更新分辨率。 */
  casting?.setViewport(innerWidth, innerHeight, renderer.getPixelRatio());
  forge?.setViewport(innerWidth, innerHeight, renderer.getPixelRatio());
});
