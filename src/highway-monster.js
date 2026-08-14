import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";

/**
 * 远景魔神：把天上那块贴片换成真正的骨骼模型。
 *
 * ── 为什么单独一个模块 ──
 * highway.js 的怪物是**同步**建起来的一组 Mesh，而真模型是**异步**到的。
 * 混在一起写会得到一个很难说清的加载态：模型没到时场景什么样、到了之后
 * 谁负责把贴片撤掉、加载失败又该怎么办。
 *
 * 这里的合同很简单：
 *   · 贴片先在（highway.js 建），场景立刻可玩
 *   · 模型到了 → attach() 把贴片藏起来，模型接管
 *   · 模型没到 / 加载失败 → 贴片一直在，玩法一点不变
 * **一个 3.7MB 的下载不该决定场景能不能玩。**
 *
 * ── 模型是怎么来的 ──
 * 和其他 7 个 Boss 同一条路：Rodin 出网格 → tools/mocap/scripts/transfer_rig.py
 * 把祭主的骨架整个搬过来重新蒙皮。产出的骨架和祭主**逐骨同名**（41 根），
 * 所以祭主已经烘好的 9 条 clip 对它直接可用，不用为它重跑重定向。
 *
 * （Tripo 的 animate_rig 自动绑骨是原本的路，但它服务端 404；
 *   图生 3D 也挂在 file_token 上。骨架迁移是那时写下的绕道，现在是正路。）
 *
 * ── 尺度 ──
 * 模型自己高 2.0 米（祭主的尺度）。天上这只要"比天还大"的压迫感，
 * 所以按**屏幕占比**定高度而不是按米：它挂在 sky 锚点上，距玩家恒定 58~70m，
 * MONSTER_HEIGHT 是在那个距离下试出来的视觉高度。
 */

/**
 * 世界高度（米）。
 *
 * ── 为什么不是 19、也不是 130 ──
 * 第一版 19m（贴片等效高度）实测只占 8% 屏高 —— 那是拿贴片**头骨**的尺寸
 * 比的，而模型的 19m 是全身，头只占 1/7，比错了对象。
 *
 * 第二版按"头≈18m"反推成 130m，结果**头直接顶出画面** —— 那个推导
 * 只算了"头要多大"，没算"头能不能进画面"。
 *
 * 当前 90m：脚仍落在桥面高度，但头冠允许冲出画面上缘。玩家看到的是
 * “身体笼罩整座桥”，而不是一个完整收在地平线里的远景手办。
 * 改这个数就要重算 SINK_BELOW_ANCHOR，两者是一起定的。
 */
const MONSTER_HEIGHT = 90;
/* The source pose spreads four limbs almost as wide as it is tall. Keep the
   requested 90m vertical pressure, but tighten only the two horizontal axes so
   the body can stand outside the guard rail instead of cutting through the
   bridge while the upper limbs still canopy its edge. */
const MONSTER_HORIZONTAL_SCALE = 0.76;

/**
 * 锚点之下再沉多少米。90m 体量如果仍让脚踩桥面，头部会整个越过画面上缘。
 * 现在按 90m 成品包围盒标定，把下半身略沉进桥尽头的深渊，同时让
 * 独眼稳定落在高速镜头的地平线上方。
 *
 * ── 这个数是算出来的，不是试出来的 ──
 * 骑行相机（updateVehicle）在 200km/h 时：相机高约 2.5m、俯角 11.2°、
 * 半视角 26°。模型最初按 175m 远景标定；现在靠分章距离进一步增加压迫感。
 *   沉 20（旧值）→ 顶 NDC 1.08　**出画面顶**，正是玩家看不到的原因
 *   沉 30        → 顶 0.96　贴着顶边
 *   旧 40m / 沉 36 → 整只收在远景里
 *   新 90m / 沉 60 → 角冠冲出上缘，眼睛压近地平线，肩臂横跨桥面
 *
 * 改模型高度或相机参数后要重算，别直接调这个数 —— 它跟着那几个量走。
 */
const SINK_BELOW_ANCHOR = 60;

