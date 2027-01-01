// Thư viện ảnh trong bộ nhớ, lập chỉ mục nền, gom nhóm và tìm kiếm.
import * as db from './db.js';
import * as ai from './ai.js';
import { call, on } from './kd.js';
import { parse, plain } from './query.js';
import { distance } from './pixels.js';
import { nearest, km, PLACES } from './places.js';

export const S = {
  info: null, items: [], byId: new Map(), rec: new Map(), vec: new Map(), faces: new Map(), ents: new Map(), albums: new Map(),
  set: { theme: 'auto', mode: 'auto', faces: false, ocr: 'docs', charge: false, cols: 3, started: false, recent: [] },
  cats: null, job: { state: 'idle', done: 0, total: 0 },
};
const subs = new Set();
export const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
export const emit = (what) => subs.forEach((f) => f(what));
export const strong = () => S.set.mode === 'strong' || (S.set.mode === 'auto' && S.info.ramMb >= 5500 && S.info.cores >= 8 && !S.info.lowRam);
export const isShot = (m) => /screenshot|màn hình/i.test(m.bucket + ' ' + m.name);
export const isVideo = (m) => m.id[0] === 'v';

export const CATS = [
  ['house', 'Nhà, công trình', 'the exterior of a house or a building'], ['beach', 'Biển', 'a beach or the sea'], ['mountain', 'Núi rừng', 'mountains or a forest'],
  ['water', 'Sông hồ', 'a river, lake or waterfall'], ['food', 'Món ăn', 'food on a plate'], ['drink', 'Đồ uống', 'a drink in a cup or glass'], ['dog', 'Chó', 'a dog'], ['cat', 'Mèo', 'a cat'],
  ['flower', 'Hoa', 'flowers'], ['car', 'Xe cộ', 'a car or a motorbike'], ['doc', 'Giấy tờ', 'a document, receipt or page of text'], ['party', 'Tiệc, sinh nhật', 'a birthday party'],
  ['wedding', 'Đám cưới', 'a wedding'], ['baby', 'Em bé', 'a baby'], ['sport', 'Thể thao', 'people playing sports'], ['night', 'Ban đêm', 'a city street at night'],
  ['', '', 'a portrait of a person'], ['', '', 'a screenshot of a phone app'], ['', '', 'a random object indoors'], ['', '', 'a blurry photo of nothing'],
];

export async function saveSet(p) { Object.assign(S.set, p); await db.put('kv', { k: 'set', v: S.set }); emit('set'); }

export async function boot() {
  S.info = await call('info');
  await db.open();
  const [rec, vec, face, ent, album, kv] = await Promise.all(['rec', 'vec', 'face', 'ent', 'album', 'kv'].map(db.all));
  rec.forEach((r) => S.rec.set(r.id, r)); vec.forEach((v) => S.vec.set(v.id, v.e));
  face.forEach((f) => S.faces.set(f.id, f)); ent.forEach((e) => S.ents.set(e.id, e)); album.forEach((a) => S.albums.set(a.id, a));
  const KV = Object.fromEntries(kv.map((x) => [x.k, x.v]));
  Object.assign(S.set, KV.set); S.cats = KV.cats || null;
  // Lần trước app tắt giữa lúc xử lý ảnh này: bỏ qua để không lặp lại sự cố.
  if (KV.busy) { const r = S.rec.get(KV.busy.id); if (r) { r.bad = 1; await db.put('rec', r); } await db.del('kv', 'busy'); }
}

