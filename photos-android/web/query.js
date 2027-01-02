// Hiểu câu tìm kiếm tiếng Việt. Tách người, nhà, nơi chụp, thời gian, loại ảnh;
// phần còn lại thành cụm tiếng Anh đúng trật tự để CLIP hiểu.
import { entries } from './glossary.js';

export const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').normalize('NFC');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = new Map(entries), loose = new Map();
// Gõ không dấu mà trùng nhau ("canh" = canh/cạnh) thì chọn nghĩa hay gặp khi tìm ảnh.
for (const [k, en] of [['canh', 'beside'], ['bo', 'cow'], ['cho', 'dog'], ['ban', 'table'], ['nui', 'mountain'], ['cau', 'bridge'], ['hoa', 'flowers'], ['o', ''], ['dua', 'coconut palm trees'], ['kem', 'ice cream'], ['mo', 'blurry']]) loose.set(k, en);
for (const [vi, en] of entries) if (!loose.has(plain(vi))) loose.set(plain(vi), en);
const LONGEST = Math.max(...entries.map(([v]) => v.split(' ').length));

/* ---- thời gian ---- */
const day = (y, m, d) => new Date(y, m, d).getTime();
// Mùng 1 Tết và rằm tháng Tám (tháng, ngày dương lịch).
const TET = { 2010: [2, 14], 2011: [2, 3], 2012: [1, 23], 2013: [2, 10], 2014: [1, 31], 2015: [2, 19], 2016: [2, 8], 2017: [1, 28], 2018: [2, 16], 2019: [2, 5], 2020: [1, 25], 2021: [2, 12], 2022: [2, 1], 2023: [1, 22], 2024: [2, 10], 2025: [1, 29], 2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13], 2030: [2, 3] };
const MOON = { 2015: [9, 27], 2016: [9, 15], 2017: [10, 4], 2018: [9, 24], 2019: [9, 13], 2020: [10, 1], 2021: [9, 21], 2022: [9, 10], 2023: [9, 29], 2024: [9, 17], 2025: [10, 6], 2026: [9, 25], 2027: [9, 15], 2028: [10, 3], 2029: [9, 22], 2030: [9, 12] };
const around = (table, before, after) => Object.entries(table).map(([y, [m, d]]) => [day(+y, m - 1, d - before), day(+y, m - 1, d + after + 1), +y]);
const yearly = (n, m1, d1, m2, d2) => Array.from({ length: 30 }, (_, i) => n.y - i).map((y) => [day(y, m1 - 1, d1), day(y, m2 - 1, d2 + 1), y]);
const one = (label, a, b) => ({ label, ranges: [[a, b]] });
/** Dịp lặp lại hằng năm; có năm thì chỉ lấy năm đó. */
const season = (name, ranges, y, n) => {
  const year = !y ? null : /nay/.test(y) ? n.y : /\d/.test(y) ? +y.match(/\d{4}/)[0] : n.y - 1;
  const r = ranges.filter((x) => !year || x[2] === year).map((x) => [x[0], x[1]]);
  return r.length ? { label: year ? `${name} ${year}` : name, ranges: r } : null;
};
const Y = '(?: (n[aă]m nay|n[aă]m ngo[aá]i|(?:n[aă]m )?\\d{4}))?';
const past = (n, m, d) => (m - 1 > n.m || (m - 1 === n.m && d > n.d) ? n.y - 1 : n.y);
const UNIT = { ngay: 1, tuan: 7, thang: 30, nam: 365 };
function date(y, m, d) { const t = new Date(y, m - 1, d); return t.getMonth() === m - 1 && t.getDate() === d ? one(`${d}/${m}/${y}`, t.getTime(), day(y, m - 1, d + 1)) : null; }
const month = (n, m, y) => { if (m < 1 || m > 12) return null; y ||= past(n, m, 1); return one(`Tháng ${m}/${y}`, day(y, m - 1, 1), day(y, m, 1)); };

