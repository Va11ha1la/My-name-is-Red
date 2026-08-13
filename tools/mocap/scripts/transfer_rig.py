"""把祭主的骨架 + 动画迁移到一个新的 Boss 网格上，并重新蒙皮。

Blender invocation:
  blender --background --python tools/mocap/scripts/transfer_rig.py -- <donor.glb> <target.glb> <out.glb>

── 为什么需要这个脚本 ──
正常路径是 Tripo 的 animate_rig 自动绑骨（enemy.js / boss.js 的资产都是那么来的），
但它返回 404 —— 服务端整体不可用，而 Mivo 里**没有第二家绑骨能力**。
拿祭主那个昨天绑成功过的 GLB 重交一次同样 404，所以确定不是输入的问题。

绕开的办法：7 个�� Boss 和祭主都是同一套约束下画的人形（A 字站姿、四肢分离、
完整双腿），骨架可以直接复用 —— 复制骨架 → 按最近骨骼自动生成权重。

── 这样做的额外好处 ──
产出的骨架和祭主**逐骨一致**（同名、同层级、同 rest TRS），
于是 scripts/check-skeletons.mjs 的指纹完全相同，
已经烘好的 9 条 clip（idle/walk/三条招式/四条夸张循环）对新模型直接可用，
不需要为每个 Boss 重跑一遍重定向。

── 关键实现选择 ──
1. **按高度对齐再蒙皮**。Rodin 出的模型高约 1.89，祭主是 0.998 —— 两者
   不在同一尺度，不缩放的话骨架会整个埋在网格里，自动权重全是错的。
   先把目标网格等比缩到祭主的高度，蒙皮完再把 scale 烘进顶点。
2. **自动权重用 ARMATURE_AUTO**（Blender 的 "With Automatic Weights"）。
   它按骨骼到顶点的距离场算权重，对人形网格效果稳定；
   代价是装甲片这类硬边可能被跨肢体绑定，那是下游 fix-skin-weights.mjs 的活。
3. **动画整条搬过来**。donor 的 action 挂在骨架上，复制骨架时会一起带走。
"""

import sys
from pathlib import Path

import bpy
from mathutils import Vector


def argv_after_ddash():
    if "--" not in sys.argv:
        raise SystemExit("用法: blender -b -P transfer_rig.py -- donor.glb target.glb out.glb")
    return sys.argv[sys.argv.index("--") + 1:]


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_glb(path):
    """导入并返回这一次导入产生的所有对象。"""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    return [o for o in bpy.data.objects if o not in before]


def find_armature(objs):
    for o in objs:
        if o.type == "ARMATURE":
            return o
    return None


def find_meshes(objs):
    return [o for o in objs if o.type == "MESH"]


def world_bbox(objs):
    """一组对象在世界空间的包围盒。用它量高度，比读 GLB 的 accessor 可靠 ——
    这里已经应用了各级父变换。"""
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        if o.type != "MESH":
            continue
        for corner in o.bound_box:
            p = o.matrix_world @ Vector(corner)
            lo.x, lo.y, lo.z = min(lo.x, p.x), min(lo.y, p.y), min(lo.z, p.z)
            hi.x, hi.y, hi.z = max(hi.x, p.x), max(hi.y, p.y), max(hi.z, p.z)
    return lo, hi


