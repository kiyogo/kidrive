"use client";

/**
 * Tìm ảnh: chỉ mục nằm trên máy chủ theo từng tài khoản, việc xem ảnh làm trên
 * thiết bị đang mở trang. Máy khoẻ xử lý một lần, máy yếu chỉ cần tìm.
 */
import { api, ApiError } from "../api";
import { Api } from "../endpoints";
import type { NodeModel } from "../models";
import * as ai from "./worker";
import { inDate, parse, plain } from "./query";
import { score, split } from "./rank";
import { distance } from "./pixels";

/** Một khuôn mặt như lưu trên máy chủ: b khung, s độ chắc, d vector, g nhóm người. */
interface Face { b: number[]; s: number; d: string; g: string }
/** Một dòng chỉ mục. Tên khoá ngắn vì có thể có hàng trăm nghìn dòng. */
interface Row { v: string; p?: number[]; s?: number; e?: string; c?: string; t?: string; f?: 1; faces?: Face[]; h?: string; nh?: 1; bad?: 1 }
interface State { faces?: boolean; text?: "docs" | "all" | "off"; people?: Record<string, string>; houses?: Record<string, string>; notSame?: string[]; cats?: string[] }
export interface ModelStatus { ready: boolean; downloading: boolean; done_bytes: number; failed: boolean }
export interface Group { id: string; kind: "person" | "house"; name: string; ids: string[]; cover: { id: string; box?: number[] } }
export interface Job { running: boolean; done: number; total: number; error: string }
export interface Chip { kind: string; label: string }
export interface SearchResult { ids: string[]; chips: Chip[]; rest: string; unknown: string[]; ranked: boolean; needModel: boolean; waiting: number }

export const CATEGORIES: [string, string, string][] = [
  ["house", "Nhà, công trình", "the exterior of a house or a building"], ["beach", "Biển", "a beach or the sea"], ["mountain", "Núi rừng", "mountains or a forest"],
  ["water", "Sông hồ", "a river, lake or waterfall"], ["food", "Món ăn", "food on a plate"], ["drink", "Đồ uống", "a drink in a cup or glass"], ["dog", "Chó", "a dog"], ["cat", "Mèo", "a cat"],
  ["flower", "Hoa", "flowers"], ["car", "Xe cộ", "a car or a motorbike"], ["doc", "Giấy tờ", "a document, receipt or page of text"], ["party", "Tiệc, sinh nhật", "a birthday party"],
  ["wedding", "Đám cưới", "a wedding"], ["baby", "Em bé", "a baby"], ["sport", "Thể thao", "people playing sports"], ["night", "Ban đêm", "a city street at night"],
  // các nhãn để ảnh không thuộc nhóm nào rơi vào, không hiện ra ngoài
  ["", "", "a portrait of a person"], ["", "", "a screenshot of a phone app"], ["", "", "a random object indoors"], ["", "", "a blurry photo of nothing"],
];
const SAME_FACE = 0.46;

const b64 = (a: ArrayBufferView) => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ""; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const shot = (n: NodeModel) => /screenshot|screen shot|màn hình/i.test(n.name);
const when = (n: NodeModel) => n.taken_at || n.created_at;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

class PhotoStore {
  nodes: NodeModel[] = [];
  byId = new Map<string, NodeModel>();
  state: State = {};
  model: ModelStatus = { ready: false, downloading: false, done_bytes: 0, failed: false };
  job: Job = { running: false, done: 0, total: 0, error: "" };
  ready = false;
  error = "";
  version = 0;
  private rows = new Map<string, Row>();
  private vecs = new Map<string, Int8Array>();
  private faces = new Map<Face, Float32Array>();
  private cats: Float32Array[] | null = null;
  private subs = new Set<() => void>();
  private stopFlag = false;
  private loading: Promise<void> | null = null;
  private cache = new Map<string, unknown>();
  private owner = "";

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  snapshot = () => this.version;
  private emit(structural = true) { this.version++; if (structural) this.cache.clear(); this.subs.forEach((f) => f()); }
  private memo<T>(key: string, make: () => T): T { if (!this.cache.has(key)) this.cache.set(key, make()); return this.cache.get(key) as T; }

