# Portal Studio

Portal Studio is the standalone desktop world editor for Portal. It edits the same versioned `.cpworld` scene format used by the Portal browser player; it does not replace Portal Player or the Portal platform service.

## Run from source

1. Install Node.js 20 or newer.
2. Open a terminal in this folder.
3. Run `npm install`.
4. Run `npm start`.

## Build an installer

- Windows: `npm run pack:win`
- macOS: `npm run pack:mac`
- Linux: `npm run pack:linux`

The editor currently provides object creation (blocks, spheres, cylinders and wedges), per-object colours and materials, selection, transform editing, an interactive WebGL 3D viewport, terrain raise/lower sculpting, scene import/export and a local Playtest window. In the viewport, clicking selects an object, dragging its red/green/blue X/Y/Z handles moves it along that world axis (hold Shift to snap to 0.5-unit increments), left-drag orbits the camera, right-drag pans, the mouse wheel zooms, and double-clicking an object focuses it. The Terrain Sculpt panel raises or lowers the saved heightmap while dragging across the world. Play opens a separate local window using the Portal Player renderer and movement physics, without publishing the project. Scene objects and heightmap terrain are displayed from the same `.cpworld` data used by the browser player. Publishing is connected to the Portal developer API when the hosted Portal origin is configured in the Publish dialog. This project is an initial editor foundation, not a complete engine, asset marketplace or scripting debugger.
