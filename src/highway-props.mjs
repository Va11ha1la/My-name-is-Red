import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 炼狱机道的实物件层。
 *
 * ── 为什么单独一个文件 ──
 * highway.js 里的东西全部是**静态**的：随玩家所在段整体重排一次，之后每帧不动。
 * 这一层反过来，每帧都要重写矩阵（钟在摆、链在抽、齿轮在转）。
 * 两种更新频率混在一个 rebuild() 里，早晚会有人在静态路径里改动态件、
 * 或者反过来每帧重建整条路。分开写，各自的更新契��就写死在文件边界上。
 *
 * ── 复用八个场景的 GLB，不新生成资产 ──
 * chain / bell / lantern / gear / banner 都是现成的，实测全是单网格单材质，
 * 正好能塞进 InstancedMesh。公路上一根链子和断桥上那根是同一份顶点数据，
 * 只是这里挂在机械鸟居下面、而且会抽。
 *
 * ── 材质走公路自己的三色板，albedo 照旧剥掉 ──
 * 和 stage.js 的理由完全一样：Tripo 烘的贴图偏暗，乘上基色会读成深灰，
 * 而这条路的对比度是照着「骨白路面 / 墨黑骨架 / 朱红能量」标定的。
 * 剥掉贴图、在引擎里上色，同一个 glb 才能在八个场景 + 这条路上各读各的色。
 */

const loader = new GLTFLoader();

/**
 * 件的定义。
 *
 *   file     public/models/props 下的文件名
 *   basis    归一化基准：height 按 Y，width 按较大的水平轴（和 stage.js 同义）
 *   capacity InstancedMesh 的实例上限。开销是一次性的，宁可多留
 *   motion   动态类型，见 animate()
 */
/* capacity 必须够 13 个常驻段用满，否则**远端的件会被静默丢掉** ——
   表现是「开着开着前面就没有装饰了」，而且不报任何错。
   实测：链 4/门 × 5 座门 = 20，灯笼 2/段 × 13 = 26，法轮和幡 2/段 × 13 = 26。
   宁可多留：InstancedMesh 的容量只是一次性的缓冲区，空槽不进 draw call。 */
const PROPS = {
  // 悬吊铁链：机械鸟居的横梁上垂下来，高速经过时被气流抽甩
  chain: { file: "chain.glb", basis: "height", capacity: 64, motion: "lash" },
  // 朱红巨钟：吊在鸟居正中，摆动带一点扭转
  bell: { file: "bell.glb", basis: "height", capacity: 8, motion: "swing" },
  // 灯笼：路侧栏杆上方，摆幅比钟小、频率快
  lantern: { file: "lantern.glb", basis: "height", capacity: 32, motion: "swing" },
  // 机械法轮：侧塔上的齿轮，匀速自转
  gear: { file: "gear.glb", basis: "height", capacity: 32, motion: "spin" },
  // 破幡：侧塔挂布，绕挂点小幅摇
  banner: { file: "banner.glb", basis: "height", capacity: 32, motion: "flap" },
};

/**
 * 把一个 gltf 场景压成「可实例化的单个 BufferGeometry」。
 *
 * InstancedMesh 只吃一份几何，而 Tripo 的 glb 常把网格挂在带变换的容器下。
 * 所以必须把节点变换烘进顶点，再按包围盒归一化到「基准维 = 1、底面 y=0、
 * 水平居中」—— 之后调用方 setScalar(目标尺寸) 就是准的。
 *
 * 归一���不吃任何硬编码常量：重生一次资产，这里自动跟着变。
 */
/* **导出**给跑酷关（src/parkour/track.js）复用：它也要把同一批 props 塞进
   InstancedMesh。抄第二份归一化的话，重生资产时两条路会各自漂移 ——
   表现是「公路上的链子和走廊里的链子不一样大」，看着像美术问题，实际是两份代码。 */
export function bakeGeometry(scene, basis) {
  scene.updateWorldMatrix(true, true);

  let geometry = null;
  scene.traverse((o) => {
    if (!o.isMesh || geometry) return;
    geometry = o.geometry.clone();
    geometry.applyMatrix4(o.matrixWorld);
  });
  if (!geometry) return null;

  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const size = box.getSize(new THREE.Vector3());
  const basisValue = basis === "width" ? Math.max(size.x, size.z) : size.y;
  const unit = basisValue > 1e-6 ? 1 / basisValue : 1;

  const center = box.getCenter(new THREE.Vector3());
  // 先平移到「水平居中、底面贴 0」，再统一缩放
  geometry.translate(-center.x, -box.min.y, -center.z);
  geometry.scale(unit, unit, unit);
  geometry.computeBoundingBox();
  geometry.computeVertexNormals();

  const unitSize = geometry.boundingBox.getSize(new THREE.Vector3());
  return { geometry, unitSize };
}

