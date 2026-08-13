import * as THREE from "three";
import { RibbonGeometry, RibbonMode } from "./casting/avatar/effects/RibbonGeometry.js";

/**
 * 后轮火痕：摩托压过的地方留下一道蔓延着火光的胎痕。
 *
 * ── 复用了什么���为什么不复用另一半 ──
 * 几何直接用画线技能那套 `RibbonGeometry` 的 **FLAT** 模式：沿一条折线在
 * 地平面上铺一条带子，正好就是胎痕的形状。它的缓冲区一次分配、`build()`
 * 只重写用到的顶点并移动 drawRange，没有每帧分配 —— 这条路上每秒要重建
 * 上百次，这一点是决定性的。
 *
 * **材质不复用 `TrailMaterial`。** 那是「画线预览」的语义：整条带子同时存在、
 * 有一个跑动的高光头、松手后整条一起烧掉（uDissolve）。胎痕要的是反过来的
 * 东西 —— 每一段有**自己的年龄**，新压出来的最亮、越老越暗直到消失。
 * 一个全局 uDissolve 表达不了「逐段老化」，硬套的结果是整条痕迹一起闪。
 * 所以这里自己写一支着色器，把「年龄」做成顶点属性喂进去。
 *
 * ── ���什么按距离落点，不按帧 ──
 * 时速从 0 到 1000km/h（278 m/s）。按帧采样的话：静止时同一个点被塞进去
 * 几百次（带子退化成一个点，法线求不出来），全速时每帧跨 4.6m（带子变成
 * 一串折线段，转弯处直接切角）。按**距离**落点两头都对：间距恒定，
 * 弧长参数化的 UV 也就不会拉伸。
 */

/** 相邻落点的世界距离。0.55m 在 12m 宽的路上足够细腻，又不会让点数爆掉 */
const SAMPLE_STEP = 0.55;
/** 保留多少个落点。× SAMPLE_STEP ≈ 痕迹的世界长度（约 66m） */
const MAX_POINTS = 120;
/** 一段痕迹从压出到消失的秒数 */
const LIFETIME = 2.6;
/* 胎痕半宽（米）。
   实拍改过：第一版 0.34（全宽 0.68m）在 12m 宽的路上读成一条**车道漆线**，
   不像火 —— 摩托胎宽只有 0.2m 左右，火痕比胎宽太多就失去了「这是轮子压出来的」
   这层因果。收到 0.13（全宽 0.26m）之后，宽度和轮胎对得上，
   蔓延感靠噪声啃边和火星去表达，而不是靠把带子铺宽。 */
const WIDTH = 0.13;

/**
 * 火痕着色器。
 *
 * 三层叠加，从内到外：
 *   1. 芯   —— 近乎纸白的窄芯，只在**新压出来**的那几米有
 *   2. 火   —— 朱红，沿带子流动的 fbm，是主体
 *   3. 余烬 —— 暗红的边缘，老化后只剩它
 *
 * 加色混合，所以在近乎全黑的路面上会直接读成光。
 * 不写深度（depthWrite false）—— 半透明件写深度会让 npr.js 的深度边缘检测
 * 在它周围描一圈假轮廓，这条坑在敌人淡出那次已经踩过。
 */
function makeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    // fog false：痕迹是发光体，被雾按距离压暗会让远处的尾巴凭空消失，
    // 而它本来就该随年龄自己淡掉
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      /** 芯色：接近纸白，量化后落最亮档 */
      uCore: { value: new THREE.Color(0xfff1e8) },
      /** 火色：朱红，和 PALETTE.RED 同源 —— npr 的三色化保留它 */
      uFire: { value: new THREE.Color(0xe0301e) },
      /** 余烬：暗红，老化的尾段只剩这个 */
      uEmber: { value: new THREE.Color(0x6d1207) },
      /** 0~1，整体强度。玩法层按车速给 —— 慢速几乎不留痕 */
      uIntensity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aAge;      // 这一段的年龄 0(新) ~ 1(将消失)
      attribute float aDist;     // 沿带子的弧长比例
      attribute float aRandom;

      varying vec2 vUv;
      varying float vAge;
      varying float vRandom;

      void main() {
        vUv = uv;
        vAge = aAge;
        vRandom = aRandom;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uCore;
      uniform vec3 uFire;
      uniform vec3 uEmber;
      uniform float uIntensity;

      varying vec2 vUv;
      varying float vAge;
      varying float vRandom;

      // 轻量 hash 噪声。不引上游那套 fbm3 —— 这里只需要「火在动」的质感，
      // 一个三倍频的 value noise 足够，而且省下三个八度的采样
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                   mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
      }

      void main() {
        float across = vUv.y * 2.0 - 1.0;   // -1..1 横跨带子
        float radial = abs(across);
        float along = vUv.x;

        // 火在沿带子流动：along 方向随时间平移，across 方向慢速扰动
        vec2 np = vec2(along * 26.0 - uTime * 2.6, across * 2.2 + uTime * 0.5);
        float flow = noise(np) * 0.62 + noise(np * 2.7) * 0.38;

        /* 年龄决定这一段还剩多少火。
           用 pow 而不是线性：新压出来的那一小段要**明显**更亮，
           线性衰减读起来是整条一起变暗，看不出「刚刚压过」。 */
        float life = pow(1.0 - clamp(vAge, 0.0, 1.0), 1.6);

        // 边缘：中间实、两侧软。老化时从边缘先熄，所以宽度也随 life 收
        float edge = smoothstep(1.0, 0.15, radial / max(0.25, life));

        // 芯只在最新的一小段有
        float core = smoothstep(0.4, 0.0, radial) * smoothstep(0.55, 0.92, life);

        /* 火焰主体：噪声**打断**，让边缘啃出缺口而不是一条整齐的带。
           mix 的下限压到 0.05（原来 0.45）——实拍时 0.45 意味着噪声再低
           也有近一半亮度，整条带子始终是实的，读成一条漆线。
           下限接近 0 才会真的烧出断口，痕迹才像在燃烧而不是被涂上去的。 */
        float fire = edge * smoothstep(0.28, 0.95, flow) * life;

        // 零星火星
        float spark = pow(max(0.0, noise(vec2(along * 90.0, vRandom * 20.0 + uTime * 5.0))), 7.0);

        float alpha = (fire * 0.85 + core * 0.9 + spark * 0.6 * life) * uIntensity;
        if (alpha < 0.004) discard;

        vec3 color = mix(uEmber, uFire, clamp(fire * 1.3, 0.0, 1.0));
        color = mix(color, uCore, core);
        color += spark * life * vec3(1.0, 0.7, 0.45);
        // 新段过曝一点，读起来才是「烧红的」而不是「涂了红漆的」
        color *= 1.0 + life * 1.4;

        gl_FragColor = vec4(color * uIntensity, alpha);
      }
    `,
  });
}

export class TireTrail {
  constructor(threeScene) {
    this.scene = threeScene;

    this.ribbon = new RibbonGeometry(MAX_POINTS);
    this.material = makeMaterial();
    this.mesh = new THREE.Mesh(this.ribbon.geometry, this.material);
    this.mesh.name = "tire-trail";
    // 顶点已经是世界坐标，矩阵必须保持单位阵
    this.mesh.matrixAutoUpdate = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
    threeScene.add(this.mesh);

    /* aAge 是 RibbonGeometry 没有的属性，这里补一条。
       它按顶点写（每个落点两个顶点），build() 不碰它，所以两边不会打架。 */
    this.ages = new Float32Array((MAX_POINTS + 1) * 2);
    this.ribbon.geometry.setAttribute(
      "aAge",
      new THREE.BufferAttribute(this.ages, 1).setUsage(THREE.DynamicDrawUsage)
    );

    /** 落点环形缓冲。存世界坐标 + 出生时刻 */
    this.points = Array.from({ length: MAX_POINTS }, () => new THREE.Vector3());
    this.birth = new Float64Array(MAX_POINTS);
    this.count = 0;
    this.head = -1;              // 最新落点的下标
    this._build = [];            // 传给 ribbon.build 的紧凑数组，复用不重建
    this._last = new THREE.Vector3();
    this._head = new THREE.Vector3();   // 末端补点：轮子的当前位置
    this._hasLast = false;
  }

  /** 换场景 / 下车：清空，下次落点重新起头 */
  clear() {
    this.count = 0;
    this.head = -1;
    this._hasLast = false;
    this.mesh.visible = false;
    this.ribbon.clear();
  }

  /**
   * 每帧调用。
   *
   * @param at        后轮接地点（世界坐标）。null = 这一帧不落点（没在骑）
   * @param time      秒。和 casting 的 frame.uTime 同源，动画才不会各走各的
   * @param intensity 0~1，通常由车速给：慢速几乎不留痕，全速烧成一条
   */
  update(at, time, intensity = 1) {
    // ---- 落点：按距离，不按帧（见文件头）----
    if (at) {
      if (!this._hasLast) {
        this.#push(at, time);
        this._last.copy(at);
        this._hasLast = true;
      } else {
        /* 一帧可能跨过好几个采样间隔（278 m/s 时每帧 4.6m），
           所以要**补齐中间点**。少了这一步，高速下带子会变成
           一串跨度很大的折线，转弯处直接切角。 */
        let gap = this._last.distanceTo(at);
        let guard = 0;
        while (gap >= SAMPLE_STEP && guard < 32) {
          this._last.lerp(at, SAMPLE_STEP / gap);
          this.#push(this._last, time);
          gap = this._last.distanceTo(at);
          guard += 1;
        }
      }
    } else {
      // 不在骑：停止落点，但已有的痕迹继续老化直到烧完
      this._hasLast = false;
    }

    // ---- 老化 + 重建 ----
    if (this.count < 2) {
      this.mesh.visible = false;
      return;
    }

    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uIntensity.value = intensity;

    /* 从最老到最新收集还活着的点。
       环形缓冲的展开顺序必须是「老 → 新」，否则弧长参数化会反过来，
       火焰的流动方向就和行驶方向相反了。 */
    const build = this._build;
    build.length = 0;
    const ageList = [];
    for (let i = 0; i < this.count; i += 1) {
      const index = (this.head - (this.count - 1) + i + MAX_POINTS * 2) % MAX_POINTS;
      const age = (time - this.birth[index]) / LIFETIME;
      if (age >= 1) continue;             // 烧完了，丢掉
      build.push(this.points[index]);
      ageList.push(age);
    }

    /* **末端补一个「当前轮子位置」。**
       落点是按 0.55m 离散化的，所以最后一个落点永远落在轮子后方
       0~0.55m 处；而在 40 m/s 下，这一帧轮子又往前跑了 0.7m。
       两者叠起来实测头部滞后 4m 以上，画面上就是「火痕跟不上车、
       从车屁股后面一截才开始」。
       补这一个点不改变已落点的年龄，只是把带子的头拉到轮子底下。 */
    if (at && build.length >= 1) {
      this._head.copy(at);
      this._head.y += 0.035;
      build.push(this._head);
      ageList.push(0);
    }

    // 全烧完 / 只剩一个点：藏起来。留一个点会让 build 求不出切线
    if (build.length < 2) {
      this.mesh.visible = false;
      // 已经过期的点从计数里剔掉，否则 count 会一直挂在上限
      this.count = build.length;
      if (this.count === 0) this._hasLast = false;
      return;
    }

    for (let i = 0; i < ageList.length; i += 1) {
      this.ages[i * 2] = ageList[i];
      this.ages[i * 2 + 1] = ageList[i];
    }
    const ageAttr = this.ribbon.geometry.attributes.aAge;
    ageAttr.needsUpdate = true;
    ageAttr.clearUpdateRanges?.();
    ageAttr.addUpdateRange?.(0, ageList.length * 2);

    this.ribbon.build(build, {
      count: build.length,
      width: WIDTH * 2,          // RibbonGeometry 的 width 是全宽
      mode: RibbonMode.FLAT,     // 躺在地平面上 —— 胎痕就该是平的
      /* 头尾收窄：尾巴（最老）本来就在熄灭，头部（车轮下）收一点
         能让它看起来是从轮胎底下**长出来**的，而不是凭空截断。 */
      widthProfile: (t) => 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, Math.max(0, t)) ** 0.7),
    });
    this.mesh.visible = true;
  }

  #push(at, time) {
    this.head = (this.head + 1) % MAX_POINTS;
    this.points[this.head].copy(at);
    // 抬离地面一点点：和路面共面会 z-fighting，闪成一条虚线
    this.points[this.head].y += 0.035;
    this.birth[this.head] = time;
    if (this.count < MAX_POINTS) this.count += 1;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.ribbon.dispose();
    this.material.dispose();
  }
}
