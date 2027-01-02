import images from 'lucide-static/icons/images.svg'; import search from 'lucide-static/icons/search.svg'; import library from 'lucide-static/icons/layout-grid.svg'; import settings from 'lucide-static/icons/settings.svg';
import back from 'lucide-static/icons/chevron-left.svg'; import next from 'lucide-static/icons/chevron-right.svg'; import close from 'lucide-static/icons/x.svg'; import share from 'lucide-static/icons/share.svg'; import trash from 'lucide-static/icons/trash-2.svg';
import heart from 'lucide-static/icons/heart.svg'; import info from 'lucide-static/icons/info.svg'; import album from 'lucide-static/icons/folder-plus.svg'; import plus from 'lucide-static/icons/plus.svg'; import play from 'lucide-static/icons/play.svg';
import scan from 'lucide-static/icons/scan-search.svg'; import more from 'lucide-static/icons/ellipsis.svg'; import edit from 'lucide-static/icons/sliders-horizontal.svg'; import user from 'lucide-static/icons/users.svg'; import house from 'lucide-static/icons/house.svg';
import video from 'lucide-static/icons/video.svg'; import phone from 'lucide-static/icons/smartphone.svg'; import pin from 'lucide-static/icons/map-pin.svg'; import copy from 'lucide-static/icons/copy.svg'; import blur from 'lucide-static/icons/image-off.svg';
import clock from 'lucide-static/icons/history.svg'; import file from 'lucide-static/icons/file.svg'; import cal from 'lucide-static/icons/calendar.svg'; import text from 'lucide-static/icons/type.svg'; import restore from 'lucide-static/icons/rotate-ccw.svg';
import down from 'lucide-static/icons/download.svg'; import pen from 'lucide-static/icons/pencil.svg'; import merge from 'lucide-static/icons/merge.svg'; import minus from 'lucide-static/icons/circle-minus.svg'; import check from 'lucide-static/icons/check.svg'; import server from 'lucide-static/icons/server.svg'; import select from 'lucide-static/icons/circle-check.svg'; import similar from 'lucide-static/icons/layers.svg';
import bigger from 'lucide-static/icons/zoom-in.svg'; import smaller from 'lucide-static/icons/zoom-out.svg';
import { call } from './kd.js';
const ICONS = { images, search, library, settings, back, next, close, share, trash, heart, info, album, plus, play, scan, more, edit, user, house, video, phone, pin, copy, blur, clock, file, cal, text, restore, down, pen, merge, minus, check, server, select, similar, bigger, smaller };

