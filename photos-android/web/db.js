// Chỉ mục nằm trong IndexedDB riêng của app. Bảng: rec (ảnh), vec (vector CLIP), face, ent (người/nhà), album, kv.
let db;
const wrap = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export async function open() {
  const r = indexedDB.open('kidrive', 1);
  r.onupgradeneeded = () => {
    for (const [n, k, auto] of [['rec', 'id'], ['vec', 'id'], ['face', 'id', true], ['ent', 'id', true], ['album', 'id', true], ['kv', 'k']])
      r.result.createObjectStore(n, { keyPath: k, autoIncrement: !!auto });
  };
  db = await wrap(r);
}
const store = (n, mode) => db.transaction(n, mode).objectStore(n);
export const all = (n) => wrap(store(n, 'readonly').getAll());
export const put = (n, v) => wrap(store(n, 'readwrite').put(v));
export const del = (n, k) => wrap(store(n, 'readwrite').delete(k));
export const clear = (n) => wrap(store(n, 'readwrite').clear());
export function batch(n, puts = [], dels = []) {
  if (!puts.length && !dels.length) return Promise.resolve();
  return new Promise((ok, no) => {
    const t = db.transaction(n, 'readwrite'), s = t.objectStore(n);
    puts.forEach((v) => s.put(v)); dels.forEach((k) => s.delete(k));
    t.oncomplete = ok; t.onerror = () => no(t.error);
  });
}