export async function scan() {
  S.info = await call('info');
  if (S.info.access === 'none') { S.items = []; S.byId.clear(); emit('items'); return; }
  const raw = await call('list');
  S.items = raw.map(([id, name, time, size, w, h, mime, bucket, dur, mod]) => ({ id, name, time, size, w, h, mime, bucket, dur, mod })).sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1));
  S.byId = new Map(S.items.map((m) => [m.id, m]));
  const fresh = [], gone = [];
  for (const m of S.items) {
    const r = S.rec.get(m.id), v = m.size + '.' + m.mod;
    if (r && r.v === v) continue;
    if (r) await dropFaces(m.id);
    const n = { id: m.id, v, fav: r?.fav };
    S.rec.set(m.id, n); S.vec.delete(m.id); fresh.push(n);
  }
  // Chỉ dọn chỉ mục khi thấy toàn bộ thư viện; quyền "một số ảnh" làm ảnh tạm biến mất.
  if (S.info.access === 'full') for (const id of S.rec.keys()) if (!S.byId.has(id)) gone.push(id);
  for (const id of gone) { S.rec.delete(id); S.vec.delete(id); await dropFaces(id); }
  emit('items'); // hiện ảnh trước, ghi chỉ mục sau
  await db.batch('rec', fresh, gone); await db.batch('vec', [], [...gone, ...fresh.map((r) => r.id)]);
  kick();
}

async function dropFaces(pid) {
  const ids = [...S.faces.values()].filter((f) => f.pid === pid).map((f) => f.id);
  ids.forEach((i) => S.faces.delete(i));
  await db.batch('face', [], ids);
}

// ---------- Lập chỉ mục ----------
const textWanted = (m, r) => S.set.ocr === 'all' || (S.set.ocr === 'docs' && (isShot(m) || r.cat === 'doc'));
function todo(m) {
  const r = S.rec.get(m.id);
  if (!r || r.bad) return null;
  const t = { basic: !r.p, faces: S.set.faces && !r.f && !isVideo(m), clip: S.info.modelReady && S.cats && !S.vec.has(m.id), text: !isVideo(m) && r.t === undefined && textWanted(m, r), geo: !r.g && !isVideo(m) };
  return t.basic || t.faces || t.clip || t.text || t.geo ? t : null;
}
let running = false, again = false, paused = false, touched = 0;
export const touch = () => { touched = Date.now(); };
on('pause', () => { paused = true; });
on('resume', () => { paused = false; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = (s) => { if (S.job.state !== s) { S.job.state = s; emit('job'); } };
export function setPaused(v) { S.job.user = v; if (!v) kick(); emit('job'); }

export async function kick() {
  if (running) { again = true; return; }
  running = true;
  try {
    do { again = false; await pass(); } while (again);
    await regroup();
  } finally { running = false; state('idle'); }
}

async function pass() {
  const list = S.items.filter(todo);
  S.job.total = list.length; S.job.done = 0;
  if (!list.length) return;
  if (S.info.modelReady && !S.cats) {
    try { await prepareCats(); again = true; return; } catch { S.job.error = 'Máy không đủ bộ nhớ cho tìm kiếm mô tả'; }
  }
  let check = 0;
  const off = {}; // tính năng nào không chạy được thì tắt cho lượt này, ảnh vẫn được xử lý phần còn lại
  for (const m of list) {
    if (again) return;
    while (true) {
      if (S.job.user) { state('paused'); await sleep(500); continue; }
      if (paused) { await sleep(400); continue; }
      if (Date.now() > check) {
        const p = await ai.power(); check = Date.now() + 20000;
        const why = p.temp >= 43 ? 'hot' : !p.plugged && p.level < 20 ? 'battery' : S.set.charge && !p.plugged ? 'charge' : null;
        if (why) { state(why); await sleep(5000); check = 0; if (again) return; continue; }
      }
      if (Date.now() - touched < (strong() ? 250 : 900)) { await sleep(200); continue; }
      break;
    }
    state('run');
    const t = todo(m);
    if (t) await one(m, t, off);
    S.job.done++; emit('job');
    if (!strong()) await sleep(120);
  }
}

async function one(m, t, off) {
  const r = S.rec.get(m.id);
  const ready = async (key, load, msg) => {
    if (!t[key] || off[key]) return false;
    try { await load(); return true; } catch { off[key] = true; S.job.error = msg; return false; }
  };
  await db.put('kv', { k: 'busy', v: { id: m.id } });
  try {
    if (t.geo) { r.g = 1; const ll = await call('location', { id: m.id }).catch(() => null); if (ll) { [r.lat, r.lon] = ll; r.near = nearest(...ll) || undefined; } }
    const faces = await ready('faces', () => ai.loadFaces(strong()), 'Máy không chạy được nhận diện khuôn mặt');
    const clip = await ready('clip', ai.loadImage, 'Máy không đủ bộ nhớ cho tìm kiếm mô tả');
    if (t.basic || faces || clip) {
      const o = await ai.analyze(m.id, strong() ? 800 : 560, { basic: t.basic, faces, clip });
      if (o.print) { r.p = o.print; r.s = o.sharp; }
      if (o.vec) { const e = Int8Array.from(o.vec, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 127)); S.vec.set(m.id, e); await db.put('vec', { id: m.id, e }); r.cat = category(e); }
      if (o.faces && S.set.faces) { r.f = 1; r.n = o.faces.length; for (const f of o.faces) await addFace(m.id, f); }
    }
    t.text = r.t === undefined && !isVideo(m) && textWanted(m, r);
    if (await ready('text', ai.loadOcr, 'Máy không chạy được đọc chữ')) { r.t = await ai.readText(m.id, strong() ? 1800 : 1200); delete r.ht; }
  } catch {
    r.x = (r.x || 0) + 1;
    if (r.x > 1) r.bad = 1; // hỏng hai lần: file lỗi hoặc định dạng lạ
  } finally { await db.put('rec', r); await db.del('kv', 'busy'); }
}

// ---------- Vector ----------
const dotQ = (e, q) => { let s = 0; for (let i = 0; i < e.length; i++) s += e[i] * q[i]; return s / 127; };
const dotE = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return s / (Math.sqrt(x * y) || 1); };
function category(e) {
  const z = S.cats.map((c) => Math.exp(100 * dotQ(e, c))), sum = z.reduce((a, b) => a + b, 0), i = z.indexOf(Math.max(...z));
  return z[i] / sum > 0.45 ? CATS[i][0] : '';
}
export async function prepareCats() {
  S.cats = await ai.embedText(CATS.map((c) => 'a photo of ' + c[2]));
  await db.put('kv', { k: 'cats', v: S.cats });
  if (!strong()) await ai.free('text');
}

