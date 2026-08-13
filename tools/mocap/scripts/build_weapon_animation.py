"""
给拆好件的武器生成部署动画，并导出运行时 GLB。

四种动画，一个生成器 —— 因为它们共享同一条硬规矩（工作流文档 02 §3）：

    最终吸附**必须**分成两个阶段
      散开/旋涡阶段：允许旋转，同时把零件移到目标**外侧**
      直线吸附阶段：旋转已经等于目标旋转，只改变 location

    不这么分的话，零件会一边穿进本体一边继续旋转，快完成时看起来像麻花。
    这个坑在机甲重组上踩过，这里不重踩。

四种模式：

  shatter   千刃：刀身炸成碎片 → 悬停旋转 → 旋涡回收 → 直线合刃
            参考《刺客伍六七》魔刀千刃，刀身由碎片重组
  unfold    朱雀戟：分节杆折叠收纳 → 沿轴甩开 → 月刃接上
  slide     贯日：枪管分节缩在机匣里 → 依次滑出 → 蓄能环张开
  assemble  浮游炮 / 镇岳炮台：零件从收纳位飞出 → 在目标外侧校正朝向 → 直线吸附

── 时间轴（24fps，全部一次性播放，不循环）──
  第 1 帧      收纳态（游戏里平时的样子）
  中段         展开过程
  最后一帧     部署完成态（游戏里开火时的样子）

  游戏运行时把这条动画**正放 = 展开、倒放 = 收回**，所以不需要两条动画。
  这一点和人车变形不同：那个是两段独立的 subclip，因为人变车和车变人的
  中间路径不一样；武器展开是可逆的机械动作，倒放就是收回，物理上说得通。

── 可见性 ──
不用 extras 帧属性。武器的所有部件**全程可见**，只是位置在动 ——
没有"两套拓扑分时显示"的问题，所以不需要那套机制。少一个机制少一处漂移。

用法:
  blender --background --python build_weapon_animation.py -- \
    <in.blend> <out.blend> <out.glb> <report.json> <mode> <clip_name> [render_dir]
"""

import bpy
import json
import math
import os
import random
import sys
from mathutils import Euler, Matrix, Quaternion, Vector

args = sys.argv[sys.argv.index("--") + 1:]
if len(args) < 6:
    raise RuntimeError("Expected: in.blend out.blend out.glb report.json mode clip_name [render_dir]")
in_blend, out_blend, out_glb, report_path, mode, clip_name = args[:6]
render_dir = args[6] if len(args) > 6 else ""

os.makedirs(os.path.dirname(out_blend), exist_ok=True)
os.makedirs(os.path.dirname(out_glb), exist_ok=True)

bpy.ops.wm.open_mainfile(filepath=in_blend)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.fps = 24
scene.render.resolution_x = 640
scene.render.resolution_y = 640

parts = sorted([o for o in scene.objects if o.type == "MESH"], key=lambda o: o.name)
if not parts:
    raise RuntimeError("blend 里没有部件")


def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def key(obj, frame, loc, rot, scale=None):
    obj.location = Vector(loc)
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Quaternion(rot)
    if scale is not None:
        obj.scale = Vector(scale)
    obj.keyframe_insert(data_path="location", frame=frame, group="Deploy")
    obj.keyframe_insert(data_path="rotation_quaternion", frame=frame, group="Deploy")
    obj.keyframe_insert(data_path="scale", frame=frame, group="Deploy")


# 目标态 = 拆分脚本留下的原始摆位（也就是完整武器的样子）
target = {}
for p in parts:
    loc, rot, scl = p.matrix_world.decompose()
    target[p.name] = {"loc": loc.copy(), "rot": rot.copy(), "scale": scl.copy()}

all_lo = Vector((1e9, 1e9, 1e9))
all_hi = Vector((-1e9, -1e9, -1e9))
for p in parts:
    for corner in p.bound_box:
        w = p.matrix_world @ Vector(corner)
        all_lo = Vector((min(all_lo.x, w.x), min(all_lo.y, w.y), min(all_lo.z, w.z)))
        all_hi = Vector((max(all_hi.x, w.x), max(all_hi.y, w.y), max(all_hi.z, w.z)))
