// Thư viện ảnh trong bộ nhớ, lập chỉ mục nền, gom nhóm và tìm kiếm.
import * as db from './db.js';
import * as ai from './ai.js';
import { call, on } from './kd.js';
import { parse, plain, inDate, suggest, vocabulary } from './query.js';
import * as R from './rank.js';
import { distance } from './pixels.js';
import { nearest, km, PLACES } from './places.js';

export const S = {
  info: null, items: [], byId: new Map(), rec: new Map(), vec: new Map(), faces: new Map(), ents: new Map(), albums: new Map(),
  set: { theme: 'auto', mode: 'auto', faces: false, ocr: 'docs', charge: false, cols: 3, started: false, recent: [], deep: true },
  cats: null, texts: new Map(), learned: new Map(), job: { state: 'idle', done: 0, total: 0 },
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
  S.texts = new Map(KV.texts || []); S.learned = new Map(KV.learned || []);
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
    do { again = false; await pass(); if (!again) await regroup(); if (!again) await closer(); } while (again);
  } finally { running = false; state('idle'); }
}

let check = 0;
/** Chờ tới lúc nên làm việc: không nóng máy, còn pin, người dùng không đang vuốt. */
async function calm() {
  while (true) {
    if (again) return false;
    if (S.job.user) { state('paused'); await sleep(500); continue; }
    if (paused) { await sleep(400); continue; }
    if (Date.now() > check) {
      const p = await ai.power(); check = Date.now() + 20000;
      const why = p.temp >= 43 ? 'hot' : !p.plugged && p.level < 20 ? 'battery' : S.set.charge && !p.plugged ? 'charge' : null;
      if (why) { state(why); await sleep(5000); check = 0; continue; }
    }
    if (Date.now() - touched < (strong() ? 250 : 900)) { await sleep(200); continue; }
    return true;
  }
}

async function pass() {
  const list = S.items.filter(todo);
  S.job.total = list.length; S.job.done = 0;
  if (!list.length) return;
  if (S.info.modelReady && !S.cats) {
    try { await prepareCats(); again = true; return; } catch { S.job.error = 'Máy không đủ bộ nhớ cho tìm kiếm mô tả'; }
  }
  const off = {}; // tính năng nào không chạy được thì tắt cho lượt này, ảnh vẫn được xử lý phần còn lại
  for (const m of list) {
    if (again) return;
    if (!(await calm())) return;
    state('run');
    const t = todo(m);
    if (t) await one(m, t, off);
    S.job.done++; emit('job');
    if (!strong()) await sleep(120);
  }
}

/**
 * Lượt hai: xem thêm từng phần của ảnh, để thấy thứ nằm ở rìa hoặc nhỏ.
 * Chạy sau cùng nên tìm kiếm dùng được ngay từ lượt đầu. Máy yếu chỉ làm khi cắm sạc.
 */
