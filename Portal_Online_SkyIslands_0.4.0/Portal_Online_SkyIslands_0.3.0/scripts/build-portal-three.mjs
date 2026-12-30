import { build } from "esbuild";
import { cp, copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendorDir = path.join(root, "portal-web", "vendor");
const threeRoot = path.join(root, "node_modules", "three");
const basisSource = path.join(threeRoot, "examples", "jsm", "libs", "basis");
const basisTarget = path.join(vendorDir, "basis");

await mkdir(vendorDir, { recursive: true });
await build({
  entryPoints: [path.join(root, "scripts", "portal-three-entry.js")],
  outfile: path.join(vendorDir, "portal-three.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: ["es2022"],
  minify: true,
  legalComments: "none"
});
await rm(basisTarget, { recursive: true, force: true });
await cp(basisSource, basisTarget, { recursive: true });
await copyFile(path.join(threeRoot, "LICENSE"), path.join(vendorDir, "THREE-LICENSE.txt"));
process.stdout.write("Built Portal's same-origin Three.js, glTF, Meshopt and KTX2 modules.\n");
