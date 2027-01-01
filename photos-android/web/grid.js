// Lưới ảnh ảo: chỉ giữ trong DOM các ô đang nhìn thấy, nên 50.000 ảnh vẫn cuộn nhẹ.
import { h, icon, num } from './ui.js';
import { S, touch, isVideo, strong } from './lib.js';

const GAP = 2, HEAD = 46;
export const clock = (ms) => { const s = Math.round(ms / 1000), p = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };

/** opts: { open(ids,i), onPick(set|null), scrub } */
export function createGrid(opts) {
  const body = h('div.grid'), lead = h('div'), scroll = h('div.scroll', { onscroll: () => { touch(); paint(); showBar(); } }, lead, body);
  const label = h('span'), bar = h('div.thumbbar', { 'aria-hidden': 'true' }, h('b'), label), el = h('div.page', { style: 'position:relative;flex:1;min-height:0' }, scroll, opts.scrub && bar);
  let secs = [], ids = [], rows = [], total = 0, cell = 0, cols = 3, live = new Map(), picked = null, raf = 0, tags = null;

  function layout() {
    const w = scroll.clientWidth; if (!w) return;
    cols = Math.max(S.set.cols, Math.round(w / 420 * S.set.cols)); cell = (w - GAP * (cols - 1)) / cols;
    rows = []; ids = []; let y = 0;
    for (const s of secs) {
      if (s.title) { rows.push({ y, hgt: HEAD, s }); y += HEAD; }
      for (let i = 0; i < s.ids.length; i += cols) { rows.push({ y, hgt: cell + GAP, at: ids.length + i, n: Math.min(cols, s.ids.length - i) }); y += cell + GAP; }
      ids.push(...s.ids); if (s.title) y += 10;
    }
    total = y; body.style.height = y + 'px';
    live.forEach((n) => n.remove()); live.clear(); paint(true);
  }
  function paint(now) {
    if (!now) { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(true); }); return; }
    const top = scroll.scrollTop - lead.offsetHeight, a = top - 500, b = top + scroll.clientHeight + 700, keep = new Set();
    let lo = 0, hi = rows.length;
    while (lo < hi) { const m = (lo + hi) >> 1; rows[m].y + rows[m].hgt < a ? (lo = m + 1) : (hi = m); }
    for (let r = lo; r < rows.length && rows[r].y < b; r++) {
      const R = rows[r];
      if (R.s) { const k = 'h' + r; keep.add(k); if (!live.has(k)) { const n = h('div.head', { style: `top:${R.y}px;height:${HEAD}px` }, R.s.title, R.s.sub && h('small', null, R.s.sub)); live.set(k, n); body.append(n); } continue; }
      for (let i = 0; i < R.n; i++) { const idx = R.at + i, k = 'c' + idx; keep.add(k); if (!live.has(k)) { const n = make(idx, R.y, i); live.set(k, n); body.append(n); } }
    }
    for (const [k, n] of live) if (!keep.has(k)) { const g = n.querySelector('img'); if (g) g.src = ''; n.remove(); live.delete(k); }
  }
  function make(idx, y, c) {
    const id = ids[idx], m = S.byId.get(id) || { id, name: '' }, px = cell * devicePixelRatio;
    const n = h('button.cell', { style: `top:${y}px;left:${c * (cell + GAP)}px;width:${cell}px;height:${cell}px`, 'aria-label': m.name },
      h('img', { src: `/thumb/${id}?s=${px > 300 && strong() ? 384 : 256}`, alt: '', draggable: false, decoding: 'async' }),
      isVideo(m) && h('i.dur', null, clock(m.dur)), S.rec.get(id)?.fav && h('i.fav', null, icon('heart')), tags?.has(id) && h('i.tag', null, tags.get(id)));
    n.dataset.i = idx; if (picked?.has(id)) n.classList.add('sel');
    return n;
  }
  const at = (e) => { const c = e.target.closest?.('.cell'); return c ? +c.dataset.i : -1; };
  let hold, held = false, sx, sy;
  body.addEventListener('pointerdown', (e) => { held = false; sx = e.clientX; sy = e.clientY; const i = at(e); clearTimeout(hold); if (i >= 0 && opts.onPick) hold = setTimeout(() => { held = true; navigator.vibrate?.(15); if (!picked) setPick(new Set()); toggle(i); }, 420); });
  body.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(hold); });
  for (const t of ['pointerup', 'pointercancel']) body.addEventListener(t, () => clearTimeout(hold));
  body.addEventListener('contextmenu', (e) => e.preventDefault());
  body.addEventListener('click', (e) => { const i = at(e); if (i < 0) return; if (held) { held = false; return; } picked ? toggle(i) : opts.open(ids, i); });
  function toggle(i) { const id = ids[i]; picked.has(id) ? picked.delete(id) : picked.add(id); live.get('c' + i)?.classList.toggle('sel', picked.has(id)); if (!picked.size) setPick(null); else opts.onPick(picked); }
  function setPick(s) { picked = s; body.classList.toggle('pick', !!s); live.forEach((n) => n.dataset.i && n.classList.toggle('sel', !!s?.has(ids[+n.dataset.i]))); opts.onPick?.(s); }

  let fade, drag = false;
  const range = () => Math.max(1, scroll.scrollHeight - scroll.clientHeight);
  function showBar() {
    if (!opts.scrub || total < scroll.clientHeight * 3) return;
    bar.style.top = scroll.scrollTop / range() * (scroll.clientHeight - 48) + 'px'; bar.classList.add('show');
    const y = scroll.scrollTop - lead.offsetHeight, r = rows.findLast((x) => x.s && x.y <= Math.max(0, y)); if (r) label.textContent = r.s.short || r.s.title;
    clearTimeout(fade); if (!drag) fade = setTimeout(() => bar.classList.remove('show'), 1400);
  }
  bar.addEventListener('pointerdown', (e) => { drag = true; bar.classList.add('drag'); bar.setPointerCapture(e.pointerId); });
  bar.addEventListener('pointermove', (e) => { if (drag) scroll.scrollTop = (e.clientY - scroll.getBoundingClientRect().top - 24) / (scroll.clientHeight - 48) * range(); });
  for (const t of ['pointerup', 'pointercancel']) bar.addEventListener(t, () => { drag = false; bar.classList.remove('drag'); showBar(); });

  let width = 0;
  new ResizeObserver(() => { if (scroll.clientWidth && scroll.clientWidth !== width) { width = scroll.clientWidth; layout(); } else paint(); }).observe(scroll);
  new ResizeObserver(() => paint()).observe(lead);
  return {
    el, lead, scroll,
    set(s, t) { secs = s.filter((x) => x.ids.length); tags = t || null; if (picked) { const have = new Set(secs.flatMap((x) => x.ids)); const p = new Set([...picked].filter((i) => have.has(i))); setPick(p.size ? p : null); } layout(); },
    pick: setPick, get picked() { return picked; }, get ids() { return ids; }, layout,
  };
}

const DAY = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long' }), DAYY = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' });
export const cap = (s) => s[0].toUpperCase() + s.slice(1);
export function byDay(ids) {
  const now = new Date(), t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), out = []; let key = null;
  for (const id of ids) {
    const d = new Date(S.byId.get(id).time), k = d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate();
    if (k !== key) { key = k; const t = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); out.push({ title: t === t0 ? 'Hôm nay' : Math.round((t0 - t) / 864e5) === 1 ? 'Hôm qua' : d.getFullYear() === now.getFullYear() ? cap(DAY.format(d)) : DAYY.format(d), short: `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`, ids: [] }); }
    out.at(-1).ids.push(id);
  }
  out.forEach((s) => { if (s.ids.length > 9) s.sub = num(s.ids.length) + ' mục'; });
  return out;
}