/**
 * 加载全部件。返回 null 表示这一件加载失败 —— 调用方跳过即可，
 * 少一件装饰不该让整条路起不来。
 */
export async function loadHighwayProps() {
  const names = Object.keys(PROPS);
  const loaded = await Promise.all(
    names.map((name) =>
      loader
        .loadAsync(`/models/props/${PROPS[name].file}`)
        .then((gltf) => bakeGeometry(gltf.scene, PROPS[name].basis))
        .catch((error) => {
          console.error(`[highway] ${PROPS[name].file} 加载失败：`, error);
          return null;
        })
    )
  );

  const out = {};
  names.forEach((name, i) => {
    if (loaded[i]) out[name] = { ...PROPS[name], ...loaded[i] };
  });
  return out;
}

/**
 * 动态件层。
 *
 * 和 highway.js 的静态层共用「按段重排」的思路，但多存一份 anchor 列表：
 * 每个实例的**挂点**（世界位置、朝向、相位）在重排时算一次，
 * 之后每帧只按时间和车速重算局部摆动，不再碰段逻辑。
 */
export function createPropLayer(group, props, palette) {
  const layers = new Map();
  const dummy = new THREE.Object3D();
  const materials = {
    ink: new THREE.MeshStandardMaterial({ color: palette.ink, roughness: 0.7, metalness: 0.3 }),
    bone: new THREE.MeshStandardMaterial({ color: palette.bone, roughness: 0.82, metalness: 0.08 }),
    iron: new THREE.MeshStandardMaterial({ color: palette.iron, roughness: 0.66, metalness: 0.45 }),
    red: new THREE.MeshStandardMaterial({
      color: palette.red,
      emissive: 0x5c0700,
      emissiveIntensity: 0.7,
      roughness: 0.5,
      metalness: 0.25,
    }),
  };

  /** 每种件用哪种材质。链和齿轮是铁，钟和灯笼是朱红，幡也是红。 */
  const MATERIAL_OF = {
    chain: "iron",
    bell: "red",
    lantern: "red",
    gear: "iron",
    banner: "red",
  };

  for (const [name, prop] of Object.entries(props)) {
    const mesh = new THREE.InstancedMesh(
      prop.geometry,
      materials[MATERIAL_OF[name] ?? "bone"],
      prop.capacity
    );
    mesh.name = `highway-prop-${name}`;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    /* **不投影。**
       实拍时几条 4m 长的链子在路面上摊出一片糊成一团的巨大阴影，
       比链子本身大十倍 —— 因为阴影框是按整条公路（几百米）撑开的，
       贴图密度低到一根链子只占几个 texel，糊开就成了地上的墨渍。
       这些件全部悬在头顶，本来也不该在路面正中留影子；
       它们的存在感靠剪影和摆动，不靠阴影。 */
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // 实例跨段循环，旧包围球会让整层在长距离驾驶时凭空消失
    mesh.frustumCulled = false;
    group.add(mesh);
    layers.set(name, { mesh, prop, anchors: [] });
  }

  /** 重排开始：清空挂点。 */
  function reset() {
    for (const slot of layers.values()) slot.anchors.length = 0;
  }

  /**
   * 记一个挂点。**不在这里写矩阵** —— 矩阵每帧由 animate() 重算，
   * 这里只存「它挂在哪、相位是多少」。
   *
   * @param local  段局部坐标 {x,y,z}；y 是挂点（件从这里往下垂或以此为中心）
   * @param size   世界尺寸（米），按基准维
   * @param phase  相位偏移，让同一批件不同步摆
   */
  function anchor(name, pose, local, size, phase = 0, extra = null) {
    const slot = layers.get(name);
    if (!slot || slot.anchors.length >= slot.prop.capacity) return;
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    slot.anchors.push({
      x: pose.x + local.x * cos + local.z * sin,
      y: local.y,
      z: pose.z - local.x * sin + local.z * cos,
      yaw: pose.yaw + (extra?.yaw ?? 0),
      size,
      phase,
      swing: extra?.swing ?? 1,
      segmentZ: pose.z + local.z,
      bridgeChain: Boolean(extra?.bridgeChain),
    });
  }

  /**
   * 每帧重写矩阵。
   *
   * @param time   秒。**必须由调用方传**，不在这里读 performance.now() ——
   *               那样这一层就无法被无头测试驱动到确定的时刻
   * @param speed  车速 m/s。振幅与它耦合：静止时钟只是微微晃，
   *               1000km/h 掠过时链子被抽得几乎水平。这是这条路上
   *               唯一「速度感」不靠模糊、而靠环境反应表达的地方。
   */
  function animate(time, speed = 0, bridge = null) {
    // 0~1 的速度系数。278 m/s = 1000km/h 是这条路的极速
    const rush = THREE.MathUtils.clamp(Math.abs(speed) / 278, 0, 1);

    for (const [name, slot] of layers) {
      const motion = slot.prop.motion;
      for (let i = 0; i < slot.anchors.length; i += 1) {
        const a = slot.anchors[i];
        const t = time + a.phase;
        const bridgeFalloff = bridge
          ? 0.3 + Math.exp(-Math.abs(a.segmentZ - bridge.playerZ) / 82) * 0.7
          : 0;
        const bridgePull = bridge
          ? (bridge.roll * 1.65 + bridge.velocity * 0.11) * bridgeFalloff
          : 0;

        dummy.position.set(a.x, a.y, a.z);
        dummy.rotation.set(0, a.yaw, 0);
        dummy.scale.setScalar(a.size);

        if (motion === "swing") {
          /* 钟摆：绕挂点摆。**几何的底面在 y=0**（归一化的约定），
             所以直接绕自身原点转就是绕顶点摆 —— 正好是吊钟的物理。
             静止时 0.055 rad（约 3°）的自然晃动，全速时叠到约 0.32 rad。 */
          const amp = (0.055 + rush * 0.26) * a.swing;
          dummy.rotation.z = Math.sin(t * 1.35) * amp;
          dummy.rotation.x = Math.sin(t * 0.93 + 1.1) * amp * 0.55;
          dummy.rotation.z += bridgePull * 0.55;
        } else if (motion === "lash") {
          /* 锁链抽打：低速是垂坠微摆，高速变成不规则的甩鞭。
             两个不同频率的正弦相乘制造「抽」的爆发感 ——
             单一正弦读起来像钟摆，不像链子。 */
          const base = a.bridgeChain ? 0.035 + rush * 0.075 : 0.09 + rush * 0.55;
          const crack = Math.sin(t * 2.1) * Math.sin(t * 5.7 + a.phase * 2.3);
          dummy.rotation.z = crack * base * a.swing;
          dummy.rotation.x = Math.sin(t * 3.3 + 0.6) * base * 0.7 * a.swing;
          // 高速时链子被向后甩：整体绕挂点朝车尾偏
          dummy.rotation.x -= rush * (a.bridgeChain ? 0.08 : 0.45);
          // The bridge moves first; long chains lag and swing past it.
          dummy.rotation.z += bridgePull * (a.bridgeChain ? 1.35 : 1);
        } else if (motion === "spin") {
          // 法轮自转。速度越高转得越快，是最直白的速度反馈
          dummy.rotation.z = t * (0.6 + rush * 5.5) * a.swing;
        } else if (motion === "flap") {
          // 破幡：绕竖直轴小幅摆 + 一点侧倾
          dummy.rotation.y += Math.sin(t * 1.7) * (0.12 + rush * 0.4) * a.swing;
          dummy.rotation.z = Math.sin(t * 2.4 + 0.8) * (0.06 + rush * 0.22);
        }

        dummy.updateMatrix();
        slot.mesh.setMatrixAt(i, dummy.matrix);
      }
      slot.mesh.count = slot.anchors.length;
      slot.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  function dispose() {
    for (const slot of layers.values()) {
      slot.mesh.geometry.dispose();
      group.remove(slot.mesh);
    }
    for (const material of Object.values(materials)) material.dispose();
  }

  /** 诊断用：每层挂了几个 */
  function counts() {
    const out = {};
    for (const [name, slot] of layers) out[name] = slot.anchors.length;
    return out;
  }

  return { reset, anchor, animate, dispose, counts, has: (name) => layers.has(name) };
}
