// Xếp hạng ảnh. Chỉ toán trên vector, không đụng tới giao diện hay dữ liệu, nên test được riêng.
//
// Mỗi ảnh có một hoặc nhiều vector 512 số: cả ảnh trước, rồi các phần của ảnh.
// Cách làm học từ SeeSaw (tìm theo nhiều mức phóng, phản hồi của người dùng).
export const DIM = 512;
const PART = 0.012; // vector của một phần ảnh hay cho điểm cao hơn cả ảnh một chút

/** Các ô vuông [x,y,w,h] (tỉ lệ 0..1) cần xem thêm ngoài phần giữa. */
export function tiles(w, h, deep) {
  const s = Math.min(w, h), bw = s / w, bh = s / h, out = [];
  if (Math.max(w, h) / s > 1.15) out.push([0, 0, bw, bh], [1 - bw, 1 - bh, bw, bh]);
  if (deep) { const q = 0.55; for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) out.push([x * (1 - bw * q), y * (1 - bh * q), bw * q, bh * q]); }
  return out;
}

const dot = (e, at, q) => { let s = 0; for (let i = 0; i < DIM; i++) s += e[at + i] * q[i]; return s / 127; };
/** Điểm cao nhất trong các phần của ảnh. */
export function best(e, q) { let m = dot(e, 0, q); for (let at = DIM; at < e.length; at += DIM) m = Math.max(m, dot(e, at, q) - PART); return m; }
export const whole = (e, q) => dot(e, 0, q);

/** Độ giống giữa hai ảnh. any: so cả các phần, để thấy một ngôi nhà nằm ở góc ảnh kia. */
export function alike(a, b, any) {
  const one = (x, y) => { let s = 0, p = 0, r = 0; for (let i = 0; i < DIM; i++) { const u = a[x + i], v = b[y + i]; s += u * v; p += u * u; r += v * v; } return s / (Math.sqrt(p * r) || 1); };
  let m = one(0, 0);
  if (any) for (let y = DIM; y < b.length; y += DIM) m = Math.max(m, one(0, y) - PART);
  return m;
}

const stats = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length, d = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length); return [m, Math.max(d, 1e-3)]; };
const zed = (v) => { const [m, d] = stats(v); return v.map((x) => (x - m) / d); };

/**
 * items: [{id, e}]
 * q: { alts:[{full, concepts:[vec]}], not:[vec], like:[e], unlike:[e], base:[vec] }
 * Trả về [{id, s, z}] giảm dần; s là độ giống thô, z là mức nổi bật so với cả thư viện.
 */
export function score(items, q) {
  if (!items.length) return [];
  // Có những ảnh "giống" mọi câu. Trừ đi mức giống trung bình với các chủ đề chung để chúng không luôn đứng đầu.
  const bias = items.map(({ e }) => (q.base?.length ? q.base.reduce((s, b) => s + whole(e, b), 0) / q.base.length : 0));
  const sim = (v) => items.map(({ e }, i) => best(e, v) - 0.5 * bias[i]);
  let raw = null, z = null;
  for (const a of q.alts) {
    const full = sim(a.full); let zz = zed(full);
    // Câu có nhiều ý thì ảnh thiếu hẳn một ý phải xuống dưới.
    if (a.concepts?.length > 1) { const cs = a.concepts.map((c) => zed(sim(c))); zz = zz.map((v, i) => 0.7 * v + 0.3 * Math.min(...cs.map((c) => c[i]))); }
    raw = raw ? raw.map((v, i) => Math.max(v, full[i])) : full;
    z = z ? z.map((v, i) => Math.max(v, zz[i])) : zz;
  }
  raw ??= items.map(() => 0); z ??= items.map(() => 0);
  for (const n of q.not || []) { const v = zed(sim(n)); z = z.map((x, i) => x - 0.8 * Math.max(0, v[i] - 0.5)); }
  const learn = (list, w) => { if (list?.length) { const v = zed(items.map(({ e }) => Math.max(...list.map((l) => alike(l, e, true))))); z = z.map((x, i) => x + w * v[i]); } };
  learn(q.like, q.alts.length ? 0.9 : 1); learn(q.unlike, -0.6);
  return items.map((x, i) => ({ id: x.id, s: raw[i], z: z[i] })).sort((a, b) => b.z - a.z);
}

/**
 * Chia kết quả thành "khớp nhất" và "có thể liên quan", bỏ phần còn lại.
 * Không có ảnh nào nổi bật hẳn thì "khớp nhất" để trống thay vì đoán bừa.
 */
export function split(list, { strong = 2.1, weak = 1.15, max = 200 } = {}) {
  if (list.length < 12) return { top: list.filter((x) => x.z > 0.3), more: list.filter((x) => x.z <= 0.3) }; // thư viện quá nhỏ để thống kê
  const peak = list[0].z, hi = Math.max(strong, peak * 0.62), lo = Math.max(weak, peak * 0.4);
  const top = list.filter((x) => x.z >= hi).slice(0, max);
  return { top, more: list.filter((x) => x.z < hi && x.z >= lo).slice(0, Math.max(30, Math.min(max, top.length * 2))) };
}
