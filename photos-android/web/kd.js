// Cầu nối tới phần native. Mọi lệnh đều bất đồng bộ.
const waiting = new Map(), listeners = {};
let seq = 0;
const hub = (window.__kd = {
  ok(id, v) { waiting.get(id)?.[0](v); waiting.delete(id); },
  fail(id, m) { waiting.get(id)?.[1](new Error(m)); waiting.delete(id); },
  event(name, v) { (listeners[name] || []).forEach((f) => f(v)); },
  back: () => false,
});
export const call = (method, args = {}) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); window.KD.call(seq, method, JSON.stringify(args)); });
export const on = (name, f) => { (listeners[name] ||= []).push(f); };
export const onBack = (f) => { hub.back = f; };