/**
 * 独眼位置不能再跟 `Head` 骨骼走：这份迁移骨架的 Head 枢轴实测落在胸腹，
 * 正是上一版激光从肚子射出的原因。模型统一缩放为 90m，所以这里用模型
 * 原点上方的稳定高度标定真正的脸部，再沿着面向玩家的方向推出表面。
 */
const EYE_HEIGHT_ABOVE_MODEL_ORIGIN = 58;
const EYE_FORWARD_OFFSET = 5.8;

/**
 * 贴图提亮倍率。**实测反推，不是拍的**：
 * 这张 albedo 平均亮度 48.6，按 boss.js 那条「乘完落在 ~95」的公式，
 * 95 / 48.6 ≈ 1.95。八个 Boss 用的是同一条公式（那边注释更全）。
 */
const ALBEDO_GAIN = 2.15;

/**
 * 自发光底。**这是它在黑天空前唯一的可读性来源** ——
 * 百米外没有足够的光照，纯靠场景灯光的话就是一团和天空一样黑的东西。
 * 偏暖的灰褐，和 boss.js 的 AMBIENT_LIFT 同一路数，比它亮一档
 * 因为这只是纯背光的远景，而 Boss 在有灯的场地里。
 */
/* Feed the original texture back as the emissive map at near-neutral strength.
   A dark grey tint technically preserved the texture, but the real 1000 km/h
   capture still collapsed its black armour into the sky.  This warm-white lift
   keeps the authored black/red/ivory divisions while making the silhouette
   readable without turning the whole creature into a flat grey slab. */
const EMISSIVE_LIFT = new THREE.Color(0xffeee2);

let templatePromise = null;

/**
 * 加载模板（进程内只下一次）。
 * 失败时 resolve(null) 而不是 reject —— 调用方只需要知道"有没有"，
 * 而一个远景装饰的加载失败不该变成未捕获的 rejection。
 */
function loadTemplate() {
  templatePromise ??= new GLTFLoader()
    .loadAsync("/models/bosses/asura.glb")
    .then((gltf) => {
      const root = gltf.scene;
      root.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const scale = size.y > 1e-4 ? MONSTER_HEIGHT / size.y : 1;
      const clips = {};
      for (const clip of gltf.animations ?? []) clips[clip.name] = clip;
      return { root, clips, scale, rawHeight: size.y };
    })
    .catch((error) => {
      console.warn("[highway] 魔神模型加载失败，继续用贴片：", error.message);
      return null;
    });
  return templatePromise;
}

export class HighwayMonster {
  /**
   * @param anchor    天上的锚点 Group（highway 的 sky）
   * @param billboard 原来的贴片 Group，模型到位后藏起来
   */
  constructor(anchor, billboard) {
    this.anchor = anchor;
    this.billboard = billboard;
    this.model = null;
    this.mixer = null;
    this.eyeGlow = null;
    this.eyeCore = null;
    this.eyeHalo = null;
    this.eyeLight = null;
    this.eyeSurfaceWorld = new THREE.Vector3();
    this.eyeAim = new THREE.Vector3();
    this.ready = false;
    this.disposed = false;
    this.#load();
  }

  async #load() {
    const template = await loadTemplate();
    if (!template || this.disposed) return;

    /* Three ride chapters share one downloaded template, but they must never share
       the live skinned hierarchy. Re-parenting the cached root made the next ride
       steal a model that the previous ride had already disposed. */
    const model = SkeletonUtils.clone(template.root);
    model.name = "infernal-road-devourer-3d";
    model.scale.set(
      template.scale * MONSTER_HORIZONTAL_SCALE,
      template.scale,
      template.scale * MONSTER_HORIZONTAL_SCALE
    );

