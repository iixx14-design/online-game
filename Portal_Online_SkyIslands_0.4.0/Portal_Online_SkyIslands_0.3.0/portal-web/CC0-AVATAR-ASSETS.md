# Portal CC0 avatar assets

Portal uses these free glTF Binary (GLB) models for its realistic player-avatar renderer.

| Asset | Source | License | Portal use |
|---|---|---|---|
| Man Base Mesh — rigged Walk/Run | https://grab3d.com/models/characters/man-base-character/ | CC0 1.0 | Realistic base character and walk/run animation |
| Woman Base Mesh — rigged Walk/Run | https://grab3d.com/models/characters/woman-base-character/ | CC0 1.0 | Realistic base character and walk/run animation |
| Cozy Villager Doctor — animation donor only | https://grab3d.com/models/characters/cozy-villager-doctor/ | CC0 1.0 | One-shot jump and wave clips retargeted to Portal's human rigs; donor mesh is never shown |
| Baseball cap, plain | https://www.innerscene.com/tools/library/3d-parts/baseball-cap-plain-72dd756d | CC0 | Optional 3D avatar headwear |
| Travel Fold — on-Ear Headphones | https://www.innerscene.com/tools/library/3d-parts/travel-fold-on-ear-headphones-93b9fe55 | CC0 | Optional 3D avatar headphones |

CC0 allows the models to be copied, modified and redistributed without attribution. Portal keeps these source links here as a provenance record even though attribution is not required.

## Delivery and performance

The server downloads only these allowlisted files through `/api/universe/avatars/:asset`. It validates the GLB container, limits the response size, checks that characters have a skin, animation and embedded texture, and caches each file in memory. The browser requests the models from Portal's same-origin route.

The Three.js renderer shares the already-loaded model templates between player instances. Avatar base-colour maps are restored from the GLTF parser when a character material is missing its map; Portal verifies that a decoded texture reaches each high-detail character. A separate CC0 animation donor contributes only one-shot jump and wave clips; its own character mesh is never rendered. Original human-rig walk/run clips remain in place, and the neutral idle pose stays on the human rig rather than being retargeted from another skeleton. The in-game Wave button sends a short, server-whitelisted emote to nearby players. The normal desktop WebGL 2 view draws up to four nearby realistic characters. Saved custom avatar-part IDs no longer force the old procedural body renderer: all players use the rigged human model. The current CC0 headwear choices are cap and headphones; the WebXR path still uses the lightweight renderer for compatibility.

These are independent CC0 community assets. They are not models taken from Grand Theft Auto VI or other proprietary game files.