async function closer() {
  if (!S.set.deep || !S.info.modelReady) return;
  const level = strong() ? 3 : 2, list = S.items.filter((m) => S.vec.has(m.id) && (S.rec.get(m.id).k || 1) < level && m.w && m.h);
  if (!list.length || (!strong() && !(await ai.power()).plugged)) return;
  S.job.total = list.length; S.job.done = 0; S.job.deep = true;
  try {
    await ai.loadImage();
    for (const m of list) {
      if (!(await calm())) return;
      state('run');
      const r = S.rec.get(m.id), parts = R.tiles(m.w, m.h, level === 3);
      try {
        if (parts.length) {
          const { parts: vs } = await ai.analyze(m.id, strong() ? 800 : 448, { parts }), e = new Int8Array(R.DIM * (1 + vs.length));
          e.set(S.vec.get(m.id).subarray(0, R.DIM)); vs.forEach((v, i) => e.set(toInt8(v), R.DIM * (i + 1)));
          S.vec.set(m.id, e); await db.put('vec', { id: m.id, e });
        }
        r.k = level; await db.put('rec', r);
      } catch { r.k = level; }
      S.job.done++; emit('job');
      if (!strong()) await sleep(150);
    }
  } catch { S.job.error = 'Máy không đủ bộ nhớ để xem kỹ từng phần ảnh'; } finally { S.job.deep = false; if (!strong()) await ai.free('image'); }
}
const toInt8 = (v) => Int8Array.from(v, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 127));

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
      if (o.vec) { const e = toInt8(o.vec); delete r.k; S.vec.set(m.id, e); await db.put('vec', { id: m.id, e }); r.cat = category(e); }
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
const dotE = (a, b) => R.alike(a, b);
function category(e) {
  const z = S.cats.map((c) => Math.exp(100 * R.whole(e, c))), sum = z.reduce((a, b) => a + b, 0), i = z.indexOf(Math.max(...z));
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
const context = (skip) => ({ people: people(1), houses: houses(), albums: [...S.albums.values()], places: PLACES.map((p) => p.name), faces: S.set.faces, skip });
function keep(c) {
  if (c.kind === 'person' || c.kind === 'house') { const s = new Set(entity(c.id)?.ids); return (m) => s.has(m.id); }
  if (c.kind === 'album') { const s = new Set(S.albums.get(c.id).ids); return (m) => s.has(m.id); }
  if (c.kind === 'date') return (m) => inDate(c, m.time);
  if (c.kind === 'place') return (m) => S.rec.get(m.id)?.near === c.id;
  if (c.kind === 'count') return (m) => S.rec.get(m.id)?.n === c.n;
  if (c.kind === 'text') return (m) => hay(m).includes(c.text);
  return { video: isVideo, fav: (m) => S.rec.get(m.id)?.fav, screenshot: isShot, tall: (m) => m.h > m.w * 1.1, wide: (m) => m.w > m.h * 1.1, pano: (m) => Math.max(m.w, m.h) > 2 * Math.min(m.w, m.h) && !isShot(m) }[c.type];
}

/** Vector của câu chữ, nhớ lại giữa các lần mở app: câu đã tìm thì ra ngay, khỏi nạp model. */
async function textVec(phrase) {
  const hit = S.texts.get(phrase);
  if (hit) { S.texts.delete(phrase); S.texts.set(phrase, hit); return hit; }
  const vs = await ai.embedText([`a photo of ${phrase}`, phrase, `a close-up photo of ${phrase}`]), v = vs[0].map((x, i) => (x + vs[1][i] + 0.5 * vs[2][i]) / 2.5), n = Math.hypot(...v), u = v.map((x) => x / n);
  S.texts.set(phrase, u);
  while (S.texts.size > 300) S.texts.delete(S.texts.keys().next().value);
  clearTimeout(saving); saving = setTimeout(() => db.put('kv', { k: 'texts', v: [...S.texts] }), 2000);
  if (!strong()) { clearTimeout(idle); idle = setTimeout(() => ai.free('text'), 60000); }
  return u;
}
let idle, saving;
/** Nạp sẵn model chữ khi mở trang Tìm, để câu đầu tiên không phải chờ. */
export function warm() { if (S.info.modelReady && S.vec.size) ai.loadText().then(() => { if (!strong()) { clearTimeout(idle); idle = setTimeout(() => ai.free('text'), 60000); } }, () => {}); }

const lessonKey = (q) => [...q.alts.map((a) => a.en), ...q.not.map((n) => '-' + n)].join('|');
/** skip: nhãn bộ lọc người dùng đã gỡ. Kết quả: { q, sections:[{title, ids}], count, … } */
export async function search(text, skip = []) {
  const q = parse(text, context(skip)), tests = q.chips.map(keep), pool = S.items.filter((m) => tests.every((f) => f(m)));
  const res = { q, sections: [], needModel: false, ranked: false, waiting: 0, key: lessonKey(q) };
  const done = () => { res.count = res.sections.reduce((n, s) => n + s.ids.length, 0); return res; };
  if (!q.rest && !q.not.length) { res.sections = [{ ids: pool.map((m) => m.id) }]; return done(); }

  const words = wordHits(pool, q.rest);
  if (!q.alts.length && !q.not.length) { res.sections = [{ ids: [...words.exact, ...words.loose] }]; return done(); }
  if (!S.info.modelReady) { res.needModel = true; res.sections = [{ ids: [...words.exact, ...words.loose] }]; return done(); }

  const alts = []; for (const a of q.alts) { const concepts = []; for (const c of a.concepts) concepts.push(await textVec(c)); alts.push({ full: await textVec(a.en), concepts }); }
  const not = []; for (const n of q.not) not.push(await textVec(n));
  const lesson = S.learned.get(res.key) || { like: [], unlike: [] }, vecs = (ids) => ids.map((i) => S.vec.get(i)).filter(Boolean), hide = new Set(lesson.unlike);
  const items = pool.filter((m) => S.vec.has(m.id) && !hide.has(m.id)).map((m) => ({ id: m.id, e: S.vec.get(m.id) }));
  const { top, more } = R.split(R.score(items, { alts, not, like: vecs(lesson.like), unlike: vecs(lesson.unlike), base: S.cats }));
  const seen = new Set(), fresh = (l) => l.filter((i) => !seen.has(i) && seen.add(i));
  res.ranked = true; res.waiting = S.items.length - S.vec.size; res.lesson = lesson;
  res.sections = [
    { title: 'Có chữ này trong ảnh', ids: fresh(words.exact) }, { title: 'Khớp nhất', ids: fresh([...lesson.like.filter((i) => S.byId.has(i)), ...top.map((x) => x.id)]) },
    { title: 'Có thể liên quan', ids: fresh([...more.map((x) => x.id), ...(q.unknown.length || !top.length ? words.loose : [])]) },
  ].filter((s) => s.ids.length);
  return done();
}

/** Ghi nhớ ảnh đúng ý hoặc không đúng ý cho một câu tìm. */
export async function teach(key, ids, good) {
  const l = S.learned.get(key) || { like: [], unlike: [] }, [to, from] = good ? ['like', 'unlike'] : ['unlike', 'like'], s = new Set(ids);
  l[to] = [...new Set([...ids, ...l[to]])].slice(0, 24); l[from] = l[from].filter((i) => !s.has(i));
  S.learned.delete(key); S.learned.set(key, l);
  while (S.learned.size > 200) S.learned.delete(S.learned.keys().next().value);
  await db.put('kv', { k: 'learned', v: [...S.learned] });
}
export async function unteach(key) { S.learned.delete(key); await db.put('kv', { k: 'learned', v: [...S.learned] }); }

const flat = (s) => s.toLowerCase().normalize('NFC').replace(/\s+/g, ' ');
const hay = (m) => { const r = S.rec.get(m.id); return (r.ht ??= plain(m.name + ' ' + m.bucket + ' ' + (r.t || '').replace(/\s+/g, ' '))); };
/** exact: đúng cả cụm, đúng dấu. loose: đủ các từ nhưng rời nhau hoặc khác dấu. */
function wordHits(pool, rest) {
  const out = { exact: [], loose: [] }, want = flat(rest), bare = plain(rest), marked = want !== bare, list = bare.split(' ').filter((w) => w.length > 1);
  if (bare.length < 2) return out;
  const edge = (s) => new RegExp(`(^|[^\\p{L}\\p{N}])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'), phrase = edge(bare), each = list.map(edge), strict = marked && edge(want);
  for (const m of pool) {
    const h = hay(m);
    if (phrase.test(h)) { const t = S.rec.get(m.id).t || ''; (!strict || strict.test(flat(m.name + ' ' + m.bucket + ' ' + t)) ? out.exact : out.loose).push(m.id); }
    else if (each.length > 1 && each.every((w) => w.test(h))) out.loose.push(m.id);
  }
  return out;
}

/** Những thứ gợi ý khi gõ: cái có thật trong máy đứng trước từ vựng chung. */
export function hints(text) {
  const pool = [
    ...people(1).filter((p) => p.name).map((p) => ({ label: p.name, icon: 'user' })), ...houses().filter((h) => h.name).map((h) => ({ label: h.name, icon: 'house' })),
    ...[...S.albums.values()].map((a) => ({ label: a.name, icon: 'album' })), ...places().map((p) => ({ label: p.name, icon: 'pin' })),
    ...['hôm nay', 'hôm qua', 'tuần trước', 'tháng này', 'tháng trước', 'năm nay', 'năm ngoái', 'gần đây', 'Tết', 'Trung thu', 'Giáng sinh', 'mùa hè', 'cuối tuần trước'].map((label) => ({ label, icon: 'cal' })),
    ...['ảnh màn hình', 'video', 'yêu thích', 'không có người', 'ảnh dọc', 'ảnh ngang'].map((label) => ({ label, icon: 'images' })), ...vocabulary.map((label) => ({ label, icon: 'search' })),
  ];
  return suggest(text, pool);
}

export async function similar(id, box) {
  await ai.loadImage();
  const own = S.vec.get(id), e = !box && own ? own.subarray(0, R.DIM) : toInt8((await ai.analyze(id, box ? 1400 : 640, { clip: true, box })).vec);
  const all = S.items.filter((m) => m.id !== id && S.vec.has(m.id)).map((m) => ({ id: m.id, s: R.alike(e, S.vec.get(m.id), true) })).sort((a, b) => b.s - a.s);
  if (!all.length) return [];
  // Ngưỡng theo chính thư viện: giữ phần nổi hẳn lên, nhưng luôn cho xem ít nhất 6 ảnh gần nhất.
  const m = all.reduce((s, x) => s + x.s, 0) / all.length, d = Math.sqrt(all.reduce((s, x) => s + (x.s - m) ** 2, 0) / all.length), cut = Math.max(m + 1.3 * d, all[0].s - 0.25);
  return all.filter((x, i) => i < 6 || x.s >= cut).slice(0, 120).map((x) => x.id);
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
