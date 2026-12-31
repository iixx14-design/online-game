# Portal avatar asset credits

## Active player characters

| Asset | Source | License | Portal use |
|---|---|---|---|
| Man Base Mesh — rigged Walk/Run | https://grab3d.com/models/characters/man-base-character/ | CC0 1.0 | High-detail textured human base character with its own rigged movement clips |
| Woman Base Mesh — rigged Walk/Run | https://grab3d.com/models/characters/woman-base-character/ | CC0 1.0 | High-detail textured human base character with its own rigged movement clips |

Both player models are CC0 1.0: free for personal and commercial use without attribution. These are high-detail base meshes, not finished game outfits: each is a real-sized human A-pose with a rigged Walk/Run version and embedded PBR textures. Portal restores missing base-colour texture maps from the GLB parser before rendering. Because the source rigs do not include an Idle clip, Portal now blends the model's own Walk clip at a very low rate while idle; it does not retarget a foreign skeleton.

## Optional accessories

| Asset | Source | License | Portal use |
|---|---|---|---|
| Baseball cap, plain | https://www.innerscene.com/tools/library/3d-parts/baseball-cap-plain-72dd756d | CC0 | Optional 3D avatar headwear |
| Travel Fold — on-Ear Headphones | https://www.innerscene.com/tools/library/3d-parts/travel-fold-on-ear-headphones-93b9fe55 | CC0 | Optional 3D avatar headwear |

## Animation and sizing

Portal plays only animation clips embedded in the same character GLB as the skinned mesh. The separate donor skeleton and cross-rig Jump/Wave retargeting have been removed to avoid mismatched bone poses.

The game renderer scales the model to 1.5 world units, frames the avatar preview around the full standing character, and starts the third-person camera closer so the player is easier to see. The normal desktop WebGL 2 view draws up to four nearby realistic characters. WebXR continues to use its lightweight compatibility character renderer.
