# Portal VR H1

Portal VR is an immersive mode of the existing Portal Player. It does not create separate VR accounts, worlds, inventories, progression, or multiplayer servers.

## Current implementation

- Uses WebXR `immersive-vr` with a `local-floor` reference space (and a `local` fallback).
- Uses the existing Portal WebGL game renderer and scene, with per-eye projection and view transforms from the headset.
- Keeps the existing multiplayer room and server-state updates active.
- Reads standard WebXR controller gamepads and displays tracked controller models in-world.
- Supports thumbstick locomotion, snap turning, jumping, and contextual actions.

## Controller layout

- Left thumbstick: move.
- Right thumbstick: 30-degree snap turn.
- A / X: jump.
- B / Y: open the Portal planetary atlas.
- Right trigger: contextual action (vehicle / cache / orange Portal action, depending on the world).
- Left trigger: secondary action (build step / blue Portal action, depending on the world).

## H1 runtime requirement

The standalone H1 browser/runtime must expose the standard WebXR `navigator.xr` API, support `immersive-vr`, provide a `local-floor` or `local` reference space, and expose its motion controllers through `XRInputSource.gamepad`. Portal is served over HTTPS, which is required by normal browser WebXR security rules.

### H1 Alpha phone bridge

Portal Player can temporarily supply relative phone orientation to the existing game through three local WebView events:

- `portal:h1-motion-start` captures the current player yaw and pitch as the neutral view.
- `portal:h1-motion` carries relative yaw, pitch and roll in radians.
- `portal:h1-motion-stop` disables the phone-look mode.

The current game applies yaw and pitch to the existing first-person camera and preserves the same player, world and multiplayer session. The phone bridge is a **monoscopic rotational head-look prototype**. It does not create stereo views, lens correction, positional tracking or controller tracking. Those remain part of the standalone WebXR H1 runtime.

This is the low-cost software-development path: validate motion input on an existing iPhone before buying or fabricating H1 hardware. A future H1 device runtime can supply WebXR without creating a separate Portal game client.

## First test

1. Open Portal in the H1 browser.
2. Enter a Portal world (Portal Plaza is the preferred first test).
3. Select **H1 VR** in the in-game toolbar.
4. Confirm the world appears in stereo, head movement changes the view, and both controllers move and interact.
5. Join a multiplayer server and confirm desktop players and H1 players share the same room.
