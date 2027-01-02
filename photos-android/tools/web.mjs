// Gom giao diện + model vào app/assets/www.
import { build } from 'esbuild';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'app/assets/www'), nm = path.join(root, 'node_modules');
fs.rmSync(out, { recursive: true, force: true }); for (const d of ['faces', 'ocr']) fs.mkdirSync(path.join(out, d), { recursive: true });
const o = { bundle: true, minify: true, target: 'chrome100', absWorkingDir: root, loader: { '.svg': 'text' }, legalComments: 'none', logLevel: 'warning' };
await build({ ...o, entryPoints: ['web/main.js'], outfile: out + '/app.js', format: 'iife' });
await build({ ...o, entryPoints: ['web/worker.js'], outfile: out + '/worker.js', format: 'iife', conditions: ['onnxruntime-web-use-extern-wasm-not'], external: ['fs', 'path', 'url', 'worker_threads', 'perf_hooks', 'os', 'module', 'node:*'], define: { 'import.meta.url': '"https://appassets.androidplatform.net/worker.js"' } });
const cp = (a, b) => fs.copyFileSync(a, path.join(out, b));
fs.cpSync(root + '/web/font', out + '/font', { recursive: true });
cp(root + '/web/index.html', 'index.html'); cp(root + '/web/app.css', 'app.css'); cp(root + '/web/vocab.txt', 'vocab.txt');
cp(nm + '/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort.wasm');
for (const n of ['ssd_mobilenetv1_model', 'tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model']) for (const e of ['.bin', '-weights_manifest.json']) cp(`${nm}/@vladmandic/face-api/model/${n}${e}`, `faces/${n}${e}`);
cp(nm + '/@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm-simd.wasm', 'faces/tf.wasm');
cp(nm + '/tesseract.js/dist/tesseract.min.js', 'tesseract.js'); cp(nm + '/tesseract.js/dist/worker.min.js', 'ocr/worker.js'); cp(nm + '/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'ocr/core.js');
for (const l of ['vie', 'eng']) fs.writeFileSync(`${out}/ocr/${l}.data`, zlib.gunzipSync(fs.readFileSync(`${nm}/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`)));
console.log('Xong giao diện');