// ---------- Người và nhà ----------
const gap = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s); };
const SAME = 0.46;
const newEnt = async (kind) => { const e = { kind, name: '' }; e.id = await db.put('ent', e); S.ents.set(e.id, e); return e; };
async function addFace(pid, f) {
  let best = null, d = SAME;
  const near = new Map();
  for (const o of S.faces.values()) { const g = gap(o.desc, f.desc); if (g < 0.55) { const a = near.get(o.ent) || []; a.push(g); near.set(o.ent, a); } }
  // So với 3 khuôn mặt gần nhất của mỗi người, không tin vào một ảnh duy nhất.
  for (const [ent, a] of near) { a.sort((x, y) => x - y); const k = a.slice(0, 3), v = k.reduce((x, y) => x + y, 0) / k.length; if (v < d && S.ents.has(ent)) { d = v; best = ent; } }
  const rec = { pid, box: f.box, score: f.score, desc: f.desc, ent: best ?? (await newEnt('person')).id };
  rec.id = await db.put('face', rec); S.faces.set(rec.id, rec);
}
const mean = (fs) => { const m = new Float32Array(128); for (const f of fs) for (let i = 0; i < 128; i++) m[i] += f.desc[i] / fs.length; return m; };

export function people(min = 2) {
  const g = new Map();
  for (const f of S.faces.values()) if (S.byId.has(f.pid)) { if (!g.has(f.ent)) g.set(f.ent, []); g.get(f.ent).push(f); }
  const out = [];
  for (const [id, fs] of g) {
    const e = S.ents.get(id); if (!e) continue;
    const ids = [...new Set(fs.map((f) => f.pid))];
    if (ids.length < min && !e.name) continue;
    const cover = fs.reduce((a, b) => (b.score * Math.sqrt(b.box[2] * b.box[3]) > a.score * Math.sqrt(a.box[2] * a.box[3]) ? b : a));
    out.push({ id, name: e.name, kind: 'person', ids: order(ids), cover, faces: fs });
  }
  return out.sort((a, b) => !!b.name - !!a.name || b.ids.length - a.ids.length);
}
export function houses() {
  const g = new Map();
  for (const m of S.items) { const h = S.rec.get(m.id)?.h; if (h) { if (!g.has(h)) g.set(h, []); g.get(h).push(m.id); } }
  return [...g].filter(([id]) => S.ents.has(id)).map(([id, ids]) => ({ id, kind: 'house', name: S.ents.get(id).name, ids })).sort((a, b) => !!b.name - !!a.name || b.ids.length - a.ids.length);
}
const order = (ids) => ids.sort((a, b) => S.byId.get(b).time - S.byId.get(a).time);
export const entity = (id) => people(1).find((e) => e.id === id) || houses().find((e) => e.id === id);
export async function rename(id, name) { const e = S.ents.get(id); e.name = name.trim(); await db.put('ent', e); emit('ents'); }
export async function merge(from, to) {
  const fs = [...S.faces.values()].filter((f) => f.ent === from); fs.forEach((f) => (f.ent = to)); await db.batch('face', fs);
  const rs = [...S.rec.values()].filter((r) => r.h === from); rs.forEach((r) => (r.h = to)); await db.batch('rec', rs);
  const a = S.ents.get(from), b = S.ents.get(to);
  if (a.name && !b.name) { b.name = a.name; await db.put('ent', b); }
  S.ents.delete(from); await db.del('ent', from); emit('ents');
}
export async function detach(entId, pids) {
  const set = new Set(pids), kind = S.ents.get(entId).kind;
  if (kind === 'person') {
    const fs = [...S.faces.values()].filter((f) => f.ent === entId && set.has(f.pid));
    for (const f of fs) f.ent = (await newEnt('person')).id;
    await db.batch('face', fs);
  } else {
    const rs = pids.map((p) => S.rec.get(p)); rs.forEach((r) => { r.h = undefined; r.nh = 1; }); await db.batch('rec', rs);
  }
  emit('ents');
}
/** Cặp có thể là cùng một người nhưng chưa đủ chắc để tự gộp. */
export function maybeSame() {
  const ps = people(2).slice(0, 80).map((p) => ({ p, m: mean(p.faces) })); let best = null, d = 0.5;
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const key = [ps[i].p.id, ps[j].p.id].sort((a, b) => a - b).join('-'), g = gap(ps[i].m, ps[j].m);
    if (g < d && !(S.set.notSame || []).includes(key)) { d = g; best = { a: ps[i].p, b: ps[j].p, key }; }
  }
  return best;
}
export async function wipeFaces() {
  S.faces.clear(); await db.clear('face');
  const es = [...S.ents.values()].filter((e) => e.kind === 'person').map((e) => e.id); es.forEach((i) => S.ents.delete(i)); await db.batch('ent', [], es);
  const rs = [...S.rec.values()].filter((r) => r.f); rs.forEach((r) => { delete r.f; delete r.n; }); await db.batch('rec', rs);
  await saveSet({ faces: false, notSame: [] }); emit('ents');
}

