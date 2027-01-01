import { h, icon, ibtn, btn, li, sec, empty, thumb, num, size, sheet, ask, prompt, toast, pushLayer, popLayer } from './ui.js';
import * as L from './lib.js';
import { S, subscribe } from './lib.js';
import { call, on, onBack } from './kd.js';
import { createGrid, byDay } from './grid.js';
import { openViewer, faceImg } from './viewer.js';

const app = document.getElementById('app'), stage = h('div.stage'), tabs = h('div.tabs', { role: 'tablist' });
const $ = {}; // các trang chính
let current = 'photos';

// ---------- khung ----------
function themed() {
  const dark = S.set.theme === 'dark' || (S.set.theme === 'auto' && S.info.dark);
  document.documentElement.toggleAttribute('data-dark', dark);
  const c = dark ? '#131416' : '#ffffff';
  call('theme', { color: c, light: !dark });
}
function go(name) {
  current = name;
  for (const [k, p] of Object.entries($)) p.el.hidden = k !== name;
  [...tabs.children].forEach((b) => { const on = b.dataset.k === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  $[name].show?.();
}
const TABS = [['photos', 'images', 'Ảnh'], ['search', 'search', 'Tìm kiếm'], ['library', 'library', 'Bộ sưu tập'], ['clean', 'clean', 'Dọn dẹp']];
function header(title, ...right) { return h('div.bar', null, h('h1', null, title), ...right, ibtn('settings', 'Cài đặt', openSettings)); }

/** Trang phủ lên trên, đóng bằng nút quay lại. Trả về { el, title, close }. */
function push(title, right = []) {
  const t = h('h1', null, title), close = () => { off(); undo.forEach((f) => f()); el.remove(); }, undo = [];
  const el = h('div.page', { style: 'z-index:5' }, h('div.bar.sub', null, ibtn('back', 'Quay lại', () => close()), t, ...right));
  const off = pushLayer(() => close());
  stage.append(el);
  return { el, title: t, close, onClose: (f) => undo.push(f), live(f) { undo.push(subscribe(f)); } };
}

// ---------- thao tác chung ----------
const api = { trash, addTo, similar: openSimilar, person: openEntity, themed };
async function trash(ids) {
  // Android 10 trở xuống không có thùng rác hệ thống.
  if (!S.info.canTrash && !(await ask(`Xoá vĩnh viễn ${num(ids.length)} mục?`, 'Android trên máy này không có thùng rác nên không lấy lại được.', 'Xoá', 'bad'))) return false;
  try { if (!(await call('trash', { ids, on: true }))) return false; } catch (e) { toast('Không xoá được: ' + e.message); return false; }
  toast(S.info.canTrash ? `Đã chuyển ${num(ids.length)} mục vào thùng rác` : `Đã xoá ${num(ids.length)} mục`);
  await L.scan(); return true;
}
function addTo(ids) {
  return new Promise((ok) => {
    const s = sheet(h('h2', null, 'Thêm vào album'), li('album', 'Album mới', null, async () => { s.shut(); const n = await prompt('Tên album', '', 'Ví dụ: Chuyến đi Đà Lạt'); if (n) { await L.saveAlbum({ name: n, ids: [...ids] }); toast('Đã tạo album ' + n); } ok(!!n); }),
      [...S.albums.values()].map((a) => li('images', a.name, num(L.albumIds(a).length) + ' mục', async () => { s.shut(); a.ids = [...new Set([...a.ids, ...ids])]; await L.saveAlbum(a); toast('Đã thêm vào ' + a.name); ok(true); })));
  });
}
/** Gắn thanh thao tác khi đang chọn nhiều ảnh. */
function gridWith(opts = {}) {
  let bar = null, off = null, n;
  const g = createGrid({
    scrub: opts.scrub, open: opts.open || ((ids, i) => openViewer(ids, i, api)),
    onPick(p) {
      if (!p) { bar?.remove(); off?.(); bar = off = null; return; }
      if (!bar) {
        off = pushLayer(() => g.pick(null)); n = h('h1');
        const act = (ic, label, f) => h('button', { onclick: async () => { const ids = [...g.picked]; if (await f(ids) !== false) g.pick(null); } }, icon(ic), label);
        bar = h('div', { style: 'flex:none' }, h('div.bar.sub', { style: 'height:48px;border-top:1px solid var(--line)' }, ibtn('close', 'Bỏ chọn', () => g.pick(null)), n, h('button.btn', { style: 'background:none;color:var(--blue)', onclick: () => g.pick(new Set(g.ids)) }, 'Chọn hết')),
          h('div.actions', null, opts.actions ? opts.actions.map((a) => act(...a)) : [
            act('share', 'Chia sẻ', async (ids) => { if (ids.length > 100) { toast('Chia sẻ tối đa 100 mục mỗi lần'); return false; } await call('share', { ids }); }),
            act('heart', 'Thích', (ids) => L.setFav(ids, !ids.every((i) => S.rec.get(i).fav))), act('album', 'Album', addTo),
            ...(opts.extra || []).map((a) => act(...a)), act('trash', 'Xoá', trash)]));
        g.el.after(bar);
      }
      n.textContent = `${num(p.size)} đã chọn`; 
    },
  });
  return g;
}
function openList(title, get, o = {}) {
  const p = push(title, o.right || []), g = gridWith(o), none = h('div');
  const draw = () => { const ids = get(); g.set(o.flat ? [{ ids }] : byDay(ids), o.tags?.()); none.replaceChildren(...(ids.length ? [] : [empty(o.none || 'Chưa có ảnh nào', o.noneSub || '')])); };
  g.lead.append(...(o.lead ? [o.lead] : []), none); p.el.append(g.el); requestAnimationFrame(draw);
  let t; p.live((w) => { if (w !== 'job') { clearTimeout(t); t = setTimeout(draw, 50); } });
  return { ...p, grid: g, draw };
}

// ---------- Ảnh ----------
function photosPage() {
  const status = h('div'), memo = h('div'), none = h('div'), g = gridWith({ scrub: true });
  g.lead.append(status, memo, none);
  const el = h('div.page', null, header('KiDrive', ibtn('grid', 'Đổi cỡ lưới', async () => { await L.saveSet({ cols: { 3: 4, 4: 5, 5: 2, 2: 3 }[S.set.cols] }); g.layout(); })), g.el);
  function items() {
    const ids = S.items.map((m) => m.id); g.set(byDay(ids));
    const old = L.onThisDay();
    memo.replaceChildren(...(old.length ? [sec('Ngày này năm xưa'), h('div.row', null, old.map(([y, a]) => h('button.card', { onclick: () => openList(`${y} năm trước`, () => a.filter((i) => S.byId.has(i))) }, thumb(a[0]), h('span', null, `${y} năm trước`), h('small', null, num(a.length) + ' ảnh'))))] : []));
    none.replaceChildren(...(S.info.access === 'none' ? [empty('Chưa có quyền xem ảnh', 'KiDrive cần quyền này để hiển thị ảnh trong máy.'), h('div.btns', { style: 'justify-content:center' }, btn('Cấp quyền', grant, 'main'))]
      : !ids.length ? [empty('Chưa có ảnh nào', 'Ảnh và video trong máy sẽ hiện ở đây.')] : S.info.access === 'partial' ? [h('div.note', null, h('b', null, 'Chỉ thấy một số ảnh'), h('p', null, 'Bạn đang cho phép KiDrive xem một phần thư viện.'), h('div.btns', null, btn('Chọn thêm ảnh', grant)))] : []));
  }
  function job() { const s = jobText(); status.replaceChildren(...(s ? [h('div.status', null, h('span', null, s), S.job.state === 'run' || S.job.user ? ibtn(S.job.user ? 'play' : 'pause', S.job.user ? 'Tiếp tục' : 'Tạm dừng', () => L.setPaused(!S.job.user)) : null)] : [])); }
  subscribe((w) => { if (w === 'items' || w === 'fav') items(); if (w === 'job') job(); });
  return { el, items, show: () => g.layout() };
}
function jobText() {
  const j = S.job, left = num(j.total - j.done);
  if (j.user && j.state !== 'idle') return `Đã tạm dừng, còn ${left} ảnh chưa xử lý`;
  return { run: `Đang xử lý ảnh để tìm kiếm: ${num(j.done)}/${num(j.total)}`, hot: 'Máy đang nóng, tạm nghỉ cho nguội', battery: 'Pin dưới 20%, sẽ tiếp tục khi sạc', charge: 'Chờ cắm sạc để xử lý tiếp' }[j.state] || '';
}
async function grant() {
  const r = await call('permission'); await L.scan();
  if (r === 'none' && await ask('Chưa có quyền xem ảnh', 'Nếu Android không hỏi nữa, hãy mở cài đặt ứng dụng rồi bật quyền Ảnh và video.', 'Mở cài đặt')) call('appSettings');
}

// ---------- Tìm kiếm ----------
function searchPage() {
  const inp = h('input', { type: 'search', placeholder: 'Người, nơi chụp, vật, chữ trong ảnh', 'aria-label': 'Tìm ảnh', enterKeyHint: 'search', onkeydown: (e) => { if (e.key === 'Enter') { inp.blur(); run(inp.value); } }, oninput: () => { wipe.hidden = !inp.value; if (!inp.value) home(); } });
  const wipe = ibtn('close', 'Xoá chữ', () => { inp.value = ''; wipe.hidden = true; home(); inp.focus(); }); wipe.hidden = true;
  const start = h('div.scroll'), g = gridWith(), top = h('div'); g.lead.append(top); g.el.hidden = true;
  const el = h('div.page', null, header('Tìm kiếm'), h('div.find', null, icon('search'), inp, wipe), start, g.el); let turn = 0, off = null;
  function home() {
    turn++; off?.(); off = null; g.pick(null); g.el.hidden = true; start.hidden = false;
    const ps = L.people(2).slice(0, 12), hs = L.houses().filter((x) => x.ids.length > 1 || x.name).slice(0, 12), cats = L.CATS.filter((c) => c[0] && L.ofCat(c[0]).length);
    start.replaceChildren(...[
      !S.info.modelReady && modelNote(), !S.set.faces && faceNote(),
      S.set.recent.length > 0 && [sec('Tìm gần đây'), h('div.chips', null, S.set.recent.map((r) => h('button.chip', { onclick: () => run(r) }, icon('clock'), r)))],
      ps.length > 0 && [sec('Người', () => openEntities('person')), h('div.row', null, ps.map(faceCard))],
      hs.length > 0 && [sec('Nhà', () => openEntities('house')), h('div.row', null, hs.map(houseCard))],
      cats.length > 0 && [sec('Chủ đề'), h('div.cards', null, cats.map((c) => h('button.card', { onclick: () => openList(c[1], () => L.ofCat(c[0])) }, thumb(L.ofCat(c[0])[0]), h('span', null, c[1]), h('small', null, num(L.ofCat(c[0]).length) + ' ảnh'))))],
      [sec('Cách gõ'), h('div.chips', null, ['ngôi nhà mái đỏ cạnh biển', 'con chó tháng trước', 'hoá đơn năm nay', 'ảnh chụp màn hình hôm qua', '"hợp đồng"'].map((t) => h('button.chip', { onclick: () => run(t) }, t))), h('p.hint', null, 'Đặt chữ trong ngoặc kép để tìm đúng chữ đó trong ảnh.')],
    ].flat().filter(Boolean));
  }
  async function run(text) {
    text = text.trim(); if (!text) return home();
    const t = ++turn; inp.value = text; wipe.hidden = false; start.hidden = true; g.el.hidden = false; off ??= pushLayer(() => { inp.value = ''; wipe.hidden = true; off = null; home(); });
    top.replaceChildren(h('p.hint', null, 'Đang tìm…')); g.set([]);
    L.saveSet({ recent: [text, ...S.set.recent.filter((r) => r !== text)].slice(0, 8) });
    let r; try { r = await L.search(text); } catch (e) { if (t === turn) top.replaceChildren(empty('Tìm kiếm bị lỗi', e.message)); return; }
    if (t !== turn) return;
    const waiting = S.info.modelReady ? S.items.length - S.items.filter((m) => S.vec.has(m.id)).length : 0;
    top.replaceChildren(...[
      (r.q.chips.length > 0 || r.q.en) && h('div.chips', null, r.q.chips.map((c) => h('span.chip.on', null, c.label)), r.ranked && h('span.chip.on', null, 'Mô tả: ' + r.q.rest)),
      r.needModel && modelNote(),
      r.q.unknown.length > 0 && r.ranked && h('p.hint', null, `Chưa hiểu: ${r.q.unknown.join(', ')}. Thử từ khác hoặc gõ tiếng Anh.`),
      r.ids.length > 0 && h('p.hint', null, r.ranked ? `${num(r.ids.length)} kết quả, khớp nhất ở đầu` : `${num(r.ids.length)} kết quả`),
      r.ranked && waiting > 0 && h('p.hint', null, `Còn ${num(waiting)} mục chưa xử lý xong nên có thể thiếu kết quả.`),
      !r.ids.length && !r.needModel && empty('Không tìm thấy ảnh nào', 'Thử bớt từ hoặc bỏ thời gian.'),
    ].filter(Boolean));
    g.set(r.ranked ? [{ ids: r.ids }] : byDay(r.ids));
  }
  let tm; subscribe((w) => { if (w === 'items' || w === 'ents' || w === 'set' || w === 'model') { clearTimeout(tm); tm = setTimeout(() => { if (!start.hidden) home(); }, 200); } });
  return { el, show: () => (start.hidden ? g.layout() : home()) };
}
async function openSimilar(id, box) {
  if (!S.info.modelReady) { const s = sheet(h('h2', null, 'Tìm ảnh giống'), modelNote()); S.modelShut = s; return; }
  const wait = h('p.hint', null, 'Đang so sánh với ảnh trong máy…');
  let ids = []; const o = openList(box ? 'Giống vùng đã chọn' : 'Ảnh giống', () => ids, { flat: true, none: ' ', lead: wait });
  try { ids = await L.similar(id, box); wait.textContent = ids.length ? 'Giống nhất ở đầu' : 'Không thấy ảnh nào giống.'; } catch (e) { wait.textContent = 'Không so sánh được: ' + e.message; }
  o.draw();
}

// ---------- người, nhà ----------
const label = (e) => h('span' + (e.name ? '' : '.noname'), null, e.name || 'Đặt tên');
const faceCard = (p) => h('button.face', { onclick: () => openEntity(p.id) }, faceImg(p.cover), label(p));
const houseCard = (p) => h('button.card', { onclick: () => openEntity(p.id) }, thumb(p.ids[0]), label(p), h('small', null, num(p.ids.length) + ' ảnh'));
function openEntities(kind) {
  const p = push(kind === 'person' ? 'Người' : 'Nhà'), body = h('div.scroll'); p.el.append(body); let few = false;
  const draw = () => {
    const isP = kind === 'person', all = isP ? L.people(1) : L.houses(), list = few ? all : all.filter((e) => e.ids.length > 1 || e.name), same = isP && L.maybeSame();
    body.replaceChildren(...[
      isP && !S.set.faces && faceNote(), !isP && !S.info.modelReady && modelNote(),
      same && h('div.note', null, h('b', null, 'Có phải cùng một người?'), h('div.row', { style: 'padding:8px 0 0' }, [same.a, same.b].map((x) => h('div.face', null, faceImg(x.cover), label(x)))), h('div.btns', null, btn('Khác người', async () => { await L.saveSet({ notSame: [...(S.set.notSame || []), same.key] }); draw(); }), btn('Cùng một người', () => L.merge(same.a.id, same.b.id), 'main'))),
      list.length ? h(isP ? 'div.faces' : 'div.cards', null, list.map(isP ? faceCard : houseCard)) : empty(isP ? 'Chưa gom được ai' : 'Chưa gom được ngôi nhà nào', 'Mục này sẽ đầy dần khi KiDrive xử lý xong ảnh.'),
      !few && all.length > list.length && h('div.btns', { style: 'justify-content:center;padding:8px 16px 32px' }, btn(`Hiện thêm ${num(all.length - list.length)} nhóm chỉ có 1 ảnh`, () => { few = true; draw(); })),
    ].filter(Boolean));
  };
  draw(); p.live((w) => w === 'ents' && draw());
}
function openEntity(id) {
  const e = L.entity(id); if (!e) return; const isP = e.kind === 'person';
  const nameIt = async () => { const n = await prompt(isP ? 'Người này tên gì?' : 'Gọi ngôi nhà này là gì?', S.ents.get(id)?.name, isP ? 'Ví dụ: Mẹ' : 'Ví dụ: Nhà ngoại', isP ? ['Mẹ', 'Bố', 'Vợ', 'Chồng', 'Con', 'Tôi'] : ['Nhà mình', 'Nhà nội', 'Nhà ngoại']); if (n === null) return; const twin = n && (isP ? L.people(1) : L.houses()).find((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase());
    if (twin && await ask(`Gộp với ${twin.name}?`, 'Đã có nhóm mang tên này.', 'Gộp')) { await L.merge(id, twin.id); p.close(); openEntity(twin.id); return; } await L.rename(id, n); };
  const mergeIt = () => { const list = (isP ? L.people(1) : L.houses()).filter((x) => x.id !== id).slice(0, 200), s = sheet(h('h2', null, 'Gộp với nhóm nào?'), h(isP ? 'div.faces' : 'div.cards', null, list.map((x) => h(isP ? 'button.face' : 'button.card', { onclick: async () => { s.shut(); await L.merge(id, x.id); p.close(); openEntity(x.id); } }, isP ? faceImg(x.cover) : thumb(x.ids[0]), label(x))))); };
  const p = openList(e.name || (isP ? 'Chưa đặt tên' : 'Nhà chưa đặt tên'), () => L.entity(id)?.ids || [], { right: [ibtn('pen', 'Đặt tên', nameIt), ibtn('merge', 'Gộp nhóm', mergeIt)], extra: [['minus', isP ? 'Không phải' : 'Bỏ ra', (ids) => L.detach(id, ids)]], none: 'Nhóm này đã trống' });
  p.live((w) => { if (w === 'ents') p.title.textContent = S.ents.get(id)?.name || p.title.textContent; });
}

// ---------- Bộ sưu tập ----------
function libraryPage() {
  const body = h('div.scroll'), el = h('div.page', null, header('Bộ sưu tập'), body);
  function show() {
    const fav = S.items.filter((m) => S.rec.get(m.id)?.fav).map((m) => m.id), vids = S.items.filter(L.isVideo).map((m) => m.id), shots = S.items.filter(L.isShot).map((m) => m.id), ps = L.people(2), hs = L.houses().filter((x) => x.ids.length > 1 || x.name), pl = L.places();
    body.replaceChildren(...[
      [sec('Album'), h('div.row', null, h('button.card', { onclick: async () => { const n = await prompt('Tên album', '', 'Ví dụ: Chuyến đi Đà Lạt'); if (n) { const a = { name: n, ids: [] }; await L.saveAlbum(a); openAlbum(a.id); } } }, h('div.ph', null, icon('album')), h('span', null, 'Album mới')), [...S.albums.values()].reverse().map((a) => h('button.card', { onclick: () => openAlbum(a.id) }, L.albumIds(a)[0] ? thumb(L.albumIds(a)[0]) : h('div.ph'), h('span', null, a.name), h('small', null, num(L.albumIds(a).length) + ' mục'))))],
      li('heart', 'Yêu thích', null, () => openList('Yêu thích', () => S.items.filter((m) => S.rec.get(m.id)?.fav).map((m) => m.id), { none: 'Chưa có ảnh yêu thích', noneSub: 'Bấm Thích khi xem ảnh để lưu vào đây.' }), num(fav.length)),
      li('user', 'Người', S.set.faces ? null : 'Đang tắt', () => openEntities('person'), S.set.faces ? num(ps.length) : ''),
      li('house', 'Nhà', S.info.modelReady ? null : 'Cần gói tìm kiếm mô tả', () => openEntities('house'), S.info.modelReady ? num(hs.length) : ''),
      li('pin', 'Nơi chụp', null, openPlaces, num(pl.length)),
      li('video', 'Video', null, () => openList('Video', () => S.items.filter(L.isVideo).map((m) => m.id), { none: 'Chưa có video' }), num(vids.length)),
      li('phone', 'Ảnh màn hình', null, () => openList('Ảnh màn hình', () => S.items.filter(L.isShot).map((m) => m.id)), num(shots.length)),
      li('server', 'Máy chủ KiDrive', S.set.server || 'Mở kho lưu trữ trên máy chủ của bạn', () => openServer(false), S.set.server && 'Mở'),
      li('text', 'Ảnh có chữ', null, () => openList('Ảnh có chữ', () => S.items.filter((m) => (S.rec.get(m.id)?.t || '').length > 20).map((m) => m.id), { none: 'Chưa đọc được ảnh nào có chữ' })),
      S.info.canTrash && li('trash', 'Thùng rác', 'Android tự xoá hẳn sau 30 ngày', openTrash),
    ].flat().filter(Boolean));
  }
  let t; subscribe((w) => { if (w !== 'job' && current === 'library') { clearTimeout(t); t = setTimeout(show, 100); } });
  return { el, show };
}
async function openServer(change) {
  let url = S.set.server;
  if (!url || change) {
    const v = await prompt('Địa chỉ máy chủ KiDrive', url, 'Ví dụ: 192.168.1.10:5437'); if (!v) return;
    try { const u = new URL(/^https?:\/\//i.test(v) ? v : 'http://' + v); if (!u.port && u.protocol === 'http:') u.port = '5437'; url = u.origin; } catch { toast('Địa chỉ không hợp lệ'); return; }
    await L.saveSet({ server: url });
  }
  call('server', { url }).catch((e) => toast(e.message));
}
function openAlbum(id) {
  const a = S.albums.get(id);
  const p = openList(a.name, () => (S.albums.has(id) ? L.albumIds(S.albums.get(id)).sort((x, y) => S.byId.get(y).time - S.byId.get(x).time) : []), { none: 'Album trống', noneSub: 'Nhấn giữ ảnh ở mục Ảnh, chọn nhiều ảnh rồi bấm Album.',
    right: [ibtn('pen', 'Đổi tên', async () => { const n = await prompt('Tên album', a.name, ''); if (n) { a.name = n; await L.saveAlbum(a); p.title.textContent = n; } }), ibtn('trash', 'Xoá album', async () => { if (await ask(`Xoá album ${a.name}?`, 'Ảnh vẫn còn trong máy.', 'Xoá album', 'bad')) { await L.removeAlbum(id); p.close(); } })],
    extra: [['minus', 'Bỏ ra', async (ids) => { const s = new Set(ids); a.ids = a.ids.filter((i) => !s.has(i)); await L.saveAlbum(a); }]] });
}
function openPlaces() {
  const p = push('Nơi chụp'), b = h('div.scroll'), list = L.places(); p.el.append(b);
  b.append(list.length ? h('div.cards', null, list.map((x) => h('button.card', { onclick: () => openList('Gần ' + x.name, () => x.ids.filter((i) => S.byId.has(i))) }, thumb(x.ids[0]), h('span', null, x.name), h('small', null, num(x.ids.length) + ' ảnh')))) : empty('Chưa có ảnh kèm vị trí', 'Bật lưu vị trí trong ứng dụng Máy ảnh để dùng mục này.'));
}
async function openTrash() {
  const p = push('Thùng rác'), g = gridWith({ open: (ids, i) => g.pick(new Set([ids[i]])), actions: [['restore', 'Khôi phục', async (ids) => { if (!(await call('trash', { ids, on: false }))) return false; toast(`Đã khôi phục ${num(ids.length)} mục`); await load(); await L.scan(); }]] }), none = h('div'); g.lead.append(none); p.el.append(g.el);
  const load = async () => { const ids = (await call('listTrash')).map((r) => r[0]); none.replaceChildren(ids.length ? h('p.hint', null, 'Chọn ảnh rồi bấm Khôi phục.') : empty('Thùng rác trống', '')); g.set([{ ids }]); };
  load().catch((e) => none.replaceChildren(empty('Không mở được thùng rác', e.message)));
}

// ---------- Dọn dẹp ----------
function cleanPage() {
  const body = h('div.scroll'), el = h('div.page', null, header('Dọn dẹp'), body);
  function show() {
    const dup = L.duplicates(), extra = dup.flatMap((g) => g.slice(1)), blur = L.blurry(), vid = L.bigVideos(), shot = L.oldShots(), left = S.items.filter((m) => !S.rec.get(m.id)?.p && !S.rec.get(m.id)?.bad).length;
    const pick = (title, get, sub) => () => { const o = openList(title, get, { flat: true, lead: h('p.hint', null, sub), none: 'Không còn gì để dọn' }); return o; };
    body.replaceChildren(
      h('p.hint', { style: 'font-size:15px;padding-top:8px' }, `${num(S.items.length)} mục, ${size(S.items.reduce((s, m) => s + m.size, 0))}`), left > 0 && h('p.hint', null, `Còn ${num(left)} ảnh chưa kiểm tra xong.`) || '',
      li('copy', 'Ảnh trùng', extra.length ? `${num(dup.length)} nhóm, dọn được ${size(L.bytes(extra))}` : 'Không thấy ảnh trùng', () => openDuplicates(), num(extra.length)),
      li('blur', 'Ảnh mờ', blur.length ? size(L.bytes(blur)) : 'Không thấy ảnh mờ', pick('Ảnh mờ', L.blurry, 'Xem lại trước khi xoá: ảnh tối hoặc chụp trời trơn cũng có thể nằm ở đây.'), num(blur.length)),
      li('video', 'Video trên 50 MB', vid.length ? size(L.bytes(vid)) : 'Không có', pick('Video lớn', L.bigVideos, 'Lớn nhất ở đầu'), num(vid.length)),
      li('phone', 'Ảnh màn hình cũ hơn 30 ngày', shot.length ? size(L.bytes(shot)) : 'Không có', pick('Ảnh màn hình cũ', L.oldShots, 'Nhấn giữ để chọn nhiều ảnh'), num(shot.length)));
  }
  let t; subscribe((w) => { if ((w === 'items' || w === 'ents') && current === 'clean') { clearTimeout(t); t = setTimeout(show, 200); } });
  return { el, show };
}
function openDuplicates() {
  const p = push('Ảnh trùng', [ibtn('check', 'Chọn bản thừa', () => g.pick(new Set(L.duplicates().flatMap((x) => x.slice(1)))))]), g = gridWith(), note = h('div'); g.lead.append(note); p.el.append(g.el);
  const draw = () => { const d = L.duplicates(); note.replaceChildren(d.length ? h('p.hint', null, 'Bấm dấu chọn ở góc trên để chọn mọi bản thừa, KiDrive giữ bản nét nhất.') : empty('Không thấy ảnh trùng', '')); g.set(d.map((ids) => ({ title: num(ids.length) + ' ảnh giống nhau', sub: 'Thừa ' + size(L.bytes(ids.slice(1))), ids })), new Map(d.map((x) => [x[0], 'Giữ']))); };
  requestAnimationFrame(draw); p.live((w) => w === 'items' && draw());
}

// ---------- gói AI, cài đặt ----------
const MB = 154; let dl = null;
function modelNote() {
  const bar = h('i'), prog = h('div.prog', null, bar), msg = h('p', null, `Gõ mô tả như "con mèo nằm trên ghế" là ra ảnh. Cần tải một lần ${MB} MB, sau đó chạy không cần mạng.`), b = btn('Tải về', () => (dl ? call('modelCancel') : startDownload()), 'main');
  const paint = () => { prog.hidden = !dl; b.textContent = dl ? 'Dừng' : 'Tải về'; if (dl) { bar.style.width = Math.min(100, dl.mb / MB * 100) + '%'; msg.textContent = `Đang tải ${Math.round(dl.mb)}/${MB} MB. Cứ để app mở.`; } };
  const el = h('div.note', null, h('b', null, 'Tìm bằng mô tả'), msg, prog, h('div.btns', null, b)); paint();
  const un = subscribe((w) => { if (w === 'dl') { if (!el.isConnected) return un(); paint(); } }); return el;
}
const got = {};
on('model', (e) => { got[e.name] = e.done; if (dl) { dl.mb = Object.values(got).reduce((a, b) => a + b, 0) / 1e6; L.emit('dl'); } });
async function startDownload() {
  if (dl) return; dl = { mb: 0 }; L.emit('dl'); call('awake', { on: true });
  try { await call('modelDownload'); S.info = { ...S.info, ...(await call('info')) }; toast('Đã tải xong, bắt đầu xử lý ảnh'); S.modelShut?.shut(); L.kick(); } catch (e) { toast(e.message); }
  dl = null; call('awake', { on: false }); L.emit('dl'); L.emit('model'); L.emit('ents');
}
const faceNote = () => h('div.note', null, h('b', null, 'Tìm theo khuôn mặt'), h('p', null, 'Gom ảnh của từng người để tìm theo tên. Dữ liệu khuôn mặt chỉ nằm trong máy này.'), h('div.btns', null, btn('Bật', async () => { await L.saveSet({ faces: true }); L.kick(); toast('Đã bật, KiDrive sẽ quét dần ảnh trong máy'); }, 'main')));
const toggle = (title, sub, get, set) => { const b = h('button.li', { role: 'switch', onclick: async () => { await set(!get()); b.setAttribute('aria-checked', get()); } }, h('div', null, title, h('small', null, sub)), h('span.sw')); b.setAttribute('aria-checked', get()); return b; };
function choose(title, key, opts, after) {
  const e = h('em'), paint = () => { e.textContent = opts.find((o) => o[0] === S.set[key])[1]; }; paint();
  return h('button.li', { onclick: () => { const s = sheet(h('h2', null, title), opts.map(([v, t, d]) => h('button.li', { onclick: async () => { s.shut(); await L.saveSet({ [key]: v }); paint(); after?.(); } }, h('div', null, t, d && h('small', null, d)), S.set[key] === v && icon('check')))); } }, h('div', null, title), e);
}
function openSettings() {
  const p = push('Cài đặt'), b = h('div.scroll'); p.el.append(b);
  const draw = () => b.replaceChildren(...[
    sec('Tìm kiếm'), S.info.modelReady ? li('down', 'Gói tìm kiếm mô tả', `Đã tải, chiếm ${MB} MB`, async () => { if (await ask('Xoá gói tìm kiếm mô tả?', 'Bạn sẽ không tìm bằng mô tả được cho tới khi tải lại.', 'Xoá gói', 'bad')) { await call('modelRemove'); S.info.modelReady = false; L.emit('model'); draw(); } }, 'Xoá') : modelNote(),
    toggle('Nhận diện khuôn mặt', 'Tắt sẽ xoá hết dữ liệu khuôn mặt và tên đã đặt', () => S.set.faces, async (v) => { if (v) { await L.saveSet({ faces: true }); L.kick(); } else if (await ask('Tắt và xoá dữ liệu khuôn mặt?', 'Tên và các nhóm người sẽ mất. Ảnh không bị ảnh hưởng.', 'Tắt và xoá', 'bad')) await L.wipeFaces(); }),
    choose('Đọc chữ trong ảnh', 'ocr', [['docs', 'Giấy tờ, ảnh màn hình'], ['all', 'Mọi ảnh', 'Chậm, hợp với máy khoẻ'], ['off', 'Tắt']], L.kick),
    sec('Hiệu năng'), choose('Chế độ', 'mode', [['auto', 'Tự chọn', `Máy này: ${L.strong() ? 'khoẻ' : 'nhẹ'}`], ['light', 'Nhẹ', 'Ít nóng máy, ít tốn RAM'], ['strong', 'Khoẻ', 'Bắt khuôn mặt nhỏ tốt hơn']]),
    toggle('Chỉ xử lý khi đang sạc', 'Ảnh mới sẽ chờ đến lúc cắm sạc', () => S.set.charge, (v) => L.saveSet({ charge: v })),
    toggle('Giữ màn hình sáng khi xử lý', 'KiDrive chỉ xử lý ảnh khi app đang mở', () => !!S.awake, async (v) => { S.awake = v; await call('awake', { on: v }); }),
    sec('Máy chủ'), li('server', 'Địa chỉ máy chủ KiDrive', S.set.server || 'Chưa đặt', () => openServer(true)),
    sec('Giao diện'), choose('Nền', 'theme', [['auto', 'Theo hệ thống'], ['light', 'Sáng'], ['dark', 'Tối']], themed),
    sec('Dữ liệu'), h('p.hint', null, `${num(S.items.length)} mục, ${num(S.vec.size)} đã có mô tả, ${num(S.faces.size)} khuôn mặt. ${S.info.device}, RAM ${Math.round(S.info.ramMb / 1024)} GB. ${S.job.error || ''}`),
    li('restore', 'Xử lý lại toàn bộ ảnh', 'Giữ tên người, nhà, album và ảnh yêu thích', async () => { if (await ask('Xử lý lại toàn bộ ảnh?', 'Có thể mất nhiều giờ nếu thư viện lớn.', 'Xử lý lại')) { await L.resetIndex(); toast('Đã bắt đầu'); } }),
  ]);
  draw(); p.live((w) => w === 'model' && draw());
}

// ---------- lần đầu ----------
function intro() {
  const el = h('div.intro', null, h('h1', null, 'Tìm ảnh bằng cách tả lại nó'), h('p', null, 'KiDrive xử lý ảnh ngay trên máy này. Ảnh của bạn không được gửi đi đâu.'),
    h('div.li', null, icon('search'), h('div', null, 'Gõ điều bạn nhớ', h('small', null, '"Nhà mái đỏ cạnh biển", "con chó tháng trước"'))), h('div.li', null, icon('user'), h('div', null, 'Gom theo từng người', h('small', null, 'Tắt sẵn, bạn tự bật khi muốn'))),
    h('div.li', null, icon('house'), h('div', null, 'Gom theo từng ngôi nhà', h('small', null, 'Đặt tên rồi tìm theo tên đó'))), h('div.li', null, icon('copy'), h('div', null, 'Dọn ảnh trùng và ảnh mờ', h('small', null, 'Bạn luôn xem lại trước khi xoá'))),
    h('div.end', null, btn('Cho phép xem ảnh', async () => { await L.saveSet({ started: true }); el.remove(); main(); await grant(); }, 'main')));
  app.append(el);
}
function main() {
  tabs.append(...TABS.map(([k, ic, t]) => { const b = h('button', { role: 'tab', onclick: () => { while (stage.querySelector('.page[style*="z-index"]') && popLayer()); go(k); } }, icon(ic), t); b.dataset.k = k; return b; }));
  $.photos = photosPage(); $.search = searchPage(); $.library = libraryPage(); $.clean = cleanPage();
  stage.append(...Object.values($).map((p) => p.el)); app.append(stage, tabs); go('photos');
  onBack(() => { if (popLayer()) return true; if (current !== 'photos') { go('photos'); return true; } return false; });
  on('resume', async () => { await L.scan(); themed(); });
}
(async () => {
  try {
    await L.boot(); themed();
    if (!S.set.started) return intro();
    main(); await L.scan();
  } catch (e) { app.replaceChildren(empty('KiDrive không khởi động được', e.message + '. Hãy cập nhật "Android System WebView" trong CH Play rồi mở lại.')); }
})();