const DATES = [
  [`t[eế]t(?: nguy[eê]n [dđ][aá]n)?${Y}`, (n, a) => season('Dịp Tết', around(TET, 10, 10), a[1], n)],
  [`(?:trung thu|r[aằ]m th[aá]ng t[aá]m)${Y}`, (n, a) => season('Trung thu', around(MOON, 5, 2), a[1], n)],
  [`(?:gi[aá]ng sinh|noel|christmas)${Y}`, (n, a) => season('Giáng sinh', yearly(n, 12, 20, 12, 26), a[1], n)],
  [`m[uù]a h[eè]${Y}`, (n, a) => season('Mùa hè', yearly(n, 6, 1, 8, 31), a[1], n)],
  [`m[uù]a thu${Y}`, (n, a) => season('Mùa thu', yearly(n, 9, 1, 11, 30), a[1], n)],
  [`m[uù]a xu[aâ]n${Y}`, (n, a) => season('Mùa xuân', yearly(n, 2, 1, 4, 30), a[1], n)],
  ['t[uừ] th[aá]ng (\\d{1,2}) (?:[dđ][eế]n|t[oớ]i) (?:th[aá]ng )?(\\d{1,2})(?:(?:[/-]| n[aă]m | )(\\d{4}))?', (n, a) => {
    const [x, z] = [+a[1], +a[2]]; if (x < 1 || z > 12 || x > z) return null; const y = +a[3] || past(n, x, 1);
    return one(`Tháng ${x}–${z}/${y}`, day(y, x - 1, 1), day(y, z, 1));
  }],
  ['(\\d{1,3}) (ng[aà]y|tu[aầ]n|th[aá]ng|n[aă]m) (?:g[aầ]n [dđ][aâ]y|v[uừ]a qua|qua)', (n, a) => one(`${a[1]} ${a[2].toLowerCase()} gần đây`, day(n.y, n.m, n.d - a[1] * UNIT[plain(a[2])]), day(n.y, n.m, n.d + 1))],
  ['(\\d{1,2}) n[aă]m tr[uư][oơớ]c', (n, a) => one(`Năm ${n.y - a[1]}`, day(n.y - a[1], 0, 1), day(n.y - a[1] + 1, 0, 1))],
  ['(\\d{1,2}) th[aá]ng tr[uư][oơớ]c', (n, a) => { const t = new Date(n.y, n.m - a[1], 1); return month(n, t.getMonth() + 1, t.getFullYear()); }],
  ['g[aầ]n [dđ][aâ]y|m[oớ]i [dđ][aâ]y|d[aạ]o n[aà]y', (n) => one('Gần đây', day(n.y, n.m, n.d - 30), day(n.y, n.m, n.d + 1))],
  ['h[oô]m nay', (n) => one('Hôm nay', day(n.y, n.m, n.d), day(n.y, n.m, n.d + 1))],
  ['h[oô]m qua', (n) => one('Hôm qua', day(n.y, n.m, n.d - 1), day(n.y, n.m, n.d))],
  ['cu[oố]i tu[aầ]n (?:n[aà]y|v[uừ]a r[oồ]i|tr[uư][oơớ]c)', (n) => { const s = n.d - n.w - (n.w >= 5 ? -5 : 2); return one('Cuối tuần', day(n.y, n.m, s), day(n.y, n.m, s + 2)); }],
  ['tu[aầ]n n[aà]y', (n) => one('Tuần này', day(n.y, n.m, n.d - n.w), day(n.y, n.m, n.d - n.w + 7))],
  ['tu[aầ]n (?:tr[uư][oơớ]c|r[oồ]i)', (n) => one('Tuần trước', day(n.y, n.m, n.d - n.w - 7), day(n.y, n.m, n.d - n.w))],
  ['th[aá]ng n[aà]y', (n) => one('Tháng này', day(n.y, n.m, 1), day(n.y, n.m + 1, 1))],
  ['th[aá]ng (?:tr[uư][oơớ]c|r[oồ]i)', (n) => one('Tháng trước', day(n.y, n.m - 1, 1), day(n.y, n.m, 1))],
  ['(?:ng[aà]y )?(\\d{1,2})[/-](\\d{1,2})[/-](\\d{4})', (n, a) => date(+a[3], +a[2], +a[1])],
  ['ng[aà]y (\\d{1,2}) th[aá]ng (\\d{1,2})(?: n[aă]m (\\d{4}))?', (n, a) => date(+a[3] || past(n, +a[2], +a[1]), +a[2], +a[1])],
  ['ng[aà]y (\\d{1,2})[/-](\\d{1,2})', (n, a) => date(past(n, +a[2], +a[1]), +a[2], +a[1])],
  ['th[aá]ng (\\d{1,2}) n[aă]m ngo[aá]i', (n, a) => month(n, +a[1], n.y - 1)],
  ['th[aá]ng (\\d{1,2})(?:(?:[/-]| n[aă]m | )(\\d{4}))?', (n, a) => month(n, +a[1], +a[2])],
  ['n[aă]m n[aà]y|n[aă]m nay', (n) => one(`Năm ${n.y}`, day(n.y, 0, 1), day(n.y + 1, 0, 1))],
  ['n[aă]m (?:ngo[aá]i|tr[uư][oơớ]c|r[oồ]i)', (n) => one(`Năm ${n.y - 1}`, day(n.y - 1, 0, 1), day(n.y, 0, 1))],
  ['n[aă]m (\\d{4})', (n, a) => one(`Năm ${a[1]}`, day(+a[1], 0, 1), day(+a[1] + 1, 0, 1))],
].map(([re, make]) => [new RegExp(`(?<=\\s)(?:${re})(?=[\\s,.])`, 'i'), make]);

