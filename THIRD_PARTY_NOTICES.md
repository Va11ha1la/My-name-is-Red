# Third-Party Notices

This project vendors source code and offline animation inputs from the following repositories.

## LinearAbiltyCastingThreeJS

- Repository: https://github.com/achrefelouafi/LinearAbiltyCastingThreeJS
- Pinned commit: `f9ba4f91bfa1506b98f5f3cf801b80a975d7dd1a`
- Copyright (c) 2026 mohamedachrefelouafi
- License: MIT (copied to `src/casting/linear/LICENSE`)
- Vendored source: `src/casting/linear/`
- Offline animation inputs: `third_party/casting-source/linear/models/cast1.fbx`, `cast2.fbx`, `cast3.fbx`

The upstream README states that bundled HDR probes and character FBX files retain their original licences. The FBX files above are retained as offline retargeting inputs and are not loaded by the game at runtime. Their derived animation clips are retargeted onto this project's existing mecha skeleton. The upstream character mesh, character texture, idle FBX, and HDR probe are not distributed in the runtime asset tree.

## AvatarCastingAbilitiesThreeJS

- Repository: https://github.com/achrefelouafi/AvatarCastingAbilitiesThreeJS
- Pinned commit: `4f8bb5a03bdb4992fa5c4f6433d724efece00c34`
- Copyright (c) 2026 mohamedachrefelouafi
- License: MIT (copied to `src/casting/avatar/LICENSE`)
- Vendored source: `src/casting/avatar/`

The upstream README states that bundled HDR probes and character FBX files retain their original licences. Those binary assets and the upstream avatar are not distributed with this integration. The casting effects, procedural geometry, shaders, path drawing, and Air Scooter implementation are adapted to the existing mecha character and renderer.

Both MIT licences permit use, modification, and distribution subject to retaining their copyright and permission notices. Vendored files are kept in separate namespaces so project-specific compatibility changes remain auditable against the pinned upstream versions.
