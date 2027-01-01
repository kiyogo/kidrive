// Xem ảnh toàn màn hình: vuốt, chụm để phóng, thông tin, chọn vùng để tìm.
import { h, icon, ibtn, btn, sheet, toast, pushLayer, li, size, num } from './ui.js';
import { S, isVideo, setFav, readNow, CATS, people } from './lib.js';
import { call } from './kd.js';
import { clock } from './grid.js';

const WHEN = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' }), HOUR = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' });

/** api: { trash(ids), addTo(ids), similar(id, box), person(id), themed() } */
export function openViewer(ids, index, api) {
  ids = [...ids];
  let i = index, z = { k: 1, x: 0, y: 0 }, shut = false;
  const track = h('div.track'), title = h('div'), fav = h('button', { onclick: async () => { const id = ids[i]; await setFav([id], !S.rec.get(id).fav); chrome(); } }, icon('heart'), 'Thích');
  const more = ibtn('info', 'Thông tin', showInfo), sim = h('button', { onclick: cropMode }, icon('scan'), 'Tìm trong ảnh'), edit = ibtn('edit', 'Chỉnh sửa', () => call('edit', { id: ids[i] }).catch(() => toast('Máy chưa có ứng dụng chỉnh sửa ảnh')));
  const el = h('div.view', null, track,
    h('div.top', null, ibtn('back', 'Quay lại', close), title, edit, more),
    h('div.bot', null, h('button', { onclick: () => call('share', { ids: [ids[i]] }) }, icon('share'), 'Chia sẻ'), fav, sim, h('button', { onclick: () => api.addTo([ids[i]]) }, icon('album'), 'Album'), h('button', { onclick: remove }, icon('trash'), 'Xoá')));
  const off = pushLayer(close);
  call('theme', { color: '#000000', light: false });
  document.body.append(el); show();

  function close() { if (shut) return; shut = true; off(); el.remove(); api.themed(); }
  function slide(n) {
    const id = ids[n]; if (!id) return null;
    const full = Math.min(2400, Math.round(Math.max(innerWidth, innerHeight) * devicePixelRatio)), g = h('img', { src: `/thumb/${id}?s=384`, alt: S.byId.get(id).name, draggable: false });
    const s = h('div.slide', { style: `left:${(n - i) * 100}%` }, g, isVideo({ id }) && h('button.play', { 'aria-label': 'Phát video', onclick: () => call('play', { id }) }, icon('play')));
    const big = new Image(); big.src = `/img/${id}?s=${full}`; big.decode().then(() => { g.src = big.src; }, () => {});
    return s;
  }
  function show() { z = { k: 1, x: 0, y: 0 }; track.style.transition = 'none'; track.style.transform = ''; track.replaceChildren(...[i, i - 1, i + 1].map(slide).filter(Boolean)); chrome(); }
  function chrome() { const m = S.byId.get(ids[i]), d = new Date(m.time); title.replaceChildren(WHEN.format(d), h('small', null, HOUR.format(d) + (S.rec.get(m.id)?.near ? ' · gần ' + S.rec.get(m.id).near : ''))); fav.classList.toggle('on', !!S.rec.get(m.id)?.fav); sim.disabled = edit.hidden = isVideo(m); sim.style.opacity = isVideo(m) ? 0.4 : 1; }
  async function remove() { const id = ids[i]; if (!(await api.trash([id]))) return; ids.splice(i, 1); if (!ids.length) return close(); i = Math.min(i, ids.length - 1); show(); }

  // ---- cử chỉ ----
  const pts = new Map(); let st = null, tap = 0, moved = false;
  const img = () => track.firstChild.querySelector('img');
  const apply = () => { const W = innerWidth, H = innerHeight; z.k = Math.min(8, Math.max(1, z.k)); z.x = Math.min(0, Math.max(W - W * z.k, z.x)); z.y = Math.min(0, Math.max(H - H * z.k, z.y)); img().style.transform = z.k > 1 ? `translate(${z.x}px,${z.y}px) scale(${z.k})` : ''; };
  const snap = () => { const p = [...pts.values()]; st = { z: { ...z }, p, d: p[1] && Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), t: Date.now() }; };
  track.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; track.setPointerCapture(e.pointerId); if (!pts.size) moved = false; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); track.style.transition = 'none'; snap(); });
  track.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = [...pts.values()], a = st.p[0]; if (Math.hypot(p[0].x - a.x, p[0].y - a.y) > 8 || p[1]) moved = true; if (!moved) return;
    if (p[1]) { const k = Math.min(8, Math.max(1, st.z.k * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) / st.d)), cx = (st.p[0].x + st.p[1].x) / 2, cy = (st.p[0].y + st.p[1].y) / 2; z = { k, x: (p[0].x + p[1].x) / 2 - (cx - st.z.x) / st.z.k * k, y: (p[0].y + p[1].y) / 2 - (cy - st.z.y) / st.z.k * k }; apply(); }
    else if (z.k > 1) { z.x = st.z.x + p[0].x - a.x; z.y = st.z.y + p[0].y - a.y; apply(); }
    else { const dx = p[0].x - a.x, dy = p[0].y - a.y; track.style.transform = Math.abs(dx) >= Math.abs(dy) ? `translateX(${dx}px)` : `translateY(${Math.max(0, dy)}px)`; }
  });
  const end = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); if (pts.size) return snap();
    if (!moved) { const t = Date.now(); if (t - tap < 280) { tap = 0; el.classList.remove('bare'); z = z.k > 1 ? { k: 1, x: 0, y: 0 } : { k: 2.5, x: p.x - p.x * 2.5, y: p.y - p.y * 2.5 }; apply(); } else { tap = t; setTimeout(() => { if (tap === t) el.classList.toggle('bare'); }, 290); } return; }
    if (z.k > 1 || st.p[1]) return;
    const dx = p.x - st.p[0].x, dy = p.y - st.p[0].y, fast = Date.now() - st.t < 250;
    if (Math.abs(dy) > Math.abs(dx)) { if (dy > 130 || (fast && dy > 50)) return close(); track.style.transform = ''; return; }
    const go = Math.abs(dx) > innerWidth * 0.3 || (fast && Math.abs(dx) > 40) ? -Math.sign(dx) : 0;
    track.style.transition = 'transform .2s ease-out';
    if (go && ids[i + go]) { track.style.transform = `translateX(${-go * 100}%)`; i += go; setTimeout(() => !shut && show(), 200); } else track.style.transform = '';
  };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);

  // ---- thông tin ----
  function showInfo() {
    const m = S.byId.get(ids[i]), r = S.rec.get(m.id) || {}, who = people(1).filter((p) => p.faces.some((f) => f.pid === m.id)), cat = CATS.find((c) => c[0] && c[0] === r.cat), box = h('div');
    const text = (t) => box.replaceChildren(...(t ? [h('div.ocr', null, t), h('div.btns', null, btn('Sao chép chữ', () => { call('copy', { text: t }); toast('Đã sao chép'); }))] : [h('div.btns', { style: 'justify-content:flex-start' }, h('button.btn', { onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Đang đọc chữ…'; try { const s = await readNow(m.id); s ? text(s) : box.replaceChildren(h('p', null, 'Không thấy chữ nào trong ảnh.')); } catch { text(''); toast('Không đọc được chữ trên máy này'); } } }, 'Đọc chữ trong ảnh'))]));
    const s = sheet(h('h2', null, 'Thông tin'), li('cal', WHEN.format(m.time), HOUR.format(m.time)), li('file', m.name, [m.w && `${num(m.w)} × ${num(m.h)}`, size(m.size), m.dur && clock(m.dur)].filter(Boolean).join(' · ')), li('album', m.bucket || 'Bộ nhớ máy', 'Thư mục'),
      r.near && li('pin', 'Gần ' + r.near, `${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}`), cat && li('library', cat[1], 'Tự phân loại'),
      who.length > 0 && h('div.row', null, who.map((p) => h('button.face', { onclick: () => { s.shut(); close(); api.person(p.id); } }, faceImg(p.cover), h('span' + (p.name ? '' : '.noname'), null, p.name || 'Đặt tên')))), !isVideo(m) && box);
    if (!isVideo(m)) text(r.t);
  }

  // ---- chọn vùng: một ngôi nhà, một khuôn mặt, một đồ vật ----
  function cropMode() {
    const m = S.byId.get(ids[i]); if (isVideo(m)) return;
    z = { k: 1, x: 0, y: 0 }; apply();
    const k = Math.min(innerWidth / m.w, innerHeight / m.h) || 1, w = m.w * k, hh = m.h * k, L = (innerWidth - w) / 2, T = (innerHeight - hh) / 2;
    const B = { x: L + w * 0.15, y: T + hh * 0.15, w: w * 0.7, h: hh * 0.7 }, box = h('div.box'), draw = () => Object.assign(box.style, { left: B.x + 'px', top: B.y + 'px', width: B.w + 'px', height: B.h + 'px' });
    const run = (area) => { end(); close(); api.similar(m.id, area); };
    const c = h('div.cropper', null, box, h('div.foot', null, btn('Huỷ', () => end()), btn('Cả ảnh', () => run(null)), btn('Tìm vùng này', () => run([(B.x - L) / w, (B.y - T) / hh, B.w / w, B.h / hh]), 'main')));
    const undo = pushLayer(() => end()); function end() { undo(); c.remove(); }
    let s = null;
    c.addEventListener('pointerdown', (e) => { if (e.target.closest('.foot')) return; c.setPointerCapture(e.pointerId); const x = e.clientX, y = e.clientY, mode = Math.hypot(x - B.x - B.w, y - B.y - B.h) < 40 ? 'size' : x > B.x && x < B.x + B.w && y > B.y && y < B.y + B.h ? 'move' : 'new'; s = { x, y, b: { ...B }, mode }; });
    c.addEventListener('pointermove', (e) => {
      if (!s) return; const x = Math.min(L + w, Math.max(L, e.clientX)), y = Math.min(T + hh, Math.max(T, e.clientY));
      if (s.mode === 'move') { B.x = Math.min(L + w - B.w, Math.max(L, s.b.x + e.clientX - s.x)); B.y = Math.min(T + hh - B.h, Math.max(T, s.b.y + e.clientY - s.y)); }
      else if (s.mode === 'size') { B.w = Math.min(L + w - B.x, Math.max(40, x - B.x)); B.h = Math.min(T + hh - B.y, Math.max(40, y - B.y)); }
      else if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 24) { const sx = Math.min(L + w, Math.max(L, s.x)), sy = Math.min(T + hh, Math.max(T, s.y)); B.w = Math.min(w, Math.max(40, Math.abs(x - sx))); B.h = Math.min(hh, Math.max(40, Math.abs(y - sy))); B.x = Math.min(L + w - B.w, Math.min(x, sx)); B.y = Math.min(T + hh - B.h, Math.min(y, sy)); }
      draw();
    });
    for (const t of ['pointerup', 'pointercancel']) c.addEventListener(t, () => { s = null; });
    draw(); el.append(c);
  }
}
export function faceImg(f, s = 176) {
  const [x, y, w, hh] = f.box, p = 0.3, X = Math.max(0, x - w * p), Y = Math.max(0, y - hh * p), q = new URLSearchParams({ x: X, y: Y, w: Math.min(1 - X, w * (1 + 2 * p)), h: Math.min(1 - Y, hh * (1 + 2 * p)), s });
  return h('img', { src: `/crop/${f.pid}?${q}`, alt: '', loading: 'lazy', draggable: false });
}
