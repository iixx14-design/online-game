import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wasmoonDist = path.join(root, "node_modules", "wasmoon", "dist");
const vendorDir = path.join(root, "portal-web", "vendor");

await mkdir(vendorDir, { recursive: true });

await build({
  entryPoints: [path.join(wasmoonDist, "index.js")],
  outfile: path.join(vendorDir, "portal-lua.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: ["es2022"],
  minify: true,
  legalComments: "none",
  plugins: [{
    name: "browser-node-module-shim",
    setup(builder) {
      builder.onResolve({ filter: /^module$/ }, () => ({
        path: "portal-node-module-shim",
        namespace: "portal-node-module-shim"
      }));
      builder.onLoad({ filter: /.*/, namespace: "portal-node-module-shim" }, () => ({
        contents: [
          "export function createRequire() {",
          "  return function unavailableNodeRequire() {",
          "    throw new Error('Node.js APIs are not available in the browser Lua runtime.');",
          "  };",
          "}"
        ].join("\n"),
        loader: "js"
      }));
      builder.onResolve({ filter: /^(node:)?url$/ }, () => ({
        path: "url",
        namespace: "portal-node-url-shim"
      }));
      builder.onLoad({ filter: /.*/, namespace: "portal-node-url-shim" }, () => ({
        contents: [
          "export function pathToFileURL(value) {",
          "  return new URL(String(value), 'file:///');",
          "}",
          "export function fileURLToPath(value) {",
          "  return new URL(value).pathname;",
          "}"
        ].join("\n"),
        loader: "js"
      }));
    }
  }]
});

await copyFile(
  path.join(wasmoonDist, "glue.wasm"),
  path.join(vendorDir, "glue.wasm")
);
await copyFile(
  path.join(root, "node_modules", "wasmoon", "LICENSE"),
  path.join(vendorDir, "WASMOON-LICENSE.txt")
);
process.stdout.write("Built the local Portal Lua 5.4 browser runtime.\n");