size = all_hi - all_lo
center = (all_lo + all_hi) * 0.5
rng = random.Random(20260812)

# 主轴：最长的那一维。分节滑出、沿轴甩开都要沿它走
axis_i = max(range(3), key=lambda i: size[i])
axis_vec = Vector((1 if axis_i == 0 else 0, 1 if axis_i == 1 else 0, 1 if axis_i == 2 else 0))


def ordered_by_axis():
    """按部件中心在主轴上的位置排序，返回 (part, 归一化位置 0~1)"""
    vals = [(p, target[p.name]["loc"][axis_i]) for p in parts]
    lo = min(v for _, v in vals)
    hi = max(v for _, v in vals)
    span = max(1e-6, hi - lo)
    return [(p, (v - lo) / span) for p, v in vals]


frame_end = 48
report_stages = {}

if mode == "shatter":
    """千刃：碎片悬浮 → 旋涡收束 → 直线合刃。

    这是四种里唯一有「体外校正」必要的：碎片要绕着刀轴转两圈再收回来，
    如果收束和旋转同时进行到最后一帧，刀刃会拧成麻花。
    所以第 40 帧就把旋转写成目标旋转，40→56 只改 location。"""
    frame_end = 56
    scatter = {}
    for i, p in enumerate(parts):
        t = target[p.name]
        # 沿主轴的角度错开，让碎片像一条螺旋带散开而不是一团
        angle = math.tau * i / len(parts)
        # 散开半径按**主轴长度**算，不按横截面。
        # 第一版用 size[axis_i] * 0.16，对一把 1.9m 长、0.09m 厚的刀来说
        # 横向只推开 3cm —— 渲出来像刀在抖，不像炸开。
        # 刀的"存在感"由长度定义，碎片要飞到肉眼读得出的距离才叫碎裂。
        radius = size[axis_i] * (0.30 + 0.16 * rng.random())
        off = Vector((0, 0, 0))
        # 在垂直主轴的平面里推开
        a = (axis_i + 1) % 3
        b = (axis_i + 2) % 3
        off[a] = math.cos(angle) * radius
        off[b] = math.sin(angle) * radius
        off[axis_i] = (rng.random() - 0.5) * size[axis_i] * 0.30
        scatter[p.name] = {
            "loc": t["loc"] + off,
            "rot": Euler((rng.uniform(-1.2, 1.2), rng.uniform(-1.2, 1.2), angle), "XYZ").to_quaternion(),
            "angle": angle,
            "radius": radius,
        }

    for p in parts:
        t = target[p.name]
        s = scatter[p.name]
        # 1：完整刀（收纳态就是一把完好的刀）
        key(p, 1, t["loc"], t["rot"], t["scale"])
        # 8：炸开 —— 快，要有爆发感
        key(p, 8, s["loc"], s["rot"], t["scale"])
        # 8→32：绕主轴旋涡，碎片同向盘旋
        a = (axis_i + 1) % 3
        b = (axis_i + 2) % 3
        for f in range(12, 41, 4):
            prog = smoothstep((f - 8) / 32.0)
            theta = s["angle"] + math.tau * 1.5 * prog
            r_now = s["radius"] * (1.0 - 0.55 * prog)
            loc = t["loc"].copy()
            loc[a] = math.cos(theta) * r_now
            loc[b] = math.sin(theta) * r_now
            loc[a] += t["loc"][a]
            loc[b] += t["loc"][b]
            loc[axis_i] = s["loc"][axis_i] * (1 - prog) + t["loc"][axis_i] * prog
            spin = Quaternion(axis_vec, math.tau * 1.5 * prog) @ s["rot"]
            key(p, f, loc, spin.slerp(t["rot"], prog), t["scale"])
        # 40：**体外待命**。旋转已经等于目标旋转，位置还在外侧
        outward = (t["loc"] - center)
        if outward.length < 1e-6:
            outward = Vector((0, 0, 1))
        outward.normalize()
        standoff = t["loc"] + outward * size[axis_i] * 0.05
        key(p, 40, standoff, t["rot"], t["scale"])
        # 40→56：**只做直线位移**（见文件头的硬规矩）
        key(p, 48, standoff.lerp(t["loc"], 0.6), t["rot"], t["scale"])
        key(p, 56, t["loc"], t["rot"], t["scale"])
    report_stages = {"burst": [1, 8], "vortex": [8, 40], "straight_snap": [40, 56]}