def main():
    args = argv_after_ddash()
    if len(args) < 3:
        raise SystemExit("需要 3 个参数: donor.glb target.glb out.glb")
    donor_path, target_path, out_path = Path(args[0]), Path(args[1]), Path(args[2])

    reset_scene()

    # ── 1. 导入捐赠者（祭主），只留骨架 ──
    donor_objs = import_glb(donor_path)
    donor_arm = find_armature(donor_objs)
    if donor_arm is None:
        raise SystemExit(f"{donor_path} 里没有骨架")
    donor_meshes = find_meshes(donor_objs)
    d_lo, d_hi = world_bbox(donor_meshes)
    donor_height = d_hi.z - d_lo.z
    # glTF 导入到 Blender 时 Y-up → Z-up，所以「高」是 Z
    print(f"[transfer] 捐赠者高度 {donor_height:.4f}，骨骼 {len(donor_arm.data.bones)} 根")

    # 捐赠者的网格不要了，只借骨架和动画
    for m in donor_meshes:
        bpy.data.objects.remove(m, do_unlink=True)

    # ── 2. 导入目标网格，丢掉它自带的骨架（如果有） ──
    target_objs = import_glb(target_path)
    target_arm = find_armature(target_objs)
    if target_arm is not None:
        bpy.data.objects.remove(target_arm, do_unlink=True)
    target_meshes = find_meshes([o for o in target_objs if o.name in bpy.data.objects])
    if not target_meshes:
        raise SystemExit(f"{target_path} 里没有网格")

    t_lo, t_hi = world_bbox(target_meshes)
    target_height = t_hi.z - t_lo.z
    print(f"[transfer] 目标高度 {target_height:.4f}，网格 {len(target_meshes)} 个")

    # ── 3. 朝向对齐（必须在缩放平移之前） ──
    """七个 Boss 第一版全部**左身子朝着玩家**，根因就在这里漏了一步。

    骨架是从祭主搬来的，所以 diagnose-rig 量出的 modelYawOffset 八个都是
    −90.5°，看起来「一致」—— 但那量的是**骨架**。网格是各自 Rodin 生成的，
    和骨架的相对朝向没有任何保证，差 90° 时运行时一转就侧过去了。

    判据必须用**骨架**推，不能用网格包围盒的宽轴：
    祭主手里握着武器，武器把前后方向的盒子撑到 1.902，和左右的 2.000
    几乎一样宽 —— 拿「哪个轴宽」去判它会得到随机答案。
    骨架没有这个问题：
        L_Thigh → R_Thigh   就是左右向（髋宽，解剖学上没有歧义）
        L_Foot  → L_ToeBase 就是前后向（脚趾必在脚前）
    这和 diagnose-rig.mjs / enemy.js 的 forwardYawOffset 是同一套推导。

    ⚠️ 顺序很重要：旋转要在平移和缩放**之前**做完并应用。
    放在后面的话绕的是世界原���而不是模型自身，模型会被甩到一边 ——
    实测那样做出来包围盒 Z 从 2.0 变成 2.85，人整个歪了。
    """
    bones = {b.name: b for b in donor_arm.data.bones}
    lt, rt = bones.get("L_Thigh"), bones.get("R_Thigh")
    if lt and rt:
        hip = (donor_arm.matrix_world @ rt.head_local) - (donor_arm.matrix_world @ lt.head_local)
        donor_side_x = abs(hip.x) > abs(hip.y)
        t_size0 = t_hi - t_lo
        target_side_x = t_size0.x > t_size0.y
        print(
            f"[transfer] 左右轴：骨架 {'X' if donor_side_x else 'Y'}"
            f" / 网格 {'X' if target_side_x else 'Y'}"
            f"（网格 X {t_size0.x:.3f} Y {t_size0.y:.3f}）"
        )
        if donor_side_x != target_side_x:
            bpy.ops.object.select_all(action="DESELECT")
            for m in target_meshes:
                m.select_set(True)
            bpy.context.view_layer.objects.active = target_meshes[0]
            """绕竖轴（Blender 的 Z）转 +90°，把网格的左右轴对到骨架的左右���上。

            ⚠️ **符号必须用渲染图定，不能靠游戏内截图目测。**
            左右轴不一致只说明「差 90°」，是 +90 还是 −90 决定正面还是背面 ——
            两者都能让宽轴对上。

            我在这上面判错过两次：Boss 戴面甲、装甲左右对称，
            在 npr.js 三色量化之后正面和背面几乎一样，游戏截图分不出来。
            最后是用 render_front.py 从骨架 forward 方向渲正视图定的：
            +90° 出来是白面甲和胸口（正面），−90° 出来是后脑和肩胛（背面）。
            那个脚本先在祭主（已知正确）上验证过才用来判新模型。
            """
            bpy.ops.transform.rotate(value=1.5707963267948966, orient_axis="Z", orient_type="GLOBAL")
            bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
            bpy.context.view_layer.update()
            print("[transfer] 网格左右轴与骨架不一致，绕竖轴转正 90°")

    # 转完之后重新量 —— 下面的缩放平移要用转正后的包围盒
    t_lo, t_hi = world_bbox(target_meshes)
    target_height = t_hi.z - t_lo.z

    # ── 4. 按高度对齐 ──
    # Rodin 出的模型高约 1.89，祭主 2.00 —— 不对齐的话骨架埋在网格里，
    # 自动权重会完全错乱（每个顶点都绑到离它最近的那几根，而那是错的骨）。
    k = donor_height / target_height if target_height > 1e-6 else 1.0
    # 底面贴合 + 水平居中：骨架的 rest 是「脚在原点、朝上站立」
    t_center = (t_lo + t_hi) * 0.5
    for m in target_meshes:
        m.location -= Vector((t_center.x, t_center.y, t_lo.z))
        m.scale *= k
    bpy.context.view_layer.update()

    # 应用变换，让顶点坐标真正落在骨架的尺度上
    bpy.ops.object.select_all(action="DESELECT")
    for m in target_meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = target_meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    a_lo, a_hi = world_bbox(target_meshes)
    print(f"[transfer] 对齐后高度 {(a_hi.z - a_lo.z):.4f}（目标 {donor_height:.4f}）")

    # ── 5. 焊接顶点，合并碎壳 ──
    # 骨骼热扩散要在**连通**的网格表面上解扩散方程，碎成很多互不相连的小壳时
    # 会整体放弃（覆盖率 0%，而且不报错）。
    # 实测对照：arena 88 个连通壳 → 热扩散成功；belfry 149 个 → 覆盖率 0.0%。
    # 生成式 3D 会在 UV / 法线缝处**裂开顶点**，所以壳数远多于真实零件数 ——
    # 按位置焊接能把它们并回去。这和 fix-skin-weights.mjs 里
    #「先按位置焊接再分片」是同一个道理。
    import bmesh

    for m in target_meshes:
        bm = bmesh.new()
        bm.from_mesh(m.data)
        before_v = len(bm.verts)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
        # 顺带清掉零面积面和松散边，它们同样会让热扩散失败
        degenerate = [f for f in bm.faces if f.calc_area() < 1e-12]
        if degenerate:
            bmesh.ops.delete(bm, geom=degenerate, context="FACES")
        loose = [e for e in bm.edges if not e.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="EDGES")
        after_v = len(bm.verts)
        bm.to_mesh(m.data)
        m.data.update()
        bm.free()
        print(f"[transfer] 焊接顶点 {before_v} → {after_v}（并掉 {before_v - after_v} 个裂开的重复点）")

    # ── 6. 自动权重蒙皮 ──
    bpy.ops.object.select_all(action="DESELECT")
    for m in target_meshes:
        m.select_set(True)
    donor_arm.select_set(True)
    bpy.context.view_layer.objects.active = donor_arm
    """自动权重。

    ── 为什么要检查它有没有真的成功 ──
    `parent_set(ARMATURE_AUTO)` 走的是骨骼热扩散，遇到非流形几何或自相交
    会**整体放弃**，但它不抛异常、也不返回错误 —— 只是让所有顶点权重全为 0。
    实测 7 个 Boss 里有 4 个（体态畸变更���端的那几个）撞上这条，
    而下游看不出来：网格还在、骨架还在、导出也成功，只是动起来整个撕裂。
    所以这里必须**数**一下真正拿到权重的顶点有多少。
    """
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")

    bone_names = {b.name for b in donor_arm.data.bones}
    weighted = 0
    total = 0
    for m in target_meshes:
        vgs = {g.index for g in m.vertex_groups if g.name in bone_names}
        for v in m.data.vertices:
            total += 1
            if any(g.group in vgs and g.weight > 1e-4 for g in v.groups):
                weighted += 1
    ratio = weighted / total if total else 0
    print(f"[transfer] 自动权重覆盖 {weighted}/{total} ({ratio * 100:.1f}%)")

    if ratio < 0.5:
        """热扩散失败，退到 ARMATURE_ENVELOPE。

        包络绑定按骨骼的影响半径算权重，不需要解方程，所以**不挑几何** ——
        代价是过渡没有热扩散自然（关节处可能有轻微折痕）。
        对「idle / walk / 一条普攻」这种需求足够，而全 0 权重是完全不能用。
        """
        print("[transfer] ⚠ 热扩散失败（覆盖率过低），退到 ARMATURE_ENVELOPE")
        for m in target_meshes:
            for g in list(m.vertex_groups):
                m.vertex_groups.remove(g)
            for mod in list(m.modifiers):
                if mod.type == "ARMATURE":
                    m.modifiers.remove(mod)
            m.parent = None
        bpy.ops.object.select_all(action="DESELECT")
        for m in target_meshes:
            m.select_set(True)
        donor_arm.select_set(True)
        bpy.context.view_layer.objects.active = donor_arm
        bpy.ops.object.parent_set(type="ARMATURE_ENVELOPE")

        weighted = 0
        total = 0
        for m in target_meshes:
            vgs = {g.index for g in m.vertex_groups if g.name in bone_names}
            for v in m.data.vertices:
                total += 1
                if any(g.group in vgs and g.weight > 1e-4 for g in v.groups):
                    weighted += 1
        print(f"[transfer] 包络权重覆盖 {weighted}/{total} ({weighted / total * 100:.1f}%)")

    # ── 6b. 兜住没被绑上的顶点 ──
    # Blender 的自动权重按骨骼距离场算，网格上有些点（凹陷内部、离骨骼太远的
    # 装甲尖端）会一个骨骼都沾不到。导出时它会造一根 `neutral_bone` 把这些点
    # 兜住 —— 那根骨不参与任何动画，所以**这些顶点在动画里会钉在原地**。
    # 实测 arena 有 262/51860（0.51%）落进这一类：量级不大，但动起来就是
    # 几片装甲浮在半空，而且不报错，只能靠数出来。
    # 处理办法：把它们并到最近的真骨上。
    rescued = 0
    for m in target_meshes:
        bone_names = {b.name for b in donor_arm.data.bones}
        vgs = {g.name: g.index for g in m.vertex_groups if g.name in bone_names}
        if not vgs:
            continue
        valid_idx = set(vgs.values())
        # 骨骼头尾的世界位置，用来找最近骨
        bone_pts = []
        for b in donor_arm.data.bones:
            head = donor_arm.matrix_world @ b.head_local
            tail = donor_arm.matrix_world @ b.tail_local
            bone_pts.append((b.name, (head + tail) * 0.5))
        for v in m.data.vertices:
            total = sum(g.weight for g in v.groups if g.group in valid_idx)
            if total > 1e-4:
                continue
            p = m.matrix_world @ v.co
            best = min(bone_pts, key=lambda bp: (bp[1] - p).length_squared)
            m.vertex_groups[best[0]].add([v.index], 1.0, "REPLACE")
            rescued += 1
    print(f"[transfer] 补绑了 {rescued} 个没被自动权重覆盖的顶点")

    # ── 7. 导出 ──
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        use_selection=True,
        export_animations=True,
        export_skins=True,
        export_yup=True,
    )
    print(f"[transfer] 写出 {out_path}")


main()
