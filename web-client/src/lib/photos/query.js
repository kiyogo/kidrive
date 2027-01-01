// Hiểu câu tìm kiếm tiếng Việt: tách người, nhà, nơi chụp, thời gian, loại ảnh; phần còn lại là mô tả.
import { entries } from './glossary.js';

export const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').normalize('NFC');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = new Map(entries), loose = new Map();
// Gõ không dấu mà trùng nhau ("canh" = canh/cạnh) thì chọn nghĩa hay gặp khi tìm ảnh.
for (const [k, en] of [['canh', 'beside'], ['bo', 'cow'], ['cho', 'dog'], ['ban', 'table'], ['nui', 'mountain'], ['cau', 'bridge'], ['hoa', 'flowers']]) loose.set(k, en);
for (const [vi, en] of entries) if (!loose.has(plain(vi))) loose.set(plain(vi), en);
const LONGEST = Math.max(...entries.map(([v]) => v.split(' ').length));

const day = (y, m, d) => new Date(y, m, d).getTime();

const DATES = [
  [/h[oô]m nay/, (n) => ['Hôm nay', day(n.y, n.m, n.d), day(n.y, n.m, n.d + 1)]],
  [/h[oô]m qua/, (n) => ['Hôm qua', day(n.y, n.m, n.d - 1), day(n.y, n.m, n.d)]],
  [/tu[aầ]n n[aà]y/, (n) => ['Tuần này', day(n.y, n.m, n.d - n.w), day(n.y, n.m, n.d - n.w + 7)]],
  [/tu[aầ]n (?:tr[uư][oơớ]c|r[oồ]i)/, (n) => ['Tuần trước', day(n.y, n.m, n.d - n.w - 7), day(n.y, n.m, n.d - n.w)]],
  [/th[aá]ng n[aà]y/, (n) => ['Tháng này', day(n.y, n.m, 1), day(n.y, n.m + 1, 1)]],
  [/th[aá]ng (?:tr[uư][oơớ]c|r[oồ]i)/, (n) => ['Tháng trước', day(n.y, n.m - 1, 1), day(n.y, n.m, 1)]],
  [/(?:ng[aà]y )?(\d{1,2})[/-](\d{1,2})[/-](\d{4})/, (n, a) => date(+a[3], +a[2], +a[1])],
  [/ng[aà]y (\d{1,2}) th[aá]ng (\d{1,2})(?: n[aă]m (\d{4}))?/, (n, a) => date(a[3] ? +a[3] : past(n, +a[2], +a[1]), +a[2], +a[1])],
  [/ng[aà]y (\d{1,2})[/-](\d{1,2})/, (n, a) => date(past(n, +a[2], +a[1]), +a[2], +a[1])],
  [/th[aá]ng (\d{1,2})(?:(?:[/-]| n[aă]m | )(\d{4}))?/, (n, a) => {
    const m = +a[1]; if (m < 1 || m > 12) return null;
    const y = a[2] ? +a[2] : past(n, m, 1);
    return [`Tháng ${m}/${y}`, day(y, m - 1, 1), day(y, m, 1)];
  }],
  [/n[aă]m n[aà]y/, (n) => [`Năm ${n.y}`, day(n.y, 0, 1), day(n.y + 1, 0, 1)]],
  [/n[aă]m (?:ngo[aá]i|tr[uư][oơớ]c|r[oồ]i)/, (n) => [`Năm ${n.y - 1}`, day(n.y - 1, 0, 1), day(n.y, 0, 1)]],
  [/n[aă]m (\d{4})/, (n, a) => [`Năm ${a[1]}`, day(+a[1], 0, 1), day(+a[1] + 1, 0, 1)]],
];
const past = (n, m, d) => (m - 1 > n.m || (m - 1 === n.m && d > n.d) ? n.y - 1 : n.y);
function date(y, m, d) {
  const t = new Date(y, m - 1, d);
  return t.getMonth() === m - 1 && t.getDate() === d ? [`${d}/${m}/${y}`, t.getTime(), day(y, m - 1, d + 1)] : null;
}

/** "mai" trong "hoa mai" là một phần của cụm có nghĩa riêng, không phải tên người. */
function insidePhrase(text, at, hit) {
  const before = text.slice(0, at).trim().split(' ').pop().toLowerCase(), after = text.slice(at + hit.length).trim().split(' ')[0].toLowerCase(), h = hit.toLowerCase();
  const has = (s) => exact.has(s) || loose.has(s);
  return (before && has(`${before} ${h}`)) || (after && has(`${h} ${after}`));
}

