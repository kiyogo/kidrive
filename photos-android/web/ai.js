// Gọi worker AI và nạp/giải phóng model theo nhu cầu.
import { call } from './kd.js';

let worker, seq = 0;
const jobs = new Map(), loaded = {};
const get = async (u, kind = 'arrayBuffer') => { const r = await fetch(u); if (!r.ok) throw new Error('Không đọc được ' + u); return r[kind](); };

async function send(op, args, transfer = []) {
  if (!worker) worker = get('/worker.js', 'blob').then((b) => {
    const w = new Worker(URL.createObjectURL(new Blob([b], { type: 'text/javascript' })));
    w.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); data.err ? j?.[1](new Error(data.err)) : j?.[0](data.ok); };
    w.onerror = (e) => { for (const j of jobs.values()) j[1](new Error(e.message || 'Worker AI bị dừng')); jobs.clear(); worker = null; for (const k in loaded) delete loaded[k]; };
    return w;
  });
  const w = await worker;
  return new Promise((ok, no) => { jobs.set(++seq, [ok, no]); w.postMessage({ id: seq, op, args }, transfer); });
}
const once = (key, f) => (loaded[key] ||= f().catch((e) => { delete loaded[key]; throw e; }));

let wasmSent = false;
async function wasm() { if (wasmSent) return null; const b = await get('/ort.wasm'); wasmSent = true; return b; }

export const loadFaces = (strong) => once('face' + strong, async () => {
  const names = [strong ? 'ssd_mobilenetv1_model' : 'tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model'], files = { 'tf.wasm': await get('/faces/tf.wasm') };
  for (const n of names) for (const f of [n + '-weights_manifest.json', n + '.bin']) files[f] = await get('/faces/' + f);
  return send('initFaces', { files, strong });
});
export const loadImage = () => once('image', async () => { const model = await get('/model/clip-image.onnx'); return send('initImage', { wasm: await wasm(), model }, [model]); });
export const loadText = () => once('text', async () => { const model = await get('/model/clip-text.onnx'); return send('initText', { wasm: await wasm(), model, vocab: await get('/vocab.txt', 'text') }, [model]); });
export async function free(what) { if (loaded[what]) { delete loaded[what]; await send('free', { what }); } }
export const embedText = async (texts) => { await loadText(); return send('embedText', { texts }); };
export async function analyze(id, side, opt) { return send('analyze', { blob: await get(`/img/${id}?s=${side}`, 'blob'), ...opt }); }

let ocr;
const limit = (p, sec) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('Quá thời gian')), sec * 1000))]);
export const loadOcr = () => (ocr ||= (async () => {
    const [w, core, vie, eng] = await Promise.all([get('/ocr/worker.js', 'blob'), get('/ocr/core.js', 'blob'), get('/ocr/vie.data'), get('/ocr/eng.data')]);
    const url = (d, type = 'text/javascript') => URL.createObjectURL(new Blob(d, { type }));
    // Worker của Tesseract tự fetch file ngôn ngữ; trỏ nó về dữ liệu đã nạp sẵn.
    const shim = `const F=self.fetch,M={'vie.traineddata':'${url([vie], '')}','eng.traineddata':'${url([eng], '')}'};self.fetch=(u,o)=>F(M[String(u).split('/').pop()]||u,o);\n`;
    return limit(window.Tesseract.createWorker(['vie', 'eng'], 1, { workerPath: url([shim, w]), corePath: url([core]) + '#core.js', langPath: location.origin, gzip: false, workerBlobURL: false, cacheMethod: 'none' }), 60);
  })().catch((e) => { ocr = null; throw e; }));
export async function readText(id, side = 1600) {
  const w = await loadOcr(), { data } = await limit(w.recognize(await get(`/img/${id}?s=${side}`, 'blob')), 90).catch((e) => { stopOcr(); throw e; });
  return data.confidence < 35 ? '' : data.text.split('\n').map((l) => l.trim()).filter((l) => (l.match(/\p{L}|\p{N}/gu) || []).length > 1).join('\n');
}
export async function stopOcr() { if (ocr) { const w = await ocr; ocr = null; await w.terminate(); } }
export const power = () => call('power');
