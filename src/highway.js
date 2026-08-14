import * as THREE from "three";
import highwaySpec from "./scenes/highway.js";
import { loadHighwayProps, createPropLayer } from "./highway-props.mjs";
import { GiantHand } from "./highway-hand.js";
import { HighwayMonster } from "./highway-monster.js";

/*
 * 炼狱机道：一条视觉上无尽、内存里很短的摩托公路。
 *
 * 视觉合同
 * - 主体：骨白路面、墨黑机械骨架、朱红能量与警示结构。
 * - 尺度：12m 宽双车道；高速镜头可见约 220m，常驻几何不超过 360m。
 * - 机制：固定数量的路段随玩家所在段重排；装饰完全确定性，不用 Math.random。
 * - 质量：high / medium / low 只改变常驻路段数和灰烬量，不改变路宽与碰撞。
 * - 基线：所有主体材料在关闭 NPR 时仍有清楚的明度和轮廓层级。
 *
 * 几何不按“一个装饰一个 Mesh”生成，而是按材质/几何槽编译为 InstancedMesh。
 * high 档约 300 多个可见零件，但实际主体 draw call 只有十余个。
 */

const SEGMENT_LENGTH = 24;
const ROAD_WIDTH = 12;
const ROAD_HALF = ROAD_WIDTH / 2;
const ROAD_LIMIT = ROAD_HALF - 0.75;
const INK = 0x090909;
const BONE = 0xe8e3da;
const PAPER = 0xf3efe7;
const RED = 0xe0301e;
const IRON = 0x777269;

// These parts share the bridge deck's local roll. Gameplay and ground height stay
// flat; only the bridge structure flexes, so high-speed steering remains readable.
const BRIDGE_SWAY_LAYERS = new Set([
  "road-deck", "road-under", "shoulder", "red-edge", "road-joint", "road-mark",
  "rail", "rail-post", "bridge-spine", "bridge-crossbeam", "bridge-truss",
  "bridge-cable", "bridge-hanger",
]);

const QUALITY = {
  low: { segments: 9, ash: 140, fogFar: 185 },
  medium: { segments: 11, ash: 240, fogFar: 220 },
  high: { segments: 13, ash: 360, fogFar: 260 },
};

function hash01(value) {
  let x = value | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967295;
}

/** 温和双频曲线。最大切线角约 6°，短直段重叠后不会露缝。 */
function roadCenter(z) {
  return Math.sin(z * 0.008) * 5.2 + Math.sin(z * 0.021 + 0.7) * 1.35;
}

function roadYaw(z) {
  const derivative = Math.cos(z * 0.008) * 0.0416 + Math.cos(z * 0.021 + 0.7) * 0.02835;
  return Math.atan(derivative);
}

function makeMaterials() {
  return {
    paper: new THREE.MeshStandardMaterial({ color: PAPER, roughness: 0.88, metalness: 0.05 }),
    bone: new THREE.MeshStandardMaterial({ color: BONE, roughness: 0.82, metalness: 0.08 }),
    ink: new THREE.MeshStandardMaterial({ color: INK, roughness: 0.72, metalness: 0.28 }),
    iron: new THREE.MeshStandardMaterial({ color: IRON, roughness: 0.68, metalness: 0.42 }),
    red: new THREE.MeshStandardMaterial({
      color: RED,
      emissive: 0x650800,
      emissiveIntensity: 0.72,
      roughness: 0.54,
      metalness: 0.24,
    }),
    sun: new THREE.MeshBasicMaterial({ color: RED, fog: false, side: THREE.DoubleSide }),
    halo: new THREE.MeshBasicMaterial({ color: BONE, fog: false, side: THREE.DoubleSide }),
    monsterInk: new THREE.MeshBasicMaterial({ color: 0x050505, fog: false, side: THREE.DoubleSide }),
    monsterBone: new THREE.MeshBasicMaterial({ color: BONE, fog: false, side: THREE.DoubleSide }),
    monsterRed: new THREE.MeshBasicMaterial({ color: RED, fog: false, side: THREE.DoubleSide }),
    laser: new THREE.MeshBasicMaterial({
      color: RED, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending,
      depthWrite: false, fog: false,
    }),
    laserCore: new THREE.MeshBasicMaterial({
      color: 0xffd8cf, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending,
      /* The hot core must remain visible across the face for the first few
         metres. Otherwise the model occludes the muzzle segment and a correct
         eye-origin beam still reads as if it started in the chest. */
      depthTest: false, depthWrite: false, fog: false, toneMapped: false,
    }),
    shell: new THREE.MeshBasicMaterial({ color: PAPER, fog: false }),
    shellCore: new THREE.MeshBasicMaterial({ color: RED, fog: false }),
    speedLine: new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.72,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }),
  };
}

function makeGeometries() {
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    post: new THREE.CylinderGeometry(0.5, 0.62, 1, 8, 1),
    horn: new THREE.ConeGeometry(0.5, 1, 5, 1),
    gear: new THREE.TorusGeometry(1, 0.13, 6, 24),
    sun: new THREE.CircleGeometry(1, 64),
    halo: new THREE.TorusGeometry(1, 0.026, 5, 64),
    beam: new THREE.CylinderGeometry(1, 1, 1, 10, 1, true),
    shell: new THREE.IcosahedronGeometry(1, 1),
  };
}

