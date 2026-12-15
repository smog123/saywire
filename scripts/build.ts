// Bundles the in-browser speech worker and its runtime into public/build.
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const out = "public/build";
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["web/speech-worker.js"],
  outfile: `${out}/speech-worker.js`,
  bundle: true, minify: true, format: "esm", target: "es2022", conditions: ["browser"],
  // The plain WebAssembly runtime is half the size of the WebGPU one.
  alias: { "onnxruntime-web/webgpu": "onnxruntime-web/wasm" },
  logLevel: "error",
});
const runtime = "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded";
for (const [from, to] of [
  [`${out}/speech-worker.js`, "speech-worker.js"], [`${runtime}.mjs`, "ort.mjs"], [`${runtime}.wasm`, "ort.wasm"],
] as const) {
  const gz = gzipSync(readFileSync(from));
  writeFileSync(`${out}/${to}.gz`, gz);
  console.log(`${to}: ${(gz.length / 1e6).toFixed(1)} MB`);
}
