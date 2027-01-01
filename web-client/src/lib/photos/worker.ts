/** Gọi worker tìm ảnh. Trang tải mọi file rồi gửi vào, nên worker không cần quyền mạng hay mã đăng nhập. */
import { api } from "../api";
import { Api } from "../endpoints";

export interface FoundFace { box: number[]; score: number; desc: Float32Array }
export interface Analysis { print?: number[]; sharp?: number; vec?: Float32Array; faces?: FoundFace[] }

interface Job { ok: (v: unknown) => void; no: (e: Error) => void }
let worker: Promise<Worker> | null = null;
let seq = 0;
const jobs = new Map<number, Job>();
const loaded = new Map<string, Promise<unknown>>();

async function asset(name: string): Promise<Response> {
  const res = await fetch(`/photo-ai/${name}`);
  if (!res.ok) throw new Error(`Thiếu file ${name}`);
  return res;
}
const assetBytes = async (name: string) => (await asset(name)).arrayBuffer();
const scriptUrl = (parts: BlobPart[]) => URL.createObjectURL(new Blob(parts, { type: "text/javascript" }));

function reset(reason: string) {
  for (const j of jobs.values()) j.no(new Error(reason));
  jobs.clear();
  loaded.clear();
  worker = null;
}

async function send<T>(op: string, args: object, transfer: Transferable[] = []): Promise<T> {
  worker ??= asset("worker.js").then(async (res) => {
    const w = new Worker(scriptUrl([await res.blob()]));
    w.onmessage = ({ data }) => {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (data.err) job?.no(new Error(data.err));
      else job?.ok(data.ok);
    };
    w.onerror = (e) => reset(e.message || "Worker dừng đột ngột");
    return w;
  });
  worker.catch(() => { worker = null; });
  const w = await worker;
  return new Promise<T>((ok, no) => {
    const id = ++seq;
    jobs.set(id, { ok: ok as Job["ok"], no });
    w.postMessage({ id, op, args }, transfer);
  });
}

function once(key: string, load: () => Promise<unknown>) {
  const now = loaded.get(key) ?? load().catch((e) => { loaded.delete(key); throw e; });
  loaded.set(key, now);
  return now;
}

const model = async (name: string) => (await api.bytes(Api.photoModelFile(name))).arrayBuffer();
// Worker giữ lại bản biên dịch nên gửi thừa chỉ tốn một lần sao chép nhỏ.
const wasm = () => assetBytes("ort.wasm");

export const loadImageModel = () => once("image", async () => send("initImage", { wasm: await wasm(), model: await model("clip-image.onnx") }));
export const loadTextModel = () => once("text", async () => send("initText", { wasm: await wasm(), model: await model("clip-text.onnx"), vocab: await (await asset("vocab.txt")).text() }));
export const loadFaceModel = (strong: boolean) => once("faces", async () => {
  const files: Record<string, ArrayBuffer> = { "tf.wasm": await assetBytes("tf.wasm") };
  for (const n of [strong ? "ssd_mobilenetv1_model" : "tiny_face_detector_model", "face_landmark_68_model", "face_recognition_model"])
    for (const e of [".bin", "-weights_manifest.json"]) files[n + e] = await assetBytes(n + e);
  return send("initFaces", { files, strong });
});

export async function embedText(texts: string[]) {
  await loadTextModel();
  return send<Float32Array[]>("embedText", { texts });
}
export const analyze = (blob: Blob, want: { basic?: boolean; faces?: boolean; clip?: boolean; box?: number[] | null }) => send<Analysis>("analyze", { blob, ...want });
export async function free(what: "image" | "text") {
  if (loaded.delete(what)) await send("free", { what });
}

/* ---- đọc chữ ---- */
interface Ocr { recognize(b: Blob): Promise<{ data: { text: string; confidence: number } }>; terminate(): Promise<unknown> }
declare global { interface Window { Tesseract?: { createWorker(l: string[], oem: number, o: object): Promise<Ocr> } } }
let ocr: Promise<Ocr> | null = null;

const limit = <T,>(p: Promise<T>, seconds: number) =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("Quá thời gian")), seconds * 1000))]);

async function startOcr(): Promise<Ocr> {
  if (!window.Tesseract) {
    await new Promise<void>((ok, no) => {
      const s = Object.assign(document.createElement("script"), { src: "/photo-ai/tesseract.js", onload: () => ok(), onerror: () => no(new Error("Thiếu file tesseract.js")) });
      document.head.append(s);
    });
  }
  const [w, core, vie, eng] = await Promise.all(["ocr-worker.js", "ocr-core.js", "vie.data", "eng.data"].map(assetBytes));
  const lang = (b: ArrayBuffer) => URL.createObjectURL(new Blob([b]));
  // Worker của Tesseract tự fetch file ngôn ngữ; trỏ nó về dữ liệu đã tải.
  const shim = `const F=self.fetch,M={'vie.traineddata':'${lang(vie)}','eng.traineddata':'${lang(eng)}'};self.fetch=(u,o)=>F(M[String(u).split('/').pop()]||u,o);\n`;
  return limit(window.Tesseract!.createWorker(["vie", "eng"], 1, {
    workerPath: scriptUrl([shim, w]), corePath: scriptUrl([core]) + "#core.js",
    langPath: location.origin, gzip: false, workerBlobURL: false, cacheMethod: "none",
  }), 60);
}
export function loadOcr() {
  ocr ??= startOcr().catch((e) => { ocr = null; throw e; });
  return ocr;
}
export async function readText(blob: Blob): Promise<string> {
  const w = await loadOcr();
  const { data } = await limit(w.recognize(blob), 90).catch((e) => { void stopOcr(); throw e; });
  if (data.confidence < 35) return "";
  return data.text.split("\n").map((l) => l.trim()).filter((l) => (l.match(/\p{L}|\p{N}/gu) ?? []).length > 1).join("\n");
}
export async function stopOcr() {
  const w = ocr;
  ocr = null;
  if (w) await (await w).terminate();
}
