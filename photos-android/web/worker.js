// Chạy mọi model ngoài luồng giao diện để cuộn ảnh không bị khựng.
// Worker không tự tải gì: dữ liệu đều do trang chính gửi vào.
import * as faceapi from '@vladmandic/face-api/dist/face-api.esm.js';
import * as ort from 'onnxruntime-web/wasm';
import { createTokenizer } from './tokenizer.js';
import { fingerprint, sharpness } from './pixels.js';

const tf = faceapi.tf;
let tokenizer, imageNet, textNet, faceMode = null;
const MEAN = [0.48145466, 0.4578275, 0.40821073], STD = [0.26862954, 0.26130258, 0.27577711];

async function loadFaceNets(strong) {
  let ok = false;
  tf.setWasmPaths({ 'tfjs-backend-wasm.wasm': location.origin + '/m/tf.wasm', 'tfjs-backend-wasm-simd.wasm': location.origin + '/m/tf.wasm', 'tfjs-backend-wasm-threaded-simd.wasm': location.origin + '/m/tf.wasm' });
  for (const b of ['webgl', 'wasm', 'cpu']) { try { ok = await tf.setBackend(b); } catch { ok = false; } if (ok) break; }
  await tf.ready();
  const N = faceapi.nets, at = location.origin + '/m';
  await (strong ? N.ssdMobilenetv1 : N.tinyFaceDetector).loadFromUri(at);
  await N.faceLandmark68Net.loadFromUri(at);
  await N.faceRecognitionNet.loadFromUri(at);
  faceMode = strong ? 'strong' : 'light';
  return tf.getBackend();
}

async function draw(blob, w, h, sx, sy, sw, sh) {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(blob, sx, sy, sw, sh, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

function unit(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return Float32Array.from(v, (x) => x / s);
}

const handlers = {
  async initFaces({ files, strong }) {
    faceapi.env.setEnv({
      Canvas: OffscreenCanvas, CanvasRenderingContext2D: OffscreenCanvasRenderingContext2D,
      Image: class {}, ImageData, Video: class {}, createCanvasElement: () => new OffscreenCanvas(1, 1),
      createImageElement: () => { throw new Error('Không dùng'); }, createVideoElement: () => { throw new Error('Không dùng'); },
      fetch: (...a) => self.fetch(...a),
    });
    // Thư viện tự fetch model theo tên file; trả về dữ liệu trang chính đã gửi vào.
    const net = self.fetch;
    self.fetch = async (url, o) => { const name = String(url.url || url).split('/').pop(); return files[name] ? new Response(files[name], { headers: { 'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } }) : net(url, o); };
    try { return await loadFaceNets(strong); } finally { self.fetch = net; }
  },
  async initImage({ wasm, model }) {
    ort.env.wasm.numThreads = 1;
    if (wasm) ort.env.wasm.wasmBinary = wasm;
    imageNet = await ort.InferenceSession.create(new Uint8Array(model), { graphOptimizationLevel: 'all', enableCpuMemArena: false });
  },
  async initText({ wasm, model, vocab }) {
    ort.env.wasm.numThreads = 1;
    if (wasm) ort.env.wasm.wasmBinary = wasm;
    tokenizer = createTokenizer(vocab);
    textNet = await ort.InferenceSession.create(new Uint8Array(model), { enableCpuMemArena: false });
  },
  async free({ what }) {
    if (what === 'text') { await textNet?.release(); textNet = null; }
    if (what === 'image') { await imageNet?.release(); imageNet = null; }
  },

  async analyze({ blob, basic, faces, clip, box, parts }) {
    const bmp = await createImageBitmap(blob), out = {};
    const [X, Y, W, H] = box ? [box[0] * bmp.width, box[1] * bmp.height, box[2] * bmp.width, box[3] * bmp.height] : [0, 0, bmp.width, bmp.height];
    try {
      const full = basic || faces ? await draw(bmp, bmp.width, bmp.height, 0, 0, bmp.width, bmp.height) : null;
      if (basic) { out.print = fingerprint(full); out.sharp = sharpness(full); }
      if (faces) out.faces = await findFaces(full);
      if (clip) out.vec = await embedImage(bmp, X, Y, W, H);
      if (parts) { out.parts = []; for (const [x, y, w, h] of parts) out.parts.push(await embedImage(bmp, x * bmp.width, y * bmp.height, w * bmp.width, h * bmp.height)); }
    } finally { bmp.close(); }
    return out;
  },

  async embedText({ texts }) {
    const res = [];
    for (const t of texts) {
      const ids = tokenizer(t), feed = {};
      for (const n of textNet.inputNames)
        feed[n] = new ort.Tensor('int64', BigInt64Array.from(ids, (v) => (n.includes('mask') ? 1n : BigInt(v))), [1, ids.length]);
      const o = await textNet.run(feed);
      res.push(unit((o.text_embeds || o[textNet.outputNames[0]]).data));
    }
    return res;
  },
};

async function findFaces(img) {
  if (!faceMode) throw new Error('Chưa nạp model khuôn mặt');
  const n = img.width * img.height, rgb = new Int32Array(n * 3);
  for (let i = 0; i < n; i++) { rgb[i * 3] = img.data[i * 4]; rgb[i * 3 + 1] = img.data[i * 4 + 1]; rgb[i * 3 + 2] = img.data[i * 4 + 2]; }
  const t = tf.tensor3d(rgb, [img.height, img.width, 3], 'int32');
  try {
    const opt = faceMode === 'strong' ? new faceapi.SsdMobilenetv1Options({ minConfidence: 0.55, maxResults: 30 })
      : new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.55 });
    const found = await faceapi.detectAllFaces(t, opt).withFaceLandmarks().withFaceDescriptors();
    return found.filter(({ detection: { box: b } }) => Math.min(b.width, b.height) >= 28 && b.bottom < img.height * 1.1 && b.right < img.width * 1.1 && b.x > -0.1 * img.width && b.y > -0.1 * img.height).map((f) => {
      const b = f.detection.box;
      return { box: [b.x / img.width, b.y / img.height, b.width / img.width, b.height / img.height], score: f.detection.score, desc: Float32Array.from(f.descriptor) };
    });
  } finally { t.dispose(); }
}

async function embedImage(bmp, x, y, w, h) {
  const S = 224, side = Math.min(w, h);
  const d = (await draw(bmp, S, S, x + (w - side) / 2, y + (h - side) / 2, side, side)).data;
  const a = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) a[c * S * S + i] = (d[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  const o = await imageNet.run({ [imageNet.inputNames[0]]: new ort.Tensor('float32', a, [1, 3, S, S]) });
  return unit((o.image_embeds || o[imageNet.outputNames[0]]).data);
}

// Xếp hàng: mỗi lúc chỉ một việc, để máy yếu không phải giữ nhiều ảnh trong bộ nhớ.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, op, args } }) => {
  queue = queue.then(async () => {
    try { self.postMessage({ id, ok: await handlers[op](args || {}) }); }
    catch (e) { self.postMessage({ id, err: String(e?.message || e) }); }
  });
};