/* ---- dịch ---- */
const ADJ = new Set('red,blue,green,blue green,yellow,white,black,pink,purple,orange,brown,gray,silver,golden,beige,dark blue,light blue,colorful,black and white,big,small,tall,old,new,beautiful,long,short,round,square,empty,crowded,bright,blurry,happy,sad,luxurious,dirty,clean,broken,wet,dry,wooden,bald,sunny'.split(','));
const LINK = new Set('beside,inside,outside,in front of,behind,on,under,with,between,around,made of'.split(','));
const COUNT = { a: 1, two: 1, three: 1, four: 1, many: 1 };
const NOT_VERB = /^(building|painting|wedding|ring|living|dining|swimming pool|railing|washing machine|driving licence|handwriting|morning|evening|ceiling|parking|meeting|boarding|standing desk|chewing)/;
const kind = (en) => (ADJ.has(en) ? 'adj' : LINK.has(en) ? 'link' : COUNT[en] ? 'num' : /^(at night|daytime)$/.test(en) ? 'tail' : /^\w+ing\b/.test(en) && !NOT_VERB.test(en) ? 'verb' : 'noun');
const GREENERY = /tree|grass|lea|plant|field|forest|garden|hill|bamboo|vegetable|terrace/;

function near1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, miss = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++miss > 1) return false; if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; } }
  return miss + (a.length - i) + (b.length - j) <= 1;
}
const fuzzy = (w) => { const p = plain(w); if (p.length < 4) return null; for (const [k, en] of loose) if (en && k.length >= 4 && k[0] === p[0] && near1(k, p)) return en; return null; };

