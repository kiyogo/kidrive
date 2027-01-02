// Lưới ảnh ảo. Mỗi lúc chỉ có vài chục ô trong trang, ô ra khỏi màn hình được dùng lại cho ảnh mới,
// và khi vuốt thật nhanh thì chưa tải ảnh, nên 50.000 ảnh vẫn cuộn mượt trên máy yếu.
import { h, icon, tick, animate } from './ui.js';
import { S, touch, isVideo, strong } from './lib.js';

const GAP = 2, HEAD = 50, FAST = 5; // FAST: px mỗi mili giây
export const LEVELS = [2, 3, 5, 8];
export const clock = (ms) => { const s = Math.round(ms / 1000), p = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };
const ready = new Set(); // ảnh đã hiện một lần thì lần sau khỏi làm mờ dần

/** opts: { open(ids, i, rect), onPick(set|null), onTop(id), onScroll(y), zoom(cols), cols() } */
export function createGrid(opts) {
  const body = h('div.grid'), lead = h('div'), tail = h('div.pad'), knob = h('div.knob', { 'aria-hidden': 'true' }, h('b')), scroll = h('div.scroll', null, lead, body, tail), el = h('div', { style: 'position:absolute;inset:0' }, scroll, knob);
  let secs = [], ids = [], total = 0, cell = 0, cols = 3, off = 0, picked = null, raf = 0, tags = null, lastY = 0, lastT = 0, speed = 0, settle, topId;
  const live = new Map(), pool = [];
  const wanted = () => (opts.cols ? opts.cols() : S.set.cols);

  function layout() {
    const w = scroll.clientWidth; if (!w) return;
    cols = wanted() * Math.max(1, Math.round(w / 440)); cell = (w - GAP * (cols - 1)) / cols;
    let y = 0, at = 0; ids = [];
    for (const s of secs) { s.y = y; s.h = s.title ? HEAD : 0; s.at = at; s.end = y + s.h + Math.ceil(s.ids.length / cols) * (cell + GAP); y = s.end + (s.title ? 12 : 0); at += s.ids.length; }
    ids = secs.length === 1 ? secs[0].ids : secs.flatMap((s) => s.ids);
    total = y; body.style.height = y + 'px'; for (const [k, n] of live) drop(k, n); paint();
  }
  function drop(k, n) { live.delete(k); if (typeof k === 'string') return n.remove(); n.style.transform = 'translate3d(-9999px,0,0)'; n.style.visibility = 'hidden'; n.id_ = null; pool.push(n); }
  const queue = () => { raf ||= requestAnimationFrame(() => { raf = 0; paint(); }); };

  function paint() {
    off = lead.offsetHeight; const top = scroll.scrollTop - off, H = scroll.clientHeight, a = top - H * 0.4, b = top + H * 1.5, keep = new Set(), lazy = speed > FAST, fresh = [];
    for (const s of secs) {
      if (s.end < a || s.y > b) continue;
      if (s.title && s.y + HEAD > a) { const k = 'h' + s.y; keep.add(k); if (!live.has(k)) { const n = h('div.head', { style: `transform:translateY(${s.y}px);height:${HEAD}px` }, s.title, s.sub && h('small', null, s.sub)); live.set(k, n); body.append(n); } }
      const y0 = s.y + s.h, r0 = Math.max(0, Math.floor((a - y0) / (cell + GAP))), r1 = Math.ceil((b - y0) / (cell + GAP));
      for (let i = r0 * cols; i < Math.min(s.ids.length, r1 * cols); i++) { const k = s.at + i; keep.add(k); if (!live.has(k)) fresh.push([k, s.ids[i], (i % cols) * (cell + GAP), y0 + Math.floor(i / cols) * (cell + GAP)]); }
    }
    for (const [k, n] of live) if (!keep.has(k)) drop(k, n);
    for (const [k, id, x, y] of fresh) live.set(k, fill(pool.pop() || make(), k, id, x, y));
    if (!lazy) for (const [k, n] of live) if (typeof k === 'number' && !n.img.src_) show(n);
    if (opts.onTop) { const s = secs.find((s) => s.end > top) || secs.at(-1); if (s) { const id = s.ids[Math.min(s.ids.length - 1, Math.max(0, Math.floor((top + cell - s.y - s.h) / (cell + GAP))) * cols)]; if (id !== topId) opts.onTop(topId = id); } }
  }
  function make() {
    const img = h('img', { alt: '', draggable: false, decoding: 'async' }), n = h('button.cell', null, img);
    n.img = img; img.onload = () => { ready.add(img.src_); img.classList.add('in'); }; body.append(n); return n;
  }
  function fill(n, k, id, x, y) {
    const m = S.byId.get(id), fav = S.rec.get(id)?.fav, tag = tags?.get(id);
    n.id_ = id; n.k = k; n.style.visibility = ''; n.style.width = n.style.height = cell + 'px'; n.style.transform = `translate3d(${x}px,${y}px,0)`; n.setAttribute('aria-label', m?.name || '');
    n.img.className = ''; n.img.src_ = null; while (n.lastChild !== n.img) n.lastChild.remove();
    if (isVideo({ id }) && cols < 8) n.append(h('span', null, clock(m?.dur || 0)));
    if (fav && cols < 8) n.append(h('span.fav', null, icon('heart'))); if (tag) n.append(h('span.tag', null, tag));
    if (opts.onPick) n.append(h('b')); n.classList.toggle('sel', !!picked?.has(id));
    return n;
  }
  function show(n) { const px = cell * devicePixelRatio, u = `/thumb/${n.id_}?s=${px < 150 ? 128 : px > 330 && strong() ? 384 : 256}`; n.img.src_ = u; if (ready.has(u)) n.img.className = 'in now'; n.img.src = u; }

  scroll.addEventListener('scroll', (e) => {
    touch(); const y = scroll.scrollTop, t = e.timeStamp; speed = Math.abs(y - lastY) / Math.max(1, t - lastT); lastY = y; lastT = t; queue(); opts.onScroll?.(y); place();
    clearTimeout(settle); settle = setTimeout(() => { speed = 0; queue(); }, 90);
  }, { passive: true });

  /* ---- chạm, nhấn giữ, kéo để chọn ---- */
  const at = (e) => e.target.closest?.('.cell'); let hold, held = false, p0, sweep = null;
  const reset = () => { clearTimeout(hold); sweep = null; };
  body.addEventListener('pointerdown', (e) => {
    held = false; p0 = e; const n = at(e); clearTimeout(hold); if (!n || !opts.onPick) return;
    hold = setTimeout(() => { held = true; tick(true); if (!picked) setPick(new Set()); set(n.id_, !picked.has(n.id_)); sweep = { from: n.k, on: picked?.has(n.id_), base: new Set(picked) }; }, 380);
  });
  body.addEventListener('pointermove', (e) => {
    if (!p0) return; const dx = Math.abs(e.clientX - p0.clientX), dy = Math.abs(e.clientY - p0.clientY);
    if (!held && dx + dy > 9) clearTimeout(hold);
    if (picked && !sweep && dx > 14 && dx > dy * 1.5) { const n = at(p0); if (n) { held = true; sweep = { from: n.k, on: !picked.has(n.id_), base: new Set(picked) }; } }
    if (!sweep) return; const n = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cell'); if (!n || n.k === sweep.to) return;
    sweep.to = n.k; const s = new Set(sweep.base); for (let i = Math.min(sweep.from, n.k); i <= Math.max(sweep.from, n.k); i++) sweep.on ? s.add(ids[i]) : s.delete(ids[i]); setPick(s);
  });
  for (const t of ['pointerup', 'pointercancel']) body.addEventListener(t, reset);
  body.addEventListener('contextmenu', (e) => e.preventDefault());
  body.addEventListener('click', (e) => { const n = at(e); if (!n) return; if (held) { held = false; return; } if (picked) { tick(); set(n.id_, !picked.has(n.id_)); } else opts.open(ids, n.k, n); });
  function set(id, on) { on ? picked.add(id) : picked.delete(id); setPick(picked); }
  function setPick(s) { picked = s; body.classList.toggle('pick', !!s); for (const [k, n] of live) if (typeof k === 'number') n.classList.toggle('sel', !!s?.has(n.id_)); opts.onPick?.(s); }

  /* ---- chụm để đổi cỡ lưới ---- */
  let pinch = null; const gap = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroll.addEventListener('touchstart', (e) => { if (e.touches.length === 2 && opts.zoom) { clearTimeout(hold); held = true; const y = (e.touches[0].clientY + e.touches[1].clientY) / 2; pinch = { d: gap(e.touches), y, k: 1 }; } }, { passive: true });
  scroll.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return; pinch.k = gap(e.touches) / pinch.d;
    const i = LEVELS.indexOf(wanted()), to = pinch.k > 1.32 ? LEVELS[i - 1] : pinch.k < 0.76 ? LEVELS[i + 1] : null;
    if (to) { zoomTo(to, pinch.y, pinch.k); pinch.d = gap(e.touches); return; }
    body.style.transformOrigin = `50% ${scroll.scrollTop - off + pinch.y}px`; body.style.transform = `scale(${1 + (pinch.k - 1) * 0.35})`;
  }, { passive: true });
  const unpinch = () => { if (!pinch) return; pinch = null; setTimeout(() => { held = false; }, 60); if (body.style.transform) { animate(body, [{ transform: body.style.transform }, { transform: 'none' }], 260).then(() => body.getAnimations().forEach((a) => a.cancel())); body.style.transform = ''; } };
  scroll.addEventListener('touchend', unpinch, { passive: true }); scroll.addEventListener('touchcancel', unpinch, { passive: true });
  /** Đổi số cột mà vẫn giữ ảnh dưới ngón tay ở nguyên chỗ. */
  function zoomTo(to, y = scroll.clientHeight / 2, k = to < wanted() ? 1.2 : 0.8) {
    const mid = scroll.scrollTop - off + y; let best = null, d = 1e9;
    for (const [key, n] of live) if (typeof key === 'number') { const r = Math.abs(n.getBoundingClientRect().top - scroll.getBoundingClientRect().top + cell / 2 - y); if (r < d) { d = r; best = key; } }
    opts.zoom(to); body.style.transform = ''; layout(); tick();
    const s = secs.find((x) => best >= x.at && best < x.at + x.ids.length); if (s) scroll.scrollTop = off + s.y + s.h + Math.floor((best - s.at) / cols) * (cell + GAP) + cell / 2 - y;
    speed = 0; paint(); body.style.transformOrigin = `50% ${mid}px`; animate(body, [{ transform: `scale(${k > 1 ? 0.86 : 1.12})`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], 320).then(() => body.getAnimations().forEach((a) => a.cancel()));
  }

  /* ---- thanh kéo nhanh ---- */
  let fade, drag = false; const range = () => Math.max(1, scroll.scrollHeight - scroll.clientHeight), room = () => scroll.clientHeight - 300;
  function place() { if (!opts.scrub || total < scroll.clientHeight * 4) return; knob.style.transform = `translateY(${120 + scroll.scrollTop / range() * room()}px)`; knob.classList.add('show'); clearTimeout(fade); if (!drag) fade = setTimeout(() => knob.classList.remove('show'), 1200); }
  knob.addEventListener('pointerdown', (e) => { drag = true; knob.classList.add('drag'); knob.setPointerCapture(e.pointerId); tick(); });
  knob.addEventListener('pointermove', (e) => { if (drag) scroll.scrollTop = (e.clientY - 148) / room() * range(); });
  for (const t of ['pointerup', 'pointercancel']) knob.addEventListener(t, () => { drag = false; knob.classList.remove('drag'); place(); });

  let width = 0; new ResizeObserver(() => { if (scroll.clientWidth && scroll.clientWidth !== width) { width = scroll.clientWidth; layout(); } else queue(); }).observe(scroll); new ResizeObserver(queue).observe(lead);
  return {
    el, lead, scroll, zoomTo, layout, pick: setPick, get picked() { return picked; }, get ids() { return ids; },
    set(s, t) { secs = s.filter((x) => x.ids.length); tags = t || null; topId = undefined; layout(); if (picked) { const have = new Set(ids), p = new Set([...picked].filter((i) => have.has(i))); setPick(p.size ? p : null); } },
    /** Ô của một ảnh nếu đang nhìn thấy, để ảnh thu về đúng chỗ khi đóng. */
    cellOf(id) { for (const [k, n] of live) if (typeof k === 'number' && n.id_ === id) { const r = n.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight ? n : null; } return null; },
    reveal(id) { const i = ids.indexOf(id), s = secs.find((x) => i >= x.at && i < x.at + x.ids.length); if (!s || this.cellOf(id)) return; scroll.scrollTop = off + s.y + s.h + Math.floor((i - s.at) / cols) * (cell + GAP) - scroll.clientHeight / 2 + cell / 2; speed = 0; paint(); },
  };
}