elif mode == "unfold":
    """朱雀戟：收纳时各节套叠在一起、月刃贴着杆；展开时沿主轴甩开。

    折叠态 = 所有节沿主轴向中间压缩到 22%，并绕主轴各转一点（像伸缩天线拧紧）。

    ── 先补一个资产缺陷：杆和月刃之间有空隙 ──
    Rodin 把杆和月刃重建成了分离的两块，中间空了约 25% 全长。原样做动画的话
    展开末态就是"刃飘在杆前面 40cm"。这里在生成动画前先把主轴负端那一侧的
    部件整体拉近，让相邻部件的包围盒**首尾相接**。
    改的是目标位姿，所以整条动画自动跟着对 —— 而不是在动画里补一个特例。"""
    frame_end = 40

    # 沿主轴排序后逐个消除相邻间隙
    seq = sorted(parts, key=lambda p: target[p.name]["loc"][axis_i])
    extents = {}
    for p in parts:
        vals = [(p.matrix_world @ Vector(c))[axis_i] for c in p.bound_box]
        extents[p.name] = (min(vals), max(vals))
    shift_acc = 0.0
    for idx in range(1, len(seq)):
        prev, cur = seq[idx - 1], seq[idx]
        gap = (extents[cur.name][0] + shift_acc) - extents[prev.name][1]
        # 只补明显的空隙（超过全长 3%），正常的部件间缝不动
        if gap > size[axis_i] * 0.03:
            shift_acc -= gap * 0.92   # 留 8% 当机械接缝，完全贴死反而假
        if shift_acc != 0.0:
            target[cur.name]["loc"][axis_i] += shift_acc
            extents[cur.name] = (extents[cur.name][0] + shift_acc, extents[cur.name][1] + shift_acc)
    if shift_acc != 0.0:
        print(f"[anim] 消除杆刃空隙：主轴负端整体拉近 {abs(shift_acc):.3f}m")

    mid = center[axis_i]
    for p in parts:
        t = target[p.name]
        folded = t["loc"].copy()
        folded[axis_i] = mid + (t["loc"][axis_i] - mid) * 0.22
        twist = Quaternion(axis_vec, math.radians(55)) @ t["rot"]
        key(p, 1, folded, twist, t["scale"])
        key(p, 6, folded, twist, t["scale"])
        # 6→28：沿主轴推出去，同时把扭转转回来
        for f in range(10, 29, 3):
            prog = smoothstep((f - 6) / 22.0)
            loc = folded.lerp(t["loc"], prog)
            rot = twist.slerp(t["rot"], min(1.0, prog * 1.35))
            key(p, f, loc, rot, t["scale"])
        # 28：旋转到位、位置还差一点 → 之后只做直线
        near = folded.lerp(t["loc"], 0.93)
        key(p, 28, near, t["rot"], t["scale"])
        key(p, 34, t["loc"], t["rot"], t["scale"])
        # 34→40：小回弹，机械锁定的手感
        over = t["loc"] + (t["loc"] - folded).normalized() * size[axis_i] * 0.012 if (t["loc"] - folded).length > 1e-6 else t["loc"]
        key(p, 37, over, t["rot"], t["scale"])
        key(p, 40, t["loc"], t["rot"], t["scale"])
    report_stages = {"folded": [1, 6], "extend": [6, 28], "straight_lock": [28, 40]}