function words(text) {
  const w = text.toLowerCase().normalize('NFC').split(/[\s,.;:!?"“”()]+/).filter(Boolean), out = [], unknown = [], bare = plain(text) === text.toLowerCase();
  for (let i = 0; i < w.length;) {
    let hit = null, n = Math.min(LONGEST, w.length - i);
    for (; n > 0; n--) {
      const s = w.slice(i, i + n).join(' ');
      if (bare && loose.has(s)) { hit = loose.get(s); break; }
      if (exact.has(s)) { hit = exact.get(s); break; }
    }
    if (hit === null) {
      // Sai dấu ("bải biển") hoặc lỡ một chữ cái: thử gần đúng trước khi chịu thua.
      for (n = Math.min(3, w.length - i); n > 0 && hit === null; n--) { const s = plain(w.slice(i, i + n).join(' ')); if (!/^[a-z0-9-]+$/.test(w[i]) && loose.has(s)) { hit = loose.get(s); break; } }
      if (hit === null) { n = 1; if (!/^[a-z0-9-]+$/.test(w[i])) hit = fuzzy(w[i]); }
    }
    if (hit !== null) { if (hit) out.push({ en: hit, k: kind(hit) }); i += n; }
    else { if (/^[a-z0-9-]+$/.test(w[i])) out.push({ en: w[i], k: kind(w[i]), raw: true }); else unknown.push(w[i]); i++; }
  }
  return { out, unknown };
}

/** "nhà mái đỏ cạnh biển" → "house with red roof beside sea": tính từ tiếng Việt đứng sau danh từ. */
export function translate(text) {
  const { out, unknown } = words(text), parts = [];
  // Câu gõ bằng tiếng Anh thì giữ nguyên trật tự của người gõ.
  if (out.length && out.every((t) => t.raw)) return { en: out.map((t) => t.en).join(' '), concepts: [], unknown };
  let pre = [];
  for (const t of out) {
    const last = parts.at(-1);
    if (t.k === 'adj') { if (last?.k === 'noun') last.adj.push(t.en); else pre.push(t.en); }
    else if (t.k === 'num') { if (t.en !== 'a') pre.push(t.en); }
    else if (t.k === 'noun') { if (last?.k === 'noun') parts.push({ k: 'link', en: 'with' }); parts.push({ k: 'noun', en: t.en, adj: pre }); pre = []; }
    else if (t.k === 'link') { if (last && last.k !== 'link') parts.push({ ...t }); }
    else parts.push({ ...t });
  }
  while (parts.at(-1)?.k === 'link') parts.pop();
  const say = (p) => (p.k === 'noun' ? [...new Set(p.adj)].map((a) => (a === 'blue green' ? (GREENERY.test(p.en) ? 'green' : 'blue') : a)).concat(p.en).join(' ') : p.en);
  const en = [...pre.map((a) => (a === 'blue green' ? 'blue' : a)), ...parts.map(say)].join(' ');
  const nouns = parts.filter((p) => p.k === 'noun').map(say);
  return { en, concepts: nouns.length > 1 ? nouns : [], unknown };
}

/** "mai" trong "hoa mai" là một phần của cụm có nghĩa riêng, không phải tên người. */
function insidePhrase(text, at, hit) {
  const before = text.slice(0, at).trim().split(' ').pop().toLowerCase(), after = text.slice(at + hit.length).trim().split(' ')[0].toLowerCase(), h = hit.toLowerCase(), has = (s) => exact.has(s) || loose.has(s);
  return /^(mùa|mua|trung|tháng|thang)$/.test(before) || (before && has(`${before} ${h}`)) || (after && has(`${h} ${after}`));
}

/**
 * ctx: { people:[{id,name}], houses, albums, places:[tên], now, faces:bool, skip:[nhãn đã bỏ] }
 * Trả về { chips, rest, en, concepts, alts, not, unknown }.
 * alts: các vế "hoặc", mỗi vế { en, concepts }; not: những thứ không muốn thấy.
 */
export function parse(input, ctx) {
  let rest = ' ' + input.trim().normalize('NFC').replace(/\s+/g, ' ') + ' ';
  const chips = [], now = ctx.now || new Date(), skip = new Set(ctx.skip || []);
  const n = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate(), w: (now.getDay() + 6) % 7 };
  const add = (c) => { if (skip.has(c.label)) return false; chips.push(c); return true; };
  const take = (re, make) => { const m = rest.match(re), c = m && (typeof make === 'function' ? make(m) : make); if (c && add(c)) rest = rest.replace(m[0], ' '); };

  take(/["“]([^"”]+)["”]/, (m) => ({ kind: 'text', label: `Chữ: ${m[1]}`, text: plain(m[1]) }));

  // Tên riêng trước thời gian: "Tết" hay "Thu" có thể là tên người đã đặt.
  const names = [];
  const list = (kind, all, label) => { for (const e of all || []) if (e.name) names.push({ kind, id: e.id, name: e.name, label: label + e.name }); };
  list('person', ctx.people, ''); list('house', ctx.houses, ''); list('album', ctx.albums, 'Album ');
  for (const p of ctx.places || []) names.push({ kind: 'place', id: p, name: p, label: 'Gần ' + p });
  names.sort((a, b) => b.name.length - a.name.length);
  const bareAll = plain(rest) === rest.toLowerCase();
  for (const e of names) {
    const typed = e.name.normalize('NFC'), re = (s) => new RegExp(`(?<=\\s)(?:${e.kind === 'place' ? '(?:ở|o|tại|tai|đi|di) )?(?:' : ''}${esc(s)})(?=[\\s,.])`, 'i');
    let m = rest.match(re(typed));
    if (!m && bareAll) m = rest.match(re(plain(typed)));
    // Tên trùng từ trong từ điển thì phải viết hoa: "Mai" là người, "hoa mai" là hoa.
    const hit = m?.[0].trim();
    if (m && e.kind !== 'place' && hit !== typed && (exact.get(typed.toLowerCase()) || insidePhrase(rest, m.index, m[0]))) m = null;
    if (m && add(e)) rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
  }

  for (const [re, make] of DATES) {
    const m = rest.match(re), r = m && make(n, m);
    if (r && add({ kind: 'date', label: r.label, ranges: r.ranges, from: r.ranges[0][0], to: r.ranges[0][1] })) { rest = rest.replace(m[0], ' '); break; }
  }

  take(/(?<=\s)(?:ảnh |anh )?(?:chụp màn hình|chup man hinh|màn hình điện thoại|screenshot)(?=\s)/i, { kind: 'type', label: 'Ảnh màn hình', type: 'screenshot' });
  take(/(?<=\s)(?:video|clip|phim)(?=\s)/i, { kind: 'type', label: 'Video', type: 'video' });
  take(/(?<=\s)(?:yêu thích|yeu thich)(?=\s)/i, { kind: 'type', label: 'Yêu thích', type: 'fav' });
  take(/(?<=\s)(?:ảnh|anh|hình) (?:dọc|doc)(?=\s)/i, { kind: 'type', label: 'Ảnh dọc', type: 'tall' });
  take(/(?<=\s)(?:ảnh|anh|hình) ngang(?=\s)/i, { kind: 'type', label: 'Ảnh ngang', type: 'wide' });
  take(/(?<=\s)(?:toàn cảnh|toan canh|panorama)(?=\s)/i, { kind: 'type', label: 'Toàn cảnh', type: 'pano' });
  if (ctx.faces !== false) {
    take(/(?<=\s)(?:không có người|khong co nguoi)(?=\s)/i, { kind: 'count', label: 'Không có người', n: 0 });
    take(/(?<=\s)(?:một mình|mot minh)(?=\s)/i, { kind: 'count', label: '1 người', n: 1 });
    take(/(?<=\s)(\d{1,2}) (?:người|nguoi)(?=\s)/i, (m) => ({ kind: 'count', label: `${+m[1]} người`, n: +m[1] }));
  }

  // "… không có xe", "… trừ con mèo"
  const not = [];
  rest = rest.replace(/(?<=\s)(?:mà )?(?:không có|không phải|không|ngoại trừ|trừ|khong co|khong phai|ngoai tru)\s+([^,]+?)(?=\s*(?:,|$))/gi, (_, x) => { const t = translate(x).en; if (t) not.push(t); return ' '; });

  rest = rest.replace(/[\s,.]+/g, ' ').trim();
  const alts = [], unknown = [];
  for (const side of rest.split(/ (?:hoặc là|hoặc|hoac|hay là|hay) /i)) { const t = translate(side); unknown.push(...t.unknown); if (t.en) alts.push({ en: t.en, concepts: t.concepts }); }
  return { chips, rest, en: alts.map((a) => a.en).join(' or '), concepts: alts[0]?.concepts || [], alts, not, unknown };
}
export const inDate = (c, t) => c.ranges.some(([a, b]) => t >= a && t < b);

/** Gợi ý hoàn thành từ đang gõ. pool: [{label, kind}] theo thứ tự ưu tiên. */
export function suggest(input, pool, max = 6) {
  const typed = input.normalize('NFC'), words = typed.split(/\s+/), out = [], seen = new Set();
  if (!typed.trim() || /\s$/.test(typed)) return out;
  // Thử khớp từ cụm dài nhất ở cuối câu tới chỉ chữ cuối.
  for (let n = Math.min(3, words.length); n > 0 && out.length < max; n--) {
    const tail = words.slice(-n).join(' ').toLowerCase(), p = plain(tail), marked = p !== tail;
    if (p.length < 2) continue;
    for (const s of pool) {
      const l = s.label.toLowerCase();
      if (seen.has(l) || l === tail || !(marked ? l.startsWith(tail) : plain(l).startsWith(p))) continue;
      seen.add(l); out.push({ ...s, text: [...words.slice(0, -n), s.label].join(' ') + ' ' });
      if (out.length >= max) break;
    }
  }
  return out;
}
/** Từ vựng mô tả để gợi ý: chỉ cách viết đầu tiên, bỏ từ nối. */
export const vocabulary = [...new Map(entries.filter(([vi, en]) => en && vi.length > 2 && !LINK.has(en) && !COUNT[en]).map(([vi, en]) => [en, vi])).values()];
