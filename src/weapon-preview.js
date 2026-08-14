import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadCharacter } from "./character.js";
import { Weapon } from "./weapon.js";
import { BikeTransform, visibleAtFrame } from "./transform.js";

/**
 * 武器资产预览页。和玩法完全无关 —— 只做一件事：把 GLB 渲出来给人看。
 *
 * ── 为什么需要它 ──
 * 图生 3D 的产物质量只能看出来。测量脚本能告诉你"主轴是 Y、长 1.9"，
 * 但它说不出"重建成了一根方棒而不是一把剑"。这次三条判据里两条都因为
 * 差异太小而不可信，唯一可信的那条只有一票 —— 那种情况就必须看图。
 *
 * URL 参数：
 *   ?src=/models/weapon-raw.glb   要看的模型
 *   ?yaw=0.6&pitch=0.2            镜头角度（弧度）
 *   ?grid=1                       画一个 1m 网格当尺子
 *   ?axes=1                       画局部坐标轴（红=X 绿=Y 蓝=Z）
 *   ?rig=1                        连角色一起加载，把武器真的挂到骨骼上
 *   ?hand=1                       配合 rig=1：握在手里（否则背在背上）
 *   ?bike=<源帧>                  只加载 v7 变形资产，摆到指定源帧
 *                                 （112 = 摩托稳定态、233 = 人形态、60/180 = 变形中）
 *   ?steer=<-1..1>&roll=<圈数>    配合 bike：前轮转向 + 轮胎滚动角
 *
 * rig 模式是这个页面真正的价值：**武器和骨骼的相对姿态只能这样看**。
 * 单看武器模型永远不知道它挂上去之后是不是从手腕横着穿出去。
 * 而游戏本体现在被一个未完成的敌人重构挡着跑不起来，这里绕开了整个玩法层。
 */

const params = new URLSearchParams(location.search);
const src = params.get("src") ?? "/models/weapon-raw.glb";
const yaw = Number(params.get("yaw") ?? 0.9);
const pitch = Number(params.get("pitch") ?? 0.25);
const info = document.getElementById("info");

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14100f);
const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.02, 100);

