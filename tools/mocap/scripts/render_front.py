"""从骨架的 forward 方向渲一张正视图，用来肉眼确认网格朝向。

Blender invocation:
  blender -b -P tools/mocap/scripts/render_front.py -- <model.glb> <out.png>

── 为什么要这个 ──
「网格是正面还是背面朝着骨架的 forward」这件事，我用两个几何判据都判错了：
  · 脚趾 vs 脚跟延伸量：比值 1.10~9.25，torii/snowfield 贴着门槛，噪声里做决定
  · 头部顶点沿 forward 的平均偏移：arena 只采到 78 点、bones 采到 0 点，
    而且和脚趾判据**结论相反**
两个判据打架 = 至少一个在说谎，继续调阈���只是在拟合噪声。

真正可靠的是**看**：相机架在骨架 forward 方向上，往回看模型。
出来的图如果是脸和胸口，网格朝向就是对的；如果是后脑和背，就是反的。
相机方位由骨架算出来（不是我目测的角度），所以这张图本身是判据，不是插图。
"""

import sys
import math
from pathlib import Path

import bpy
from mathutils import Vector


def argv_after_ddash():
    if "--" not in sys.argv:
        raise SystemExit("用法: blender -b -P render_front.py -- model.glb out.png")
    return sys.argv[sys.argv.index("--") + 1:]


args = argv_after_ddash()
src, out = Path(args[0]), Path(args[1])

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(src))

meshes = [o for o in bpy.data.objects if o.type == "MESH"]
arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
if not meshes or not arms:
    raise SystemExit("需要同时有网格和骨架")
arm = arms[0]

"""摘掉动画，回到 rest 姿态。

不摘的话渲出来是**第一条 clip 的第一帧** —— 那可能是某个招式的起手，
腿绞在一起、人悬空。第一次渲的时候我差点把它当成「自动权重绑坏了」，
其实绑定是好的，只是姿势不是 rest。
判���朝向只需要 rest，摘掉最干净。
"""
if arm.animation_data:
    arm.animation_data.action = None
for pb in arm.pose.bones:
    pb.matrix_basis.identity()
bpy.context.view_layer.update()

bones = {b.name: b for b in arm.data.bones}
foot, toe = bones.get("L_Foot"), bones.get("L_ToeBase")
if not foot or not toe:
    raise SystemExit("缺 L_Foot / L_ToeBase")

# 骨架的 forward：脚趾在脚前方（解剖学事实，不依赖轴约定）
a = arm.matrix_world @ foot.head_local
b = arm.matrix_world @ toe.head_local
fwd = Vector((b.x - a.x, b.y - a.y, 0.0))
if fwd.length < 1e-6:
    raise SystemExit("脚长为 0")
fwd.normalize()

# 模型包围盒，用来定相机距离和高度
lo = Vector((1e9, 1e9, 1e9))
hi = Vector((-1e9, -1e9, -1e9))
for m in meshes:
    for c in m.bound_box:
        p = m.matrix_world @ Vector(c)
        lo.x, lo.y, lo.z = min(lo.x, p.x), min(lo.y, p.y), min(lo.z, p.z)
        hi.x, hi.y, hi.z = max(hi.x, p.x), max(hi.y, p.y), max(hi.z, p.z)
center = (lo + hi) * 0.5
height = hi.z - lo.z

# 相机架在 forward 那一侧，往回看 —— 拍到的就是模型的「正面」
dist = height * 1.6
cam_data = bpy.data.cameras.new("cam")
cam_data.lens = 50
cam = bpy.data.objects.new("cam", cam_data)
bpy.context.collection.objects.link(cam)
cam.location = center + fwd * dist + Vector((0, 0, height * 0.15))

# 让相机看向模型中心
direction = center - cam.location
cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
bpy.context.scene.camera = cam

# 两盏灯，够看清结构就行
for pos, energy in [((3, -3, 4), 800), ((-3, 3, 3), 400)]:
    ld = bpy.data.lights.new("l", type="AREA")
    ld.energy = energy
    ld.size = 5
    lo_ = bpy.data.objects.new("l", ld)
    bpy.context.collection.objects.link(lo_)
    lo_.location = Vector(pos) * height * 0.5
    d = center - lo_.location
    lo_.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 512
scene.render.resolution_y = 640
scene.render.filepath = str(out)
scene.render.image_settings.file_format = "PNG"
scene.world = bpy.data.worlds.new("w")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.35, 0.35, 0.35, 1)

bpy.ops.render.render(write_still=True)
print(f"[render] forward = ({fwd.x:.3f}, {fwd.y:.3f})  相机在 forward 侧，写出 {out}")
