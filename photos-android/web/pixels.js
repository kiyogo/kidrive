// Các phép đo nhẹ trên điểm ảnh, không cần model: ảnh trùng, độ nét.
function gray(img, w, h) {
  // Trung bình theo ô để kết quả không đổi khi ảnh chỉ khác kích thước.
  const { data, width: W, height: H } = img, out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * W / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * W / w));
    const y0 = Math.floor(y * H / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * H / h));
    let s = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
      const p = (j * W + i) * 4;
      s += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    out[y * w + x] = s / ((x1 - x0) * (y1 - y0));
  }
  return out;
}

/** Dấu vân tay 128 bit (chênh lệch sáng theo hai chiều), trả về 4 số nguyên 32 bit. */
export function fingerprint(img) {
  const a = gray(img, 9, 8), b = gray(img, 8, 9), out = [0, 0, 0, 0];
  let n = 0;
  const bit = (v) => { if (v) out[n >> 5] |= 1 << (n & 31); n++; };
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bit(a[y * 9 + x] > a[y * 9 + x + 1]);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bit(b[y * 8 + x] > b[(y + 1) * 8 + x]);
  return out;
}

const ones = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
export const distance = (a, b) => ones(a[0] ^ b[0]) + ones(a[1] ^ b[1]) + ones(a[2] ^ b[2]) + ones(a[3] ^ b[3]);

/** Độ nét: lấy ô nét nhất trong lưới 4x4, để ảnh xoá phông không bị coi là mờ. */
export function sharpness(img) {
  const k = 400 / Math.max(img.width, img.height), w = Math.max(16, Math.round(img.width * Math.min(1, k))), h = Math.max(16, Math.round(img.height * Math.min(1, k)));
  const g = gray(img, w, h), n = new Float64Array(16), s = new Float64Array(16), q = new Float64Array(16);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    const c = Math.floor(y * 4 / h) * 4 + Math.floor(x * 4 / w);
    n[c]++; s[c] += v; q[c] += v * v;
  }
  let best = 0;
  for (let c = 0; c < 16; c++) if (n[c]) best = Math.max(best, q[c] / n[c] - (s[c] / n[c]) ** 2);
  return Math.round(best);
}
