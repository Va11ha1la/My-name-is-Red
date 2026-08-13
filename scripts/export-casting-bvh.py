"""Export the active FBX armature action to BVH at the source action frame range.

Blender invocation:
  blender --background --python scripts/export-casting-bvh.py -- input.fbx output.bvh
"""

from pathlib import Path
import sys

import bpy


def args_after_separator():
    return sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def main():
    args = args_after_separator()
    if len(args) != 2:
        raise SystemExit("usage: export-casting-bvh.py <input.fbx> <output.bvh>")

    source = Path(args[0]).resolve()
    target = Path(args[1]).resolve()
    if not source.is_file():
        raise SystemExit(f"missing FBX: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=str(source), use_anim=True)

    armatures = [obj for obj in bpy.context.scene.objects if obj.type == "ARMATURE"]
    if not armatures:
        raise SystemExit(f"no armature imported from {source}")
    armature = max(armatures, key=lambda obj: len(obj.data.bones))

    action = armature.animation_data.action if armature.animation_data else None
    if action is None:
        actions = list(bpy.data.actions)
        if not actions:
            raise SystemExit(f"no animation action imported from {source}")
        action = max(actions, key=lambda candidate: candidate.frame_range[1] - candidate.frame_range[0])
        armature.animation_data_create()
        armature.animation_data.action = action

    frame_start = int(round(action.frame_range[0]))
    frame_end = int(round(action.frame_range[1]))
    scene = bpy.context.scene
    scene.render.fps = 60
    scene.render.fps_base = 1
    scene.frame_start = frame_start
    scene.frame_end = frame_end

    bpy.ops.object.select_all(action="DESELECT")
    armature.hide_set(False)
    armature.hide_viewport = False
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature

    bpy.ops.export_anim.bvh(
        filepath=str(target),
        frame_start=frame_start,
        frame_end=frame_end,
        rotate_mode="NATIVE",
        root_transform_only=False,
    )
    print(
        f"[casting-bvh] {source.name}: action={action.name} "
        f"frames={frame_start}-{frame_end} fps={scene.render.fps} -> {target}"
    )


if __name__ == "__main__":
    main()
