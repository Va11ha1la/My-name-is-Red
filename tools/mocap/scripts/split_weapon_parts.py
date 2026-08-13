"""
把一件武器 GLB 拆成若干**语义部件**，为后续的碎裂/展开/组装动画做准备。

── 和 split_mecha.py 的关系 ──
思路同源：**保持每个松散拓扑岛完整**，只决定「哪个岛归哪一件」，绝不从一块
连通硬表面中间切开。中间切开会在动画里露出没有厚度的破口。

但归类判据不同。机甲有骨骼权重可以问「这个岛主要被哪根骨头带动」；
武器没有骨骼，所以按**空间位置**归类。实测五件武器的连通域分布差别很大：

    千刃    2838 域，最大 4755 顶点，沿刃轴排开   → 轴向切片
    朱雀戟  6586 域，杆和月刃是分离的两块         → 轴向切片
    贯日    7443 域，最长的岛 1.82m 就是枪管       → 轴向切片
    浮游炮  3339 域，左右壳分居 X = ±0.39         → 空间聚类
    镇岳    15173 域，最大的岛才 199 顶点          → 空间聚类（没有大岛可依赖）

所以给两种模式，而不是硬套一种：

    slices   沿指定轴等分成 N 段，按**岛中心**落在哪段来归属
             适合"一根东西分成几节"——刀身、枪管、伸缩杆
    kmeans   对岛中心做 K-means 聚类
             适合"一坨东西分成几块"——壳体、支架、炮塔

两种模式都以**岛**为最小单位，所以都不会切开连通面。

── 一个必须的收尾：每件的原点归到自己的几何中心 ──
不做这一步，所有部件的原点都在世界原点，于是「绕自己转」会变成「绕整把武器转」，
碎片会沿着巨大的圆弧甩出去而不是原地翻滚。build_mecha_vortex_action.py 里的
center_origin() 是同一个道理。

用法:
  blender --background --python split_weapon_parts.py -- <in.glb> <out.blend> <report.json> <spec>

spec 形如:
  slices:Z:6            沿 Blender Z 轴切 6 段
  kmeans:8              聚成 8 类
  slices:Z:24:blade     切 24 段并用 blade 前缀命名
"""

import bpy
import bmesh
import json
import math
import os
import random
import sys
from collections import defaultdict
from mathutils import Matrix, Vector

args = sys.argv[sys.argv.index("--") + 1:]
in_glb, out_blend, report_path, spec = args[:4]
os.makedirs(os.path.dirname(out_blend), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=in_glb)
scene = bpy.context.scene
scene.render.fps = 24

meshes = [o for o in scene.objects if o.type == "MESH"]
if not meshes:
    raise RuntimeError("GLB 里没有网格")

# 多个网格对象先合并成一个，统一按岛处理。
# 朱雀戟的月刃和杆是两个对象，如果不合并，"沿杆轴切片"只会切到其中一个。
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
source = bpy.context.view_layer.objects.active
source.name = "WeaponSource"

# 变换烘进网格：图生 3D 的模型常带一层非单位变换，
# 不 apply 的话岛中心算出来是局部坐标、和后面的世界空间对不上
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

mesh = source.data

# ── 并查集找松散岛 ──
parent = list(range(len(mesh.vertices)))