elif mode == "slide":
    """贯日：枪管分节缩在机匣里，依次滑出（错峰，不是一起动）。

    错峰是关键 —— 全部同时滑出看起来像整体拉长，一节一节出来才像机械。"""
    frame_end = 44
    seq = ordered_by_axis()
    # 按主轴位置排序，越靠近枪口的越晚出发
    seq.sort(key=lambda item: item[1])
    n = len(seq)
    for idx, (p, t01) in enumerate(seq):
        t = target[p.name]
        retracted = t["loc"].copy()
        # 缩回：沿主轴往机匣（主轴负端）压
        retracted[axis_i] = all_lo[axis_i] + size[axis_i] * 0.18 + (t["loc"][axis_i] - all_lo[axis_i]) * 0.16
        start = 2 + int(idx * 14 / max(1, n - 1))
        done = start + 16
        key(p, 1, retracted, t["rot"], t["scale"])
        key(p, start, retracted, t["rot"], t["scale"])
        for f in range(start + 2, done, 3):
            prog = smoothstep((f - start) / 16.0)
            key(p, f, retracted.lerp(t["loc"], prog), t["rot"], t["scale"])
        key(p, done, t["loc"], t["rot"], t["scale"])
        key(p, frame_end, t["loc"], t["rot"], t["scale"])
    report_stages = {"retracted": [1, 2], "staggered_slide": [2, 32], "settled": [32, 44]}

elif mode == "assemble":
    """浮游炮 / 炮台：零件从收纳位飞出，在目标**外侧**校正朝向，再直线吸附。

    收纳位 = 全部压扁贴在底部（对炮台就是"折平在车后"，对浮游炮是"缩成一颗蛋"）。"""
    frame_end = 52
    for i, p in enumerate(parts):
        t = target[p.name]
        # 收纳：向中心压缩 + 压扁到底部
        packed = center + (t["loc"] - center) * 0.18
        packed.z = all_lo.z + size.z * 0.06
        tilt = Euler((rng.uniform(-0.5, 0.5), rng.uniform(-0.5, 0.5), rng.uniform(-1.0, 1.0)), "XYZ").to_quaternion() @ t["rot"]
        key(p, 1, packed, tilt, t["scale"])
        key(p, 5, packed, tilt, t["scale"])
        # 5→30：飞出并升起，错峰
        delay = int(i * 8 / max(1, len(parts) - 1))
        outward = (t["loc"] - center)
        if outward.length < 1e-6:
            outward = Vector((0, 0, 1))
        outward.normalize()
        standoff = t["loc"] + outward * max(size) * 0.10
        for f in range(8 + delay, 33, 4):
            prog = smoothstep((f - 5 - delay) / 26.0)
            loc = packed.lerp(standoff, prog)
            loc.z += math.sin(prog * math.pi) * size.z * 0.14   # 抛物线，不是直线飞
            key(p, f, loc, tilt.slerp(t["rot"], min(1.0, prog * 1.3)), t["scale"])
        # 36：**体外、朝向已正**
        key(p, 36, standoff, t["rot"], t["scale"])
        # 36→52：只做直线吸附
        key(p, 44, standoff.lerp(t["loc"], 0.65), t["rot"], t["scale"])
        key(p, 52, t["loc"], t["rot"], t["scale"])
    report_stages = {"packed": [1, 5], "deploy_arc": [5, 36], "straight_snap": [36, 52]}

else:
    raise RuntimeError(f"未知模式 {mode}")

scene.frame_start = 1
scene.frame_end = frame_end

# ══════════════════════════════════════════════════════════════════
# 把 N 个对象的 action 合成**一条**导出动画
#
# 光设 export_animation_mode="SCENE" 是不够的 —— 实测导出后仍然是每个对象
# 一条动画（20 件 → 20 条，名字是对象名 Shard_00…）。这正是上一代摩托变成
# 57 条的同一个坑：**导出参数写对不等于文件里就是对的**。
#
# 更糟的是它静默错：播第一条 "Shard_00" 时其余 19 件纹丝不动，
# 看起来"有动画"，实际是散的。verify-weapons.mjs 的判据 5（首尾位置必须不同）
# 就是为了逮住这种"看着有、其实空"的情况 —— 千刃那条实测位移 0.000m。
#
# 真正管用的做法：把每个对象的 action 推进它自己的 NLA 轨道并命名成**同一个**
# clip 名。glTF 导出器按 NLA 轨道名分组，同名轨道会合并成一条动画。
# ══════════════════════════════════════════════════════════════════
for p in parts:
    ad = p.animation_data
    if not ad or not ad.action:
        continue
    action = ad.action
    action.name = f"{clip_name}__{p.name}"
    # 轨道名 = clip 名：导出器据此把所有对象的轨道并进同一条动画
    track = ad.nla_tracks.new()
    track.name = clip_name
    track.strips.new(clip_name, int(scene.frame_start), action)
    # 必须清掉活动 action，否则导出器会把它当成**额外**的一条动画再导一遍
    ad.action = None