async function regroup() {
  // Nhà: ảnh ngoại cảnh giống nhau, hoặc khá giống và chụp cách nhau dưới 60 m.
  const todoH = S.items.filter((m) => { const r = S.rec.get(m.id); return r?.cat === 'house' && !r.h && !r.nh && S.vec.has(m.id); });
  if (todoH.length) {
    const known = S.items.filter((m) => S.rec.get(m.id)?.h && S.vec.has(m.id)).map((m) => m.id), changed = [];
    for (const m of todoH) {
      const r = S.rec.get(m.id), e = S.vec.get(m.id); let best = null, bs = 0;
      for (const id of known) {
        const o = S.rec.get(id), s = dotE(e, S.vec.get(id)), close = r.lat != null && o.lat != null ? km(r.lat, r.lon, o.lat, o.lon) : null;
        if ((close === null ? s > 0.9 : close < 0.06 ? s > 0.78 : close < 1 && s > 0.93) && s > bs) { bs = s; best = o.h; }
      }
      r.h = best ?? (await newEnt('house')).id; known.push(m.id); changed.push(r);
    }
    await db.batch('rec', changed);
  }
  const used = new Set([...[...S.faces.values()].map((f) => f.ent), ...[...S.rec.values()].map((r) => r.h)]);
  const dead = [...S.ents.values()].filter((e) => !used.has(e.id) && !e.name).map((e) => e.id);
  dead.forEach((i) => S.ents.delete(i)); await db.batch('ent', [], dead);
  await ai.stopOcr(); if (!strong()) await ai.free('image');
  emit('ents');
}

