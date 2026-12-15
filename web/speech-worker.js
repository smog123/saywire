// Turns speech into text inside the browser, so recordings never leave the device.
import { env, pipeline } from "@huggingface/transformers";

env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL("/build/ort.mjs", location.origin).href,
  wasm: new URL("/build/ort.wasm", location.origin).href,
};

env.useWasmCache = false; // it loads code from blob: addresses, which our security policy blocks

let model;
const files = new Map();

function onProgress({ status, file, loaded, total }) {
  if (status !== "progress" || !total) return;
  files.set(file, { loaded, total });
  let done = 0;
  let size = 0;
  for (const f of files.values()) { done += f.loaded; size += f.total; }
  // Small files finish first, so wait for a big one before showing a percentage.
  if (size > 5_000_000) postMessage({ progress: Math.round((done / size) * 100) });
}

self.onmessage = async ({ data }) => {
  try {
    model ??= await pipeline("automatic-speech-recognition", "onnx-community/whisper-base.en",
      { dtype: "q8", device: "wasm", progress_callback: onProgress });
    postMessage({ ready: true });
    const { text } = await model(data);
    postMessage({ text: text.replace(/\[[^\]]*\]|\([^)]*\)/g, "").trim() });
  } catch (error) {
    postMessage({ error: String(error?.message ?? error) });
  }
};
