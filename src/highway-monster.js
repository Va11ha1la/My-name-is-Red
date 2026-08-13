import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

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
 * 所以按**屏幕占比**定高度而不是按米：它挂在 sky 锚点上，距玩家恒定 175m，
 * MONSTER_HEIGHT 是在那个距离下试出来的视觉高度。
 */

/** 世界高度（米）。贴片版整体 scale 2.05、头骨 9.2 高，等效约 19m —— 对齐它 */
const MONSTER_HEIGHT = 19;

/** 独眼在模型局部的位置由骨骼推出来，不写死 —— 见 #findEye() */
const EYE_BONE = "Head";

/**
 * 贴图提亮倍率。**实测反推，不是拍的**：
 * 这张 albedo 平均亮度 48.6，按 boss.js 那条「乘完落在 ~95」的公式，
 * 95 / 48.6 ≈ 1.95。八个 Boss 用的是同一条公式（那边注释更全）。
 */
const ALBEDO_GAIN = 1.95;

/**
 * 自发光底。**这是它在黑天空前唯一的可读性来源** ——
 * 175m 外没有任何光到得了它，纯靠光照的话就是一团和天空一样黑的东西。
 * 偏暖的灰褐，和 boss.js 的 AMBIENT_LIFT 同一路数，比它亮一档
 * 因为这只是纯背光的远景，而 Boss 在有灯的场地里。
 */
const EMISSIVE_LIFT = new THREE.Color(0x6b6259);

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
    this.eye = null;
    this.ready = false;
    this.#load();
  }

  async #load() {
    const template = await loadTemplate();
    if (!template) return;

    const model = template.root;
    model.name = "infernal-road-devourer-3d";
    model.scale.setScalar(template.scale);

    /* 贴片是"面朝相机的一块牌子"，模型不是 —— 它有正反面。
     * 模型的 forward 是 +X（骨架迁移时对齐过，见 transfer_rig.py 的朝向段），
     * 而玩家从 −Z 方向开过来，所以绕 Y 转 −90° 让它面朝来路。
     *
     * ⚠️ 这一句和 highway.js 里 `sky.quaternion.copy(camera.quaternion)`
     * 是互斥的：那句会把整个锚点转成正对相机，模型跟着被甩平。
     * 所以模型接管后 highway.js 只转贴片，不转锚点。 */
    model.rotation.y = -Math.PI / 2;

    model.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      /* 远景怪物**关掉视锥剔除**。它挂在 sky 锚点上、每帧被重定位到玩家前方
       * 175m，而 SkinnedMesh 的包围球是按绑定姿态算的、不随骨骼更新 ——
       * 高速移动时 three.js 会误判它在视锥外，表现是怪物一闪一闪地消失。 */
      o.frustumCulled = false;
      // 天上的东西不吃雾，否则 220m 开外它会被雾吞掉，而它正好在那个距离
      if (o.material) {
        o.material.fog = false;
        o.material.metalness = Math.min(o.material.metalness ?? 0, 0.1);
        o.material.roughness = Math.max(o.material.roughness ?? 0.8, 0.75);
        /* ── 让它在黑天空前读得出来 ──
         *
         * 换成真模型之后**第一版整只看不见**，实测对比度只有 0.2
         * （怪物区域亮度 5.6 / 旁边天空 5.4，见 probe-monster-visibility.mjs）。
         * 成因不是没渲染 —— 材质那时量出来是 visible=true、culled=false、
         * fog=false、贴图也在 —— 而是**黑漆贴图 + 185m 外没有光**。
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
        o.material.color.multiplyScalar(ALBEDO_GAIN);
        o.material.emissive = EMISSIVE_LIFT.clone();
        /* emissiveMap 复用 albedo：不给的话自发光是**一整块均匀的颜色**，
         * 剪影里的结构（角、独眼、装甲分区）会被抹平成一个色块。
         * 这和武器那边让朱红缝线在 NPR 量化下活下来是同一个做法。 */
        o.material.emissiveMap = o.material.map ?? null;
        o.material.emissiveIntensity = 1;
        o.material.needsUpdate = true;
      }
    });

    this.anchor.add(model);
    this.model = model;

    /* idle 让它在天上呼吸。用祭主烘好的 clip —— 骨架逐骨同名，直接能播。 */
    const idle = template.clips.idle_hunch ?? template.clips.idle;
    if (idle) {
      this.mixer = new THREE.AnimationMixer(model);
      this.mixer.clipAction(idle).play();
    }

    this.eye = this.#findEye(model);
    // 贴片让位。不 dispose —— 材质和几何是 highway 的共享表，别人还在用
    this.billboard.visible = false;
    this.ready = true;
    console.info(
      `[highway] 魔神模型就绪：高 ${MONSTER_HEIGHT}m（原始 ${template.rawHeight.toFixed(2)}）`
      + `，clip ${Object.keys(template.clips).length} 条`
    );
  }

  /**
   * 找独眼的世界位置来源。
   *
   * 激光要从眼睛射出来，而不是从模型原点（那在脚下的烟里）。
   * 用**头骨**而不是写死一个局部坐标：模型换一版包围盒就变了，
   * 写死的偏移会静默过期 —— 而骨骼名是稳定的。
   */
  #findEye(model) {
    let head = null;
    model.traverse((o) => {
      if (o.isBone && o.name === EYE_BONE) head = o;
    });
    return head;
  }

  /**
   * 眼睛的世界坐标。模型没到时返回 null，调用方退回锚点位置。
   */
  eyeWorldPosition(target) {
    if (!this.eye) return null;
    this.eye.updateWorldMatrix(true, false);
    return this.eye.getWorldPosition(target);
  }

  update(dt) {
    this.mixer?.update(dt);
  }

  dispose() {
    if (this.model) {
      this.anchor.remove(this.model);
      this.model.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        const m = o.material;
        if (!m) return;
        if (Array.isArray(m)) for (const one of m) one.dispose();
        else m.dispose();
      });
    }
    this.mixer?.stopAllAction();
    this.model = null;
    this.mixer = null;
    this.eye = null;
  }
}