    /* 贴片是"面朝相机的一块牌子"，模型不是 —— 它有正反面。
     * 模型的 forward 是局部 +X（骨架迁移时对齐过，见 transfer_rig.py 的朝向段）。
     * 绕 Y 转 θ 后 +X 指向世界 (cosθ, 0, −sinθ)：
     *   −90° → +Z　**背对玩家**（玩家从 −Z 方向开过来，实测背面朝人）
     *   +90° → −Z　正对玩家 ✓
     *
     * ⚠️ 第一次装反了。根因是当时那条验证只断言"rotation.y == −π/2"，
     * 等于在查实现、没查结果 —— 朝向这种错，判据必须量**模型正面在世界
     * 里指向哪**，不能量我写了哪个角度。现在是 +90° 且验证改成了实测朝向。
     *
     * 这一句和 highway.js 里 `sky.quaternion.copy(camera.quaternion)`
     * 是互斥的：那句会把整个锚点转成正对相机，模型跟着被甩平。
     * 所以模型接管后 highway.js 只转贴片，不转锚点。 */
    model.rotation.y = Math.PI / 2;
    // 往锚点下方沉，让下半身没入桥尽头、胸臂罩住桥面（见 SINK_BELOW_ANCHOR）
    model.position.y = -SINK_BELOW_ANCHOR;