/** h('button.ic', {onclick}, con…): chữ luôn được chèn dạng văn bản, không phải HTML. */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k in e && k !== 'role') e[k] = v; else e.setAttribute(k, v); }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const made = {};
export function icon(n) {
  if (!made[n]) { const t = document.createElement('template'); t.innerHTML = ICONS[n].replace(/<!--.*?-->/s, '').trim(); const s = t.content.firstChild; s.setAttribute('aria-hidden', 'true'); for (const a of ['class', 'width', 'height', 'stroke-width']) s.removeAttribute(a); made[n] = s; }
  return made[n].cloneNode(true);
}
export const tick = (strong) => call('haptic', { strong: !!strong }).catch(() => {});
export const ibtn = (n, label, onclick, cls = 'glass') => h(`button.ic.tap${cls && '.' + cls}`, { onclick, 'aria-label': label }, icon(n));
export const btn = (label, onclick, kind = '') => h('button.btn.tap' + (kind && '.' + kind.replace(' ', '.')), { onclick }, label);
export const li = (ic, title, sub, onclick, right, cls) => h('button.li' + (cls ? '.' + cls : ''), { onclick }, icon(ic), h('div', null, title, sub && h('small', null, sub)), right && h('em', null, right), icon('next'));
export const list = (...rows) => h('div.list', null, rows);
export const sec = (t, go) => h(go ? 'button.sec' : 'div.sec', { onclick: go }, t, go && icon('next'));
export const empty = (t, d) => h('div.empty', null, h('b', null, t), d);
export const thumb = (id, s = 384) => h('img', { src: `/thumb/${id}?s=${s}`, loading: 'lazy', decoding: 'async', alt: '', draggable: false });
export const num = (n) => n.toLocaleString('vi-VN');
export const size = (b) => (b >= 1e9 ? (b / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' GB' : b >= 1e6 ? num(Math.round(b / 1e6)) + ' MB' : num(Math.max(1, Math.round(b / 1e3))) + ' KB');
export const EASE = 'cubic-bezier(.32,.72,0,1)';
export const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
export const animate = (el, frames, ms = 380) => el.animate(frames, { duration: calm() ? 1 : ms, easing: EASE, fill: 'both' }).finished.catch(() => {});

const layers = []; // mọi thứ đóng được bằng nút Back
export const pushLayer = (f) => { layers.push(f); return () => { const i = layers.indexOf(f); if (i >= 0) layers.splice(i, 1); }; };
export const popLayer = () => { const f = layers.at(-1); if (!f) return false; f(); return true; };

export function sheet(...kids) {
  const grab = h('div.grab'), box = h('div.sheet', { role: 'dialog', 'aria-modal': 'true' }, grab, ...kids), el = h('div.shade', { onclick: (e) => e.target === el && shut() }, box), off = pushLayer(() => shut());
  let gone = false, y0 = null, t0 = 0, dy = 0;
  function shut() { if (gone) return; gone = true; off(); el.classList.add('out'); animate(box, [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(100%)' }], 260).then(() => el.remove()); el.onshut?.(); }
  // Kéo thanh nhỏ phía trên, hoặc kéo nội dung khi nó đang ở đầu trang.
  box.addEventListener('pointerdown', (e) => { if (e.target === grab) { grab.setPointerCapture(e.pointerId); y0 = e.clientY; t0 = e.timeStamp; } });
  box.addEventListener('pointermove', (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); box.style.transform = `translateY(${dy}px)`; });
  const end = (e) => { if (y0 === null) return; y0 = null; if (dy > box.offsetHeight * 0.3 || (dy > 30 && dy / (e.timeStamp - t0) > 0.6)) return shut(); animate(box, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], 300); dy = 0; box.style.transform = ''; };
  box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  document.body.append(el); el.shut = shut;
  return el;
}
/** items: [[icon, chữ, việc, đỏ?]], mở cạnh nút at. */
export function menu(at, items) {
  const r = at.getBoundingClientRect(), box = h('div.menu.glass', { role: 'menu' }, items.filter(Boolean).map(([ic, label, run, red]) => h('button' + (red ? '.red' : ''), { role: 'menuitem', onclick: () => { shut(); run(); } }, h('span', null, label), ic && icon(ic))));
  const el = h('div.shade.clear', { onclick: () => shut() }, box), off = pushLayer(() => shut()), right = r.left + r.width / 2 > innerWidth / 2, low = r.top > innerHeight / 2;
  function shut() { off(); animate(box, [{}, { opacity: 0, transform: 'scale(.8)' }], 160).then(() => el.remove()); }
  Object.assign(box.style, { [right ? 'right' : 'left']: Math.max(12, right ? innerWidth - r.right : r.left) + 'px', [low ? 'bottom' : 'top']: (low ? innerHeight - r.top : r.bottom) + 8 + 'px', transformOrigin: `${right ? 'right' : 'left'} ${low ? 'bottom' : 'top'}` });
  document.body.append(el); tick();
}
export const ask = (title, body, yes, kind = 'main') => new Promise((ok) => {
  let v = false; const s = sheet(h('h2', null, title), body && h('p', null, body), h('div.btns', null, btn('Huỷ', () => s.shut()), btn(yes, () => { v = true; s.shut(); }, kind))); s.onshut = () => ok(v);
});
export const prompt = (title, value, hint, suggestions = []) => new Promise((ok) => {
  let v = null; const inp = h('input', { type: 'text', value: value || '', placeholder: hint, maxLength: 60, 'aria-label': title, onkeydown: (e) => e.key === 'Enter' && done() }), done = (x) => { v = x ?? inp.value.trim(); s.shut(); };
  const s = sheet(h('h2', null, title), inp, suggestions.length > 0 && h('div.chips', null, suggestions.map((x) => h('button.chip.tap', { onclick: () => done(x) }, x))), h('div.btns', null, btn('Huỷ', () => s.shut()), btn('Lưu', () => done(), 'main')));
  s.onshut = () => ok(v); inp.focus({ preventScroll: true });
});
let tt;
export function toast(m) { document.querySelector('.toast')?.remove(); const t = h('div.toast.glass', { role: 'status' }, m); document.body.append(t); clearTimeout(tt); tt = setTimeout(() => animate(t, [{}, { opacity: 0 }], 250).then(() => t.remove()), 2600); }
