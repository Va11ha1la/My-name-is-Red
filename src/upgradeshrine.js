import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const MODEL_URL = "/models/upgrade-shrine.glb";
const RISE_TIME = 1.35;
const USE_DISTANCE = 2.65;

function smoothstep(t) {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function mesh(geometry, material, position, rotation = null) {
  const out = new THREE.Mesh(geometry, material);
  out.position.set(...position);
  if (rotation) out.rotation.set(...rotation);
  out.castShadow = true;
  out.receiveShadow = true;
  return out;
}

/**
 * 清场升级佛龛。
 *
 * 默认用程序化黑石 / 朱火造型，保证 Mivo 资产不可用时玩法仍完整；若以后把
 * Mivo 导出的模型放到 `/public/models/upgrade-shrine.glb`，运行时会自动替换
 * 外壳，升起、共鸣、距离判定和 HUD 接口都不需要再改。
 */
export class UpgradeShrine {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = "upgrade-shrine";
    this.group.visible = false;
    this.group.renderOrder = 2;
    scene.add(this.group);

    this.active = false;
    this.age = 0;
    this.groundY = 0;
    this.near = false;
    this.distance = Infinity;
    this.points = 0;
    this.justPresented = false;
    this._alive = true;
    this._geometries = [];
    this._materials = [];
    this._animated = [];
    this._papers = [];
    this._model = null;

    this.fallback = this.#buildFallback();
    this.group.add(this.fallback);
    this.#loadOptionalModel();
  }

  get position() {
    return this.group.position;
  }

  get ready() {
    return this.active && this.near && this.age >= RISE_TIME * 0.72;
  }

  get status() {
    return {
      active: this.active,
      ready: this.ready,
      near: this.near,
      distance: this.distance,
      label: this.points > 0 ? `技能可强化 · ${this.points} 点` : "朱脉佛龛",
      action: this.points > 0
        ? "按 Tab 共鸣 · 强化技能属性 / 查看按键"
        : "按 Tab 检视全部技能与出招按键",
    };
  }

  /** 在玩家侧前方找一个安全点，从地下升起。 */
  present(stage, playerPosition, yaw = 0, { points = 0 } = {}) {
    if (!stage || !playerPosition) return false;
    const forwardX = Math.sin(yaw);
    const forwardZ = Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const candidates = [
      [rightX * 2.45 + forwardX * 1.15, rightZ * 2.45 + forwardZ * 1.15],
      [-rightX * 2.45 + forwardX * 1.15, -rightZ * 2.45 + forwardZ * 1.15],
      [rightX * 1.65 - forwardX * 2.1, rightZ * 1.65 - forwardZ * 2.1],
    ];

    const resolved = new THREE.Vector3();
    let best = null;
    for (const [ox, oz] of candidates) {
      resolved.set(playerPosition.x + ox, 0, playerPosition.z + oz);
      const beforeX = resolved.x;
      const beforeZ = resolved.z;
      stage.resolve?.(resolved, 0.72);
      const moved = Math.hypot(resolved.x - beforeX, resolved.z - beforeZ);
      if (!best || moved < best.moved) best = { x: resolved.x, z: resolved.z, moved };
      if (moved < 0.5) break;
    }
    if (!best) return false;

    this.groundY = stage.groundHeightRaw?.(best.x, best.z) ?? playerPosition.y;
    this.group.position.set(best.x, this.groundY - 2.45, best.z);
    this.group.rotation.y = Math.atan2(
      playerPosition.x - best.x,
      playerPosition.z - best.z,
    );
    this.group.scale.setScalar(0.92);
    this.group.visible = true;
    this.active = true;
    this.age = 0;
    this.points = Math.max(0, Math.floor(points));
    this.near = false;
    this.distance = Infinity;
    this.justPresented = true;
    return true;
  }

  setPoints(points = 0) {
    this.points = Math.max(0, Math.floor(points));
  }

  update(dt, time, playerPosition) {
    if (!this.active || !this.group.visible) return this.status;
    const step = Math.max(0, dt || 0);
    this.age += step;
    const rise = smoothstep(this.age / RISE_TIME);
    this.group.position.y = THREE.MathUtils.lerp(this.groundY - 2.45, this.groundY, rise);
    this.group.scale.setScalar(0.92 + Math.sin(Math.min(1, rise) * Math.PI) * 0.06);

    const pulse = 1 + Math.sin(time * 5.6) * 0.08;
    if (this.core) this.core.scale.setScalar(pulse);
    if (this.beam?.material) this.beam.material.opacity = 0.1 + (Math.sin(time * 3.4) * 0.5 + 0.5) * 0.09;
    for (let i = 0; i < this._animated.length; i += 1) {
      const node = this._animated[i];
      node.rotation.z = time * (i % 2 === 0 ? 0.7 : -0.48) + i * 0.9;
      node.scale.setScalar(0.96 + Math.sin(time * 4 + i) * 0.04);
    }
    for (let i = 0; i < this._papers.length; i += 1) {
      const paper = this._papers[i];
      paper.position.y = paper.userData.baseY + Math.sin(time * 2.2 + i * 1.7) * 0.08;
      paper.rotation.y = paper.userData.baseYaw + Math.sin(time * 1.7 + i) * 0.16;
    }

    if (playerPosition) {
      this.distance = Math.hypot(
        playerPosition.x - this.group.position.x,
        playerPosition.z - this.group.position.z,
      );
      this.near = this.distance <= USE_DISTANCE;
    }
    return this.status;
  }

  clear() {
    this.active = false;
    this.near = false;
    this.distance = Infinity;
    this.points = 0;
    this.justPresented = false;
    this.group.visible = false;
  }

  dispose() {
    this._alive = false;
    this.clear();
    this.scene.remove(this.group);
    for (const geometry of this._geometries) geometry.dispose();
    for (const material of this._materials) material.dispose();
    this._model?.traverse((node) => {
      if (!node.isMesh) return;
      node.geometry?.dispose?.();
      for (const material of [node.material].flat()) material?.dispose?.();
    });
  }

  #geometry(geometry) {
    this._geometries.push(geometry);
    return geometry;
  }

  #material(material) {
    this._materials.push(material);
    return material;
  }

  #buildFallback() {
    const root = new THREE.Group();
    root.name = "upgrade-shrine-fallback";

    const ink = this.#material(new THREE.MeshStandardMaterial({
      color: 0x11100f,
      roughness: 0.86,
      metalness: 0.16,
    }));
    const deepInk = this.#material(new THREE.MeshStandardMaterial({
      color: 0x050505,
      roughness: 0.98,
      metalness: 0.02,
    }));
    const paper = this.#material(new THREE.MeshStandardMaterial({
      color: 0xe9e3d8,
      roughness: 0.92,
      metalness: 0,
      side: THREE.DoubleSide,
    }));
    const vermilion = this.#material(new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }));
    const faintRed = this.#material(new THREE.MeshBasicMaterial({
      color: 0xe0301e,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }));

    const box = (size, pos, mat = ink, rot = null) => {
      const out = mesh(this.#geometry(new THREE.BoxGeometry(...size)), mat, pos, rot);
      root.add(out);
      return out;
    };

    // 三层残破石座。
    box([1.82, 0.18, 1.2], [0, 0.09, 0.05], deepInk);
    box([1.48, 0.16, 0.95], [0, 0.24, 0.02], ink);
    box([1.16, 0.13, 0.72], [0, 0.385, -0.02], deepInk);

    // 黑漆小社：两柱、背板和不对称破檐。
    box([0.16, 1.42, 0.18], [-0.56, 1.08, 0.08]);
    box([0.16, 1.42, 0.18], [0.56, 1.08, 0.08]);
    box([0.86, 1.2, 0.12], [0, 1.08, 0.18], deepInk);
    box([1.52, 0.13, 0.44], [-0.08, 1.84, 0.02], ink, [0, 0, -0.08]);
    box([1.14, 0.1, 0.5], [0.34, 1.98, 0.03], deepInk, [0, 0, 0.13]);
    box([0.76, 0.09, 0.56], [-0.42, 1.96, 0.01], deepInk, [0, 0, -0.19]);

    // 中央朱核和两道悬浮“谱环”。
    this.core = mesh(
      this.#geometry(new THREE.IcosahedronGeometry(0.19, 1)),
      vermilion,
      [0, 1.08, -0.02],
    );
    root.add(this.core);
    for (const [radius, tube, z, tilt] of [[0.35, 0.015, 0.01, 0.16], [0.51, 0.011, 0.035, -0.24]]) {
      const ring = mesh(
        this.#geometry(new THREE.TorusGeometry(radius, tube, 6, 48)),
        vermilion,
        [0, 1.08, z],
        [tilt, 0, 0],
      );
      ring.castShadow = false;
      ring.receiveShadow = false;
      root.add(ring);
      this._animated.push(ring);
    }

    this.beam = mesh(
      this.#geometry(new THREE.CylinderGeometry(0.025, 0.22, 1.7, 16, 1, true)),
      faintRed,
      [0, 1.03, 0.02],
    );
    this.beam.castShadow = false;
    root.add(this.beam);

    const seal = mesh(
      this.#geometry(new THREE.RingGeometry(0.62, 0.68, 48)),
      faintRed,
      [0, 0.47, 0.02],
      [-Math.PI / 2, 0, 0],
    );
    seal.castShadow = false;
    root.add(seal);
    this._animated.push(seal);

    // 四张符纸绕核悬停；小朱条让它们在远处也读成这套世界的物件。
    const paperGeo = this.#geometry(new THREE.PlaneGeometry(0.16, 0.48));
    const redStripGeo = this.#geometry(new THREE.PlaneGeometry(0.035, 0.22));
    const paperPos = [
      [-0.72, 1.28, 0.02, -0.18],
      [0.74, 1.36, 0.01, 0.2],
      [-0.42, 0.74, -0.02, 0.12],
      [0.44, 0.7, -0.01, -0.12],
    ];
    for (const [x, y, z, yaw] of paperPos) {
      const holder = new THREE.Group();
      holder.position.set(x, y, z);
      holder.rotation.y = yaw;
      holder.userData.baseY = y;
      holder.userData.baseYaw = yaw;
      const sheet = new THREE.Mesh(paperGeo, paper);
      const mark = new THREE.Mesh(redStripGeo, vermilion);
      mark.position.z = 0.006;
      mark.position.y = -0.04;
      holder.add(sheet, mark);
      root.add(holder);
      this._papers.push(holder);
    }

    return root;
  }

  async #loadOptionalModel() {
    try {
      const response = await fetch(MODEL_URL);
      if (!response.ok) return;
      const buffer = await response.arrayBuffer();
      if (!this._alive) return;
      const loader = new GLTFLoader();
      const gltf = await new Promise((resolve, reject) => {
        loader.parse(buffer, "/models/", resolve, reject);
      });
      if (!this._alive || !gltf?.scene) return;

      const model = gltf.scene;
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      const scale = size.y > 1e-4 ? 2.15 / size.y : 1;
      model.scale.setScalar(scale);
      model.position.y = -bounds.min.y * scale + 0.42;
      model.traverse((node) => {
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
      });
      model.name = "upgrade-shrine-mivo";
      this._model = model;
      this.group.add(model);
      this.fallback.visible = false;
      console.info("[shrine] 已载入 /models/upgrade-shrine.glb，程序化外壳退为备用");
    } catch {
      // Mivo 权限或资产未就绪时静默使用程序化佛龛，玩法不能被素材阻塞。
    }
  }
}
