import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, translate, suggest, inDate } from '../web/query.js';
import { DIM, tiles, score, split, alike } from '../web/rank.js';

const ctx = { people: [{ id: 1, name: 'Mai' }, { id: 2, name: 'Bà Ngoại' }, { id: 3, name: 'Thu' }], houses: [{ id: 9, name: 'nhà ngoại' }], albums: [], places: ['Đà Lạt', 'Huế'], now: new Date(2027, 0, 2) };
const run = (q, x = {}) => { const r = parse(q, { ...ctx, ...x }); return [r.chips.map((c) => c.label).join('|'), r.en]; };

test('câu mô tả giữ đúng quan hệ giữa các từ', () => {
  for (const [vi, en] of [
    ['ngôi nhà mái đỏ cạnh biển', 'house with red roof beside sea'], ['cô gái mặc áo dài trắng', 'girl wearing white ao dai vietnamese dress'],
    ['con chó đang ngủ trên sofa', 'dog sleeping on sofa'], ['cây xanh', 'green tree'], ['xe xanh', 'blue vehicle'], ['hai con mèo đen', 'two black cat'],
    ['nha mai do canh bien', 'house with red roof beside sea'], ['bải biển', 'beach'], ['red car at night', 'red car at night'], ['em bé cười', 'baby smiling'],
  ]) assert.equal(translate(vi).en, en, vi);
  assert.deepEqual(translate('ngôi nhà mái đỏ cạnh biển').concepts, ['house', 'red roof', 'sea']);
});

test('tên riêng, nơi chụp và thời gian', () => {
  assert.deepEqual(run('Mai ở biển tháng 6'), ['Mai|Tháng 6/2026', 'sea']);
  assert.deepEqual(run('hoa mai ngày tết'), ['Dịp Tết', 'yellow apricot blossom']);
  assert.deepEqual(run('bà ngoại ở Đà Lạt năm ngoái'), ['Bà Ngoại|Gần Đà Lạt|Năm 2026', '']);
  assert.deepEqual(run('nhà ngoại'), ['nhà ngoại', '']);
  assert.deepEqual(run('mùa thu lá vàng'), ['Mùa thu', 'yellow leaves']);
  assert.deepEqual(run('biển từ tháng 3 đến tháng 5'), ['Tháng 3–5/2026', 'sea']);
  assert.deepEqual(run('2 năm trước'), ['Năm 2025', '']);
  assert.deepEqual(run('con mèo ngày 31/2')[1].includes('cat'), true);
});

test('dịp Tết tính theo âm lịch, và chọn được một năm', () => {
  const c = parse('tết', ctx).chips[0], at = (y, m, d) => new Date(y, m - 1, d).getTime();
  assert.ok(inDate(c, at(2026, 2, 17)) && inDate(c, at(2025, 1, 29)) && !inDate(c, at(2026, 1, 20)));
  const y = parse('tết 2025', ctx).chips[0];
  assert.ok(inDate(y, at(2025, 2, 1)) && !inDate(y, at(2026, 2, 17)));
});

test('phủ định, hoặc, và bỏ một bộ lọc', () => {
  const r = parse('chó hoặc mèo không có người', { ...ctx, faces: false });
  assert.deepEqual([r.alts.map((a) => a.en), r.not], [['dog', 'cat'], ['person']]);
  assert.equal(run('chó không có người')[0], 'Không có người');
  assert.deepEqual(run('biển mùa hè', { skip: ['Mùa hè'] })[0], '');
});

test('gợi ý theo chữ đang gõ, có dấu hay không', () => {
  const pool = [{ label: 'Mai' }, { label: 'mái nhà' }, { label: 'Đà Lạt' }];
  assert.deepEqual(suggest('ảnh ma', pool).map((s) => s.text), ['ảnh Mai ', 'ảnh mái nhà ']);
  assert.deepEqual(suggest('da l', pool).map((s) => s.label), ['Đà Lạt']);
  assert.deepEqual(suggest('xong ', pool), []);
});