// ---------- Tìm kiếm ----------
export async function search(text) {
  const q = parse(text, { people: people(1), houses: houses(), albums: [...S.albums.values()], places: PLACES.map((p) => p.name) });
  const sets = q.chips.map((c) => {
    if (c.kind === 'person' || c.kind === 'house') { const s = new Set(entity(c.id)?.ids); return (m) => s.has(m.id); }
    if (c.kind === 'album') { const s = new Set(S.albums.get(c.id).ids); return (m) => s.has(m.id); }
    if (c.kind === 'date') return (m) => m.time >= c.from && m.time < c.to;
    if (c.kind === 'place') return (m) => S.rec.get(m.id)?.near === c.id;
    if (c.kind === 'count') return (m) => S.rec.get(m.id)?.n === c.n;
    if (c.kind === 'text') return (m) => hay(m).includes(c.text);
    return c.type === 'video' ? isVideo : c.type === 'fav' ? (m) => S.rec.get(m.id)?.fav : isShot;
  });
  const pool = S.items.filter((m) => sets.every((f) => f(m)));
  const res = { q, ids: pool.map((m) => m.id), needModel: false, ranked: false };
  if (!q.rest) return res;
  const key = plain(q.rest), hits = pool.filter((m) => hay(m).includes(key)).map((m) => m.id);
  res.ids = hits;
  if (!q.en) return res;
  if (!S.info.modelReady) { res.needModel = true; return res; }
  const [a, b] = await ai.embedText(['a photo of ' + q.en, q.en]);
  if (!strong()) { clearTimeout(idle); idle = setTimeout(() => ai.free('text'), 60000); }
  const seen = new Set(hits);
  res.ids = [...hits, ...rank(pool, a.map((v, i) => (v + b[i]) / 2), 0.055).filter((i) => !seen.has(i))]; res.ranked = true;
  return res;
}
let idle;
const hay = (m) => { const r = S.rec.get(m.id); return (r.ht ??= plain(m.name + ' ' + m.bucket + ' ' + (r.t || '').replace(/\s+/g, ' '))); };
/** Giữ các ảnh sát điểm cao nhất và vượt hẳn mức trung bình của thư viện. */
function rank(pool, q, band) {
  const sc = pool.filter((m) => S.vec.has(m.id)).map((m) => [m.id, dotQ(S.vec.get(m.id), q)]).sort((x, y) => y[1] - x[1]);
  if (!sc.length) return [];
  const avg = sc.reduce((s, x) => s + x[1], 0) / sc.length, cut = Math.max(sc[0][1] - band, sc.length > 20 ? avg : -1);
  return sc.filter((x) => x[1] >= cut).slice(0, 300).map((x) => x[0]);
}
export async function similar(id, box) {
  await ai.loadImage();
  const o = await ai.analyze(id, box ? 1400 : 640, { clip: true, box });
  return rank(S.items.filter((m) => m.id !== id), o.vec, 0.22).slice(0, 120);
}

