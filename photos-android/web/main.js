import { h, icon, ibtn, btn, li, list, sec, empty, thumb, num, size, sheet, menu, ask, prompt, toast, tick, animate, pushLayer, popLayer } from './ui.js';
import * as L from './lib.js';
import { S, subscribe } from './lib.js';
import { call, on, onBack } from './kd.js';
import { createGrid, LEVELS } from './grid.js';
import { openViewer, faceImg } from './viewer.js';

const app = document.getElementById('app'), root = document.documentElement, dock = h('div.dock');
const $ = {}, pages = []; // $: ba trang chính; pages: các trang đang mở chồng lên
let current = 'photos';

// ---------- khung ----------
function themed() {
  const dark = S.set.theme === 'dark' || (S.set.theme === 'auto' && S.info.dark);
  root.toggleAttribute('data-dark', dark); root.classList.toggle('lite', !L.strong());
  call('theme', { color: dark ? '#000000' : '#ffffff', light: !dark });
}
on('insets', (v) => { if (v.top) root.style.setProperty('--top', v.top + 'px'); root.style.setProperty('--bot', (v.bottom || 0) + 'px'); root.classList.toggle('keys', !!v.keyboard); });

function go(name) {
  const same = current === name; current = name;
  for (const [k, p] of Object.entries($)) p.el.hidden = k !== name;
  const [a, b] = dock.querySelectorAll('.tabs button'), dot = dock.querySelector('.tabs i'), find = dock.querySelector('.round');
  for (const [n, k] of [[a, 'photos'], [b, 'library'], [find, 'search']]) { n.classList.toggle('on', k === name); n.setAttribute('aria-selected', k === name); }
  dot.style.transform = name === 'library' ? 'translateX(112px)' : ''; dot.style.opacity = name === 'search' ? 0 : 1;
  same ? $[name].top?.() : $[name].show?.();
}
/** Thanh đầu trang trong suốt, hiện nền mờ khi nội dung trôi xuống dưới nó. */
function navbar(title, left, right, cls = '') {
  const t = h('h2', null, title), n = h('div.nav' + cls, null, h('div.side', null, left), t, h('div.side', null, right));
  return { el: n, title: t, track: (scroll, from = 6) => scroll.addEventListener('scroll', () => n.classList.toggle('solid', scroll.scrollTop > from), { passive: true }) };
}
/** Trang trượt từ phải vào, đóng bằng nút quay lại. */
function push(title, right = [], cls = '') {
  const undo = [], under = pages.at(-1)?.el || $[current].el, nav = navbar(title, [ibtn('back', 'Quay lại', () => close())], right);
  const el = h('div.page.over' + cls, null, nav.el), off = pushLayer(() => close()); let gone = false;
  const close = () => {
    if (gone) return; gone = true; off(); undo.forEach((f) => f()); pages.splice(pages.indexOf(page), 1); under.style.visibility = '';
    animate(under, [{ transform: 'translateX(-22%)' }, { transform: 'none' }], 340).then(() => under.getAnimations().forEach((a) => a.cancel()));
    animate(el, [{ transform: 'none' }, { transform: 'translateX(100%)' }], 340).then(() => el.remove());
  };
  const page = { el, nav: nav.el, title: nav.title, close, track: nav.track, live(f) { undo.push(subscribe(f)); } };
  pages.push(page); app.append(el);
  animate(under, [{ transform: 'none' }, { transform: 'translateX(-22%)' }], 360).then(() => { under.getAnimations().forEach((a) => a.cancel()); if (!gone) under.style.visibility = 'hidden'; });
  animate(el, [{ transform: 'translateX(100%)' }, { transform: 'none' }], 360).then(() => { if (!gone) el.getAnimations().forEach((a) => a.cancel()); });
  return page;
}
const space = (px) => h('div', { style: `height:calc(var(--top) + ${px}px)` });
/** Trang danh sách thường, không phải lưới ảnh. */
function plainPage(title, cls, right) { const p = push(title, right, cls), body = h('div'), scroll = h('div.scroll', null, space(62), body, h('div.pad')); p.track(scroll); p.el.append(scroll); return { ...p, fill: (...k) => body.replaceChildren(...k.flat(3).filter(Boolean)) }; }

