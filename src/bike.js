import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * 摩托车（机甲的变形形态）。
 *
 * 目前只是一个**静态道具**：按键摆到角色旁边，用来在引擎里核对尺度、朝向和
 * 配色是否和机甲是一套。变形演出还没接 —— 那要复用 vortex.js 的解体编排，
 * 把收束终点从「机甲各部件」换成「车体」，属于下一步。
 *
 * ── 三个必须靠实测而不是靠猜的量 ──
 * 1. 车头朝向。Tripo 出的模型朝向不保证。用两个独立信号交叉验证（scripts 里
 *    量过）：沿 Z 切片后**最宽**的一片是车把、**最高**的一片是整流罩，
 *    两者都落在 z≈−0.25 ⟹ 车头朝 −Z。而角色的前方是世界 +Z，所以要转 180°。
 * 2. 轴心。bbox 的 y 是 −0.269~+0.269，轴心在几何中心而不是轮胎接地点，
 *    直接摆进场景会有一半沉到地面以下。
 * 3. 尺度。模型最长边被归一化到 ~1.0；真实街车车长约 2.05 米。机甲高 1.8 米，
 *    两者必须用同一套现实尺度，否则「变形」在视觉上根本不成立。
 */

const LENGTH = 2.05;           // 米，真实街车车长
const FRONT_FACES_MINUS_Z = true;

export class Bike {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = "bike-root";
    this.root.visible = false;
    scene.add(this.root);
    this.loaded = false;
    this.loading = null;
  }

  /** 懒加载，4MB 不该拖慢开局 */
  load(url = "/models/bike.glb") {
    if (this.loaded) return Promise.resolve(true);
    if (this.loading) return this.loading;
    this.loading = new Promise((resolve) => {
      new GLTFLoader().load(
        url,
        (gltf) => {
          this.#fit(gltf.scene);
          this.loaded = true;
          resolve(true);
        },
        undefined,
        (error) => {
          console.warn("[bike] 加载失败:", error);
          resolve(false);
        }
      );
    });
    return this.loading;
  }

  /** 归一化：车长 → LENGTH 米、轮胎落到 y=0、车头转向 +Z */
  #fit(model) {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z);
    const scale = span > 1e-4 ? LENGTH / span : 1;
    model.scale.setScalar(scale);

    model.updateWorldMatrix(true, true);
    const scaled = new THREE.Box3().setFromObject(model);
    model.position.y -= scaled.min.y;                 // 轮胎接地
    model.position.x -= (scaled.min.x + scaled.max.x) / 2;
    model.position.z -= (scaled.min.z + scaled.max.z) / 2;

    model.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    });

    // 车头朝 −Z，而角色前方是 +Z
    this.spin = new THREE.Group();
    this.spin.rotation.y = FRONT_FACES_MINUS_Z ? Math.PI : 0;
    this.spin.add(model);
    this.root.add(this.spin);

    this.root.updateWorldMatrix(true, true);
    const final = new THREE.Box3().setFromObject(this.root);
    const finalSize = final.getSize(new THREE.Vector3());
    console.info(
      `[bike] 就绪：车长 ${Math.max(finalSize.x, finalSize.z).toFixed(2)}m` +
        ` 车高 ${finalSize.y.toFixed(2)}m 车宽 ${Math.min(finalSize.x, finalSize.z).toFixed(2)}m` +
        `（缩放 ×${scale.toFixed(3)}，最低点 ${final.min.y.toFixed(3)}m 应为 0）`
    );
  }

  /** 摆到角色右前方，朝向和角色一致，方便直接比对 */
  placeBeside(character, offsetRight = 1.9, offsetForward = 0.6) {
    if (!this.loaded) return;
    const yaw = character.yaw;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    this.root.position.set(
      character.position.x + offsetForward * sin - offsetRight * cos,
      0,
      character.position.z + offsetForward * cos + offsetRight * sin
    );
    this.root.rotation.y = yaw;
    this.root.visible = true;
  }

  toggle(character) {
    if (this.root.visible) { this.root.visible = false; return false; }
    this.placeBeside(character);
    return true;
  }
}