export function buildInfernalHighway(threeScene, options = {}) {
  const qualityName = QUALITY[options.quality] ? options.quality : "high";
  const quality = QUALITY[qualityName];
  /* Each campaign ride tightens the road-devourer's screen pressure. The free
     scene stays between chapter one and two so direct testing is representative. */
  const monsterDistance = ({ l3: 70, l6: 64, l8: 58 })[options.encounterId] ?? 64;
  /* Paired with HighwayMonster's 0.76 horizontal compression: runtime bounds
     now keep the road-facing mesh outside the outer guard rail while the eye
     stays inside the right third of the frame at both low and full speed. */
  const monsterSideOffset = 44;
  const group = new THREE.Group();
  group.name = "infernal-highway";
  threeScene.add(group);

  const previousBackground = threeScene.background;
  const previousFog = threeScene.fog;
  threeScene.background = new THREE.Color(INK);
  threeScene.fog = new THREE.Fog(INK, 58, quality.fogFar);

  const materials = makeMaterials();
  const geometries = makeGeometries();
  const layers = new Map();
  const dummy = new THREE.Object3D();
  const segmentQuaternion = new THREE.Quaternion();
  const localQuaternion = new THREE.Quaternion();
  const rollQuaternion = new THREE.Quaternion();
  const localEuler = new THREE.Euler();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);

  function layer(name, geometry, material, capacity) {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.name = `highway-${name}`;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = name !== "road-joint" && name !== "road-mark";
    mesh.receiveShadow = name.startsWith("road") || name === "shoulder";
    // 实例会跨过初始包围盒循环，依赖旧包围球会在长距离驾驶时整层消失。
    mesh.frustumCulled = false;
    group.add(mesh);
    const slot = {
      mesh,
      capacity,
      count: 0,
      sway: BRIDGE_SWAY_LAYERS.has(name),
      anchors: [],
    };
    layers.set(name, slot);
    return slot;
  }

  const maxSegments = quality.segments;
  layer("road-deck", geometries.box, materials.paper, maxSegments);
  layer("road-under", geometries.box, materials.ink, maxSegments);
  layer("shoulder", geometries.box, materials.ink, maxSegments * 2);
  layer("red-edge", geometries.box, materials.red, maxSegments * 2);
  layer("road-joint", geometries.box, materials.ink, maxSegments * 6);
  layer("road-mark", geometries.box, materials.red, maxSegments * 6);
  layer("rail", geometries.box, materials.bone, maxSegments * 2);
  layer("rail-post", geometries.post, materials.iron, maxSegments * 10);
  layer("bridge-spine", geometries.box, materials.iron, maxSegments * 3);
  layer("bridge-crossbeam", geometries.box, materials.bone, maxSegments * 4);
  layer("bridge-truss", geometries.box, materials.red, maxSegments * 8);
  layer("bridge-cable", geometries.box, materials.iron, maxSegments * 8);
  layer("bridge-hanger", geometries.box, materials.red, maxSegments * 8);
  layer("pylon", geometries.box, materials.ink, maxSegments * 4);
  layer("pylon-core", geometries.box, materials.red, maxSegments * 2);
  layer("fin", geometries.box, materials.bone, maxSegments * 4);
  layer("horn", geometries.horn, materials.bone, maxSegments * 4);
  layer("gate-pillar", geometries.box, materials.bone, maxSegments);
  layer("gate-band", geometries.box, materials.ink, maxSegments);
  layer("gate-red", geometries.box, materials.red, maxSegments);
  layer("gate-cap", geometries.box, materials.bone, maxSegments);
  layer("gear", geometries.gear, materials.red, maxSegments * 2);

  function writeBridgeMatrix(slot, instanceIndex, anchor, roll = 0, lateral = 0) {
    const cos = Math.cos(anchor.yaw);
    const sin = Math.sin(anchor.yaw);
    const rollCos = Math.cos(roll);
    const rollSin = Math.sin(roll);
    const rolledX = anchor.localX * rollCos - anchor.localY * rollSin + lateral;
    const rolledY = anchor.localX * rollSin + anchor.localY * rollCos;
    dummy.position.set(
      anchor.poseX + rolledX * cos + anchor.localZ * sin,
      rolledY,
      anchor.poseZ - rolledX * sin + anchor.localZ * cos
    );
    segmentQuaternion.setFromAxisAngle(yAxis, anchor.yaw);
    rollQuaternion.setFromAxisAngle(zAxis, roll);
    dummy.quaternion.copy(segmentQuaternion).multiply(rollQuaternion);
    if (anchor.hasRotation) {
      localEuler.set(anchor.rotationX, anchor.rotationY, anchor.rotationZ, "XYZ");
      localQuaternion.setFromEuler(localEuler);
      dummy.quaternion.multiply(localQuaternion);
    }
    dummy.scale.set(anchor.scaleX, anchor.scaleY, anchor.scaleZ);
    dummy.updateMatrix();
    slot.mesh.setMatrixAt(instanceIndex, dummy.matrix);
  }

  function put(name, pose, local, scale, rotation = null) {
    const slot = layers.get(name);
    if (!slot || slot.count >= slot.capacity) return;
    const anchor = {
      poseX: pose.x,
      poseZ: pose.z,
      yaw: pose.yaw,
      localX: local.x,
      localY: local.y,
      localZ: local.z,
      scaleX: scale.x,
      scaleY: scale.y,
      scaleZ: scale.z,
      rotationX: rotation?.x ?? 0,
      rotationY: rotation?.y ?? 0,
      rotationZ: rotation?.z ?? 0,
      hasRotation: Boolean(rotation),
    };
    writeBridgeMatrix(slot, slot.count, anchor, 0);
    if (slot.sway) slot.anchors.push(anchor);
    slot.count += 1;
  }

  function resetLayers() {
    for (const slot of layers.values()) {
      slot.count = 0;
      slot.anchors.length = 0;
    }
  }

  function flushLayers() {
    for (const slot of layers.values()) {
      slot.mesh.count = slot.count;
      slot.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /* ── 实物件层 ──
   * GLB 是异步的，而这条路必须**立刻**能跑（玩家可能一进来就冲出去）。
   * 所以 propLayer 一开始是 null，静态几何照常先建；件加载完再补上，
   * 并强制重排一次把挂点补进去。中间这零点几秒只是少了装饰，不影响驾驶。 */
  let propLayer = null;
  let centerSegment = Number.NaN;

  const SUSPENSION_SPAN = SEGMENT_LENGTH * 3;
  function cableHeightAt(z) {
    const phase = ((z % SUSPENSION_SPAN) + SUSPENSION_SPAN) % SUSPENSION_SPAN;
    const distanceToTower = Math.min(phase, SUSPENSION_SPAN - phase);
    const sag = THREE.MathUtils.clamp(distanceToTower / (SUSPENSION_SPAN * 0.5), 0, 1);
    return 2.25 + 5.0 * Math.pow(1 - sag, 1.7);
  }

  function rebuild(nextCenter) {
    centerSegment = nextCenter;
    resetLayers();
    propLayer?.reset();
    const half = Math.floor(maxSegments / 2);

    for (let offset = -half; offset <= half; offset += 1) {
      const index = centerSegment + offset;
      const z = index * SEGMENT_LENGTH;
      const pose = { x: roadCenter(z), z, yaw: roadYaw(z) };
      const variant = hash01(index * 92821 + 71);

      // 主路：纸白承重板、墨色机械腹、红色边界。纵向永远不建真实大地图。
      // Thin armor deck over an exposed mechanical suspension frame.
      put("road-under", pose, { x: 0, y: -0.5, z: 0 }, { x: ROAD_WIDTH + 1.35, y: 0.28, z: SEGMENT_LENGTH - 0.12 });
      put("road-deck", pose, { x: 0, y: -0.16, z: 0 }, { x: ROAD_WIDTH, y: 0.36, z: SEGMENT_LENGTH - 0.16 });
      for (const spineX of [-4.25, 0, 4.25]) {
        put("bridge-spine", pose, { x: spineX, y: -0.82, z: 0 }, { x: 0.34, y: 0.72, z: SEGMENT_LENGTH - 0.25 });
      }
      for (let beam = 0; beam < 4; beam += 1) {
        const beamZ = -9 + beam * 6;
        put("bridge-crossbeam", pose, { x: 0, y: -0.76, z: beamZ }, { x: ROAD_WIDTH + 2.6, y: 0.2, z: 0.34 });
        for (const side of [-1, 1]) {
          put(
            "bridge-truss",
            pose,
            { x: side * (ROAD_HALF + 0.56), y: -0.98, z: beamZ },
            { x: 0.16, y: 0.2, z: 6.25 },
            { x: (beam % 2 === 0 ? 1 : -1) * 0.2 }
          );
        }
      }

      // Sagging main cables and vertical hangers meet the tall gates every 72 m.
      for (const side of [-1, 1]) {
        for (let cable = 0; cable < 4; cable += 1) {
          const z0 = -12 + cable * 6;
          const z1 = z0 + 6;
          const y0 = cableHeightAt(z + z0);
          const y1 = cableHeightAt(z + z1);
          const dy = y1 - y0;
          put(
            "bridge-cable",
            pose,
            { x: side * (ROAD_HALF + 1.42), y: (y0 + y1) * 0.5, z: (z0 + z1) * 0.5 },
            { x: 0.14, y: 0.14, z: Math.hypot(6, dy) },
            { x: -Math.atan2(dy, 6) }
          );

          const hangerZ = z0 + 3;
          const cableY = cableHeightAt(z + hangerZ);
          const hangerBottom = 0.82;
          put(
            "bridge-hanger",
            pose,
            { x: side * (ROAD_HALF + 1.42), y: (hangerBottom + cableY) * 0.5, z: hangerZ },
            { x: 0.055, y: Math.max(0.12, cableY - hangerBottom), z: 0.055 }
          );
        }
      }
      for (const side of [-1, 1]) {
        if (propLayer) {
          const chainZ = -1.5;
          const chainTop = cableHeightAt(z + chainZ);
          propLayer.anchor(
            "chain",
            pose,
            { x: side * (ROAD_HALF + 1.42), y: 0.82, z: chainZ },
            Math.max(1, chainTop - 0.82),
            index * 0.57 + (side > 0 ? 1.4 : 0),
            { swing: side, bridgeChain: true }
          );
        }
        put("shoulder", pose, { x: side * (ROAD_HALF + 0.72), y: -0.02, z: 0 }, { x: 1.35, y: 0.24, z: SEGMENT_LENGTH - 0.18 });
        put("red-edge", pose, { x: side * (ROAD_HALF - 0.42), y: 0.055, z: 0 }, { x: 0.27, y: 0.075, z: SEGMENT_LENGTH - 0.45 });
        put("rail", pose, { x: side * (ROAD_HALF + 1.42), y: 1.05, z: 0 }, { x: 0.18, y: 0.18, z: SEGMENT_LENGTH + 0.4 });

        for (let post = -2; post <= 2; post += 1) {
          put("rail-post", pose,
            { x: side * (ROAD_HALF + 1.42), y: 0.52, z: post * 4.8 },
            { x: 0.28, y: 1.2, z: 0.28 }
          );
        }

        // 每段一座侧塔：黑色主骨、朱红能量脊、骨白倾斜装甲和鬼角。
        const pylonX = side * (9.2 + variant * 1.25);
        const towerHeight = 5.0 + variant * 2.2;
        put("pylon", pose, { x: pylonX, y: towerHeight * 0.5, z: -3.8 }, { x: 0.82, y: towerHeight, z: 1.15 }, { z: -side * 0.065 });
        put("pylon-core", pose, { x: pylonX - side * 0.48, y: towerHeight * 0.57, z: -3.65 }, { x: 0.18, y: towerHeight * 0.58, z: 0.36 }, { z: -side * 0.065 });
        put("fin", pose, { x: pylonX - side * 0.58, y: towerHeight * 0.62, z: -2.8 }, { x: 0.26, y: towerHeight * 0.62, z: 1.6 }, { z: side * 0.34 });
        put("fin", pose, { x: pylonX + side * 0.25, y: towerHeight * 0.4, z: -5.0 }, { x: 0.2, y: towerHeight * 0.42, z: 1.15 }, { z: -side * 0.27 });
        put("horn", pose, { x: side * 7.95, y: 1.85, z: 4.5 }, { x: 0.8, y: 3.0, z: 0.8 }, { z: side * 0.35 });
        put("horn", pose, { x: side * 8.65, y: 1.15, z: 7.4 }, { x: 0.5, y: 2.0, z: 0.5 }, { z: side * 0.48 });

        /* ── 实物件：侧塔上的法轮与破幡 ──
           相位用 index 和 side 拆开，让两侧、前后各段都不同步 ——
           整排装饰同频摆动比不动还假。 */
        if (propLayer) {
          /* 法轮**贴着塔身**装，不能悬在半空。
             第一版放在 y = towerHeight*0.78、x = 11.4，实拍是两个巨大的齿轮
             浮在塔的外侧上方、和任何结构都不相接，像穿帮的贴片。
             改成挂在塔的外侧面（x 与 pylonX 只差一点）、高度落在塔身中段。

             件的几何底面在 y=0，所以 anchor 的 y 要减掉半个直径才是「轮心」。 */
          const wheel = 2.6 + variant * 0.7;
          propLayer.anchor(
            "gear", pose,
            { x: pylonX + side * 0.55, y: towerHeight * 0.52 - wheel / 2, z: -3.7 },
            wheel,
            index * 0.7 + (side > 0 ? 1.9 : 0),
            // 法轮盘面朝路：实测 gear.glb 薄轴是 X（X 0.146 / Z 0.998），
            // 所以要绕 Y 转 90° 才能让盘面正对行车方向
            { yaw: Math.PI / 2, swing: side }
          );
          // 破幡挂在塔的内侧，垂进路面上方一点，近景能扫到
          propLayer.anchor(
            "banner", pose,
            { x: side * 8.6, y: 4.9 + variant * 0.7, z: 5.2 },
            2.8,
            index * 1.3 + (side > 0 ? 0.8 : 2.4)
          );
        }
      }

      // 路面横缝与斜向朱红导流线制造近地高速参照。
      for (let mark = -2; mark <= 2; mark += 1) {
        const localZ = mark * 4.75;
        put("road-joint", pose, { x: 0, y: 0.045, z: localZ }, { x: ROAD_WIDTH - 0.65, y: 0.018, z: 0.085 });
        if ((mark + index) % 2 === 0) {
          put("road-mark", pose, { x: 0, y: 0.062, z: localZ + 1.45 }, { x: 2.8, y: 0.025, z: 0.18 }, { y: 0.42 });
        }
      }


      // 每三段一座“机械鸟居”：清楚的东方构图，但结构、铆接和红核属于机甲世界。
      if (((index % 3) + 3) % 3 === 0) {
        for (const side of [-1, 1]) {
          put("gate-pillar", pose, { x: side * 8.25, y: 4.0, z: 2.5 }, { x: 0.88, y: 8.0, z: 1.05 }, { z: -side * 0.075 });
          put("gate-band", pose, { x: side * 8.25, y: 5.15, z: 2.5 }, { x: 1.28, y: 0.5, z: 1.35 }, { z: -side * 0.075 });
          put("gate-red", pose, { x: side * 3.9, y: 6.45, z: 2.5 }, { x: 0.18, y: 2.0, z: 0.28 });
        }
        put("gate-red", pose, { x: 0, y: 7.45, z: 2.5 }, { x: 18.6, y: 0.62, z: 1.0 });
        put("gate-cap", pose, { x: 0, y: 8.25, z: 2.5 }, { x: 20.4, y: 0.28, z: 1.36 });
        put("gate-band", pose, { x: 0, y: 6.55, z: 2.5 }, { x: 13.2, y: 0.32, z: 0.72 });
        put("gear", pose, { x: 0, y: 7.35, z: 1.82 }, { x: 1.25, y: 1.25, z: 1.25 });

        /* ── 实物件：鸟居下悬吊的钟与铁链 ──
           这是这条路上最重的一笔「实物」：以 1000km/h 从一口摆动的朱红巨钟
           下面穿过去，比任何速度线都更能说明「你开得有多快」。

           **挂点必须在横梁下缘**（横梁在 y=7.45，厚 0.62）。件的几何底面
           对齐 y=0，绕自身原点摆动 = 绕顶点摆，正好是吊挂的物理；
           所以 anchor 的 y 要减掉件自身的高度。 */
        if (propLayer) {
          /* 钟往前挪到 z=1.4（横梁在 2.5）：正挂在梁下会被鸟居的红梁和
             上方的 gate-cap 从正面挡住，实拍几乎看不见它。
             往车头方向探出一米，从驾驶视角就是「一口钟迎面压下来」。 */
          const bellSize = 3.1;
          propLayer.anchor("bell", pose, { x: 0, y: 7.05 - bellSize, z: 1.4 }, bellSize, index * 0.37);

          // 四条铁链分挂在横梁两侧，长度不一，抽起来才乱
          const chains = [
            { x: -6.4, size: 4.2, phase: 0.0 },
            { x: -2.6, size: 5.4, phase: 1.7 },
            { x: 2.6, size: 4.9, phase: 3.1 },
            { x: 6.4, size: 3.8, phase: 4.6 },
          ];
          for (const c of chains) {
            propLayer.anchor(
              "chain", pose,
              { x: c.x, y: 7.05 - c.size, z: 2.5 },
              c.size,
              index * 0.9 + c.phase
            );
          }
        }
      }

      // 侧向机械法轮，形成中远景轮廓节奏。
      if (((index % 2) + 2) % 2 === 0) {
        for (const side of [-1, 1]) {
          put("gear", pose, { x: side * 12.7, y: 4.2 + variant * 2.0, z: 6.0 }, { x: 2.15, y: 2.15, z: 2.15 }, { y: Math.PI / 2 });
        }
      }

      /* ── 实物件：栏杆上方的悬挂灯笼 ──
         贴着护栏挂，是**近景**唯一的实物件：侧塔和鸟居都在中远景，
         高速时它们的透视变化慢；灯笼擦身而过，速度感全靠它。
         每段两个（左右各一），错开纵向位置避免整齐得像路灯。 */
      if (propLayer) {
        for (const side of [-1, 1]) {
          const lanternZ = side > 0 ? -6.5 : 5.5;
          propLayer.anchor(
            "lantern", pose,
            { x: side * (ROAD_HALF + 1.42), y: 2.35 - 1.15, z: lanternZ },
            1.15,
            index * 1.1 + (side > 0 ? 0.6 : 2.2)
          );
        }
      }
    }
    flushLayers();
  }

  loadHighwayProps().then((props) => {
    if (disposed || !Object.keys(props).length) return;
    propLayer = createPropLayer(group, props, { ink: INK, bone: BONE, iron: IRON, red: RED });
    // 强制重排一次：件加载完时玩家可能已经开出去很远，挂点得按当前段补
    const current = Number.isNaN(centerSegment) ? 0 : centerSegment;
    centerSegment = Number.NaN;
    rebuild(current);
    console.info(`[highway] 实物件就绪：${Object.keys(props).join(", ")} · ${JSON.stringify(propLayer.counts())}`);
  });

  // 远景魔神：原来的巨大血日缩成独眼，外层用墨色头骨、骨白角冠与獠牙建立轮廓。
  // 整只怪物仍是轻量 billboard，会随玩家重定位，不需要真正放在地图尽头。
  const sky = new THREE.Group();
  sky.name = "highway-sky-anchor";
  const monster = new THREE.Group();
  monster.name = "infernal-road-devourer";
  monster.scale.setScalar(2.05);

  const skull = new THREE.Mesh(geometries.sun, materials.monsterInk);
  skull.name = "monster-skull";
  skull.scale.set(12.5, 9.2, 1);
  skull.position.z = -0.25;
  const eye = new THREE.Mesh(geometries.sun, materials.monsterRed);
  eye.name = "monster-core-eye";
  eye.scale.set(5.2, 4.35, 1);
  eye.position.set(0, 1.2, 0);
  const pupil = new THREE.Mesh(geometries.sun, materials.monsterInk);
  pupil.name = "monster-pupil";
  pupil.scale.set(1.35, 3.55, 1);
  pupil.position.set(0, 1.2, 0.1);
  const halo = new THREE.Mesh(geometries.halo, materials.halo);
  halo.name = "monster-eye-ring";
  halo.scale.set(6.8, 5.8, 1);
  halo.position.set(0, 1.2, 0.08);

  const brow = new THREE.Mesh(geometries.box, materials.monsterBone);
  brow.scale.set(10.4, 0.62, 0.6);
  brow.position.set(0, 5.25, 0.18);
  const browRed = new THREE.Mesh(geometries.box, materials.monsterRed);
  browRed.scale.set(7.5, 0.18, 0.72);
  browRed.position.set(0, 4.65, 0.22);

  const jaw = new THREE.Group();
  jaw.name = "monster-jaw";
  jaw.position.y = -3.5;
  const jawBar = new THREE.Mesh(geometries.box, materials.monsterBone);
  jawBar.scale.set(8.8, 0.58, 0.75);
  jawBar.position.y = -2.1;
  jaw.add(jawBar);

  for (const side of [-1, 1]) {
    const cheek = new THREE.Mesh(geometries.box, materials.monsterBone);
    cheek.scale.set(1.25, 5.8, 0.65);
    cheek.position.set(side * 8.2, -0.25, 0);
    cheek.rotation.z = side * 0.3;
    monster.add(cheek);

    const horn = new THREE.Mesh(geometries.horn, materials.monsterBone);
    horn.scale.set(2.2, 8.5, 2.2);
    horn.position.set(side * 10.6, 6.0, 0);
    horn.rotation.z = side * -0.72;
    monster.add(horn);

    const lowerHorn = new THREE.Mesh(geometries.horn, materials.monsterRed);
    lowerHorn.scale.set(1.15, 4.8, 1.15);
    lowerHorn.position.set(side * 9.7, -4.5, -0.15);
    lowerHorn.rotation.z = side * 0.82;
    monster.add(lowerHorn);
  }
  for (let tooth = -3; tooth <= 3; tooth += 1) {
    const fang = new THREE.Mesh(geometries.horn, tooth % 2 ? materials.monsterBone : materials.monsterRed);
    fang.scale.set(0.72, 2.3 + Math.abs(tooth) * 0.18, 0.72);
    fang.position.set(tooth * 1.72, -0.8, -0.2);
    fang.rotation.z = Math.PI;
    jaw.add(fang);
  }

  monster.add(skull, eye, pupil, halo, brow, browRed, jaw);
  sky.add(monster);
  group.add(sky);

  /* 真模型异步接管贴片。**贴片保留**是有意的：
   * 模型 3.7MB，加载要时间也可能失败，而场景必须立刻可玩。
   * 模型到位后 HighwayMonster 会把 monster.visible 关掉，没到就一直用贴片。 */
  const monster3d = new HighwayMonster(sky, monster);

  // 魔神攻击层。激光用一条空间光束 + 一条路面预警带；炮弹采用小型对象池。
  const hazardGroup = new THREE.Group();
  hazardGroup.name = "monster-hazards";
  group.add(hazardGroup);
  const laserBeam = new THREE.Mesh(geometries.beam, materials.laser);
  laserBeam.name = "monster-laser-beam";
  const laserCore = new THREE.Mesh(geometries.beam, materials.laserCore);
  laserCore.name = "monster-laser-core";
  laserCore.renderOrder = 14;
  const laserFloor = new THREE.Mesh(geometries.box, materials.laser);
  laserBeam.visible = false;
  laserCore.visible = false;
  laserFloor.visible = false;
  laserBeam.frustumCulled = false;
  laserCore.frustumCulled = false;
  laserFloor.frustumCulled = false;
  hazardGroup.add(laserBeam, laserCore, laserFloor);

  const shells = Array.from({ length: 8 }, (_, index) => {
    const node = new THREE.Group();
    node.name = `white-shell-${index}`;
    const outline = new THREE.Mesh(geometries.gear, materials.monsterRed);
    outline.scale.setScalar(2.65);
    const body = new THREE.Mesh(geometries.shell, materials.shell);
    body.scale.set(1.72, 1.72, 2.35);
    const core = new THREE.Mesh(geometries.shell, materials.shellCore);
    core.scale.setScalar(0.58);
    core.position.z = -1.95;
    const trailA = new THREE.Mesh(geometries.shell, materials.shell);
    trailA.scale.setScalar(0.82);
    trailA.position.z = 3.4;
    const trailB = new THREE.Mesh(geometries.shell, materials.shell);
    trailB.scale.setScalar(0.38);
    trailB.position.z = 5.25;
    for (const mesh of [outline, body, core, trailA, trailB]) mesh.frustumCulled = false;
    node.add(outline, body, core, trailA, trailB);
    node.visible = false;
    node.userData.active = false;
    hazardGroup.add(node);
    return node;
  });

  // 高速线使用固定实例池，不随时间创建/销毁几何。线条只分布在车身两侧，
  // 数量、长度和倒掠速度都跟车速增长；900 km/h 后进入第二段爆发。
  const MAX_SPEED_LINES = 80;
  const speedLines = new THREE.InstancedMesh(geometries.box, materials.speedLine, MAX_SPEED_LINES);
  speedLines.name = "highway-speed-lines";
  speedLines.count = 0;
  speedLines.frustumCulled = false;
  speedLines.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (let i = 0; i < MAX_SPEED_LINES; i += 1) {
    speedLines.setColorAt(i, new THREE.Color(hash01(i * 73 + 11) < 0.26 ? RED : PAPER));
  }
  if (speedLines.instanceColor) speedLines.instanceColor.needsUpdate = true;
  group.add(speedLines);
  let speedLineTravel = 0;

  function updateSpeedLines(position, dt, speed) {
    const speed01 = THREE.MathUtils.clamp(Math.abs(speed) / (1000 / 3.6), 0, 1);
    if (speed01 < 0.08) {
      speedLines.count = 0;
      return;
    }
    const surge = THREE.MathUtils.clamp((speed01 - 0.9) / 0.1, 0, 1);
    const count = Math.min(MAX_SPEED_LINES, Math.round(4 + Math.pow(speed01, 1.55) * 58 + surge * 18));
    speedLines.count = count;
    speedLineTravel += dt * (18 + speed01 * 105 + surge * 70);
    const span = 76;
    for (let i = 0; i < count; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const lateral = side * (2.0 + hash01(i * 157 + 29) * 3.6);
      const phase = hash01(i * 211 + 47) * span;
      // 始终位于车体前方；若从玩家身后掠过，长线会穿过追尾镜头的近裁剪面，
      // 被透视放大成整片白墙。视觉上的“倒掠”由线条自身运动已经足够表达。
      const localZ = ((phase - speedLineTravel) % span + span) % span + 4;
      const z = position.z + localZ;
      dummy.position.set(
        roadCenter(z) + lateral,
        0.3 + hash01(i * 263 + 71) * (2.0 + speed01 * 2.7),
        z
      );
      dummy.rotation.set(0, roadYaw(z), 0);
      const length = 1.1 + speed01 * 5.2 + surge * 4.2 + hash01(i * 317 + 89) * 2.4;
      const width = 0.012 + speed01 * 0.014;
      dummy.scale.set(width, width, length);
      dummy.updateMatrix();
      speedLines.setMatrixAt(i, dummy.matrix);
    }
    speedLines.instanceMatrix.needsUpdate = true;
  }

  // 灰烬在一个随玩家移动的盒子里循环，不需要铺满地图。
  const ashPositions = new Float32Array(quality.ash * 3);
  for (let i = 0; i < quality.ash; i += 1) {
    const a = hash01(i * 109 + 17);
    const b = hash01(i * 191 + 53);
    const c = hash01(i * 283 + 97);
    ashPositions[i * 3] = (a - 0.5) * 110;
    ashPositions[i * 3 + 1] = 1.5 + b * 30;
    ashPositions[i * 3 + 2] = (c - 0.5) * 190;
  }
  const ashGeometry = new THREE.BufferGeometry();
  ashGeometry.setAttribute("position", new THREE.BufferAttribute(ashPositions, 3));
  const ashMaterial = new THREE.PointsMaterial({
    color: BONE,
    size: qualityName === "low" ? 0.08 : 0.11,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const ash = new THREE.Points(ashGeometry, ashMaterial);
  ash.name = "highway-ash";
  ash.frustumCulled = false;
  group.add(ash);

  rebuild(0);
  let smoothedSpeed = 0;
  let bridgeTime = 0;
  const bridgeMotion = {
    roll: 0,
    velocity: 0,
    chainRoll: 0,
    chainVelocity: 0,
  };

  function updateBridgeMotion(position, dt, speed, controlState = null) {
    bridgeTime += dt;
    const steer = THREE.MathUtils.clamp(controlState?.steer ?? 0, -1, 1);
    const speed01 = THREE.MathUtils.clamp(Math.abs(speed) / (1000 / 3.6), 0, 1);
    // The deck dips slightly toward the loaded side. At full speed the maximum
    // travel is a little over three degrees, with an under-damped return.
    const motionAuthority = THREE.MathUtils.clamp(Math.abs(speed) / 20, 0, 1);
    const targetRoll = -steer * motionAuthority * (0.012 + speed01 * 0.047);
    const deckAcceleration = (targetRoll - bridgeMotion.roll) * 31 - bridgeMotion.velocity * 5.4;
    bridgeMotion.velocity += deckAcceleration * dt;
    bridgeMotion.roll += bridgeMotion.velocity * dt;
    bridgeMotion.roll = THREE.MathUtils.clamp(bridgeMotion.roll, -0.075, 0.075);

    // Cables are deliberately softer: they follow after the deck and overshoot it.
    const chainTarget = bridgeMotion.roll * 1.32;
    const chainAcceleration = (chainTarget - bridgeMotion.chainRoll) * 16 - bridgeMotion.chainVelocity * 3.1;
    bridgeMotion.chainVelocity += chainAcceleration * dt;
    bridgeMotion.chainRoll += bridgeMotion.chainVelocity * dt;
    bridgeMotion.chainRoll = THREE.MathUtils.clamp(bridgeMotion.chainRoll, -0.11, 0.11);

    for (const slot of layers.values()) {
      if (!slot.sway || slot.anchors.length === 0) continue;
      for (let i = 0; i < slot.anchors.length; i += 1) {
        const anchor = slot.anchors[i];
        const longitudinal = anchor.poseZ + anchor.localZ - position.z;
        const nearPlayer = Math.exp(-Math.abs(longitudinal) / 82);
        const propagation = Math.sin(longitudinal * 0.052 - bridgeTime * 2.35);
        const wake = propagation * bridgeMotion.velocity * (0.08 + speed01 * 0.16);
        const isCable = slot.mesh.name === "highway-bridge-cable" || slot.mesh.name === "highway-bridge-hanger";
        const baseRoll = isCable ? bridgeMotion.chainRoll : bridgeMotion.roll;
        const localRoll = baseRoll * (0.28 + nearPlayer * 0.72) + wake;
        const lateral = localRoll * (isCable ? 2.8 : 2.1) * (0.45 + nearPlayer * 0.55);
        writeBridgeMatrix(slot, i, anchor, localRoll, lateral);
      }
      slot.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  function resolve(position, bodyRadius = 0.55) {
    const center = roadCenter(position.z);
    const limit = Math.max(1, ROAD_LIMIT - bodyRadius);
    position.x = THREE.MathUtils.clamp(position.x, center - limit, center + limit);
  }

  const lanes = [-3.25, 0, 3.25];
  const attack = {
    mode: "idle",
    timer: 1.4,
    sequence: 0,
    lane: 0,
    safeLane: 0,
    hit: false,
    invulnerable: 0,
  };
  const beamStart = new THREE.Vector3();
  const beamEnd = new THREE.Vector3();
  const beamMid = new THREE.Vector3();
  const beamDirection = new THREE.Vector3();
  const yAxisBeam = new THREE.Vector3(0, 1, 0);

  function aimCylinder(mesh, start, end, radius) {
    beamDirection.copy(end).sub(start);
    const length = beamDirection.length();
    beamMid.copy(start).add(end).multiplyScalar(0.5);
    mesh.position.copy(beamMid);
    mesh.quaternion.setFromUnitVectors(yAxisBeam, beamDirection.normalize());
    mesh.scale.set(radius, length, radius);
  }

  function beginLaser() {
    attack.mode = "laser-warn";
    attack.timer = 0.85;
    attack.lane = lanes[attack.sequence % lanes.length];
    attack.hit = false;
    laserBeam.visible = true;
    laserCore.visible = true;
    laserFloor.visible = true;
  }

  function beginShells(position) {
    attack.mode = "shells";
    attack.timer = 4.2;
    attack.safeLane = lanes[(attack.sequence * 2 + 1) % lanes.length];
    const attackLanes = lanes.filter((lane) => lane !== attack.safeLane);
    // 每一发沿道路纵向错开，绝不再在同一横截面并排封住两条路线。
    // 保留一条整波安全车道，另外两条交替落弹，玩家能看懂也来得及换线。
    for (let index = 0; index < shells.length; index += 1) {
      const shell = shells[index];
      const active = index < 4;
      shell.userData.active = active;
      shell.userData.lane = attackLanes[(index + attack.sequence) % attackLanes.length];
      shell.userData.z = position.z;
      shell.userData.delay = index * 0.82;
      shell.userData.launched = false;
      shell.userData.hit = false;
      shell.visible = false;
    }
  }

  /* 巨手：压住半边赛道，玩家往另一边躲。
   * 尺度由 ROAD_HALF 定义（"占半边"是玩法契约不是形容词），见 highway-hand.js。 */
  /* onSlam 由玩法层注入（setSlamHandler）：手砸地那一帧喷火球，
   * 而火球用的是玩家技能的 MeteorAbility —— 那个实例归 main.js 的 casting 管，
   * 场景层拿不到也不该拿。这里只报"砸在哪"，怎么演由上面决定。 */
  let slamHandler = null;
  const giantHand = new GiantHand(group, {
    roadHalf: ROAD_HALF,
    roadCenter,
    roadYaw,
    materials,
    geometries,
    onSlam: (at) => slamHandler?.(at),
  });

  function setSlamHandler(fn) {
    slamHandler = fn;
  }

  function beginHand(position) {
    attack.mode = "hand";
    // 手自己管三段节奏（探出 1.1s → 砸 0.28s → 压住 1.6s → 收回 0.7s）
    attack.timer = 4.4;
    /* 左右交替，但**不是**严格轮流 —— 用 sequence 的二进制位错开，
     * 连续两次同边的概率保留一点，否则玩家会背板。 */
    const side = (attack.sequence >> 1) % 2 === 0 ? 1 : -1;
    giantHand.begin(position.z, side);
  }

  function finishAttack() {
    attack.mode = "idle";
    attack.timer = 0.75;
    attack.sequence += 1;
    laserBeam.visible = false;
    laserCore.visible = false;
    laserFloor.visible = false;
  }

  /**
   * 更新魔神攻击并做相对扫掠碰撞。炮弹和玩家在 1000km/h 下每帧可能交错数米，
   * 因此比较“上一帧/这一帧的相对 Z 是否异号”，不能只测这一帧的点距离。
   */
  function rideHazards(previous, current, dt = 1 / 60, speed = 0) {
    attack.invulnerable = Math.max(0, attack.invulnerable - dt);
    attack.timer -= dt;
    let result = null;

    /* 三招轮转：激光 → 巨手 → 炮弹 → 激光 …
     * 巨手插在中间而不是排最后 —— 它是三招里唯一"必须换边"的，
     * 夹在两个"换车道"的招式之间，玩家的走位不会连着两次同质。 */
    if (attack.mode === "idle" && attack.timer <= 0) {
      const pick = attack.sequence % 3;
      if (pick === 0) beginLaser();
      else if (pick === 1) beginHand(current);
      else beginShells(current);
    }

    // 手自己管状态机，命中结果直接冒上来
    if (attack.mode === "hand") {
      const handHit = giantHand.update(dt, previous, current);
      if (handHit && attack.invulnerable <= 0) {
        attack.invulnerable = 0.7;
        result = handHit;
      }
      if (!giantHand.active) finishAttack();
    }

    if (attack.mode === "laser-warn" || attack.mode === "laser-fire") {
      const firing = attack.mode === "laser-fire";
      const targetZ = current.z + 8;
      const targetX = roadCenter(targetZ) + attack.lane;
      /* 激光从**独眼**射出，不是从锚点原点。
       * 模型的原点在脚下的烟里 —— 从那里射出来，光束会从怪物肚子底下冒出，
       * 而"眼睛发射"正是这一招要读出来的东西。
       * 模型没到（还在下载 / 加载失败）时退回锚点，贴片版本本来就是那样。 */
      if (!monster3d.eyeWorldPosition(beamStart)) {
        beamStart.copy(sky.position);
        beamStart.y += 1.2;
      }
      beamEnd.set(targetX, 0.25, targetZ);
      materials.laser.opacity = firing ? 0.92 : 0.2;
      materials.laserCore.opacity = firing ? 0.92 : 0.38;
      /* Red halo + pale-hot core make the diagonal eye-to-road path readable
         even when it points almost down the camera axis at 1000 km/h. */
      aimCylinder(laserBeam, beamStart, beamEnd, firing ? 0.9 : 0.18);
      aimCylinder(laserCore, beamStart, beamEnd, firing ? 0.28 : 0.06);
      laserFloor.position.set(roadCenter(current.z + 22) + attack.lane, 0.085, current.z + 22);
      laserFloor.rotation.y = roadYaw(current.z + 22);
      laserFloor.scale.set(firing ? 2.15 : 1.05, 0.05, 88);

      if (firing && !attack.hit && attack.invulnerable <= 0) {
        const playerLaneX = roadCenter(current.z) + attack.lane;
        if (Math.abs(current.x - playerLaneX) < 1.35) {
          attack.hit = true;
          attack.invulnerable = 0.75;
          result = { hit: true, type: "laser", pushX: current.x <= playerLaneX ? -1.2 : 1.2 };
        }
      }
      if (attack.timer <= 0) {
        if (!firing) {
          attack.mode = "laser-fire";
          attack.timer = 0.48;
        } else finishAttack();
      }
    } else if (attack.mode === "shells") {
      let activeShells = 0;
      for (const shell of shells) {
        if (!shell.userData.active) continue;
        shell.userData.delay -= dt;
        if (shell.userData.delay > 0) continue;
        if (!shell.userData.launched) {
          shell.userData.launched = true;
          shell.userData.z = current.z + 170;
        }
        shell.visible = true;
        activeShells += 1;
        const previousShellZ = shell.userData.z;
        shell.userData.z -= (82 + Math.abs(speed) * 0.06) * dt;
        const z = shell.userData.z;
        const x = roadCenter(z) + shell.userData.lane;
        shell.position.set(x, 2.15 + Math.sin(z * 0.16) * 0.28, z);
        shell.rotation.x += dt * 12;
        shell.rotation.z += dt * 7;

        const oldGap = previousShellZ - previous.z;
        const newGap = z - current.z;
        const crossed = oldGap >= -1.6 && newGap <= 1.6;
        if (!shell.userData.hit && crossed && Math.abs(current.x - x) < 1.85 && attack.invulnerable <= 0) {
          shell.userData.hit = true;
          shell.userData.active = false;
          shell.visible = false;
          attack.invulnerable = 0.65;
          result ??= { hit: true, type: "shell", pushX: current.x <= x ? -1.35 : 1.35 };
        }
        if (z < current.z - 28) {
          shell.userData.active = false;
          shell.visible = false;
        }
      }
      if (attack.timer <= 0 && activeShells === 0) finishAttack();
    }

    return result;
  }

  function groundHeightAt() {
    return 0;
  }

  function groundHeightRaw() {
    return 0;
  }

  function update(position, camera, dt = 1 / 60, speed = 0, controlState = null) {
    const nextCenter = Math.round(position.z / SEGMENT_LENGTH);
    if (nextCenter !== centerSegment) rebuild(nextCenter);

    smoothedSpeed += (Math.abs(speed) - smoothedSpeed) * (1 - Math.exp(-3.5 * dt));
    /* 魔神放在**行进方向的前方**：车朝 +z 开（speed>0）时它在 z+monsterDistance。
     *
     * ⚠️ 我曾把这里翻成 −direction，理由是"相机 rotation.y=0 所以看 −z"。
     * **那个推断是错的**：相机的 rotation.z=π 把朝向整个翻了 180°，
     * 实际视线朝 +z。翻转之后魔神跑到了相机背后。
     *
     * 而当时的探针**没能拦住这个错**，因为它只读 `Vector3.project()` 的
     * NDC —— 相机背后的点 w<0，投影出来是镜像后的垃圾值，正好落在
     * (−0.17, 0.49)「画面正中」。判据必须先确认点在相机**前方**
     * （视线方向点积 > 0）再谈 NDC，否则它会为背后的东西背书。 */
    const direction = speed < -1 ? -1 : 1;
    const sunZ = position.z + direction * monsterDistance;
    /* Rider-camera projection is rolled and pitched: the old y=36 put the eye
       above NDC 1.2 at both 221 and 1000 km/h. A real attack-frame capture at
       y=15 still cropped too much of the head; y=10 keeps the eye in the upper
       half and reveals enough torso to read as a creature instead of sky noise. */
    const monsterY = 10;
    const monsterRoadCenter = roadCenter(sunZ);
    sky.userData.lastRideSpeed = speed;
    sky.userData.lastMonsterY = monsterY;
    sky.userData.lastMonsterRoadCenter = monsterRoadCenter;
    /* This camera is rolled by π, so screen-right is world -X. The negative
       offset is deliberate: world +X put the creature on the player's left. */
    sky.position.set(monsterRoadCenter - monsterSideOffset, monsterY, sunZ);
    billboardFaceCamera(camera);
    const pulse = performance.now() * 0.001;
    monster.position.y = Math.sin(pulse * 1.15) * 0.7;
    monster.rotation.z = Math.sin(pulse * 0.38) * 0.025;
    pupil.scale.y = 3.25 + Math.sin(pulse * 2.7) * 0.35;
    jaw.rotation.z = Math.sin(pulse * 1.8) * 0.035;
    jaw.position.y = -3.5 - Math.max(0, Math.sin(pulse * 1.8)) * 0.55;
    const eyeCharge = attack.mode === "laser-fire" ? 1 : attack.mode === "laser-warn" ? 0.55 : 0;
    monster3d.update(dt, position, eyeCharge);

    ash.position.set(position.x, 0, position.z);
    ash.rotation.y += dt * (0.025 + smoothedSpeed * 0.0015);
    ash.position.y = Math.sin(position.z * 0.006) * 0.5;
    updateSpeedLines(position, dt, speed);
    updateBridgeMotion(position, dt, speed, controlState);

    /* 实物件每帧重算矩阵：钟在摆、链在抽、法轮在转。
       用 smoothedSpeed 而不是瞬时 speed —— 撞击和松油门会让速度突变，
       装饰跟着一顿一顿地抖，读起来像掉帧而不是像风。 */
    propLayer?.animate(pulse, smoothedSpeed, {
      roll: bridgeMotion.chainRoll,
      velocity: bridgeMotion.chainVelocity,
      playerZ: position.z,
    });
  }

  /**
   * 贴片朝向相机。
   *
   * ⚠️ 这里**只在贴片当班时**转锚点。原来这一句无条件执行，
   * 真模型接管之后会被整个甩成正对相机的平板 —— 模型有正反面，贴片没有。
   * 模型自己逐帧面朝玩家（highway-monster.js），锚点保持不转。
   */
  function billboardFaceCamera(camera) {
    if (monster3d.ready) return;
    sky.quaternion.copy(camera.quaternion);
  }

  function faceCamera(camera) {
    billboardFaceCamera(camera);
  }

  /** 自动压力测试和以后道路 AI 共用的前视引导，不把曲线公式复制到玩法层。 */
  function drivingGuide(position, lookAhead = 18) {
    const z = position.z + lookAhead;
    let lane = 0;
    if (attack.mode === "laser-warn" || attack.mode === "laser-fire") {
      lane = attack.lane >= 0 ? -3.25 : 3.25;
    } else if (attack.mode === "shells") {
      lane = attack.safeLane;
    }
    return { x: roadCenter(z) + lane, z, yaw: roadYaw(z) };
  }

  function rideWarning() {
    if (attack.mode === "laser-warn") return "赤眼锁定 // 离开红色车道";
    if (attack.mode === "laser-fire") return "朱红灭线 // EVADE";
    if (attack.mode === "shells") return "白骨单炮 // 依次换线闪避";
    return "";
  }

  function edgeAnchor() {
    return { x: 0, y: 0, z: 0, yaw: 0 };
  }

  let disposed = false;

  function dispose() {
    // 件是异步加载的：可能在 dispose 之后才 resolve，那时不能再往
    // 已经拆掉的 group 里塞 mesh。用一个标志挡住
    disposed = true;
    propLayer?.dispose();
    propLayer = null;
    /* 魔神模型自带材质和贴图（3.7MB），必须自己收 ——
       它不在 materials/geometries 那两张共享表里。 */
    monster3d.dispose();
    threeScene.remove(group);
    for (const geometry of Object.values(geometries)) geometry.dispose();
    for (const material of Object.values(materials)) material.dispose();
    ashGeometry.dispose();
    ashMaterial.dispose();
    threeScene.background = previousBackground;
    threeScene.fog = previousFog;
  }

  const diagnostics = {
    quality: qualityName,
    residentSegments: maxSegments,
    residentLength: maxSegments * SEGMENT_LENGTH,
    roadWidth: ROAD_WIDTH,
    drawCalls: layers.size + 3,
    maxInstances: [...layers.values()].reduce((sum, slot) => sum + slot.capacity, 0),
  };
  console.info(
    `[highway] ${qualityName} · 常驻 ${diagnostics.residentLength}m / 路宽 ${ROAD_WIDTH}m` +
      ` · 主体 draw calls ${diagnostics.drawCalls} · 实例上限 ${diagnostics.maxInstances}`
  );

  return {
    spec: highwaySpec,
    group,
    colliders: [],
    diagnostics,
    resolve,
    groundHeightAt,
    groundHeightRaw,
    edgeAnchor,
    faceCamera,
    drivingGuide,
    rideHazards,
    rideWarning,
    setSlamHandler,
    update,
    dispose,
  };
}