def find(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i


for edge in mesh.edges:
    a, b = find(edge.vertices[0]), find(edge.vertices[1])
    if a != b:
        parent[b] = a
for i in range(len(parent)):
    parent[i] = find(i)

island_verts = defaultdict(list)
for v in mesh.vertices:
    island_verts[parent[v.index]].append(v.co)

islands = {}
for root, coords in island_verts.items():
    lo = Vector((min(c.x for c in coords), min(c.y for c in coords), min(c.z for c in coords)))
    hi = Vector((max(c.x for c in coords), max(c.y for c in coords), max(c.z for c in coords)))
    islands[root] = {"center": (lo + hi) * 0.5, "count": len(coords)}

all_lo = Vector((min(v.co.x for v in mesh.vertices), min(v.co.y for v in mesh.vertices), min(v.co.z for v in mesh.vertices)))
all_hi = Vector((max(v.co.x for v in mesh.vertices), max(v.co.y for v in mesh.vertices), max(v.co.z for v in mesh.vertices)))
size = all_hi - all_lo

# ── 归类 ──
parts = spec.split(":")
mode = parts[0]
prefix = parts[-1] if len(parts) > 3 and not parts[-1].isdigit() else "Part"
label_of_island = {}

if mode == "slices":
    axis_name = parts[1].upper()
    n = int(parts[2])
    axis_i = {"X": 0, "Y": 1, "Z": 2}[axis_name]
    span = max(1e-6, size[axis_i])
    for root, info in islands.items():
        t = (info["center"][axis_i] - all_lo[axis_i]) / span
        idx = min(n - 1, max(0, int(t * n)))
        label_of_island[root] = f"{prefix}_{idx:02d}"

elif mode == "kmeans":
    n = int(parts[1])
    keys = list(islands.keys())
    # 用岛的顶点数当权重：大岛决定聚类中心，小碎屑跟着走。
    # 不加权的话 15173 个小岛会把中心拉成均匀网格，大部件反而被切碎。
    rng = random.Random(20260812)
    # k-means++ 起点：随机起点在细长物体上经常两个中心落在同一端
    centers = [islands[rng.choice(keys)]["center"].copy()]
    while len(centers) < n:
        d2 = []
        for k in keys:
            c = islands[k]["center"]
            d2.append(min((c - cc).length_squared for cc in centers) * islands[k]["count"])
        total = sum(d2)
        if total <= 0:
            centers.append(islands[rng.choice(keys)]["center"].copy())
            continue
        pick = rng.random() * total
        acc = 0.0
        for k, w in zip(keys, d2):
            acc += w
            if acc >= pick:
                centers.append(islands[k]["center"].copy())
                break
    for _ in range(40):
        buckets = defaultdict(list)
        for k in keys:
            c = islands[k]["center"]
            best = min(range(len(centers)), key=lambda i: (c - centers[i]).length_squared)
            buckets[best].append(k)
        moved = 0.0
        for i in range(len(centers)):
            members = buckets.get(i, [])
            if not members:
                continue
            wsum = sum(islands[k]["count"] for k in members)
            acc = Vector((0, 0, 0))
            for k in members:
                acc += islands[k]["center"] * islands[k]["count"]
            new_c = acc / max(1, wsum)
            moved = max(moved, (new_c - centers[i]).length)
            centers[i] = new_c
        if moved < 1e-5:
            break
    # 命名按中心高度从下到上排序，方便后面写动画时按语义指名道姓
    order = sorted(range(len(centers)), key=lambda i: centers[i].z)
    rank = {orig: new for new, orig in enumerate(order)}
    for k in keys:
        c = islands[k]["center"]
        best = min(range(len(centers)), key=lambda i: (c - centers[i]).length_squared)
        label_of_island[k] = f"{prefix}_{rank[best]:02d}"
else:
    raise RuntimeError(f"未知模式 {mode}")

labels = sorted(set(label_of_island.values()))

# ── 复制出每一件，删掉不属于它的顶点 ──
collection = source.users_collection[0]
created = []
for label in labels:
    part = source.copy()
    part.data = source.data.copy()
    collection.objects.link(part)
    part.name = label
    part.data.name = f"{label}_Mesh"

    bm = bmesh.new()
    bm.from_mesh(part.data)
    bm.verts.ensure_lookup_table()
    remove = [v for v in bm.verts if label_of_island[parent[v.index]] != label]
    bmesh.ops.delete(bm, geom=remove, context="VERTS")
    bm.to_mesh(part.data)
    bm.free()
    part.data.update()

    if len(part.data.vertices) == 0:
        bpy.data.objects.remove(part, do_unlink=True)
        continue

    # 原点归到自己的几何中心（见文件头）。
    # 和 build_mecha_vortex_action.py 的 center_origin 完全一致：
    # 顶点减去中心，再把同样的位移加回世界矩阵，物体在画面上纹丝不动。
    center = sum((v.co for v in part.data.vertices), Vector()) / len(part.data.vertices)
    world = part.matrix_world.copy()
    for v in part.data.vertices:
        v.co -= center
    part.matrix_world = world @ Matrix.Translation(center)
    part.data.update()

    created.append(part)

original = {
    "vertices": len(source.data.vertices),
    "edges": len(source.data.edges),
    "polygons": len(source.data.polygons),
}
bpy.data.objects.remove(source, do_unlink=True)

totals = {
    "vertices": sum(len(p.data.vertices) for p in created),
    "edges": sum(len(p.data.edges) for p in created),
    "polygons": sum(len(p.data.polygons) for p in created),
}

scene["weapon_source"] = in_glb
scene["weapon_split_spec"] = spec
bpy.ops.wm.save_as_mainfile(filepath=out_blend)

report = {
    "source": in_glb,
    "blend": out_blend,
    "spec": spec,
    "island_count": len(islands),
    "bbox": [round(size.x, 4), round(size.y, 4), round(size.z, 4)],
    "original_counts": original,
    "part_totals": totals,
    "counts_match": original == totals,
    "parts": [
        {
            "name": p.name,
            "verts": len(p.data.vertices),
            "tris": sum(len(poly.vertices) - 2 for poly in p.data.polygons),
            "origin": [round(p.location.x, 4), round(p.location.y, 4), round(p.location.z, 4)],
        }
        for p in created
    ],
}
with open(report_path, "w", encoding="utf-8") as h:
    json.dump(report, h, ensure_ascii=False, indent=2)
print(f"[split] {os.path.basename(in_glb)} → {len(created)} 件 · 顶点守恒 {original == totals}")
for p in report["parts"]:
    print(f"    {p['name']:<14} {p['verts']:>6} 顶点  {p['tris']:>6} 三角  原点 {p['origin']}")
print("WEAPON_SPLIT_BEGIN")
print(json.dumps(report, ensure_ascii=False, indent=2)[:3000])
print("WEAPON_SPLIT_END")
