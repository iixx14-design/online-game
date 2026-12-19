# Portal Studio

Portal Studio is the standalone desktop world editor for Portal. It edits the same text-based `.cpworld` format used by the Portal browser player; it does not replace Portal Player or the Portal platform service.

## Run from source

1. Install Node.js 20 or newer.
2. Open a terminal in this folder.
3. Run `npm install`.
4. Run `npm start`.

## Build an installer

- Windows: `npm run pack:win`
- macOS: `npm run pack:mac`
- Linux: `npm run pack:linux`

The editor currently provides object creation, selection, transform editing, scene import/export and a WebGL 3D viewport. In the viewport, clicking selects an object, dragging its red/green/blue X/Y/Z handles moves it along that world axis (hold Shift to snap to 0.5-unit increments), left-drag orbits the camera, right-drag pans, the mouse wheel zooms, and double-clicking an object focuses it. Scene objects and heightmap terrain are displayed from the same `.cpworld` data used by the browser player. Publishing is connected to the Portal developer API when the hosted Portal origin is configured in the Publish dialog. This project is an initial editor foundation, not a complete engine, asset marketplace or scripting debugger.
