// Bộ tách từ BPE của CLIP, đọc trực tiếp bảng bpe_simple_vocab_16e6 (49.408 mục).
function byteChars() {
  const keep = [];
  for (let i = 33; i <= 126; i++) keep.push(i);
  for (let i = 161; i <= 172; i++) keep.push(i);
  for (let i = 174; i <= 255; i++) keep.push(i);
  const out = new Map(keep.map((b) => [b, String.fromCharCode(b)]));
  for (let b = 0, n = 0; b < 256; b++) if (!out.has(b)) out.set(b, String.fromCharCode(256 + n++));
  return out;
}

export function createTokenizer(vocabText) {
  const bytes = byteChars();
  const merges = vocabText.split('\n').slice(1, 49152 - 256 - 2 + 1);
  const chars = [...bytes.values()];
  const vocab = [...chars, ...chars.map((c) => c + '</w>'), ...merges.map((m) => m.replace(' ', '')), '<start>', '<end>'];
  const ids = new Map(vocab.map((t, i) => [t, i]));
  const rank = new Map(merges.map((m, i) => [m, i]));
  const START = vocab.length - 2, END = vocab.length - 1;
  const words = /'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/giu;
  const utf8 = new TextEncoder();

  function bpe(word) {
    let parts = [...word];
    parts[parts.length - 1] += '</w>';
    while (parts.length > 1) {
      let best = Infinity, pair = null;
      for (let i = 0; i < parts.length - 1; i++) {
        const r = rank.get(parts[i] + ' ' + parts[i + 1]);
        if (r !== undefined && r < best) { best = r; pair = [parts[i], parts[i + 1]]; }
      }
      if (!pair) break;
      const next = [];
      for (let i = 0; i < parts.length; i++) {
        if (parts[i] === pair[0] && parts[i + 1] === pair[1]) { next.push(pair[0] + pair[1]); i++; }
        else next.push(parts[i]);
      }
      parts = next;
    }
    return parts;
  }

  return (text) => {
    const out = [START];
    for (const w of text.toLowerCase().trim().match(words) || [])
      for (const p of bpe([...utf8.encode(w)].map((b) => bytes.get(b)).join(''))) out.push(ids.get(p));
    return [...out.slice(0, 76), END];
  };
}