  /** Máy có đủ sức để xử lý ảnh mà không làm người dùng khó chịu hay không. */
  get strong() {
    if (typeof navigator === "undefined") return false;
    return ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) >= 8 && navigator.hardwareConcurrency >= 8 && !/Mobi|Android/i.test(navigator.userAgent);
  }

  load(userId: string) {
    const key = api.server + userId;
    if (key !== this.owner) { this.stop(); this.owner = key; this.rows.clear(); this.vecs.clear(); this.faces.clear(); this.nodes = []; this.byId.clear(); this.cats = null; this.state = {}; this.ready = false; this.loading = null; this.emit(); }
    this.loading ??= this.fetchAll().catch((e) => { this.error = e instanceof Error ? e.message : String(e); this.emit(); }).finally(() => { this.loading = null; });
    return this.loading;
  }

  private async fetchAll() {
    const [state, model] = await Promise.all([api.get<State>(Api.photoState), api.get<ModelStatus>(Api.photoModel)]);
    this.state = state ?? {}; this.model = model;
    this.cats = this.state.cats?.length === CATEGORIES.length ? this.state.cats.map((s) => new Float32Array(unb64(s).buffer)) : null;

    const nodes: NodeModel[] = [];
    for (let offset = 0; ;) {
      const page = await api.get<{ nodes: NodeModel[]; has_more?: boolean; next_offset?: number }>(Api.nodes, { filter: "image", sort: "taken", order: "desc", limit: 1000, offset });
      nodes.push(...(page.nodes ?? []).filter((n) => n.type === "file" && n.mime_type?.startsWith("image/")));
      if (!page.has_more || !page.nodes?.length) break;
      offset = page.next_offset ?? offset + page.nodes.length;
    }
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.nodes = [...this.byId.values()].sort((a, b) => when(b) - when(a));

    for (let after = ""; ;) {
      const page = await api.get<{ items: { node_id: string; data: Row }[]; has_more: boolean }>(Api.photoIndex, { after, limit: 1000 });
      for (const i of page.items) this.keep(i.node_id, i.data);
      if (!page.has_more) break;
      after = page.items[page.items.length - 1].node_id;
    }
    const gone = [...this.rows.keys()].filter((id) => !this.byId.has(id));
    gone.forEach((id) => this.drop(id));
    // Thư viện rỗng có thể do ổ đĩa đang rút ra, đừng xoá công sức đã làm.
    if (nodes.length) for (let i = 0; i < gone.length; i += 500) await api.put(Api.photoIndex, { remove: gone.slice(i, i + 500) });
    this.ready = true; this.error = "";
    this.emit();
  }

  private keep(id: string, r: Row) {
    this.drop(id);
    this.rows.set(id, r);
    if (r.e) this.vecs.set(id, new Int8Array(unb64(r.e).buffer));
    r.faces?.forEach((f) => this.faces.set(f, new Float32Array(unb64(f.d).buffer)));
  }
  private drop(id: string) { this.rows.get(id)?.faces?.forEach((f) => this.faces.delete(f)); this.rows.delete(id); this.vecs.delete(id); }
  private async push(ids: string[]) { for (let i = 0; i < ids.length; i += 20) await api.put(Api.photoIndex, { items: ids.slice(i, i + 20).map((id) => ({ node_id: id, data: this.rows.get(id) })) }); }
  async saveState(p: State) { this.state = { ...this.state, ...p }; this.emit(); await api.put(Api.photoState, this.state); }

  /* ---- xử lý ảnh ---- */
  private stamp = (n: NodeModel) => `${n.size_bytes}.${n.updated_at}`;
  private wantsText(n: NodeModel, r?: Row) { const m = this.state.text ?? "docs"; return m === "all" || (m === "docs" && (shot(n) || r?.c === "doc")); }
  private needs(n: NodeModel) {
    const r = this.rows.get(n.id);
    if (!r || r.v !== this.stamp(n)) return true;
    return !r.bad && (!r.p || (!!this.state.faces && !r.f) || (this.model.ready && !r.e) || (r.t === undefined && this.wantsText(n, r)));
  }
  get pending() { return this.memo("pending", () => this.nodes.filter((n) => this.needs(n)).length); }
  stop() { this.stopFlag = true; }

  async start() {
    if (this.job.running) return;
    this.stopFlag = false;
    const todo = this.nodes.filter((n) => this.needs(n));
    this.job = { running: true, done: 0, total: todo.length, error: "" }; this.emit();
    const off = new Set<string>();
    const able = async (what: string, load: () => Promise<unknown>, message: string) => {
      if (off.has(what)) return false;
      try { await load(); return true; } catch { off.add(what); this.job.error = message; return false; }
    };
    let dirty: string[] = [];
    const flush = async () => { const ids = dirty; dirty = []; try { await this.push(ids); } catch (e) { ids.forEach((id) => this.drop(id)); throw e; } };
    try {
      if (this.model.ready && !this.cats && await able("text", ai.loadTextModel, "Không đủ bộ nhớ cho tìm bằng mô tả")) {
        this.cats = await ai.embedText(CATEGORIES.map((c) => "a photo of " + c[2]));
        await this.saveState({ cats: this.cats.map(b64) });
      }
      for (const n of todo) {
        if (this.stopFlag) break;
        const old = this.rows.get(n.id), same = old?.v === this.stamp(n);
        const r: Row = same ? { ...old } : { v: this.stamp(n) };
        try {
          const clip = this.model.ready && !r.e && !!this.cats && await able("clip", ai.loadImageModel, "Không đủ bộ nhớ cho tìm bằng mô tả");
          const faces = !!this.state.faces && !r.f && await able("faces", () => ai.loadFaceModel(this.strong), "Trình duyệt không chạy được nhận diện khuôn mặt");
          if (!r.p || clip || faces) {
            const blob = await (await api.bytes(Api.thumbnail(n.id))).blob();
            const a = await ai.analyze(blob, { basic: !r.p, clip, faces });
            if (a.print) { r.p = a.print; r.s = a.sharp; }
            if (a.vec) { const q = Int8Array.from(a.vec, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 127)); r.e = b64(q); r.c = this.category(q); }
            if (a.faces) { r.f = 1; r.faces = a.faces.map((f) => ({ b: f.box.map((x) => +x.toFixed(4)), s: +f.score.toFixed(3), d: b64(f.desc), g: this.groupFor(f.desc) })); }
          }
          if (r.t === undefined && this.wantsText(n, r) && await able("ocr", ai.loadOcr, "Trình duyệt không đọc được chữ trong ảnh")) {
            // Chữ nhỏ cần ảnh gốc; ảnh quá lớn hoặc trình duyệt không mở được thì dùng ảnh thu nhỏ.
            const big = n.size_bytes < 20e6 && /jpe?g|png|webp/.test(n.mime_type);
            r.t = await ai.readText(await (await api.bytes(big ? Api.download(n.id) : Api.thumbnail(n.id))).blob());
          }
        } catch (e) {
          // Mất mạng, hết phiên hay máy chủ quá tải: dừng lại, đừng đánh dấu ảnh là hỏng.
          if (e instanceof TypeError || (e instanceof ApiError && e.status !== 404)) throw e;
          r.bad = 1;
        }
        this.keep(n.id, r); dirty.push(n.id);
        this.job.done++;
        if (dirty.length >= 10) { await flush(); this.emit(); } else this.emit(false);
        await pause(this.strong ? 0 : 80);
      }
      await flush();
      await this.groupHouses();
    } catch (e) {
      this.job.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.job = { ...this.job, running: false };
      void ai.stopOcr();
      if (!this.strong) void ai.free("image");
      this.emit();
    }
  }

  private category(e: Int8Array) {
    const z = this.cats!.map((c) => Math.exp(100 * dot(e, c))), i = z.indexOf(Math.max(...z));
    return z[i] / z.reduce((a, b) => a + b, 0) > 0.45 ? CATEGORIES[i][0] : "";
  }
  private groupFor(d: Float32Array) {
    const near = new Map<string, number[]>();
    for (const [f, o] of this.faces) { const g = gap(d, o); if (g < 0.55) near.set(f.g, [...(near.get(f.g) ?? []), g]); }
    let best = "", low = SAME_FACE;
    // Lấy trung bình 3 khuôn mặt gần nhất, không tin vào một ảnh duy nhất.
    for (const [g, all] of near) { const k = all.sort((a, b) => a - b).slice(0, 3), m = k.reduce((a, b) => a + b, 0) / k.length; if (m < low) { low = m; best = g; } }
    return best || newId();
  }
  private async groupHouses() {
    const known = [...this.rows].filter(([id, r]) => r.h && this.vecs.has(id)).map(([id]) => id), changed: string[] = [];
    for (const [id, r] of this.rows) {
      if (r.c !== "house" || r.h || r.nh || !this.vecs.has(id)) continue;
      let best = "", top = 0.9;
      for (const k of known) { const s = cosine(this.vecs.get(id)!, this.vecs.get(k)!); if (s > top) { top = s; best = this.rows.get(k)!.h!; } }
      r.h = best || newId(); known.push(id); changed.push(id);
    }
    await this.push(changed);
  }

  /* ---- nhóm ---- */
  get people(): Group[] {
    return this.memo("people", () => {
      const g = new Map<string, { id: string; f: Face }[]>();
      for (const [id, r] of this.rows) r.faces?.forEach((f) => g.set(f.g, [...(g.get(f.g) ?? []), { id, f }]));
      const size = (x: Face) => x.s * Math.sqrt(x.b[2] * x.b[3]);
      return byName([...g].map(([id, list]) => { const c = list.reduce((a, b) => (size(b.f) > size(a.f) ? b : a)); return { id, kind: "person" as const, name: this.state.people?.[id] ?? "", ids: this.order(list.map((x) => x.id)), cover: { id: c.id, box: c.f.b } }; }));
    });
  }
  get houses(): Group[] {
    return this.memo("houses", () => {
      const g = new Map<string, string[]>();
      for (const [id, r] of this.rows) if (r.h) g.set(r.h, [...(g.get(r.h) ?? []), id]);
      return byName([...g].map(([id, list]) => { const ids = this.order(list); return { id, kind: "house" as const, name: this.state.houses?.[id] ?? "", ids, cover: { id: ids[0] } }; }));
    });
  }
  private order = (ids: string[]) => [...new Set(ids)].filter((i) => this.byId.has(i)).sort((a, b) => when(this.byId.get(b)!) - when(this.byId.get(a)!));
  group = (id: string) => this.people.find((g) => g.id === id) ?? this.houses.find((g) => g.id === id);
  inCategory(c: string) { return this.memo("cat" + c, () => this.nodes.filter((n) => this.rows.get(n.id)?.c === c).map((n) => n.id)); }
  textOf = (id: string) => this.rows.get(id)?.t ?? "";

  async rename(g: Group, name: string) { const k = g.kind === "person" ? "people" : "houses"; await this.saveState({ [k]: { ...this.state[k], [g.id]: name.trim() } }); }
  async merge(from: Group, to: Group) {
    const changed = from.ids;
    for (const id of changed) { const r = this.rows.get(id)!; if (from.kind === "person") r.faces?.forEach((f) => { if (f.g === from.id) f.g = to.id; }); else r.h = to.id; }
    this.emit(); await this.push(changed);
    const k = from.kind === "person" ? "people" : "houses", names = { ...this.state[k] };
    if (!names[to.id] && from.name) names[to.id] = from.name;
    delete names[from.id]; await this.saveState({ [k]: names });
  }
  async detach(g: Group, id: string) {
    const r = this.rows.get(id)!;
    if (g.kind === "person") r.faces?.forEach((f) => { if (f.g === g.id) f.g = newId(); }); else { delete r.h; r.nh = 1; }
    this.emit(); await this.push([id]);
  }
  /** Hai nhóm có thể là một người nhưng chưa đủ chắc để tự gộp. */
  get maybeSame(): { a: Group; b: Group; key: string } | null {
    return this.memo("same", () => {
      const list = this.people.filter((p) => p.ids.length > 1).slice(0, 80).map((p) => { const m = new Float32Array(128); let n = 0; for (const [f, d] of this.faces) if (f.g === p.id) { n++; for (let i = 0; i < 128; i++) m[i] += d[i]; } return { p, m: m.map((x) => x / n) }; });
      let best = null, low = 0.5;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const key = [list[i].p.id, list[j].p.id].sort().join("-"), d = gap(list[i].m, list[j].m); if (d < low && !this.state.notSame?.includes(key)) { low = d; best = { a: list[i].p, b: list[j].p, key }; } }
      return best;
    });
  }
  async forgetFaces() {
    this.stop(); while (this.job.running) await pause(100);
    await api.del(Api.photoFaces);
    for (const r of this.rows.values()) { delete r.faces; delete r.f; }
    this.faces.clear(); this.state = { ...this.state, faces: false, people: undefined, notSame: undefined }; this.emit();
  }

  /* ---- tìm ---- */
  async search(text: string): Promise<SearchResult> {
    const q = parse(text, { people: this.people, houses: this.houses, albums: [], places: [], now: new Date() });
    const tests = q.chips.map((c): ((n: NodeModel) => boolean) => {
      if (c.kind === "person" || c.kind === "house") { const s = new Set(this.group(c.id!)?.ids); return (n) => s.has(n.id); }
      if (c.kind === "date") return (n) => inDate(c, when(n));
      if (c.kind === "count") return (n) => { const r = this.rows.get(n.id); return !!r?.f && (r.faces?.length ?? 0) === c.n; };
      if (c.kind === "text") return (n) => this.hay(n).includes(c.text!);
      if (c.type === "tall" || c.type === "wide" || c.type === "pano") return (n) => {
        const a = (n.image_width ?? 0) / (n.image_height || Infinity);
        return !!a && (c.type === "tall" ? a < 0.9 : c.type === "wide" ? a > 1.1 : Math.max(a, 1 / a) > 2 && !shot(n));
      };
      return c.type === "fav" ? (n) => !!n.starred : c.type === "screenshot" ? shot : () => false;
    });
    const pool = this.nodes.filter((n) => tests.every((f) => f(n)));
    const out: SearchResult = { ids: pool.map((n) => n.id), chips: q.chips, rest: q.rest, unknown: q.unknown, ranked: false, needModel: false, waiting: 0 };
    if (!q.rest && !q.not.length) return out;
    const key = plain(q.rest), hits = key ? pool.filter((n) => this.hay(n).includes(key)).map((n) => n.id) : [];
    out.ids = hits;
    if (!q.alts.length && !q.not.length) return out;
    if (!this.model.ready) return { ...out, needModel: true };
    const phrases = [...new Set([...q.alts.flatMap((x) => [x.en, ...x.concepts]), ...q.not])], raw = await ai.embedText(phrases.flatMap((t) => ["a photo of " + t, t]));
    const vec = (t: string) => { const i = phrases.indexOf(t) * 2; return raw[i].map((v, k) => (v + raw[i + 1][k]) / 2); }, seen = new Set(hits);
    const { top, more } = split(score(pool.filter((n) => this.vecs.has(n.id)).map((n) => ({ id: n.id, e: this.vecs.get(n.id)! })), {
      alts: q.alts.map((x) => ({ full: vec(x.en), concepts: x.concepts.map(vec) })), not: q.not.map(vec), base: this.cats ?? [],
    }));
    out.ids = [...hits, ...[...top, ...more].map((x) => x.id).filter((i) => !seen.has(i))];
    return { ...out, ranked: true, waiting: this.nodes.length - this.vecs.size };
  }
  private hay(n: NodeModel) { return this.memo("hay" + n.id, () => plain(`${n.name} ${this.textOf(n.id).replace(/\s+/g, " ")}`)); }
  /** Giữ ảnh sát điểm cao nhất và vượt mức trung bình của thư viện. */
  private rank(pool: NodeModel[], q: Float32Array, band: number) {
    const all = pool.filter((n) => this.vecs.has(n.id)).map((n) => ({ id: n.id, s: dot(this.vecs.get(n.id)!, q) })).sort((a, b) => b.s - a.s);
    if (!all.length) return [];
    const mean = all.reduce((s, x) => s + x.s, 0) / all.length, cut = Math.max(all[0].s - band, all.length > 20 ? mean : -1);
    return all.filter((x) => x.s >= cut).slice(0, 300).map((x) => x.id);
  }
  async similar(id: string, box?: number[] | null) {
    await ai.loadImageModel();
    const n = this.byId.get(id)!, big = box && n.size_bytes < 20e6 && /jpe?g|png|webp/.test(n.mime_type);
    const a = await ai.analyze(await (await api.bytes(big ? Api.download(id) : Api.thumbnail(id))).blob(), { clip: true, box });
    return this.rank(this.nodes.filter((x) => x.id !== id), a.vec!, 0.22).slice(0, 120);
  }

  /* ---- dọn dẹp ---- */
  get duplicates(): string[][] {
    return this.memo("dup", () => {
      const list = this.nodes.filter((n) => this.rows.get(n.id)?.p?.some((x) => x)), root = list.map((_, i) => i), print = (i: number) => this.rows.get(list[i].id)!.p!;
      const find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
      const near = new Map<number, number[]>();
      // Lệch tối đa 6/128 bit thì chắc chắn có ít nhất một trong tám đoạn 16 bit trùng khít.
      list.forEach((_, i) => { for (let c = 0; c < 8; c++) { const k = c * 65536 + ((print(i)[c >> 1] >>> ((c % 2) * 16)) & 65535); near.set(k, [...(near.get(k) ?? []), i]); } });
      for (const b of near.values()) if (b.length > 1 && b.length < 300) for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
        const i = b[x], j = b[y]; if (find(i) === find(j) || distance(print(i), print(j)) > 6) continue;
        const u = this.vecs.get(list[i].id), v = this.vecs.get(list[j].id); if (u && v && cosine(u, v) < 0.93) continue;
        root[find(j)] = find(i);
      }
      const g = new Map<number, NodeModel[]>(); list.forEach((n, i) => g.set(find(i), [...(g.get(find(i)) ?? []), n]));
      const px = (n: NodeModel) => (n.image_width ?? 0) * (n.image_height ?? 0);
      return [...g.values()].filter((a) => a.length > 1).map((a) => a.sort((x, y) => Number(!!y.starred) - Number(!!x.starred) || px(y) - px(x) || y.size_bytes - x.size_bytes).map((n) => n.id));
    });
  }
  get blurry() { return this.memo("blur", () => this.nodes.filter((n) => { const r = this.rows.get(n.id); return !shot(n) && r?.s !== undefined && r.s < 28; }).map((n) => n.id)); }
  async trash(ids: string[]) {
    for (const id of ids) { await api.del(Api.node(id)); this.byId.delete(id); this.drop(id); }
    this.nodes = this.nodes.filter((n) => this.byId.has(n.id)); this.emit();
    await api.put(Api.photoIndex, { remove: ids });
  }

  async fetchModel() {
    this.model = await api.post<ModelStatus>(Api.photoModel, {}); this.emit();
    while (this.model.downloading) { await pause(1500); this.model = await api.get<ModelStatus>(Api.photoModel); this.emit(); }
  }
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const byName = (g: Group[]) => g.filter((x) => x.ids.length).sort((a, b) => Number(!!b.name) - Number(!!a.name) || b.ids.length - a.ids.length);
const dot = (e: Int8Array, q: Float32Array) => { let s = 0; for (let i = 0; i < e.length; i++) s += e[i] * q[i]; return s / 127; };
const cosine = (a: Int8Array, b: Int8Array) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return s / (Math.sqrt(x * y) || 1); };
const gap = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s); };

export const photos = new PhotoStore();
