// Xem ảnh: phóng ra từ ô vừa chạm, vuốt ngang, chụm để phóng, kéo xuống để đóng, kéo lên để xem thông tin.
import { h, icon, ibtn, btn, sheet, menu, toast, pushLayer, list, size, num, tick, animate, EASE } from './ui.js';
import { S, isVideo, setFav, readNow, CATS, people } from './lib.js';
import { call } from './kd.js';
import { clock } from './grid.js';

const WHEN = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' }), HOUR = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' }), SPACE = 18;
const row = (ic, a, b) => h('div.li', null, icon(ic), h('div', null, a, b && h('small', null, b)));

/** api: { trash, addTo, similar, person, themed }; grid để biết ảnh đang nằm ở ô nào. */
export function openViewer(ids, index, api, grid, cell) {
  ids = [...ids]; let i = index, z = { k: 1, x: 0, y: 0 }, shut = false, busy = false; const slides = new Map(), W = () => innerWidth + SPACE;
  const back = h('div.back'), track = h('div.track'), when = h('div.when.glass'), fav = h('button.fav.tap', { 'aria-label': 'Thích', onclick: like }, icon('heart')), scanB = h('button.tap', { 'aria-label': 'Tìm trong ảnh', onclick: crop }, icon('scan')), moreB = ibtn('more', 'Thêm', options);
  const el = h('div.view.still', null, back, track, h('div.up', null, ibtn('back', 'Quay lại', () => close()), when, moreB),
    h('div.down', null, ibtn('share', 'Chia sẻ', () => call('share', { ids: [ids[i]] })), h('div.mid.glass', null, fav, h('button.tap', { 'aria-label': 'Thông tin', onclick: details }, icon('info')), scanB), ibtn('trash', 'Xoá', remove)));
  const off = pushLayer(() => close()); document.body.append(el);

  const quiet = (n) => n?.getAnimations().forEach((a) => a.cancel());
  const pic = () => slides.get(i).pic;
  const fit = (m) => { const a = (m.w || 1) / (m.h || 1), w = Math.min(innerWidth, innerHeight * a); return [w, w / a]; };
  /** Biến đổi đặt ảnh to khít vào ô vuông nhỏ trong lưới. */
  function flight(c) {
    const r = c.getBoundingClientRect(), [w, ht] = fit(S.byId.get(ids[i])), side = Math.min(w, ht), k = r.width / side;
    return { transform: `translate(${r.left + r.width / 2 - innerWidth / 2}px,${r.top + r.height / 2 - innerHeight / 2}px) scale(${k})`, clipPath: `inset(${(ht - side) / 2}px ${(w - side) / 2}px round 0px)` };
  }
  function slide(n) {
    const id = ids[n], m = S.byId.get(id), [w, ht] = fit(m), img = h('img', { src: `/thumb/${id}?s=256`, alt: m.name, draggable: false }), p = h('div.pic', { style: `width:${w}px;height:${ht}px` }, img);
    const s = h('div.slide', { style: `transform:translateX(${n * W()}px)` }, p, isVideo(m) && h('button.play.glass.tap', { 'aria-label': 'Phát video', onclick: () => call('play', { id }) }, icon('play')));
    s.pic = p; s.id_ = id; return s;
  }
  function place() { for (const [n, s] of slides) if (Math.abs(n - i) > 1) { s.remove(); slides.delete(n); } for (const n of [i, i - 1, i + 1]) if (ids[n] && !slides.has(n)) { const s = slide(n); slides.set(n, s); track.append(s); } move(0); }
  /** Ảnh nét chỉ tải khi đã dừng ở ảnh đó, để vuốt liên tục không bị khựng. */
  let sharpT; function sharpen() {
    clearTimeout(sharpT); sharpT = setTimeout(async () => { for (const n of [i, i + 1, i - 1]) { const s = slides.get(n); if (shut || !s || s.full || n < 0) continue; s.full = true; const side = Math.min(2400, Math.round(Math.max(innerWidth, innerHeight) * devicePixelRatio)), big = h('img', { src: `/img/${s.id_}?s=${side}`, alt: '', draggable: false }); try { await big.decode(); s.pic.append(big); } catch { /* giữ ảnh nhỏ */ } } }, 60);
  }
  const move = (dx) => { track.style.transform = `translate3d(${-i * W() + dx}px,0,0)`; };
  function chrome() { const m = S.byId.get(ids[i]), d = new Date(m.time), near = S.rec.get(m.id)?.near; when.replaceChildren(WHEN.format(d), h('small', null, HOUR.format(d) + (near ? ' · ' + near : ''))); fav.classList.toggle('on', !!S.rec.get(m.id)?.fav); scanB.disabled = isVideo(m); scanB.style.opacity = isVideo(m) ? 0.3 : 1; }
  function bare(on) { el.classList.toggle('bare', on); const dark = on || document.documentElement.hasAttribute('data-dark'); call('theme', { color: '#000000', light: !dark }); }
  async function like() { const id = ids[i], on = !S.rec.get(id).fav; tick(); fav.classList.toggle('on', on); if (on) fav.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 320, easing: EASE }); await setFav([id], on); }
  async function close(from = '') {
    if (shut) return; shut = true; off(); el.classList.add('still'); api.themed(); grid?.reveal(ids[i]); const c = grid?.cellOf(ids[i]), p = pic(), now = { transform: from || p.style.transform || 'none', clipPath: 'inset(0 round 0px)' };
    el.style.pointerEvents = 'none'; animate(back, [{ opacity: back.style.opacity || 1 }, { opacity: 0 }], 280);
    if (c) { c.style.visibility = 'hidden'; await animate(p, [now, flight(c)], 360); c.style.visibility = ''; } else await animate(p, [now, { ...now, transform: (from || '') + ' translateY(60px) scale(.9)', opacity: 0 }], 260);
    el.remove();
  }
  async function remove() { const id = ids[i]; if (!(await api.trash([id]))) return; ids.splice(i, 1); if (!ids.length) { shut = true; off(); el.remove(); api.themed(); return; } slides.forEach((s) => s.remove()); slides.clear(); i = Math.min(i, ids.length - 1); place(); chrome(); sharpen(); }
  function options() { const id = ids[i], v = isVideo({ id }); menu(moreB, [['album', 'Thêm vào album', () => api.addTo([id])], !v && ['similar', 'Ảnh giống thế này', async () => { await close(); api.similar(id); }], !v && ['scan', 'Tìm một vùng trong ảnh', crop], !v && ['edit', 'Chỉnh sửa', () => call('edit', { id }).catch(() => toast('Máy chưa có ứng dụng chỉnh sửa ảnh'))]]); }

  /* ---- cử chỉ ---- */
  const pts = new Map(); let st = null, tap = 0, axis = null, pull = 0;
  const apply = () => { const [w, ht] = fit(S.byId.get(ids[i])), mx = Math.max(0, (w * z.k - innerWidth) / 2), my = Math.max(0, (ht * z.k - innerHeight) / 2); z.k = Math.min(8, Math.max(0.7, z.k)); z.x = Math.min(mx, Math.max(-mx, z.x)); z.y = Math.min(my, Math.max(-my, z.y)); pic().style.transform = z.k === 1 ? '' : `translate(${z.x}px,${z.y}px) scale(${z.k})`; };
  const glide = (to) => { const from = pic().style.transform || 'none'; z = to; apply(); const p = pic(); animate(p, [{ transform: from }, { transform: p.style.transform || 'none' }], 320).then(() => quiet(p)); };
  const snap = (t) => { const p = [...pts.values()]; st = { z: { ...z }, p, d: p[1] && Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y), t }; };
  track.addEventListener('pointerdown', (e) => { if (e.target.closest('button') || shut || busy) return; track.setPointerCapture(e.pointerId); if (!pts.size) { axis = null; pull = 0; } pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); snap(e.timeStamp); });
  track.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); const p = [...pts.values()], a = st.p[0], dx = p[0].x - a.x, dy = p[0].y - a.y;
    if (p[1] && st.d) { axis = 'zoom'; const k = Math.min(8, Math.max(0.7, st.z.k * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) / st.d)), c = (q, v) => (q[0][v] + q[1][v]) / 2 - (v === 'x' ? innerWidth : innerHeight) / 2; z = { k, x: c(p, 'x') - (c(st.p, 'x') - st.z.x) / st.z.k * k, y: c(p, 'y') - (c(st.p, 'y') - st.z.y) / st.z.k * k }; return apply(); }
    if (!axis) { if (Math.hypot(dx, dy) < 8) return; axis = z.k > 1 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; }
    if (axis === 'pan') { z.x = st.z.x + dx; z.y = st.z.y + dy; apply(); }
    else if (axis === 'x') move(!ids[i - Math.sign(dx)] ? dx * 0.3 : dx);
    else if (axis === 'y') { pull = dy; if (dy > 0) { el.classList.add('still'); const k = Math.max(0.6, 1 - dy / 900); pic().style.transform = `translate(${dx}px,${dy}px) scale(${k})`; back.style.opacity = Math.max(0, 1 - dy / 420); } else pic().style.transform = `translateY(${dy * 0.3}px)`; }
  });
  const end = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); if (pts.size) return snap(e.timeStamp);
    const dx = p.x - st.p[0].x, dy = p.y - st.p[0].y, ms = Math.max(1, e.timeStamp - st.t);
    if (!axis) { const t = e.timeStamp; if (t - tap < 270) { tap = 0; if (!isVideo({ id: ids[i] })) glide(z.k > 1 ? { k: 1, x: 0, y: 0 } : { k: 2.6, x: (innerWidth / 2 - p.x) * 1.6, y: (innerHeight / 2 - p.y) * 1.6 }); } else { tap = t; setTimeout(() => { if (tap === t && !shut) bare(!el.classList.contains('bare')); }, 275); } return; }
    if (axis === 'zoom') { if (z.k < 0.8) return close(); if (z.k < 1.05) glide({ k: 1, x: 0, y: 0 }); return; }
    if (axis === 'x') { const go = Math.abs(dx) > innerWidth * 0.35 || (Math.abs(dx) > 24 && Math.abs(dx) / ms > 0.35) ? -Math.sign(dx) : 0, from = track.style.transform, was = i; if (ids[i + go]) i += go; busy = true; const to = `translate3d(${-i * W()}px,0,0)`; animate(track, [{ transform: from }, { transform: to }], 340).then(() => quiet(track)); busy = false; if (i !== was) { z = { k: 1, x: 0, y: 0 }; place(); chrome(); sharpen(); } else move(0); }
    if (axis === 'y') { if (dy > 110 || (dy > 30 && dy / ms > 0.5)) return close(pic().style.transform); back.style.opacity = ''; el.classList.remove('still'); glide({ k: 1, x: 0, y: 0 }); if (dy < -60) details(); }
  };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);

  function details() {
    const m = S.byId.get(ids[i]), r = S.rec.get(m.id) || {}, who = people(1).filter((p) => p.faces.some((f) => f.pid === m.id)), cat = CATS.find((c) => c[0] && c[0] === r.cat), box = h('div');
    const words = (t) => box.replaceChildren(...(t ? [h('div.ocr', null, t), h('div.list', null, h('button.li', { onclick: () => { call('copy', { text: t }); toast('Đã sao chép'); } }, icon('copy'), h('div', null, 'Sao chép chữ')))] : [h('div.list', null, h('button.li', { onclick: async (e) => { const d = e.currentTarget.querySelector('div'); d.textContent = 'Đang đọc…'; try { const s = await readNow(m.id); s ? words(s) : (d.textContent = 'Không thấy chữ nào'); } catch { d.textContent = 'Không đọc được trên máy này'; } } }, icon('text'), h('div', null, 'Đọc chữ trong ảnh')))]));
    const s = sheet(who.length > 0 && h('div.row', null, who.map((p) => h('button.face.tap', { onclick: async () => { s.shut(); await close(); api.person(p.id); } }, faceImg(p.cover), h('span' + (p.name ? '' : '.none'), null, p.name || 'Đặt tên')))),
      list(row('cal', WHEN.format(m.time), HOUR.format(m.time)), row('file', m.name, [m.w && `${num(m.w)} × ${num(m.h)}`, size(m.size), m.dur && clock(m.dur)].filter(Boolean).join(' · ')), row('images', m.bucket || 'Bộ nhớ máy', cat?.[1]), r.near && row('pin', 'Gần ' + r.near)), !isVideo(m) && box);
    if (!isVideo(m)) words(r.t);
  }

  /* ---- khoanh một ngôi nhà, khuôn mặt hay đồ vật ---- */
  function crop() {
    const m = S.byId.get(ids[i]); if (isVideo(m)) return; z = { k: 1, x: 0, y: 0 }; apply(); bare(true); const [w, ht] = fit(m), L = (innerWidth - w) / 2, T = (innerHeight - ht) / 2, B = { x: L + w * 0.2, y: T + ht * 0.2, w: w * 0.6, h: ht * 0.6 }, box = h('div.box'), draw = () => Object.assign(box.style, { left: B.x + 'px', top: B.y + 'px', width: B.w + 'px', height: B.h + 'px' });
    const c = h('div.crop', null, box, h('p', null, 'Khoanh thứ bạn muốn tìm'), h('div.btns', null, btn('Huỷ', () => end()), btn('Tìm', async () => { const a = [(B.x - L) / w, (B.y - T) / ht, B.w / w, B.h / ht]; end(); await close(); api.similar(m.id, a); }, 'main'))), undo = pushLayer(() => end()); let s = null;
    function end() { undo(); c.remove(); bare(false); }
    c.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; c.setPointerCapture(e.pointerId); const x = e.clientX, y = e.clientY; s = { x, y, b: { ...B }, mode: Math.hypot(x - B.x - B.w, y - B.y - B.h) < 44 ? 'size' : x > B.x && x < B.x + B.w && y > B.y && y < B.y + B.h ? 'move' : 'new' }; });
    c.addEventListener('pointermove', (e) => {
      if (!s) return; const X = (v) => Math.min(L + w, Math.max(L, v)), Y = (v) => Math.min(T + ht, Math.max(T, v)), x = X(e.clientX), y = Y(e.clientY);
      if (s.mode === 'move') { B.x = Math.min(L + w - B.w, Math.max(L, s.b.x + e.clientX - s.x)); B.y = Math.min(T + ht - B.h, Math.max(T, s.b.y + e.clientY - s.y)); }
      else if (s.mode === 'size') { B.w = Math.min(L + w - B.x, Math.max(44, x - B.x)); B.h = Math.min(T + ht - B.y, Math.max(44, y - B.y)); }
      else if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 20) { B.w = Math.min(w, Math.max(44, Math.abs(x - X(s.x)))); B.h = Math.min(ht, Math.max(44, Math.abs(y - Y(s.y)))); B.x = Math.min(L + w - B.w, Math.min(x, X(s.x))); B.y = Math.min(T + ht - B.h, Math.min(y, Y(s.y))); } draw();
    });
    for (const t of ['pointerup', 'pointercancel']) c.addEventListener(t, () => { s = null; }); draw(); el.append(c);
  }

  place(); chrome();
  (async () => { const from = cell && flight(cell); if (from) { cell.style.visibility = 'hidden'; animate(back, [{ opacity: 0 }, { opacity: 1 }], 300); await animate(pic(), [from, { transform: 'none', clipPath: 'inset(0 round 0)' }], 380); cell.style.visibility = ''; } else await animate(el, [{ opacity: 0 }, { opacity: 1 }], 220); quiet(pic()); el.classList.remove('still'); sharpen(); })();
}
export function faceImg(f, s = 220) {
  const [x, y, w, ht] = f.box, p = 0.35, X = Math.max(0, x - w * p), Y = Math.max(0, y - ht * p), q = new URLSearchParams({ x: X, y: Y, w: Math.min(1 - X, w * (1 + 2 * p)), h: Math.min(1 - Y, ht * (1 + 2 * p)), s });
  return h('img', { src: `/crop/${f.pid}?${q}`, alt: '', loading: 'lazy', decoding: 'async', draggable: false });
}