// ---------- thao tác chung ----------
const api = { trash, addTo, similar: openSimilar, person: openEntity, themed };
async function trash(ids) {
  // Android 10 trở xuống không có thùng rác hệ thống.
  if (!S.info.canTrash && !(await ask(`Xoá vĩnh viễn ${num(ids.length)} mục?`, 'Android trên máy này không có thùng rác nên không lấy lại được.', 'Xoá', 'bad'))) return false;
  try { if (!(await call('trash', { ids, on: true }))) return false; } catch (e) { toast('Không xoá được: ' + e.message); return false; }
  toast(S.info.canTrash ? `Đã chuyển ${num(ids.length)} mục vào thùng rác` : `Đã xoá ${num(ids.length)} mục`);
  await L.scan(); return true;
}
const newAlbum = async (ids) => { const n = await prompt('Album mới', '', 'Ví dụ: Chuyến đi Đà Lạt'); if (!n) return null; const a = { name: n, ids: [...ids] }; await L.saveAlbum(a); return a; };
function addTo(ids) {
  return new Promise((ok) => {
    let chosen = false; const pick = (f) => async () => { chosen = true; s.shut(); ok(await f()); };
    const s = sheet(h('h2', null, 'Thêm vào album'), list(li('plus', 'Album mới', null, pick(async () => { const a = await newAlbum(ids); if (a) toast('Đã tạo album ' + a.name); return !!a; })),
      [...S.albums.values()].reverse().map((a) => li('images', a.name, num(L.albumIds(a).length) + ' mục', pick(async () => { a.ids = [...new Set([...a.ids, ...ids])]; await L.saveAlbum(a); toast('Đã thêm vào ' + a.name); return true; })))));
    s.onshut = () => chosen || ok(false);
  });
}
/** Lưới kèm thanh thao tác khi đang chọn nhiều ảnh. extra/actions: [icon, nhãn, việc(ids)]. */
function gridWith(opts = {}) {
  let top = null, bar = null, off = null, n;
  const g = createGrid({
    ...opts, open: opts.open || ((ids, i, cell) => { opts.opened?.(); openViewer(ids, i, api, g, cell); }),
    onPick(p) {
      if (!p) { if (!top) return; off(); dock.classList.remove('off'); app.classList.remove('picking'); const [a, b] = [top, bar]; top = bar = off = null; animate(a, [{}, { opacity: 0 }], 180).then(() => a.remove()); animate(b, [{}, { opacity: 0, transform: 'translateY(60%)' }], 220).then(() => b.remove()); return; }
      if (!top) {
        off = pushLayer(() => g.pick(null)); dock.classList.add('off'); app.classList.add('picking'); n = h('h2');
        const act = ([ic, label, f]) => h('button.tap', { onclick: async () => { const ids = [...g.picked]; if (!ids.length) return toast('Chọn ít nhất một ảnh'); if (await f(ids) !== false) g.pick(null); } }, icon(ic), label);
        const extra = opts.extra?.() || [];
        const acts = opts.actions || [['share', 'Chia sẻ', async (ids) => { if (ids.length > 100) { toast('Chia sẻ tối đa 100 mục mỗi lần'); return false; } await call('share', { ids }); }],
          ['heart', 'Thích', (ids) => L.setFav(ids, !ids.every((i) => S.rec.get(i)?.fav))], ...(extra.length > 1 ? [] : [['album', 'Album', addTo]]), ...extra, ['trash', 'Xoá', trash]];
        top = h('div.nav.picks', null, h('div.side', null, ibtn('close', 'Bỏ chọn', () => g.pick(null))), n, h('button.pill.glass.tap', { onclick: () => g.pick(g.picked.size === g.ids.length ? new Set() : new Set(g.ids)) }, 'Tất cả'));
        bar = h('div.dock', null, h('div.acts.glass', { role: 'toolbar' }, acts.map(act))); g.el.append(top, bar);
        animate(top, [{ opacity: 0 }, { opacity: 1 }], 200); animate(bar, [{ opacity: 0, transform: 'translateY(60%)' }, { opacity: 1, transform: 'none' }], 320);
      }
      n.textContent = p.size ? `${num(p.size)} đã chọn` : 'Chọn ảnh';
    },
  });
  return g;
}
const picker = (g) => h('button.pill.glass.tap', { onclick: () => g().pick(new Set()) }, 'Chọn');
/** Trang lưới ảnh. get() trả về danh sách mã ảnh, hoặc các mục {title, sub, ids}. */
function openList(title, get, o = {}) {
  const p = push(title, o.right || [picker(() => g)]), none = h('div'), g = gridWith({ scrub: true, cols: () => S.set.cols, zoom: (c) => L.saveSet({ cols: c }), ...o });
  const draw = () => { const r = get(), s = r.length && typeof r[0] === 'object' ? r : [{ ids: r }]; g.set(s, o.tags?.()); none.replaceChildren(...(r.length ? [] : [empty(o.none || 'Chưa có ảnh nào', o.noneSub || '')])); };
  g.lead.append(space(o.lead ? 62 : 58), ...(o.lead ? [o.lead] : []), none); p.el.append(g.el); p.track(g.scroll); draw();
  let t; p.live((w) => { if (w !== 'job' && w !== 'set') { clearTimeout(t); t = setTimeout(draw, 50); } });
  return { ...p, grid: g, draw };
}

