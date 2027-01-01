import images from 'lucide-static/icons/images.svg'; import search from 'lucide-static/icons/search.svg'; import library from 'lucide-static/icons/library.svg'; import clean from 'lucide-static/icons/hard-drive.svg';
import settings from 'lucide-static/icons/settings.svg'; import back from 'lucide-static/icons/arrow-left.svg'; import close from 'lucide-static/icons/x.svg'; import share from 'lucide-static/icons/share-2.svg';
import trash from 'lucide-static/icons/trash-2.svg'; import heart from 'lucide-static/icons/heart.svg'; import info from 'lucide-static/icons/info.svg'; import album from 'lucide-static/icons/folder-plus.svg';
import play from 'lucide-static/icons/play.svg'; import pause from 'lucide-static/icons/pause.svg'; import scan from 'lucide-static/icons/scan-search.svg'; import more from 'lucide-static/icons/ellipsis-vertical.svg';
import edit from 'lucide-static/icons/sliders-horizontal.svg'; import grid from 'lucide-static/icons/grid-2x2.svg'; import user from 'lucide-static/icons/users.svg'; import house from 'lucide-static/icons/house.svg';
import video from 'lucide-static/icons/video.svg'; import phone from 'lucide-static/icons/smartphone.svg'; import pin from 'lucide-static/icons/map-pin.svg'; import copy from 'lucide-static/icons/copy.svg';
import blur from 'lucide-static/icons/image-off.svg'; import clock from 'lucide-static/icons/history.svg'; import file from 'lucide-static/icons/file.svg'; import cal from 'lucide-static/icons/calendar.svg'; import text from 'lucide-static/icons/type.svg'; import restore from 'lucide-static/icons/rotate-ccw.svg';
import down from 'lucide-static/icons/download.svg'; import pen from 'lucide-static/icons/pencil.svg'; import merge from 'lucide-static/icons/merge.svg'; import minus from 'lucide-static/icons/circle-minus.svg'; import check from 'lucide-static/icons/check-check.svg';
import server from 'lucide-static/icons/server.svg';
const ICONS = { server, images, search, library, clean, settings, back, close, share, trash, heart, info, album, play, pause, scan, more, edit, grid, user, house, video, phone, pin, copy, blur, clock, file, cal, text, restore, down, pen, merge, minus, check };

/** h('button.ic', {onclick}, con…) — chữ luôn được chèn dạng văn bản, không phải HTML. */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k in e && k !== 'role') e[k] = v; else e.setAttribute(k, v); }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
export function icon(n) { const t = document.createElement('template'); t.innerHTML = ICONS[n].replace(/<!--.*?-->/s, '').trim(); const s = t.content.firstChild; s.setAttribute('aria-hidden', 'true'); s.removeAttribute('class'); return s; }
export const ibtn = (n, label, onclick) => h('button.ic', { onclick, 'aria-label': label }, icon(n));
export const btn = (label, onclick, kind = '') => h('button.btn' + (kind && '.' + kind), { onclick }, label);
export const li = (ic, title, sub, onclick, right) => h('button.li', { onclick }, icon(ic), h('div', null, title, sub && h('small', null, sub)), right && h('em', null, right));
export const sec = (t, more) => h('div.sec', null, h('span', null, t), more && h('button', { onclick: more }, 'Xem tất cả'));
export const empty = (t, d) => h('div.empty', null, h('b', null, t), d);
export const thumb = (id, s = 320) => h('img', { src: `/thumb/${id}?s=${s}`, loading: 'lazy', alt: '', draggable: false });
export const num = (n) => n.toLocaleString('vi-VN');
export const size = (b) => (b >= 1e9 ? (b / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' GB' : b >= 1e6 ? num(Math.round(b / 1e6)) + ' MB' : num(Math.max(1, Math.round(b / 1e3))) + ' KB');

const layers = []; // mọi thứ đóng được bằng nút Back
export const pushLayer = (f) => { layers.push(f); return () => { const i = layers.indexOf(f); if (i >= 0) layers.splice(i, 1); }; };
export const popLayer = () => { const f = layers.at(-1); if (!f) return false; f(); return true; };

export function sheet(...kids) {
  const el = h('div.shade', { onclick: (e) => e.target === el && shut() }, h('div.sheet', { role: 'dialog', 'aria-modal': 'true' }, ...kids));
  const off = pushLayer(() => shut());
  function shut() { off(); el.remove(); el.onshut?.(); }
  document.body.append(el); el.shut = shut;
  return el;
}
export const ask = (title, body, yes, kind = 'main') => new Promise((ok) => {
  let v = false;
  const s = sheet(h('h2', null, title), body && h('p', null, body), h('div.btns', null, btn('Huỷ', () => s.shut()), btn(yes, () => { v = true; s.shut(); }, kind)));
  s.onshut = () => ok(v);
});
export const prompt = (title, value, hint, suggestions = []) => new Promise((ok) => {
  let v = null;
  const inp = h('input', { type: 'text', value: value || '', placeholder: hint, maxLength: 60, 'aria-label': title, onkeydown: (e) => e.key === 'Enter' && done() });
  const done = (x) => { v = x ?? inp.value.trim(); s.shut(); };
  const s = sheet(h('h2', null, title), inp, suggestions.length > 0 && h('div.chips', null, suggestions.map((x) => h('button.chip', { onclick: () => done(x) }, x))), h('div.btns', null, btn('Huỷ', () => s.shut()), btn('Lưu', () => done(), 'main')));
  s.onshut = () => ok(v);
  inp.focus();
});
let tt;
export function toast(m) { document.querySelector('.toast')?.remove(); const t = h('div.toast', { role: 'status' }, m); document.body.append(t); clearTimeout(tt); tt = setTimeout(() => t.remove(), 3500); }