    model.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      /* Every ride owns its material state. Without cloning, the albedo gain was
         multiplied into the cached material again on each chapter. */
      if (Array.isArray(o.material)) o.material = o.material.map((material) => material.clone());
      else if (o.material) o.material = o.material.clone();
      /* 远景怪物**关掉视锥剔除**。它挂在 sky 锚点上、每帧被重定位到玩家前方
       * 百米外，而 SkinnedMesh 的包围球是按绑定姿态算的、不随骨骼更新 ——
       * 高速移动时 three.js 会误判它在视锥外，表现是怪物一闪一闪地消失。 */
      o.frustumCulled = false;
      // 天上的东西不吃雾，否则远景轮廓会被雾吞掉
      const ownedMaterials = Array.isArray(o.material) ? o.material : [o.material];
      for (const material of ownedMaterials) {
        if (!material) continue;
        material.fog = false;
        material.metalness = Math.min(material.metalness ?? 0, 0.1);
        material.roughness = Math.max(material.roughness ?? 0.8, 0.75);
        /* ── 让它在黑天空前读得出来 ──
         *
         * 换成真模型之后**第一版整只看不见**，实测对比度只有 0.2
         * （怪物区域亮度 5.6 / 旁边天空 5.4，见 probe-monster-visibility.mjs）。
         * 成因不是没渲染 —— 材质那时量出来是 visible=true、culled=false、
         * fog=false、贴图也在 —— 而是**黑漆贴图 + 远景没有足够光照**。
         * 贴片版之所以看得见，是因为它用的是 MeshBasicMaterial 的
         * 骨白角冠和朱红独眼，那两个颜色自带对比度、根本不吃光。
         *
         * 两条一起上，缺一条都不够（boss.js 的 ALBEDO_GAIN 一节记过
         * 「第一版漏了提亮只设底光」那次）：
         *   · ALBEDO_GAIN 把贴图乘进中间调
         *   · EMISSIVE_LIFT 给一个不吃光的底，远景没有光照也能读出剪影
         *
         * gain 不是拍的：实测这张 albedo 平均亮度 48.6，
         * 按 boss.js 那条「目标 ~95」的公式反推 95/48.6 ≈ 1.95。 */
        material.color?.multiplyScalar(ALBEDO_GAIN);
        material.emissive = EMISSIVE_LIFT.clone();
        /* Keep the original albedo in the emissive path. A uniform emissive floor
           turned the whole creature into one flat grey slab; texture-modulated
           emission preserves its white/red/black armour divisions in the dark. */
        material.emissiveMap = material.map ?? null;
        material.emissiveIntensity = 0.92;
        material.needsUpdate = true;
      }
    });

    /* The fallback billboard rotates the whole anchor toward the camera. Clear
       that inherited rotation when the real 3D creature takes over. */
    this.anchor.quaternion.identity();
    this.anchor.add(model);
    this.model = model;

    /* idle 让它在天上呼吸。用祭主烘好的 clip —— 骨架逐骨同名，直接能播。 */
    const idle = template.clips.idle_hunch ?? template.clips.idle;
    if (idle) {
      this.mixer = new THREE.AnimationMixer(model);
      /* The 90-metre silhouette exposed a discontinuity between this clip's
         last and first keys. Keep its authored hunch pose, but sample it once
         instead of looping a mostly translational animation that visibly
         teleports at every replay. */
      const poseAction = this.mixer.clipAction(idle);
      poseAction.play();
      this.mixer.setTime(idle.duration * 0.35);
      poseAction.paused = true;
    }

    this.#createEyeGlow();
    // 贴片让位。不 dispose —— 材质和几何是 highway 的共享表，别人还在用
    this.billboard.visible = false;
    this.ready = true;
    console.info(
      `[highway] 魔神模型就绪：高 ${MONSTER_HEIGHT}m（原始 ${template.rawHeight.toFixed(2)}）`
      + `，clip ${Object.keys(template.clips).length} 条`
    );
  }

  #createEyeGlow() {
    /* The marker is both the visible eye and the exact laser muzzle. */
    const glow = new THREE.Group();
    glow.name = "road-devourer-eye-emitter";
    glow.visible = false;

    const coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xff1608,
      fog: false,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    const haloMaterial = new THREE.MeshBasicMaterial({
      color: 0xff260c,
      fog: false,
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.72, 18, 12), coreMaterial);
    const halo = new THREE.Mesh(new THREE.SphereGeometry(1.35, 18, 12), haloMaterial);
    core.renderOrder = 12;
    halo.renderOrder = 11;
    glow.add(halo, core);

    const light = new THREE.PointLight(0xff1b0a, 110, 46, 1.65);
    light.castShadow = false;
    glow.add(light);

    this.anchor.add(glow);
    this.eyeGlow = glow;
    this.eyeCore = core;
    this.eyeHalo = halo;
    this.eyeLight = light;
  }

  /**
   * 眼睛的世界坐标。模型没到时返回 null，调用方退回锚点位置。
   */
  eyeWorldPosition(target) {
    if (!this.eyeGlow?.visible) return null;
    return target.copy(this.eyeSurfaceWorld);
  }

  update(dt, targetPosition = null, eyeCharge = 0) {
    if (this.model && targetPosition) {
      /* The transferred creature's front is local +X. Keep that front aimed at
         the rider even on curved road sections and after a direction reversal. */
      const dx = targetPosition.x - this.anchor.position.x;
      const dz = targetPosition.z - this.anchor.position.z;
      if (dx * dx + dz * dz > 1e-6) this.model.rotation.y = Math.atan2(-dz, dx);

      if (this.eyeGlow) {
        this.eyeSurfaceWorld.set(
          this.anchor.position.x,
          this.anchor.position.y - SINK_BELOW_ANCHOR + EYE_HEIGHT_ABOVE_MODEL_ORIGIN,
          this.anchor.position.z
        );
        this.eyeAim
          .set(targetPosition.x, targetPosition.y + 1.15, targetPosition.z)
          .sub(this.eyeSurfaceWorld)
          .normalize();
        this.eyeSurfaceWorld.addScaledVector(this.eyeAim, EYE_FORWARD_OFFSET);
        this.anchor.worldToLocal(this.eyeGlow.position.copy(this.eyeSurfaceWorld));
        this.eyeGlow.visible = true;

        const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.08;
        const chargeScale = pulse * (1 + eyeCharge * 0.5);
        this.eyeCore.scale.setScalar(chargeScale);
        this.eyeHalo.scale.setScalar(pulse * (1 + eyeCharge * 0.9));
        this.eyeHalo.material.opacity = 0.3 + eyeCharge * 0.42;
        this.eyeLight.intensity = 110 + eyeCharge * 180;
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.model) {
      this.anchor.remove(this.model);
      this.model.traverse((o) => {
        /* Geometry belongs to the cached template and is shared by the three
           per-chapter skeleton clones; only cloned materials are instance-owned. */
        const m = o.material;
        if (!m) return;
        if (Array.isArray(m)) for (const one of m) one.dispose();
        else m.dispose();
      });
    }
    this.mixer?.stopAllAction();
    if (this.eyeGlow) {
      this.anchor.remove(this.eyeGlow);
      for (const mesh of [this.eyeCore, this.eyeHalo]) {
        mesh?.geometry?.dispose();
        mesh?.material?.dispose();
      }
    }
    this.model = null;
    this.mixer = null;
    this.eyeGlow = null;
    this.eyeCore = null;
    this.eyeHalo = null;
    this.eyeLight = null;
  }
}