// ---------- Nhóm ảnh ----------
export const ofCat = (c) => S.items.filter((m) => S.rec.get(m.id)?.cat === c).map((m) => m.id);
export function places() {
  const g = new Map();
  for (const m of S.items) { const n = S.rec.get(m.id)?.near; if (n) { if (!g.has(n)) g.set(n, []); g.get(n).push(m.id); } }
  return [...g].map(([name, ids]) => ({ name, ids })).sort((a, b) => b.ids.length - a.ids.length);
}
export function onThisDay(now = new Date()) {
  const g = new Map();
  for (const m of S.items) { const d = new Date(m.time); if (d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() < now.getFullYear() && !isShot(m)) { const y = now.getFullYear() - d.getFullYear(); if (!g.has(y)) g.set(y, []); g.get(y).push(m.id); } }
  return [...g].sort((a, b) => a[0] - b[0]);
}
export function duplicates() {
  const list = S.items.filter((m) => { const p = S.rec.get(m.id)?.p; return p && !isVideo(m) && p.some((x) => x); }), root = list.map((_, i) => i);
  const find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; }, buckets = new Map();
  // Lệch tối đa 6/128 bit thì chắc chắn có ít nhất một trong tám đoạn 16 bit trùng khít.
  list.forEach((m, i) => { const p = S.rec.get(m.id).p; for (let c = 0; c < 8; c++) { const k = c * 65536 + ((p[c >> 1] >>> (c % 2 * 16)) & 65535); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(i); } });
  for (const b of buckets.values()) if (b.length > 1 && b.length < 300) for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
    const i = b[x], j = b[y]; if (find(i) === find(j)) continue;
    const A = list[i], B = list[j], ra = A.w / A.h || 1, rb = B.w / B.h || 1;
    if (Math.abs(ra / rb - 1) > 0.03 || distance(S.rec.get(A.id).p, S.rec.get(B.id).p) > 6) continue;
    const u = S.vec.get(A.id), v = S.vec.get(B.id); if (u && v && dotE(u, v) < 0.93) continue;
    root[find(j)] = find(i);
  }
  const g = new Map(); list.forEach((m, i) => { const r = find(i); if (!g.has(r)) g.set(r, []); g.get(r).push(m); });
  // Bản giữ lại đứng đầu: ưu tiên ảnh yêu thích, rồi nhiều điểm ảnh, rồi dung lượng.
  return [...g.values()].filter((a) => a.length > 1).map((a) => a.sort((x, y) => !!S.rec.get(y.id).fav - !!S.rec.get(x.id).fav || y.w * y.h - x.w * x.h || y.size - x.size).map((m) => m.id));
}
export const blurry = () => S.items.filter((m) => { const r = S.rec.get(m.id); return !isVideo(m) && !isShot(m) && r?.p && r.s < 28; }).map((m) => m.id);
export const bigVideos = () => S.items.filter((m) => isVideo(m) && m.size > 50e6).sort((a, b) => b.size - a.size).map((m) => m.id);
export const oldShots = () => S.items.filter((m) => isShot(m) && Date.now() - m.time > 30 * 864e5).map((m) => m.id);
export const bytes = (ids) => ids.reduce((s, i) => s + (S.byId.get(i)?.size || 0), 0);

// ---------- Thao tác ----------
export async function setFav(ids, v) { const rs = ids.map((i) => S.rec.get(i)); rs.forEach((r) => (r.fav = v ? 1 : undefined)); await db.batch('rec', rs); emit('fav'); }
export async function saveAlbum(a) { if (a.id) await db.put('album', a); else { a.id = await db.put('album', a); } S.albums.set(a.id, a); emit('albums'); }
export async function removeAlbum(id) { S.albums.delete(id); await db.del('album', id); emit('albums'); }
export const albumIds = (a) => a.ids.filter((i) => S.byId.has(i));
export async function readNow(id) { const r = S.rec.get(id); r.t = await ai.readText(id, 2000); delete r.ht; await db.put('rec', r); return r.t; }
export async function resetIndex() {
  const keep = [...S.rec.values()].map((r) => ({ id: r.id, v: r.v, fav: r.fav, h: r.h, nh: r.nh, f: r.f, n: r.n }));
  S.rec = new Map(keep.map((r) => [r.id, r])); S.vec.clear(); await db.clear('vec'); await db.batch('rec', keep); kick();
}