export function translate(text) {
  const w = text.toLowerCase().normalize('NFC').split(/[\s,.;:!?]+/).filter(Boolean), en = [], unknown = [];
  const bare = plain(text) === text.toLowerCase();
  for (let i = 0; i < w.length;) {
    let hit = null, n = Math.min(LONGEST, w.length - i);
    for (; n > 0; n--) {
      const s = w.slice(i, i + n).join(' ');
      if (bare && loose.has(s)) { hit = loose.get(s); break; }
      if (exact.has(s)) { hit = exact.get(s); break; }
      // Người dùng gõ không dấu thì mới tra không dấu, tránh nhầm "bò" với "bơ".
      if (plain(s) === s && loose.has(s)) { hit = loose.get(s); break; }
    }
    if (hit !== null) { if (hit) en.push(hit); i += n; }
    else { if (/^[a-z0-9-]+$/.test(w[i])) en.push(w[i]); else unknown.push(w[i]); i++; }
  }
  return { en: en.join(' '), unknown };
}

/** ctx: { people:[{id,name}], houses:[…], albums:[…], places:[tên], now:Date } */
export function parse(input, ctx) {
  let rest = ' ' + input.trim().normalize('NFC').replace(/\s+/g, ' ') + ' ';
  const chips = [], now = ctx.now || new Date();
  const n = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate(), w: (now.getDay() + 6) % 7 };

  const quoted = rest.match(/["“]([^"”]+)["”]/);
  if (quoted) { chips.push({ kind: 'text', label: `Chữ: ${quoted[1]}`, text: plain(quoted[1]) }); rest = rest.replace(quoted[0], ' '); }

  for (const [re, make] of DATES) {
    const m = rest.match(new RegExp(`(?<=\\s)${re.source}(?=[\\s,.])`, 'i'));
    const r = m && make(n, m);
    if (r) { chips.push({ kind: 'date', label: r[0], from: r[1], to: r[2] }); rest = rest.replace(m[0], ' '); break; }
  }

  const names = [];
  const add = (kind, list, label) => { for (const e of list || []) if (e.name) names.push({ kind, id: e.id, name: e.name, label: label + e.name }); };
  add('person', ctx.people, 'Người: '); add('house', ctx.houses, 'Nhà: '); add('album', ctx.albums, 'Album: ');
  for (const p of ctx.places || []) names.push({ kind: 'place', id: p, name: p, label: 'Gần ' + p });
  names.sort((a, b) => b.name.length - a.name.length);
  for (const e of names) {
    // Tên một chữ không dấu dễ trùng từ thường ("An", "Hoa"): chỉ nhận khi viết đúng dấu.
    const typed = e.name.normalize('NFC'), re = (s) => new RegExp(`(?<=\\s)${esc(s)}(?=[\\s,.])`, 'i');
    let m = rest.match(re(typed));
    if (!m && plain(rest) === rest.toLowerCase()) m = rest.match(re(plain(typed)));
    // Tên trùng từ trong từ điển thì phải viết hoa: "Mai" là người, "hoa mai" là hoa.
    if (m && e.kind !== 'place' && exact.get(typed.toLowerCase()) && m[0] !== typed) m = null;
    if (m && e.kind !== 'place' && m[0] !== typed && insidePhrase(rest, m.index, m[0])) m = null;
    if (m) { chips.push(e); rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length); }
  }

  const take = (re, chip) => { const m = rest.match(re); if (m) { chips.push(typeof chip === 'function' ? chip(m) : chip); rest = rest.replace(m[0], ' '); } };
  take(/(?<=\s)(?:ảnh |anh )?(?:chụp màn hình|chup man hinh|screenshot)(?=\s)/i, { kind: 'type', label: 'Ảnh màn hình', type: 'screenshot' });
  take(/(?<=\s)(?:video|clip)(?=\s)/i, { kind: 'type', label: 'Video', type: 'video' });
  take(/(?<=\s)(?:yêu thích|yeu thich)(?=\s)/i, { kind: 'type', label: 'Yêu thích', type: 'fav' });
  take(/(?<=\s)(?:không có người|khong co nguoi)(?=\s)/i, { kind: 'count', label: 'Không có người', n: 0 });
  take(/(?<=\s)(?:một mình|mot minh)(?=\s)/i, { kind: 'count', label: '1 người', n: 1 });
  take(/(?<=\s)(\d{1,2}) (?:người|nguoi)(?=\s)/i, (m) => ({ kind: 'count', label: `${+m[1]} người`, n: +m[1] }));

  rest = rest.replace(/[\s,.]+/g, ' ').trim();
  const t = translate(rest);
  return { chips, rest, en: t.en, unknown: t.unknown };
}