scene["weapon_clip"] = clip_name
scene["weapon_mode"] = mode
scene["weapon_frame_end"] = frame_end
scene.frame_set(1)
bpy.ops.wm.save_as_mainfile(filepath=out_blend)

# ── 导出 GLB ──
# export_animation_mode="NLA_TRACKS"：按 NLA 轨道名分组导出。上面已经把每个
# 对象的轨道都命名成同一个 clip 名，所以合并出来正好是一条。
scene.name = clip_name
bpy.ops.export_scene.gltf(
    filepath=out_glb,
    export_format="GLB",
    export_animations=True,
    export_animation_mode="NLA_TRACKS",
    export_force_sampling=True,
    export_bake_animation=True,
    export_materials="EXPORT",
    export_texcoords=True,
    export_normals=True,
    export_yup=True,
)

rendered = []
if render_dir:
    # NLA 轨道要显式解除静音才会参与求值。上面把 ad.action 清成了 None
    # （否则导出会多出一条动画），所以现在只剩 NLA 这一条路径 ——
    # 不解除静音的话渲出来是八张一模一样的静止图。
    for p in parts:
        if p.animation_data:
            for track in p.animation_data.nla_tracks:
                track.mute = False
    os.makedirs(render_dir, exist_ok=True)
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam_data.type = "ORTHO"
    # 正交尺度要**算上散开后的包围盒**，不是原始武器的包围盒 ——
    # 碎片会飞出去，用原尺寸取景会把碎片切在画面外，那正是要看的东西。
    # 散开半径最大 0.46×主轴长，两侧各留一点余量。
    spread = max(size) * (1.0 + (0.52 if mode == "shatter" else 0.25))
    cam_data.ortho_scale = spread
    cam.location = center + Vector((max(size) * 2.2, -max(size) * 2.2, max(size) * 0.9))
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    world = scene.world or bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.05, 0.05, 0.06, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
    for nm, loc, en, col in [
        ("K", center + Vector((3, -3, 4)), 900, (1, 0.95, 0.9)),
        ("F", center + Vector((-3, -2, 1)), 500, (0.6, 0.75, 1.0)),
        ("R", center + Vector((0, 3, 2)), 800, (1, 0.35, 0.25)),
    ]:
        ld = bpy.data.lights.new(nm, "AREA")
        ld.energy = en
        ld.color = col
        ld.size = 5
        ob = bpy.data.objects.new(nm, ld)
        scene.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (center - loc).to_track_quat("-Z", "Y").to_euler()
    step = max(1, frame_end // 7)
    for f in list(range(1, frame_end + 1, step)) + [frame_end]:
        scene.frame_set(f)
        path = os.path.join(render_dir, f"f{f:03d}.png")
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        rendered.append(path)

report = {
    "input": in_blend,
    "blend": out_blend,
    "glb": out_glb,
    "clip": clip_name,
    "mode": mode,
    "fps": 24,
    "frames": [1, frame_end],
    "duration_s": round(frame_end / 24.0, 3),
    "parts": [p.name for p in parts],
    "part_count": len(parts),
    "main_axis": "XYZ"[axis_i],
    "bbox": [round(size.x, 4), round(size.y, 4), round(size.z, 4)],
    "stages": report_stages,
    "rendered": rendered,
}
with open(report_path, "w", encoding="utf-8") as h:
    json.dump(report, h, ensure_ascii=False, indent=2)
print(f"[anim] {clip_name} · {mode} · {len(parts)} 件 · 1-{frame_end} 帧 ({frame_end/24:.2f}s)")
print("WEAPON_ANIM_BEGIN")
print(json.dumps(report, ensure_ascii=False, indent=2)[:2500])
print("WEAPON_ANIM_END")