/* Không gian giả: mỗi khái niệm một trục, đủ để kiểm tra cách xếp hạng. */
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const vec = (axes, noise = 0.02) => unit(Float32Array.from({ length: DIM }, (_, i) => (axes[i] || 0) + rnd() * noise));
const q8 = (...v) => Int8Array.from(v.flatMap((x) => [...x].map((y) => Math.round(y * 127))));
const HOUSE = 1, SEA = 2, DOG = 3, HUB = 4;
const crowd = () => Array.from({ length: 300 }, (_, i) => ({ id: 'x' + i, e: q8(vec({ [10 + (i % 50)]: 1 }, 0.3)) }));
const ids = (l) => l.map((x) => x.id);

test('ảnh đủ mọi ý đứng trên ảnh chỉ đúng một ý', () => {
  const items = [...crowd(), { id: 'both', e: q8(vec({ [HOUSE]: 0.6, [SEA]: 0.6, 20: 0.6 })) }, { id: 'house', e: q8(vec({ [HOUSE]: 1 })) }];
  const r = score(items, { alts: [{ full: vec({ [HOUSE]: 1, [SEA]: 0.7 }), concepts: [vec({ [HOUSE]: 1 }), vec({ [SEA]: 1 })] }] });
  assert.equal(r[0].id, 'both');
});

test('thấy vật nằm ở rìa ảnh', () => {
  const items = [...crowd(), { id: 'edge', e: q8(vec({ 20: 1 }), vec({ 20: 1 }), vec({ [DOG]: 1 })) }];
  assert.deepEqual(ids(split(score(items, { alts: [{ full: vec({ [DOG]: 1 }) }] })).top), ['edge']);
});

test('ảnh "giống mọi thứ" không chiếm đầu bảng', () => {
  const base = [5, 6, 7, 8].map((a) => vec({ [a]: 1, [HUB]: 0.8 }));
  const items = [...crowd(), { id: 'hub', e: q8(vec({ [HUB]: 1 })) }, { id: 'dog', e: q8(vec({ [DOG]: 0.8, 20: 0.7 })) }];
  const dog = vec({ [DOG]: 1, [HUB]: 1.1 });
  assert.equal(score(items, { alts: [{ full: dog }] })[0].id, 'hub', 'không trừ thì sai');
  assert.equal(score(items, { alts: [{ full: dog }], base })[0].id, 'dog');
});

test('học từ ảnh người dùng chọn và bỏ', () => {
  const mine = vec({ [HOUSE]: 0.6, 30: 0.8 }), other = vec({ [HOUSE]: 0.6, 31: 0.8 });
  const items = [...crowd(), { id: 'mine1', e: q8(mine) }, { id: 'mine2', e: q8(mine) }, { id: 'other', e: q8(vec({ [HOUSE]: 0.63, 31: 0.78 })) }];
  const q = { alts: [{ full: vec({ [HOUSE]: 1 }) }] };
  assert.equal(score(items, q)[0].id, 'other');
  assert.deepEqual(ids(score(items, { ...q, like: [q8(mine)], unlike: [q8(other)] })).slice(0, 2).sort(), ['mine1', 'mine2']);
});

test('phủ định đẩy ảnh xuống, và không có gì nổi bật thì không đoán', () => {
  const items = [...crowd(), { id: 'sea', e: q8(vec({ [SEA]: 1 })) }, { id: 'seadog', e: q8(vec({ [SEA]: 0.75, [DOG]: 0.66 })) }];
  const r = ids(split(score(items, { alts: [{ full: vec({ [SEA]: 1 }) }], not: [vec({ [DOG]: 1 })] })).top);
  assert.deepEqual(r, ['sea']);
});

test('các ô phủ kín ảnh ngang, dọc; ảnh vuông không cần', () => {
  assert.deepEqual(tiles(100, 100), []);
  const [a, b] = tiles(1600, 900); assert.ok(a[0] === 0 && Math.abs(b[0] + b[2] - 1) < 1e-9 && a[2] + b[2] >= 1);
  assert.equal(tiles(900, 1600, true).length, 6);
  for (const t of tiles(900, 1600, true)) assert.ok(t.every((v) => v >= 0) && t[0] + t[2] <= 1.0001 && t[1] + t[3] <= 1.0001);
  assert.ok(alike(q8(vec({ 1: 1 })), q8(vec({ 2: 1 }), vec({ 1: 1 })), true) > 0.9);
});