// ---------- Thư viện ----------
const DAY = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long' });
function dateLabel(t) {
  const d = new Date(t), n = new Date(), days = Math.round((new Date(n).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (S.set.cols >= 5) return `Tháng ${d.getMonth() + 1}, ${d.getFullYear()}`;
  return days === 0 ? 'Hôm nay' : days === 1 ? 'Hôm qua' : d.getFullYear() === n.getFullYear() || days < 60 ? DAY.format(d) : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}
const FILTERS = [['all', 'Tất cả', () => true], ['fav', 'Yêu thích', (m) => S.rec.get(m.id)?.fav], ['photo', 'Chỉ ảnh', (m) => !L.isVideo(m)], ['video', 'Chỉ video', L.isVideo], ['noshot', 'Ẩn ảnh màn hình', (m) => !L.isShot(m)]];
function photosPage() {
  const title = h('h1', null, 'Thư viện'), ring = h('button.ic.glass.tap', { onclick: openJob, 'aria-label': 'Đang xử lý ảnh' }), none = h('div'); let filter = 'all', topId = null;
  const more = ibtn('more', 'Thêm', () => menu(more, [
    S.set.cols > LEVELS[0] && ['bigger', 'Phóng to ô', () => g.zoomTo(LEVELS[LEVELS.indexOf(S.set.cols) - 1])], S.set.cols < LEVELS.at(-1) && ['smaller', 'Thu nhỏ ô', () => g.zoomTo(LEVELS[LEVELS.indexOf(S.set.cols) + 1])],
    ['edit', filter === 'all' ? 'Lọc' : 'Lọc: ' + FILTERS.find((f) => f[0] === filter)[1], () => menu(more, FILTERS.map(([k, t]) => [k === filter && 'check', t, () => { filter = k; items(); g.scroll.scrollTop = 0; }]))], ['settings', 'Cài đặt', openSettings]]));
  const head = () => { title.textContent = g.scroll.scrollTop < 30 || !topId ? (filter === 'all' ? 'Thư viện' : FILTERS.find((f) => f[0] === filter)[1]) : dateLabel(S.byId.get(topId)?.time || 0); };
  const g = gridWith({ scrub: true, cols: () => S.set.cols, zoom: (c) => { L.saveSet({ cols: c }); head(); }, onTop: (id) => { topId = id; head(); }, onScroll: (y) => { if (y < 60) head(); } });
  g.lead.append(space(62), none);
  const el = h('div.page', null, h('div.veil', null, title, ring, picker(() => g), more), g.el);
  function items() {
    const f = FILTERS.find((x) => x[0] === filter)[2], ids = S.items.filter(f).map((m) => m.id); g.set([{ ids }]); head();
    none.replaceChildren(...(S.info.access === 'none' ? [empty('Chưa có quyền xem ảnh', 'KiDrive cần quyền này để hiển thị ảnh trong máy.'), h('div.btns', { style: 'justify-content:center' }, btn('Cấp quyền', grant, 'main'))]
      : !ids.length ? [empty(filter === 'all' ? 'Chưa có ảnh nào' : 'Không có mục nào', filter === 'all' ? 'Ảnh và video trong máy sẽ hiện ở đây.' : 'Đổi bộ lọc ở nút ba chấm để xem lại tất cả.')]
      : S.info.access === 'partial' ? [h('div.note', null, h('b', null, 'Chỉ thấy một số ảnh'), h('p', null, 'Bạn đang cho phép KiDrive xem một phần thư viện.'), h('div.btns', null, btn('Chọn thêm ảnh', grant, 'sm')))] : []));
  }
  function job() { const j = S.job, live = j.state !== 'idle' && j.total > 0; ring.hidden = !live; ring.style.display = live ? '' : 'none'; if (live) ring.replaceChildren(ringOf(j.done / j.total)); }
  let t; subscribe((w) => { if (w === 'items') items(); if (w === 'fav') { clearTimeout(t); t = setTimeout(items, 60); } if (w === 'job') job(); }); job();
  return { el, items, show: () => g.layout(), top: () => g.scroll.scrollTo({ top: 0, behavior: g.scroll.scrollTop > 6000 ? 'auto' : 'smooth' }) };
}
function ringOf(p) {
  const t = document.createElement('template'); t.innerHTML = `<svg class="ring" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="8.5"/><circle cx="11" cy="11" r="8.5" stroke-dasharray="53.4" stroke-dashoffset="${53.4 * (1 - Math.max(0.04, p))}"/></svg>`; return t.content.firstChild;
}
function jobText() {
  const j = S.job, n = `${num(j.done)} trên ${num(j.total)} mục`;
  if (j.user) return ['Đã tạm dừng', n];
  return { run: [j.deep ? 'Đang xem kỹ từng phần ảnh' : 'Đang xử lý ảnh để tìm kiếm', n], hot: ['Tạm nghỉ vì máy nóng', 'KiDrive tự chạy tiếp khi máy nguội.'], battery: ['Tạm nghỉ vì pin dưới 20%', 'KiDrive chạy tiếp khi bạn cắm sạc.'], charge: ['Chờ cắm sạc', 'Bạn đang chọn chỉ xử lý khi sạc.'] }[j.state] || ['Đã xử lý xong', ''];
}
function openJob() {
  const t = h('h2'), d = h('p'), bar = h('i'), b = btn('', () => L.setPaused(!S.job.user)), s = sheet(t, d, h('div', { style: 'padding:4px 20px 0' }, h('div.prog', null, bar)), h('p.hint', { style: 'padding-top:14px' }, 'Chỉ chạy khi app đang mở. Ảnh không rời khỏi máy.'), h('div.btns', null, b));
  const draw = () => { const [a, c] = jobText(); t.textContent = a; d.textContent = c; bar.style.transform = `scaleX(${S.job.total ? S.job.done / S.job.total : 1})`; b.textContent = S.job.user ? 'Tiếp tục' : 'Tạm dừng'; b.style.display = S.job.state === 'idle' ? 'none' : ''; };
  draw(); s.onshut = subscribe((w) => w === 'job' && draw());
}
async function grant() {
  const r = await call('permission'); await L.scan();
  if (r === 'none' && await ask('Chưa có quyền xem ảnh', 'Nếu Android không hỏi nữa, hãy mở cài đặt ứng dụng rồi bật quyền Ảnh và video.', 'Mở cài đặt')) call('appSettings');
}

// ---------- Tìm kiếm ----------
const TRY = ['ngôi nhà mái đỏ cạnh biển', 'con chó tháng trước', 'hoá đơn năm nay', 'hoàng hôn không có người', 'ảnh màn hình hôm qua', 'món ăn dịp Tết'];
function searchPage() {
  let turn = 0, tm, query = '', skip = [], off = null, result = null;
  const inp = h('input', { type: 'search', placeholder: 'Người, nơi chụp, đồ vật, chữ', 'aria-label': 'Tìm ảnh', enterKeyHint: 'search', autocomplete: 'off', spellcheck: false });
  const wipe = ibtn('close', 'Xoá chữ', () => { inp.value = ''; typed(); inp.focus(); }, ''); wipe.style.visibility = 'hidden';
  const seek = h('div.seek', null, h('h1', null, 'Tìm kiếm'), h('div.field', null, icon('search'), inp, wipe), h('button.cancel', { onclick: () => leave() }, 'Huỷ'));
  const start = h('div.scroll.start'), top = h('div'), body = h('div'); start.append(body, h('div.pad'));
  const g = gridWith({ scrub: true, cols: () => Math.max(3, S.set.cols), opened: () => keepRecent(), extra: () => (result?.ranked ? [['check', 'Đúng ý', (ids) => teach(ids, true)], ['minus', 'Không phải', (ids) => teach(ids, false)]] : []) });
  g.lead.append(space(68), top); g.el.style.visibility = 'hidden';
  const el = h('div.page', null, seek, start, g.el);
  const keepRecent = () => { const t = inp.value.trim(); if (t.length > 1) L.saveSet({ recent: [t, ...S.set.recent.filter((r) => r !== t)].slice(0, 8) }); };
  const teach = async (ids, good) => { await L.teach(result.key, ids, good); tick(); toast(good ? 'Đã đưa ảnh giống vậy lên trước' : 'Đã đẩy ảnh giống vậy xuống'); run(query); };

  function enter() { if (off) return; off = pushLayer(() => leave()); seek.classList.add('up'); L.warm(); }
  function leave() { off?.(); off = null; seek.classList.remove('up'); inp.value = ''; inp.blur(); typed(); start.scrollTop = 0; }
  const showGrid = (v) => { g.el.style.visibility = v ? '' : 'hidden'; start.style.visibility = v ? 'hidden' : ''; if (!v) g.pick(null); };
  function typed() {
    clearTimeout(tm); skip = []; const t = inp.value.trim(); wipe.style.visibility = inp.value ? '' : 'hidden';
    if (!t) { turn++; query = ''; result = null; g.set([]); showGrid(false); home(); return; }
    tm = setTimeout(() => run(t), L.strong() ? 260 : 480);
  }
  inp.addEventListener('focus', enter); inp.addEventListener('input', typed);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); clearTimeout(tm); keepRecent(); run(inp.value.trim()); } });
  start.addEventListener('scroll', () => inp.blur(), { passive: true }); g.scroll.addEventListener('scroll', () => { if (document.activeElement === inp && g.scroll.scrollTop > 20) inp.blur(); }, { passive: true });
  const use = (t) => { enter(); inp.value = t; wipe.style.visibility = ''; skip = []; clearTimeout(tm); keepRecent(); run(t.trim()); };

  function home() {
    const ps = L.people(2).slice(0, 12), hs = L.houses().filter((x) => x.ids.length > 1 || x.name).slice(0, 12), cats = L.CATS.filter((c) => c[0]).map((c) => [c[1], L.ofCat(c[0]), c[0]]).filter((c) => c[1].length);
    body.replaceChildren(...[
      S.set.recent.length > 0 && [h('div', { style: 'display:flex;align-items:baseline' }, sec('Gần đây'), h('button.pill.tap', { style: 'color:var(--tint);margin-right:5px', onclick: async () => { await L.saveSet({ recent: [] }); home(); } }, 'Xoá')), h('div.chips', null, S.set.recent.map((r) => h('button.chip.tap', { onclick: () => use(r) }, r)))],
      !S.info.modelReady && modelNote(), ps.length > 0 && [sec('Người', () => openEntities('person')), h('div.row', null, ps.map(faceCard))], !S.set.faces && faceNote(),
      hs.length > 0 && [sec('Nhà', () => openEntities('house')), h('div.row', null, hs.map(houseCard))],
      cats.length > 0 && [sec('Chủ đề'), h('div.tiles', null, cats.map(([t, ids, k]) => h('button.tile.tap', { onclick: () => openList(t, () => L.ofCat(k)) }, thumb(ids[0]), h('span', null, t))))],
      [sec('Thử tìm'), h('div.chips.wrap', null, TRY.map((t) => h('button.chip.tap', { onclick: () => use(t) }, t))), h('p.hint', null, 'Đặt chữ trong ngoặc kép để tìm đúng chữ đó trong ảnh.')],
    ].flat().filter(Boolean));
  }
  const hintRow = (t) => { const hs = document.activeElement === inp ? L.hints(t) : []; return hs.length > 0 && h('div.chips', null, hs.map((x) => h('button.chip.tap', { onclick: () => { inp.value = x.text; clearTimeout(tm); run(x.text.trim()); inp.focus(); } }, icon(x.icon), x.label))); };
  async function run(text) {
    if (!text) return; const t = ++turn; if (text !== query) { query = text; top.replaceChildren(...[hintRow(text), h('p.hint', null, 'Đang tìm…')].filter(Boolean)); }
    showGrid(true); let r;
    try { r = await L.search(text, skip); } catch (e) { if (t === turn) { g.set([]); top.replaceChildren(empty('Tìm kiếm bị lỗi', e.message)); } return; }
    if (t !== turn) return; result = r; const taught = r.lesson ? r.lesson.like.length + r.lesson.unlike.length : 0;
    top.replaceChildren(...[
      hintRow(text),
      (r.q.chips.length > 0 || taught > 0) && h('div.chips', null, r.q.chips.map((c) => h('button.chip.on.tap', { 'aria-label': 'Bỏ lọc ' + c.label, onclick: () => { skip.push(c.label); run(query); } }, c.label, icon('close'))), taught > 0 && h('button.chip.tap', { onclick: async () => { await L.unteach(r.key); run(query); } }, `Đã học ${taught} ảnh`, icon('close'))),
      r.needModel && modelNote(),
      r.ranked && r.q.unknown.length > 0 && h('p.hint', null, `Chưa hiểu từ “${r.q.unknown.join('”, “')}”, thử cách nói khác.`),
      r.ranked && r.waiting > 0 && h('p.hint', null, `Còn ${num(r.waiting)} mục chưa xử lý nên có thể thiếu kết quả.`),
      !r.count && !r.needModel && empty('Không tìm thấy ảnh nào', r.q.chips.length ? 'Thử bỏ bớt một bộ lọc ở trên.' : 'Thử mô tả ngắn hơn.'),
      r.count > 0 && !r.ranked && h('p.hint', null, num(r.count) + ' kết quả'),
    ].filter(Boolean)); g.scroll.scrollTop = 0;
    g.set(r.sections.map((s) => ({ ...s, sub: s.title && num(s.ids.length) })));
  }
  let t2; subscribe((w) => { if (['items', 'ents', 'model', 'set'].includes(w)) { clearTimeout(t2); t2 = setTimeout(() => { if (current !== 'search') return; if (!query) home(); else if (w === 'model' || w === 'items') run(query); }, 250); } });
  home();
  return { el, show: () => (query ? g.layout() : home()), top: () => { start.scrollTop = 0; inp.focus(); } };
}
async function openSimilar(id, box) {
  if (!S.info.modelReady) { S.modelShut = sheet(h('h2', null, 'Tìm ảnh giống'), modelNote()); return; }
  const wait = h('p.hint', null, 'Đang so sánh với ảnh trong máy…');
  let ids = []; const o = openList(box ? 'Giống vùng đã chọn' : 'Ảnh giống', () => ids, { none: ' ', lead: wait });
  try { ids = await L.similar(id, box); wait.textContent = ids.length ? 'Giống nhất ở đầu' : 'Không thấy ảnh nào giống.'; } catch (e) { wait.textContent = 'Không so sánh được: ' + e.message; }
  o.draw();
}