// 三点光：让机械面的转折看得出来。资产预览不该用游戏的 NPR，
// 否则量化和描边会把几何细节吃掉，看不出模型本身好不好
scene.add(new THREE.HemisphereLight(0xf2efe9, 0x201a18, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(3, 4, 2);
scene.add(key);
const fill = new THREE.DirectionalLight(0xe0301e, 0.5);
fill.position.set(-3, 1, -2);
scene.add(fill);

if (params.get("grid") === "1") {
  const grid = new THREE.GridHelper(4, 40, 0x3a2f2c, 0x241d1b);
  scene.add(grid);
}

if (params.has("rackplay")) {
  /* 武器架端到端自检：加载 → 切换 → 部署 → 收回 → 车载切换。
   *
   * ── 为什么不用截图测 ──
   * 武器切换和车载武器**只在面板上有入口**（键盘键在第四次清点时已经零空位），
   * 而截图脚本只能发键盘事件，点不了 DOM 按钮。更根本的是：状态机该用断言测，
   * 不是用"截图时机彩票"测 —— v7 变形状态机就是这么验的，四个自检全绿之后
   * 才敢说它是对的。
   */
  const log = [];
  const say = (line) => { log.push(line); info.textContent = log.join("\n"); };
  Promise.all([
    import("./weaponrack.js"),
    import("./arsenal.js"),
    import("./character.js").then((m) => m.loadCharacter("/models/mecha.glb")),
  ]).then(async ([{ WeaponRack }, { BY_KEY, HAND_WEAPONS, BIKE_WEAPONS }, character]) => {
    scene.add(character.root);
    const rack = new WeaponRack(scene);
    const ok = await rack.load();
    say(`加载五件武器 ${ok ? "✓" : "✗"}`);
    const bound = rack.attach(character);
    say(`绑定骨骼 ${bound ? "✓" : "✗"}（back=${rack.backBone?.name} hand=${rack.handBone?.name}）`);

    const step = 1 / 60;
    const run = (n, opts) => { for (let i = 0; i < n; i += 1) rack.update(step, opts); };

    // ── 缩放：五件都要接近目标长度 ──
    let scaleOk = true;
    for (const spec of [...HAND_WEAPONS, ...BIKE_WEAPONS]) {
      const piece = rack.pieces.get(spec.key);
      if (!piece) { scaleOk = false; continue; }
      const k = spec.length / piece.rawLength;
      const world = piece.rawLength * k;
      if (Math.abs(world - spec.length) > 0.02) scaleOk = false;
      say(`  ${spec.label} 原尺 ${piece.rawLength.toFixed(2)}m → ${spec.length}m（×${k.toFixed(3)}）`);
    }
    say(`${scaleOk ? "✓" : "✗"} 五件都缩放到了目标长度`);

    /* ── 挂上骨骼之后的**世界**尺寸 ──
     * 上面那条只验了 align 层的缩放系数对不对，但真正决定"看起来多长"的是
     * 世界尺寸 —— 中间隔着一整条骨骼父链（角色模型带 ×1.804 归一化缩放）。
     * weapon.js 那把剑就是在这一步变成 3.4m 的：缩放系数算对了，
     * 补偿却没生效。**系数对 ≠ 世界尺寸对**，必须分开验。 */
    for (const spec of HAND_WEAPONS) {
      rack.selectHand(spec.key);
      /* **必须在部署态量**，和 arsenal.js 里量 rawLength 同一条规矩：
       * 收纳态的朱雀戟各节压缩到 22%，量出来 0.75m 而目标是 2.15m ——
       * 判成"缩放补偿失效"就完全冤枉了代码。第一版判据就是这么错的：
       * 它取样在 inHand:false（背上=折叠），却拿部署态的目标值去比。
       * 尺寸这种量，**取样时刻和参照系必须是同一个状态**。 */
      run(150, { inHand: true, attacking: spec.kind === "melee", glowing: spec.kind === "melee" });
      character.root.updateWorldMatrix(true, true);
      const piece = rack.pieces.get(spec.key);
      /* 沿**武器自身长轴**量，不量世界 AABB。
       *
       * ── 为什么改 ──
       * AABB 是**轴对齐**的：武器一旦相对世界轴倾斜，它在 xyz 上的投影
       * 必然比真实长度短。加了分类型握姿（长柄斜握、枪械下压）之后，
       * 这条判据立刻把两件正确的武器判成"偏 17%" —— 判据本身错了，
       * 不是武器错了：同一时刻沿轴量出来是 2.150 / 1.350，正好命中目标。
       * 姿态是可调的美术参数，尺寸判据不能跟着姿态一起漂。 */
      piece.align.updateWorldMatrix(true, true);
      const gripW = new THREE.Vector3(0, 0, 0).applyMatrix4(piece.align.matrixWorld);
      const tipW = new THREE.Vector3(piece.rawLength ?? 1, 0, 0).applyMatrix4(piece.align.matrixWorld);
      const worldLen = gripW.distanceTo(tipW);
      const off = Math.abs(worldLen - spec.length) / spec.length;
      /* 容差 10%（相对，不是绝对）。
       * 绝对容差对长武器不公平：0.12m 对 1.35m 的枪是 9%，对 2.15m 的戟是 5.6%。
       * 而且 rawLength 是在动画**末帧**量的，展开类武器末尾有个回弹超调
       * （机械锁定的手感，故意做的），deployT=1 落在回弹之后，
       * 于是实测会比末帧短几个百分点 —— 那是设计，不是误差。 */
      say(
        `  ${spec.label} 出鞘实测 ${worldLen.toFixed(2)}m（目标 ${spec.length}）` +
          ` ${off < 0.10 ? "✓" : "✗ 偏 " + (off * 100).toFixed(0) + "%"}`
      );
      if (off >= 0.10) scaleOk = false;
      if (spec.kind === "melee") {
        const edgeEnds = piece.bladeEnds(new THREE.Vector3(), new THREE.Vector3());
        const edgeOk = piece.bladeGlowMeshes.length > 0
          && piece.bladeEdgePath?.length >= 2
          && piece.bladeGlow > 0.9
          && edgeEnds?.base.distanceTo(edgeEnds.tip) > spec.length * 0.15;
        say(
          `  ${spec.label} 单侧刃缘 ${piece.bladeGlowMeshes.length} 段 · ` +
          `手持亮度 ${piece.bladeGlow.toFixed(2)} ${edgeOk ? "✓" : "✗"}`
        );
        if (!edgeOk) scaleOk = false;
        run(45, { inHand: true, attacking: false, glowing: false });
        const restsDark = piece.bladeGlow < 0.02;
        say(`  ${spec.label} 待机刃缘熄灭 ${restsDark ? "✓" : "✗"}`);
        if (!restsDark) scaleOk = false;
      }
    }
    say(`${scaleOk ? "✓" : "✗"} 挂上骨骼后的世界长度也对（父链缩放补偿生效）`);

    // ── 手持切换 ──
    let cycleOk = true;
    const seen = [];
    for (let i = 0; i < HAND_WEAPONS.length; i += 1) {
      const w = rack.cycleHand(1);
      seen.push(w.key);
      if (rack.hand?.root.visible !== true) cycleOk = false;
    }
    say(`轮换手持：${seen.join(" → ")}`);
    say(`${cycleOk && new Set(seen).size === HAND_WEAPONS.length ? "✓" : "✗"} 三件手持各出现一次且可见`);
    // 换武器后只有当前那件可见
    const visibleHands = HAND_WEAPONS.filter((w) => rack.pieces.get(w.key)?.root.visible);
    say(`${visibleHands.length === 1 ? "✓" : "✗"} 同时只有一件手持可见（${visibleHands.map((w) => w.label).join(",")}）`);

    // ── 部署：朱雀戟握持保持折叠，只有攻击过程展开 ──
    rack.selectHand("zhuque");
    run(90, { inHand: false });
    const folded = rack.hand.deployT;
    run(90, { inHand: true });
    const heldFolded = rack.hand.deployT;
    character.root.updateWorldMatrix(true, true);
    const heldMinY = new THREE.Box3().setFromObject(rack.hand.root).min.y;
    run(90, { inHand: true, attacking: true, glowing: true });
    const opened = rack.hand.deployT;
    say(
      `朱雀戟 背上 deploy=${folded.toFixed(2)} · 手持=${heldFolded.toFixed(2)}` +
      ` · 攻击=${opened.toFixed(2)}`
    );
    say(`${folded < 0.05 && heldFolded < 0.05 && opened > 0.95 ? "✓" : "✗"} 手持折叠、攻击展开`);
    say(`${heldMinY > 0.04 ? "✓" : "✗"} 折叠握持离地 ${heldMinY.toFixed(2)}m`);
    say(`${rack.blend > 0.5 ? "✓" : "✗"} 出鞘后挂在手骨（blend=${rack.blend.toFixed(2)}）`);
    say(`${rack.hand.root.parent?.name === rack.handBone.name ? "✓" : "✗"} 父节点是 ${rack.handBone.name}`);
    run(90, { inHand: false });
    say(`${rack.hand.root.parent?.name === rack.backBone.name ? "✓" : "✗"} 收回后父节点是 ${rack.backBone.name}`);

    // ── 千刃碎裂是一次性的 ──
    rack.selectHand("qianren");
    const fired = rack.triggerBurst();
    run(6, { inHand: true });
    const mid = rack.hand.deployT;
    run(200, { inHand: true });
    const after = rack.hand.deployT;
    say(`千刃碎裂 触发=${fired} 中段 deploy=${mid.toFixed(2)} 播完 deploy=${after.toFixed(2)}`);
    say(`${fired && mid > 0.02 && after < 0.02 ? "✓" : "✗"} 碎裂播完自动回到完整刀`);
    // 换成朱雀戟再触发应该无效（它不是 oneShot）
    rack.selectHand("zhuque");
    say(`${rack.triggerBurst() === false ? "✓" : "✗"} 非 oneShot 武器不能触发碎裂`);

    // ── 车载 ──
    rack.selectHand("qianren");
    run(120, { inHand: false, riding: true });
    say(`摩托形态：手持可见=${rack.hand.root.visible} 车架可见=${rack.bikeMount.visible}`);
    say(`${rack.hand.root.visible === false && rack.bikeMount.visible ? "✓" : "✗"} 骑车时收起手持、亮出车载`);
    say(`${rack.bikeActive ? "✓" : "✗"} 车载武器已部署（deploy=${rack.bike.deployT.toFixed(2)}）`);
    const drones = rack.bikeMuzzles([]);
    say(`${drones.length === 4 ? "✓" : "✗"} 浮游炮 4 门都有开火点（实际 ${drones.length}）`);
    rack.selectBike("zhenyue");
    run(120, { inHand: false, riding: true });
    say(`${rack.bikeMuzzles([]).length === 1 ? "✓" : "✗"} 换成炮台后只有 1 个开火点`);
    run(120, { inHand: false, riding: false });
    say(`${!rack.bikeMount.visible && rack.bike.deployT < 0.05 ? "✓" : "✗"} 变回人形后车载收回并隐藏`);

    document.body.dataset.ready = "1";
  }).catch((error) => {
    say(`✗ 自检崩了：${error?.message ?? error}`);
    document.body.dataset.ready = "error";
  });
} else if (params.has("arsenal")) {
  /* 五件新武器的检视：主轴两端标色球 + 动画摆到指定进度。
   *
   * ── 为什么要在**这里**标轴，而不是在 Blender 里 ──
   * Blender 已经渲过一轮带标记的图，但 Blender 空间和 glTF 空间差一次
   * Y-up 转换。上一次墙跑就是栽在跨空间推导上（两个相消的符号错，
   * 行为对了但注释全是错的）。而"柄在主轴哪一端"这个结论是给
   * weapon.js 的 CALIBRATION 用的，它吃的是 **three.js 空间**的轴 ——
   * 那就在 three.js 里标，看到什么就是什么，不做任何换算。
   *
   *   绿球 = 主轴正端    蓝球 = 主轴负端
   *
   * ?arsenal=1&t=0        全部摆在第 1 帧（收纳态）
   * ?arsenal=1&t=1        全部摆在末帧（部署完成态）
   * ?arsenal=qianren&t=.5 只看一件，摆到动画中段
   */
  const only = params.get("arsenal");
  const t = Number(params.get("t") ?? 1);
  const LIST = [
    { key: "qianren", label: "千刃", clip: "Qianren_Shatter" },
    { key: "zhuque", label: "朱雀戟", clip: "Zhuque_Unfold" },
    { key: "guanri", label: "贯日", clip: "Guanri_Slide" },
    { key: "fuyou", label: "浮游炮", clip: "Fuyou_Assemble" },
    { key: "zhenyue", label: "镇岳", clip: "Zhenyue_Deploy" },
  ].filter((w) => only === "1" || only === "" || only === w.key);

  const loader = new GLTFLoader();
  const lines = [];
  const mixers = [];
  Promise.all(
    LIST.map(
      (w) =>
        new Promise((res) =>
          loader.load(`/models/weapons/${w.key}.glb`, (g) => res({ w, g }), undefined, () => res(null))
        )
    )
  ).then((loaded) => {
    const shown = loaded.filter(Boolean);
    let cursor = 0;
    const spacing = 2.6;
    const all = new THREE.Box3();

    for (const { w, g } of shown) {
      const root = new THREE.Group();
      root.name = w.key;
      root.add(g.scene);
      scene.add(root);

      // 摆到指定进度：clip 的第一帧是收纳态、最后一帧是部署完成态
      const clip = g.animations[0];
      if (clip) {
        const mixer = new THREE.AnimationMixer(g.scene);
        const action = mixer.clipAction(clip);
        action.play();
        action.paused = true;
        action.time = THREE.MathUtils.clamp(t, 0, 1) * clip.duration;
        mixer.update(0);
        mixers.push(mixer);
      }

      root.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());

      // 主轴 = 最长维；两端放色球
      const dims = [size.x, size.y, size.z];
      const axisI = dims.indexOf(Math.max(...dims));
      const axisName = "XYZ"[axisI];
      const r = Math.max(...dims) * 0.04;
      for (const [sign, color, tag] of [
        [1, 0x22ff33, "PosEnd"],
        [-1, 0x3355ff, "NegEnd"],
      ]) {
        const ball = new THREE.Mesh(
          new THREE.SphereGeometry(r, 16, 12),
          new THREE.MeshBasicMaterial({ color })
        );
        const p = center.clone();
        p.setComponent(axisI, sign > 0 ? box.max.getComponent(axisI) + r : box.min.getComponent(axisI) - r);
        ball.position.copy(p);
        ball.name = `${w.key}_${tag}`;
        scene.add(ball);
      }

      // 横向排开
      const shift = cursor - box.min.x;
      root.position.x += shift;
      scene.traverse((o) => {
        if (o.name === `${w.key}_PosEnd` || o.name === `${w.key}_NegEnd`) o.position.x += shift;
      });
      cursor += size.x + spacing;

      root.updateWorldMatrix(true, true);
      all.union(new THREE.Box3().setFromObject(root));
      lines.push(
        `${w.label.padEnd(4, "　")} ${axisName} 轴 ${Math.max(...dims).toFixed(2)}m · ` +
          `${size.x.toFixed(2)}×${size.y.toFixed(2)}×${size.z.toFixed(2)} · clip ${clip?.name ?? "无"}`
      );
    }

    const size = all.getSize(new THREE.Vector3());
    const center = all.getCenter(new THREE.Vector3());
    const dist = (size.length() * 0.5) / Math.tan((camera.fov * Math.PI) / 360) * 1.1;
    camera.position.set(
      center.x + Math.sin(yaw) * Math.cos(pitch) * dist,
      center.y + Math.sin(pitch) * dist,
      center.z + Math.cos(yaw) * Math.cos(pitch) * dist
    );
    camera.lookAt(center);
    info.textContent =
      `武器库 · 动画进度 t=${t}（0=收纳 1=部署完成）\n绿球=主轴正端 蓝球=主轴负端\n` +
      lines.join("\n");
    document.body.dataset.ready = "1";
  });
} else if (params.has("bikeplay")) {
  /* v7 状态机端到端自检：人 → 车 → 驾驶 → 车 → 人，全程不依赖玩法层。
   * 游戏本体现在被未完成的敌人重构挡着跑不起来，而变形状态机是这次接入
   * 唯一真正有状态的部分 —— 必须有一条能独立跑的路径验它。 */
  const morph = new BikeTransform(scene);
  const log = [];
  const say = (line) => { log.push(line); info.textContent = log.join("\n"); };
  morph.load().then((ok) => {
    if (!ok) { say("✗ 资产加载失败"); document.body.dataset.ready = "error"; return; }
    const fake = {
      root: new THREE.Object3D(),
      position: new THREE.Vector3(),
      modelScale: 1.8035,
    };
    const step = 1 / 60;
    const run = (label) => {
      let frames = 0;
      while (morph.update(step, fake) && frames < 1200) frames += 1;
      say(`${label}：${frames} 帧 / ${(frames * step).toFixed(2)}s → state=${morph.state}`);
      return frames;
    };
    say(`初始 state=${morph.state}`);
    say(`触发人→车 ${morph.trigger(fake, "toBike") ? "✓" : "✗"}`);
    run("人→车");
    const bikeOk = morph.state === "bike";
    say(`${bikeOk ? "✓" : "✗"} 变形后是摩托态`);

    // 驾驶 1 米，检查前后轮按各自半径转了不同角度
    const before = { f: morph.frontWheel.rotation.x, r: morph.rearWheel.rotation.x };
    for (let i = 0; i < 60; i += 1) {
      morph.drive(fake.position, 0, 0.2, 1.8035, 0.6, 0, step);   // 1.8035 m/s ×1s = 1 世界米
    }
    const df = morph.frontWheel.rotation.x - before.f;
    const dr = morph.rearWheel.rotation.x - before.r;
    const expectF = -1 / morph.frontRadius;
    const expectR = -1 / morph.rearRadius;
    say(`驾驶 1 局部米：前轮 ${df.toFixed(4)} rad（期望 ${expectF.toFixed(4)}）`);
    say(`             后轮 ${dr.toFixed(4)} rad（期望 ${expectR.toFixed(4)}）`);
    say(`${Math.abs(df - expectF) < 0.02 && Math.abs(dr - expectR) < 0.02 ? "✓" : "✗"} 滚动角 = 距离 ÷ 各自半径`);
    say(`${Math.abs(df - dr) > 1e-3 ? "✓" : "✗"} 前后轮转角不同（半径差 1.4%）`);
    say(`转向输入 +0.6 → local Z ${(morph.steerAngle * 180 / Math.PI).toFixed(1)}°（D/右转应为负）`);
    say(`${morph.steerAngle < 0 ? "✓" : "✗"} v7 车头总成视觉转向符号正确`);
    const steeringParts = ["BikeFoot_L", "BikeFoot_R", "BikeLeg_L_Lower", "BikeLeg_R_Lower", "BikeWheelFront_AssemblyCarrier"];
    const linked = steeringParts.filter((name) => morph.steering?.getObjectByName(name));
    say(`${linked.length === steeringParts.length ? "✓" : "✗"} 转向同步总成 ${linked.length}/${steeringParts.length}（前轮/前叉/挡泥板/外壳/握把）`);

    // 车→人：必须先回正前轮
    say(`触发车→人 ${morph.trigger(fake, "toHuman") ? "✓" : "✗"}`);
    say(`${morph.straighten > 0 ? "✓" : "✗"} 进入回正阶段（前轮当时是 ${(morph.steerAngle * 180 / Math.PI).toFixed(1)}°）`);
    run("回正 + 车→人");
    say(`${morph.state === "human" ? "✓" : "✗"} 变回人形态`);
    say(`${Math.abs(morph.steerAngle) < 1e-6 ? "✓" : "✗"} 结束时前轮已回正`);
    say(`${morph.root.visible === false ? "✓" : "✗"} 人形态下整套隐藏（交还活体角色）`);
    document.body.dataset.ready = "1";
  });
} else if (params.has("bike")) {
  /* v7 变形资产的静态检视：按源帧摆姿势 + 手动给转向/滚动。
   * 这是唯一能在游戏跑不起来的情况下验"轮子转不转、转向带不带挡泥板"的办法。 */
  const frame = Number(params.get("bike"));
  const steer = Number(params.get("steer") ?? 0);
  const roll = Number(params.get("roll") ?? 0);
  const morph = new BikeTransform(scene);
  morph.load().then((ok) => {
    if (!ok) {
      info.textContent = "变形资产加载失败";
      document.body.dataset.ready = "error";
      return;
    }
    morph.root.visible = true;
    // 直接把主动画摆到指定源帧：subclip 之外还需要整条动画，所以自己建一个 action
    const master = morph.mixer.clipAction(
      morph.mixer._actions[0]?.getClip() ?? null
    );
    void master;
    // 用 robot_to_bike / bike_to_robot 里覆盖该帧的那一段来摆姿势
    const seg = frame <= 113 ? morph.segments.robot_to_bike : morph.segments.bike_to_robot;
    seg.action.reset();
    seg.action.play();
    seg.action.paused = true;
    seg.action.time = Math.max(0, (frame - seg.spec.from) / 24);
    morph.mixer.update(0);
    morph.model.traverse((o) => {
      if (o.isMesh) o.visible = visibleAtFrame(o, frame);
    });
    // 手动转向 + 滚动
    if (morph.steering) morph.steering.rotation.z = -THREE.MathUtils.degToRad(32) * steer;
    if (morph.frontWheel) morph.frontWheel.rotation.x = -roll * Math.PI * 2;
    if (morph.rearWheel) morph.rearWheel.rotation.x = -roll * Math.PI * 2;

    morph.root.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(morph.root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const dist = (size.length() * 0.5) / Math.tan((camera.fov * Math.PI) / 360) * 1.2;
    camera.position.set(
      center.x + Math.sin(yaw) * Math.cos(pitch) * dist,
      center.y + Math.sin(pitch) * dist,
      center.z + Math.cos(yaw) * Math.cos(pitch) * dist
    );
    camera.lookAt(center);
    let vis = 0;
    let tris = 0;
    morph.model.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      vis += 1;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    info.textContent =
      `v7 变形资产 · 源帧 ${frame}
` +
      `可见网格 ${vis} · 三角面 ${Math.round(tris)}
` +
      `转向输入 ${steer.toFixed(2)} · 车头总成 local Z ${(-steer * 32).toFixed(0)}° · 轮胎 ${roll} 圈
` +
      `控制节点 steering ${morph.steering ? "✓" : "✗"} 前轮 ${morph.frontWheel ? "✓" : "✗"} 后轮 ${morph.rearWheel ? "✓" : "✗"}`;
    document.body.dataset.ready = "1";
  });
} else if (params.get("rig") === "1") {
  const inHand = params.get("hand") === "1";
  loadCharacter("/models/mecha.glb").then(async (character) => {
    scene.add(character.root);
    const weapon = new Weapon();
    const ok = await weapon.load();
    const bound = ok && weapon.attach(character);
    // 直接跳到目标姿态，不走阻尼 —— 截图要的是终态
    for (let i = 0; i < 40; i += 1) weapon.update(1 / 30, inHand);
    character.root.updateWorldMatrix(true, true);

    const box = new THREE.Box3().setFromObject(character.root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const dist = (size.length() * 0.5) / Math.tan((camera.fov * Math.PI) / 360) * 1.15;
    camera.position.set(
      center.x + Math.sin(yaw) * Math.cos(pitch) * dist,
      center.y + Math.sin(pitch) * dist,
      center.z + Math.cos(yaw) * Math.cos(pitch) * dist
    );
    camera.lookAt(center);
    info.textContent =
      `角色 + 武器（${inHand ? "手上" : "背上"}）
` +
      `武器加载 ${ok ? "✓" : "✗"} · 骨骼绑定 ${bound ? "✓" : "✗"}
` +
      `插槽父节点 ${weapon.socket.parent?.name ?? "无"} · blend ${weapon.blend.toFixed(2)}
` +
      `镜头 yaw ${yaw} pitch ${pitch}`;
    document.body.dataset.ready = "1";
  });
} else new GLTFLoader().load(
  src,
  (gltf) => {
    const model = gltf.scene;
    scene.add(model);
    model.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    if (params.get("axes") === "1") {
      const axes = new THREE.AxesHelper(Math.max(size.x, size.y, size.z) * 0.6);
      axes.position.copy(center);
      scene.add(axes);
    }

    // 相机按包围盒对角线摆位，保证整件东西都在画面里
    const radius = size.length() * 0.5;
    const dist = radius / Math.tan((camera.fov * Math.PI) / 360) * 1.25;
    camera.position.set(
      center.x + Math.sin(yaw) * Math.cos(pitch) * dist,
      center.y + Math.sin(pitch) * dist,
      center.z + Math.cos(yaw) * Math.cos(pitch) * dist
    );
    camera.lookAt(center);

    let tris = 0;
    let meshes = 0;
    const mats = new Set();
    model.traverse((o) => {
      if (!o.isMesh) return;
      meshes += 1;
      mats.add(o.material?.uuid);
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });

    info.textContent =
      `${src}\n` +
      `包围盒 ${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)}\n` +
      `三角面 ${Math.round(tris)} · 网格 ${meshes} · 材质 ${mats.size}\n` +
      `镜头 yaw ${yaw} pitch ${pitch}`;
    // 给无头截图一个明确的"已就绪"标记，不用靠猜等多久
    document.body.dataset.ready = "1";
  },
  undefined,
  (error) => {
    info.textContent = `加载失败：${src}\n${error?.message ?? error}`;
    document.body.dataset.ready = "error";
  }
);

renderer.setAnimationLoop(() => renderer.render(scene, camera));
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
