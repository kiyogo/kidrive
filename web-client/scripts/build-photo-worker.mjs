// Gom worker tìm ảnh và các model kèm theo vào public/photo-ai. Chạy tự động trước "dev" và "build".
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public/photo-ai");
const at = (p) => path.join(root, "node_modules", p);
// tesseract.js-core là phụ thuộc của tesseract.js, pnpm không đặt nó ở cấp ngoài cùng
const core = path.dirname(createRequire(fs.realpathSync(at("tesseract.js/package.json"))).resolve("tesseract.js-core/package.json"));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: ["photo-worker/worker.js"],
  outfile: path.join(out, "worker.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "chrome100",
  legalComments: "none",
  logLevel: "warning",
  conditions: ["onnxruntime-web-use-extern-wasm-not"],
  external: ["fs", "path", "url", "worker_threads", "perf_hooks", "os", "module", "node:*"],
  define: { "import.meta.url": "self.location.href" },
});
const copy = (from, name) => fs.copyFileSync(from, path.join(out, name));
copy(path.join(root, "photo-worker/vocab.txt"), "vocab.txt");
copy(at("onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"), "ort.wasm");
copy(at("@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm-simd.wasm"), "tf.wasm");
for (const n of ["tiny_face_detector_model", "ssd_mobilenetv1_model", "face_landmark_68_model", "face_recognition_model"])
  for (const e of [".bin", "-weights_manifest.json"]) copy(at(`@vladmandic/face-api/model/${n}${e}`), n + e);
copy(at("tesseract.js/dist/tesseract.min.js"), "tesseract.js");
copy(at("tesseract.js/dist/worker.min.js"), "ocr-worker.js");
copy(path.join(core, "tesseract-core-simd-lstm.wasm.js"), "ocr-core.js");
for (const l of ["vie", "eng"])
  fs.writeFileSync(path.join(out, `${l}.data`), zlib.gunzipSync(fs.readFileSync(at(`@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`))));
