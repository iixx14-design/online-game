# Portal avatar asset credits

## Active player characters

| Asset | Source | License | Portal use |
|---|---|---|---|
| Casual Man | https://vinish.dev/free-3d-models/people/ | CC BY 4.0 | Finished clothed male character with painted face, fabric textures, and native Idle/Walk/Run clips |
| Casual Woman | https://vinish.dev/free-3d-models/people/ | CC BY 4.0 | Finished clothed female character with painted face, fabric textures, and native Idle/Walk/Run clips |

Required attribution: **“Casual Man” and “Casual Woman” by vinish.dev**, https://vinish.dev/free-3d-models/people/, licensed under **Creative Commons Attribution 4.0 (CC BY 4.0)**. Portal uses the GLB files with their supplied materials and animations.

The models are each a single skinned mesh on a 17-bone humanoid rig. The source lists the Casual Man at 1.79 m and Casual Woman at 1.67 m. Both models include cloth textures, painted faces, and looping Idle, Walk and Run clips.

## Optional animation and accessories

| Asset | Source | License | Portal use |
|---|---|---|---|
| Cozy Villager Doctor | https://grab3d.com/models/characters/cozy-villager-doctor/ | CC0 1.0 | Animation donor only; its mesh is never shown. Only Jump and Wave clips are retargeted onto the player rigs. |
| Baseball cap, plain | https://www.innerscene.com/tools/library/3d-parts/baseball-cap-plain-72dd756d | CC0 | Optional 3D avatar headwear |
| Travel Fold — on-Ear Headphones | https://www.innerscene.com/tools/library/3d-parts/travel-fold-on-ear-headphones-93b9fe55 | CC0 | Optional 3D avatar headwear |

## Delivery and performance

The server downloads allowlisted GLB files through `/api/universe/avatars/:asset`. It validates the GLB signature, size, skinned rig, animation clips and embedded images before serving a player body.

The browser stores avatar model responses in the separate `portal-avatar-models-v1` Cache Storage cache. This cache is intentionally preserved when the normal Portal app-shell cache changes. The male and female body models load together and become usable before optional accessories and extra emotes finish loading.

The normal desktop WebGL 2 view draws up to four nearby realistic characters. WebXR continues to use its lightweight compatibility character renderer.
