"""
渲染武器 GLB 的正交侧视图，并在主轴两端放**颜色标记**。

── 为什么要标记而不是直接看图 ──
上一把武器的「柄在哪一端」我用三条几何判据判了两次，两次都反了：
  「剑尖更细」 —— 那是把斩刀，刃在尖端最宽
  「柄是圆杆」 —— 重建出的剑身比值 1.68，根本不算薄板
  「护手最宽」 —— 最宽片落在剑身中段
判据本身没写错，是**前提不成立**。而且第二次脚本还打了「2 条判据一致 ✓」，
一个自信的错答案比没答案更坏。

所以这里不判，只看。但"看图"也有一个坑：渲出来的图里分不清哪头是 +Y 哪头是 −Y。
于是在主轴两端各放一个球：
    绿球 = 主轴正端      蓝球 = 主轴负端
这样一眼就能读出「柄在绿球那头」，是**观察**不是推断，没有前提可以不成立。

用法:
  blender --background --python render_weapon_axis.py -- <out_dir> <glb1> <glb2> ...
"""

import bpy
import os
import sys
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
out_dir = args[0]
glb_paths = args[1:]
os.makedirs(out_dir, exist_ok=True)


def fresh_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 900
    scene.render.resolution_y = 900
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("W")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.30, 0.30, 0.32, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
    return scene


def emissive(name, rgb):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1)
    bsdf.inputs["Emission Color"].default_value = (*rgb, 1)
    bsdf.inputs["Emission Strength"].default_value = 4.0
    return mat


def marker(location, rgb, radius, name):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, location=location)
    ball = bpy.context.object
    ball.name = name
    ball.data.materials.append(emissive(name + "_mat", rgb))
    return ball


report = []
for path in glb_paths:
    stem = os.path.splitext(os.path.basename(path))[0]
    scene = fresh_scene()
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in scene.objects if o.type == "MESH"]
    if not meshes:
        continue

    # 世界空间包围盒
    pts = []
    for o in meshes:
        for corner in o.bound_box:
            pts.append(o.matrix_world @ Vector(corner))
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    size = hi - lo
    center = (hi + lo) * 0.5

    # 主轴 = 最长的那一维
    dims = sorted([("X", size.x, 0), ("Y", size.y, 1), ("Z", size.z, 2)], key=lambda d: -d[1])
    axis_name, axis_len, axis_i = dims[0]

    # 两端放标记球：绿 = 主轴正端，蓝 = 主轴负端
    r = max(size) * 0.045
    pos_end = center.copy()
    pos_end[axis_i] = hi[axis_i] + r
    neg_end = center.copy()
    neg_end[axis_i] = lo[axis_i] - r
    marker(pos_end, (0.1, 1.0, 0.15), r, "PosEnd_GREEN")
    marker(neg_end, (0.15, 0.35, 1.0), r, "BlueEnd")

    # 正交相机：从主轴的**垂直方向**看过去，保证整条主轴横在画面里
    view_i = dims[1][2]  # 第二长的轴当画面内的另一维
    cam_i = dims[2][2]   # 最短的轴当视线方向
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = max(size) * 1.25
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    loc = center.copy()
    loc[cam_i] = hi[cam_i] + max(size) * 3.0
    cam.location = loc
    # 让相机看向中心，并把主轴摆成画面的竖直方向
    direction = center - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    void_axes = (axis_i, view_i, cam_i)

    # 三点光
    for lname, lloc, energy, color in [
        ("Key", (hi.x + 3, lo.y - 3, hi.z + 3), 900, (1, 0.95, 0.9)),
        ("Fill", (lo.x - 3, lo.y - 2, center.z), 500, (0.7, 0.8, 1.0)),
        ("Rim", (center.x, hi.y + 3, hi.z + 2), 700, (1, 0.5, 0.4)),
    ]:
        ld = bpy.data.lights.new(lname, "AREA")
        ld.energy = energy
        ld.color = color
        ld.size = 4
        lo_obj = bpy.data.objects.new(lname, ld)
        scene.collection.objects.link(lo_obj)
        lo_obj.location = lloc
        lo_obj.rotation_euler = (center - Vector(lloc)).to_track_quat("-Z", "Y").to_euler()

    out = os.path.join(out_dir, f"{stem}.png")
    scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    report.append({
        "file": stem,
        "size": [round(size.x, 4), round(size.y, 4), round(size.z, 4)],
        "main_axis": axis_name,
        "main_length": round(axis_len, 4),
        "view_axes": list(void_axes),
        "render": out,
    })
    print(f"[axis] {stem}: 主轴 {axis_name} 长 {axis_len:.3f} → {out}")

print("WEAPON_AXIS_REPORT_BEGIN")
import json
print(json.dumps(report, ensure_ascii=False, indent=2))
print("WEAPON_AXIS_REPORT_END")