// ---------- người, nhà ----------
const label = (e) => h('span' + (e.name ? '' : '.none'), null, e.name || 'Đặt tên');
const faceCard = (p) => h('button.face.tap', { onclick: () => openEntity(p.id) }, faceImg(p.cover), label(p));
const card = (ids, name, sub, go) => h('button.card.tap', { onclick: go }, ids[0] ? thumb(ids[0]) : h('div.ph', null, icon('images')), name, h('small', null, sub));
const houseCard = (p) => card(p.ids, label(p), num(p.ids.length) + ' ảnh', () => openEntity(p.id));
function openEntities(kind) {
  const isP = kind === 'person', p = plainPage(isP ? 'Người' : 'Nhà'); let few = false;
  const draw = () => {
    const all = isP ? L.people(1) : L.houses(), some = few ? all : all.filter((e) => e.ids.length > 1 || e.name), same = isP && L.maybeSame();
    p.fill(isP && !S.set.faces && faceNote(), !isP && !S.info.modelReady && modelNote(),
      same && h('div.note', null, h('b', null, 'Có phải cùng một người?'), h('div.row', { style: 'padding:10px 0 2px' }, [same.a, same.b].map((x) => h('div.face', null, faceImg(x.cover), label(x)))), h('div.btns', null, btn('Khác người', async () => { await L.saveSet({ notSame: [...(S.set.notSame || []), same.key] }); draw(); }, 'sm'), btn('Cùng người', () => L.merge(same.a.id, same.b.id), 'main sm'))),
      some.length ? h(isP ? 'div.faces' : 'div.cards', null, some.map(isP ? faceCard : houseCard)) : empty(isP ? 'Chưa gom được ai' : 'Chưa gom được ngôi nhà nào', 'Mục này đầy dần khi KiDrive xử lý xong ảnh.'),
      !few && all.length > some.length && h('div.btns', { style: 'justify-content:center;padding:16px' }, btn(`Hiện ${num(all.length - some.length)} nhóm chỉ có 1 ảnh`, () => { few = true; draw(); }, 'sm')));
  };
  draw(); p.live((w) => w === 'ents' && draw());
}
function openEntity(id) {
  const e = L.entity(id); if (!e) return; const isP = e.kind === 'person', peers = () => (isP ? L.people(1) : L.houses()).filter((x) => x.id !== id);
  const swap = async (to) => { await L.merge(id, to); p.close(); openEntity(to); };
  const nameIt = async () => {
    const n = await prompt(isP ? 'Người này tên gì?' : 'Gọi ngôi nhà này là gì?', S.ents.get(id)?.name, isP ? 'Ví dụ: Mẹ' : 'Ví dụ: Nhà ngoại', isP ? ['Mẹ', 'Bố', 'Vợ', 'Chồng', 'Con', 'Tôi'] : ['Nhà mình', 'Nhà nội', 'Nhà ngoại']); if (n === null) return;
    const twin = n && peers().find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (twin && await ask(`Gộp với ${twin.name}?`, 'Đã có nhóm mang tên này.', 'Gộp')) return swap(twin.id);
    await L.rename(id, n);
  };
  const mergeIt = () => { const s = sheet(h('h2', null, 'Gộp với nhóm nào?'), h(isP ? 'div.faces' : 'div.cards', null, peers().slice(0, 200).map((x) => h(isP ? 'button.face.tap' : 'button.card.tap', { onclick: () => { s.shut(); swap(x.id); } }, isP ? faceImg(x.cover) : thumb(x.ids[0]), label(x))))); };
  const more = ibtn('more', 'Thêm', () => menu(more, [['pen', S.ents.get(id)?.name ? 'Đổi tên' : 'Đặt tên', nameIt], ['select', 'Chọn ảnh', () => p.grid.pick(new Set())], ['merge', 'Gộp với nhóm khác', mergeIt]]));
  const lead = h('div'), paint = () => { const n = S.ents.get(id)?.name; p.title.textContent = n || (isP ? 'Người chưa có tên' : 'Nhà chưa có tên'); lead.replaceChildren(...(n ? [] : [h('div.btns', { style: 'justify-content:center;padding:2px 0 16px' }, btn('Đặt tên', nameIt, 'main sm'))])); };
  const p = openList('', () => L.entity(id)?.ids || [], { lead, right: [more], extra: () => [['minus', isP ? 'Không phải' : 'Bỏ ra', (ids) => L.detach(id, ids)]], none: 'Nhóm này đã trống' });
  paint(); p.live((w) => w === 'ents' && paint());
}

// ---------- Bộ sưu tập ----------
function libraryPage() {
  const nav = navbar('Bộ sưu tập', [], [ibtn('settings', 'Cài đặt', openSettings)], '.root'), body = h('div'), scroll = h('div.scroll', null, h('h1.big', { style: 'padding-top:calc(var(--top) + 14px)' }, 'Bộ sưu tập'), body, h('div.pad')), el = h('div.page', null, nav.el, scroll);
  nav.track(scroll, 40);
  const where = (f) => S.items.filter(f).map((m) => m.id), fav = (m) => S.rec.get(m.id)?.fav, texty = (m) => (S.rec.get(m.id)?.t || '').length > 20;
  const kind = (ic, t, f, o) => li(ic, t, null, () => openList(t, () => where(f), o), num(where(f).length));
  function show() {
    const old = L.onThisDay(), ps = L.people(2), hs = L.houses().filter((x) => x.ids.length > 1 || x.name), pl = L.places(), albums = [...S.albums.values()].reverse();
    body.replaceChildren(...[
      old.length > 0 && h('div.row', { style: 'padding-top:6px' }, old.map(([y, a]) => h('button.memo.tap', { onclick: () => openList(`${y} năm trước`, () => a.filter((i) => S.byId.has(i))) }, thumb(a[0], 768), h('span', null, `${y} năm trước`, h('small', null, `Ngày này, ${num(a.length)} ảnh`))))),
      sec('Album'), h('div.row', null, albums.map((a) => card(L.albumIds(a), h('span', null, a.name), num(L.albumIds(a).length) + ' mục', () => openAlbum(a.id))), h('button.card.tap', { onclick: async () => { const a = await newAlbum([]); if (a) openAlbum(a.id); } }, h('div.ph', null, icon('plus')), h('span', null, 'Album mới'))),
      S.set.faces ? ps.length > 0 && [sec('Người', () => openEntities('person')), h('div.row', null, ps.slice(0, 15).map(faceCard))] : null,
      hs.length > 0 && [sec('Nhà', () => openEntities('house')), h('div.row', null, hs.slice(0, 15).map(houseCard))],
      pl.length > 0 && [sec('Nơi chụp', () => openPlaces()), h('div.row', null, pl.slice(0, 15).map(placeCard))],
      sec('Loại ảnh'), list(kind('heart', 'Yêu thích', fav, { none: 'Chưa có ảnh yêu thích', noneSub: 'Chạm hình trái tim khi xem ảnh.' }), kind('video', 'Video', L.isVideo, { none: 'Chưa có video' }), kind('phone', 'Ảnh màn hình', L.isShot), kind('text', 'Ảnh có chữ', texty, { none: 'Chưa đọc được ảnh nào có chữ' })),
      sec('Tiện ích'), list(li('blur', 'Dọn dẹp', 'Ảnh trùng, ảnh mờ, video nặng', openClean), S.info.canTrash && li('trash', 'Thùng rác', null, openTrash), li('server', 'Máy chủ KiDrive', S.set.server || null, () => openServer(false))),
    ].flat().filter(Boolean));
  }
  let t; subscribe((w) => { if (w !== 'job' && current === 'library') { clearTimeout(t); t = setTimeout(show, 150); } });
  return { el, show, top: () => scroll.scrollTo({ top: 0, behavior: 'smooth' }) };
}
const placeCard = (x) => card(x.ids, h('span', null, x.name), num(x.ids.length) + ' ảnh', () => openList('Gần ' + x.name, () => x.ids.filter((i) => S.byId.has(i))));
function openPlaces() { const p = plainPage('Nơi chụp'); p.fill(h('div.cards', null, L.places().map(placeCard))); }
async function openServer(change) {
  let url = S.set.server;
  if (!url || change) {
    const v = await prompt('Địa chỉ máy chủ KiDrive', url, 'Ví dụ: 192.168.1.10:5437'); if (!v) return;
    try { const u = new URL(/^https?:\/\//i.test(v) ? v : 'http://' + v); if (!u.port && u.protocol === 'http:') u.port = '5437'; url = u.origin; } catch { toast('Địa chỉ không hợp lệ'); return; }
    await L.saveSet({ server: url }); if (change) return;
  }
  call('server', { url }).catch((e) => toast(e.message));
}
function openAlbum(id) {
  const a = S.albums.get(id), more = ibtn('more', 'Thêm', () => menu(more, [['select', 'Chọn ảnh', () => p.grid.pick(new Set())],
    ['pen', 'Đổi tên', async () => { const n = await prompt('Tên album', a.name, ''); if (n) { a.name = n; await L.saveAlbum(a); p.title.textContent = n; } }], ['trash', 'Xoá album', async () => { if (await ask(`Xoá album ${a.name}?`, 'Ảnh vẫn còn trong máy.', 'Xoá album', 'bad')) { await L.removeAlbum(id); p.close(); } }, true]]));
  const p = openList(a.name, () => (S.albums.has(id) ? L.albumIds(S.albums.get(id)).sort((x, y) => S.byId.get(y).time - S.byId.get(x).time) : []), { none: 'Album trống', noneSub: 'Ở Thư viện, nhấn giữ một ảnh để chọn, rồi chạm Album.', right: [more],
    extra: () => [['minus', 'Bỏ ra', async (ids) => { const s = new Set(ids); a.ids = a.ids.filter((i) => !s.has(i)); await L.saveAlbum(a); }]] });
}
async function openTrash() {
  const p = push('Thùng rác', [picker(() => g)]), none = h('div'), g = gridWith({ open: (ids, i) => g.pick(new Set([ids[i]])), actions: [['restore', 'Khôi phục', async (ids) => { if (!(await call('trash', { ids, on: false }))) return false; toast(`Đã khôi phục ${num(ids.length)} mục`); await load(); await L.scan(); }]] }); g.lead.append(space(62), none); p.el.append(g.el); p.track(g.scroll);
  const load = async () => { const ids = (await call('listTrash')).map((r) => r[0]); none.replaceChildren(ids.length ? h('p.hint', null, 'Chạm vào ảnh để khôi phục. Android xoá hẳn sau 30 ngày.') : empty('Thùng rác trống', '')); g.set([{ ids }]); };
  load().catch((e) => none.replaceChildren(empty('Không mở được thùng rác', e.message)));
}

// ---------- Dọn dẹp ----------
function openClean() {
  const p = plainPage('Dọn dẹp', '.group');
  const draw = () => {
    const dup = L.duplicates(), extra = dup.flatMap((g) => g.slice(1)), left = S.items.filter((m) => !S.rec.get(m.id)?.p && !S.rec.get(m.id)?.bad).length;
    const row = (ic, t, get, sub) => { const ids = get(); return li(ic, t, ids.length ? size(L.bytes(ids)) : 'Không có', () => openList(t, get, { lead: h('p.hint', null, sub), none: 'Không còn gì để dọn' }), num(ids.length)); };
    p.fill(h('p.lbl', null, `${num(S.items.length)} mục, ${size(S.items.reduce((s, m) => s + m.size, 0))}`),
      list(li('copy', 'Ảnh trùng', extra.length ? `Dọn được ${size(L.bytes(extra))}` : 'Không có', openDuplicates, num(extra.length)), row('blur', 'Ảnh mờ', L.blurry, 'Xem lại trước khi xoá: ảnh tối hoặc trời trơn cũng có thể nằm ở đây.'), row('video', 'Video trên 50 MB', L.bigVideos, 'Lớn nhất ở đầu'), row('phone', 'Ảnh màn hình cũ hơn 30 ngày', L.oldShots, 'Nhấn giữ rồi kéo để chọn nhiều ảnh')),
      left > 0 && h('p.cap', null, `Còn ${num(left)} mục chưa kiểm tra xong.`));
  };
  draw(); let t; p.live((w) => { if (w === 'items' || w === 'ents') { clearTimeout(t); t = setTimeout(draw, 200); } });
}
function openDuplicates() {
  let d = L.duplicates(); const all = h('button.pill.glass.tap', { onclick: () => p.grid.pick(new Set(d.flatMap((x) => x.slice(1)))) }, 'Chọn bản thừa');
  const p = openList('Ảnh trùng', () => (d = L.duplicates()).map((ids) => ({ title: num(ids.length) + ' ảnh giống nhau', sub: 'Thừa ' + size(L.bytes(ids.slice(1))), ids })), { right: [all], tags: () => new Map(d.map((x) => [x[0], 'Giữ'])), none: 'Không thấy ảnh trùng', cols: () => 3, zoom: null });
  p.nav.querySelector('h2').style.textAlign = 'left';
}

// ---------- gói AI, cài đặt ----------
const MB = 154; let dl = null;
function modelNote() {
  const bar = h('i'), prog = h('div.prog', null, bar), msg = h('p'), b = btn('Tải về', () => (dl ? call('modelCancel') : startDownload()), 'main sm');
  const paint = () => { prog.style.display = dl ? '' : 'none'; b.textContent = dl ? 'Dừng' : `Tải ${MB} MB`; msg.textContent = dl ? `Đang tải ${Math.round(dl.mb)} trên ${MB} MB. Cứ để app mở.` : 'Gõ “con mèo nằm trên ghế” là ra ảnh. Tải một lần, sau đó không cần mạng.'; if (dl) bar.style.transform = `scaleX(${Math.min(1, dl.mb / MB)})`; };
  const el = h('div.note', null, h('b', null, 'Tìm bằng mô tả'), msg, prog, h('div.btns', null, b)); paint();
  const un = subscribe((w) => { if (w === 'dl') { if (!el.isConnected) return un(); paint(); } }); return el;
}
const got = {};
on('model', (e) => { got[e.name] = e.done; if (dl) { dl.mb = Object.values(got).reduce((a, b) => a + b, 0) / 1e6; L.emit('dl'); } });
async function startDownload() {
  if (dl) return; dl = { mb: 0 }; L.emit('dl'); call('awake', { on: true });
  try { await call('modelDownload'); S.info = { ...S.info, ...(await call('info')) }; toast('Đã tải xong, bắt đầu xử lý ảnh'); S.modelShut?.shut(); L.kick(); } catch (e) { toast(e.message); }
  dl = null; call('awake', { on: !!S.awake }); L.emit('dl'); L.emit('model'); L.emit('ents');
}
const faceNote = () => h('div.note', null, h('b', null, 'Tìm theo khuôn mặt'), h('p', null, 'Gom ảnh của từng người để tìm theo tên. Dữ liệu khuôn mặt chỉ nằm trong máy này.'), h('div.btns', null, btn('Bật', async () => { await L.saveSet({ faces: true }); L.kick(); toast('Đã bật, KiDrive sẽ quét dần ảnh trong máy'); }, 'main sm')));
const row = (title, sub, right, props) => h('button.li.bare', props, h('div', null, title, sub && h('small', null, sub)), right);
const toggle = (title, sub, get, set) => { const b = row(title, sub, h('span.sw'), { role: 'switch', onclick: async () => { tick(); b.setAttribute('aria-checked', !get()); await set(!get()); b.setAttribute('aria-checked', get()); } }); b.setAttribute('aria-checked', get()); return b; };
function choose(title, key, opts, after) {
  const e = h('em'), paint = () => { e.textContent = opts.find((o) => o[0] === S.set[key])[1]; }, b = row(title, null, e, { onclick: () => menu(e, opts.map(([v, t]) => [S.set[key] === v && 'check', t, async () => { await L.saveSet({ [key]: v }); paint(); after?.(); }])) }); paint(); return b;
}
function openSettings() {
  const p = plainPage('Cài đặt', '.group'), lbl = (t) => h('p.lbl', null, t), cap = (t) => h('p.cap', null, t);
  const draw = () => p.fill(
    lbl('Tìm kiếm'), !S.info.modelReady && modelNote(), list(
      S.info.modelReady && row('Gói tìm bằng mô tả', `Đã tải, ${MB} MB`, h('em', null, 'Xoá'), { onclick: async () => { if (await ask('Xoá gói tìm bằng mô tả?', 'Bạn sẽ không tìm bằng mô tả được cho tới khi tải lại.', 'Xoá gói', 'bad')) { await call('modelRemove'); S.info.modelReady = false; L.emit('model'); } } }),
      S.info.modelReady && toggle('Xem kỹ từng phần ảnh', 'Thấy cả vật nhỏ hoặc ở rìa', () => S.set.deep, async (v) => { await L.saveSet({ deep: v }); if (v) L.kick(); }),
      toggle('Nhận diện khuôn mặt', null, () => S.set.faces, async (v) => { if (v) { await L.saveSet({ faces: true }); L.kick(); } else if (await ask('Tắt và xoá dữ liệu khuôn mặt?', 'Tên và các nhóm người sẽ mất. Ảnh không bị ảnh hưởng.', 'Tắt và xoá', 'bad')) await L.wipeFaces(); }),
      choose('Đọc chữ trong ảnh', 'ocr', [['docs', 'Giấy tờ, ảnh màn hình'], ['all', 'Mọi ảnh'], ['off', 'Tắt']], L.kick)),
    lbl('Hiệu năng'), list(choose('Chế độ', 'mode', [['auto', 'Tự chọn'], ['light', 'Nhẹ'], ['strong', 'Khoẻ']], themed), toggle('Chỉ xử lý khi đang sạc', null, () => S.set.charge, async (v) => { await L.saveSet({ charge: v }); L.kick(); }), toggle('Giữ màn hình sáng khi xử lý', null, () => !!S.awake, async (v) => { S.awake = v; await call('awake', { on: v }); })),
    cap(`Tự chọn đang dùng chế độ ${L.strong() ? 'Khoẻ' : 'Nhẹ'}. Chế độ Nhẹ ít nóng máy và ít tốn RAM hơn.`),
    lbl('Giao diện'), list(choose('Nền', 'theme', [['auto', 'Theo hệ thống'], ['light', 'Sáng'], ['dark', 'Tối']], themed)),
    lbl('Máy chủ'), list(row('Địa chỉ KiDrive', null, h('em', null, S.set.server?.replace(/^https?:\/\//, '') || 'Chưa đặt'), { onclick: async () => { await openServer(true); draw(); } })),
    lbl('Dữ liệu'), list(row('Xử lý lại toàn bộ ảnh', 'Giữ tên người, nhà, album và yêu thích', null, { onclick: async () => { if (await ask('Xử lý lại toàn bộ ảnh?', 'Có thể mất nhiều giờ nếu thư viện lớn.', 'Xử lý lại')) { await L.resetIndex(); toast('Đã bắt đầu'); } } })),
    cap([`${num(S.items.length)} mục, ${num(S.vec.size)} tìm được bằng mô tả, ${num(S.faces.size)} khuôn mặt.`, S.job.error].filter(Boolean).join(' ')));
  draw(); p.live((w) => w === 'model' && draw());
}

// ---------- lần đầu ----------
function intro() {
  const pt = (ic, a, b) => h('div.pt', null, icon(ic), h('div', null, h('b', null, a), h('span', null, b)));
  const el = h('div.intro', null, h('h1', null, 'Ảnh của bạn, tìm là thấy'), pt('search', 'Tả lại điều bạn nhớ', '“Nhà mái đỏ cạnh biển”, “con chó tháng trước”.'), pt('user', 'Gom theo người và ngôi nhà', 'Đặt tên một lần, sau đó tìm theo tên.'), pt('phone', 'Chạy ngay trên máy', 'Ảnh không được gửi đi đâu, dùng được khi không có mạng.'),
    btn('Cho phép xem ảnh', async () => { await L.saveSet({ started: true }); main(); await animate(el, [{}, { opacity: 0 }], 250); el.remove(); await grant(); }, 'main'));
  app.append(el);
}
function main() {
  const tab = (k, ic, t) => h('button', { role: 'tab', onclick: () => { tick(); go(k); } }, icon(ic), t);
  dock.append(h('div.tabs.glass', { role: 'tablist' }, h('i'), tab('photos', 'images', 'Thư viện'), tab('library', 'library', 'Bộ sưu tập')), h('button.round.glass.tap', { role: 'tab', 'aria-label': 'Tìm kiếm', onclick: () => { tick(); go('search'); } }, icon('search')));
  $.photos = photosPage(); $.library = libraryPage(); $.search = searchPage();
  app.prepend(...Object.values($).map((p) => p.el), dock); current = ''; go('photos');
  onBack(() => { if (popLayer()) return true; if (current !== 'photos') { go('photos'); return true; } return false; });
  on('resume', async () => { await L.scan(); themed(); });
}
(async () => {
  call('insets').catch(() => {});
  try {
    await L.boot(); if (!LEVELS.includes(S.set.cols)) S.set.cols = S.set.cols > 3 ? 5 : 3; themed();
    if (!S.set.started) return intro();
    main(); await L.scan();
  } catch (e) { app.replaceChildren(empty('KiDrive không khởi động được', e.message + '. Hãy cập nhật "Android System WebView" trong CH Play rồi mở lại.')); }
})();
