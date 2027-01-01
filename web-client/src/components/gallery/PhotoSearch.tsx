"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Icon, type Glyph } from "@/components/Icon";
import { Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Menu, Spinner, Switch, Tappable, TextField, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { Api } from "@/lib/endpoints";
import { bytes } from "@/lib/format";
import type { NodeModel } from "@/lib/models";
import { CATEGORIES, photos, type Group, type SearchResult } from "@/lib/photos/store";
import { useSession } from "@/lib/session";

type Tab = "search" | "person" | "house" | "clean";
/** Trang đang mở bên trong: một nhóm, một chủ đề, hoặc kết quả tìm ảnh giống. */
type View = { kind: "group"; id: string } | { kind: "category"; id: string } | { kind: "similar"; id: string; box: number[] | null } | null;

const TABS: { id: Tab; label: string; glyph: Glyph }[] = [
  { id: "search", label: "Tìm", glyph: "search" },
  { id: "person", label: "Người", glyph: "people" },
  { id: "house", label: "Nhà", glyph: "home" },
  { id: "clean", label: "Dọn dẹp", glyph: "trash" },
];
const MODEL_MB = 154;
const count = (n: number) => n.toLocaleString("vi-VN");
const src = (id: string) => api.media(Api.thumbnail(id));
const ellipsis: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const card: CSSProperties = { background: "var(--bg-elevated)", border: "1px solid var(--stroke)", borderRadius: "var(--r-tile)", padding: 16 };

const ProgressLine = ({ value }: { value: number }) => (
  <div role="progressbar" aria-valuenow={Math.round(value * 100)} style={{ height: 4, borderRadius: 2, background: "var(--stroke)", overflow: "hidden" }}><div style={{ height: "100%", width: `${Math.min(1, value) * 100}%`, background: "var(--accent)" }} /></div>
);

function usePhotos() {
  useSyncExternalStore(photos.subscribe, photos.snapshot, () => 0);
  return photos;
}

/** Tìm ảnh theo mô tả, người, ngôi nhà, chữ trong ảnh; kèm dọn ảnh trùng và ảnh mờ. */
export function PhotoSearchScreen({ onOpen }: { onOpen: (n: NodeModel, list?: NodeModel[]) => void }) {
  const store = usePhotos();
  const { user } = useSession();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("search");
  const [view, setView] = useState<View>(null);
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [crop, setCrop] = useState<string | null>(null);
  const [trash, setTrash] = useState<string[] | null>(null);

  useEffect(() => {
    if (user) void photos.load(user.id);
  }, [user]);

  const open = (id: string, ids: string[]) => {
    const list = ids.map((i) => store.byId.get(i)).filter((n): n is NodeModel => Boolean(n));
    const node = store.byId.get(id);
    if (node) onOpen(node, list);
  };
  const similar = (id: string, box: number[] | null) => {
    if (!store.model.ready) { setTab("search"); setView(null); toast("Cần tải gói tìm bằng mô tả trước", "info"); return; }
    setView({ kind: "similar", id, box });
  };
  const tile = { onOpen: open, onMenu: (id: string, x: number, y: number) => setMenu({ id, x, y }) };
  const group = view?.kind === "group" ? store.group(view.id) : undefined;

  return (
    <div style={{ minHeight: "100dvh" }}>
      <header style={{ position: "sticky", top: 0, zIndex: 60, background: "var(--bg-primary)", borderBottom: "1px solid var(--stroke)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 56, padding: "0 12px 0 24px" }}>
          <h1 className="t-title-lg" style={{ margin: 0, fontSize: 20 }}>Tìm ảnh</h1>
          <Tappable onClick={() => setSettings(true)} radius={999} style={{ padding: 12 }} title="Cài đặt tìm ảnh"><Icon glyph="settings" size={20} /></Tappable>
        </div>
        <div role="tablist" style={{ display: "flex", gap: 4, padding: "0 16px", overflowX: "auto" }}>
          {TABS.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => { setTab(x.id); setView(null); }}
              style={{ background: "none", border: 0, borderBottom: `2px solid ${tab === x.id ? "var(--accent)" : "transparent"}`, color: tab === x.id ? "var(--accent)" : "var(--fg-secondary)", padding: "10px 12px", display: "flex", gap: 8, alignItems: "center", fontSize: 14, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap" }}>
              <Icon glyph={x.glyph} size={17} color={tab === x.id ? "var(--accent)" : "var(--fg-secondary)"} />{x.label}
            </button>
          ))}
        </div>
      </header>

      {store.error ? <ErrorState message={store.error} /> : !store.ready ? (
        <div style={{ display: "flex", justifyContent: "center", padding: 64 }}><Spinner /></div>
      ) : store.nodes.length === 0 ? (
        <EmptyState glyph="image" title="Chưa có ảnh nào" message="Tải ảnh lên KiDrive rồi quay lại đây để tìm." />
      ) : (
        <div style={{ padding: "16px 24px 120px", maxWidth: 1400, margin: "0 auto" }}>
          <WorkBar />
          {view ? (
            <>
              <Tappable onClick={() => setView(null)} radius={8} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 10px 8px 2px", marginBottom: 8 }}><Icon glyph="chevron-left" size={18} /> Quay lại</Tappable>
              {group && <GroupView group={group} tile={tile} onMerged={(id) => setView({ kind: "group", id })} />}
              {view.kind === "group" && !group && <EmptyState glyph="people" title="Nhóm này đã trống" />}
              {view.kind === "category" && <><Heading>{CATEGORIES.find((c) => c[0] === view.id)?.[1]}</Heading><Grid ids={store.inCategory(view.id)} {...tile} /></>}
              {view.kind === "similar" && <SimilarView key={view.id + view.box} id={view.id} box={view.box} tile={tile} />}
            </>
          ) : tab === "search" ? <SearchTab tile={tile} go={setView} />
            : tab === "clean" ? <CleanTab tile={tile} onTrash={setTrash} />
              : <GroupsTab kind={tab} go={(id) => setView({ kind: "group", id })} />}
        </div>
      )}

      <Menu open={Boolean(menu)} x={menu?.x} y={menu?.y} title={menu ? store.byId.get(menu.id)?.name : undefined} onClose={() => setMenu(null)}
        items={menu ? [
          { label: "Tìm ảnh giống", glyph: "image" as Glyph, onClick: () => similar(menu.id, null) },
          { label: "Tìm một vùng trong ảnh", glyph: "expand" as Glyph, onClick: () => setCrop(menu.id) },
          ...(store.textOf(menu.id) ? [{ label: "Sao chép chữ trong ảnh", glyph: "copy" as Glyph, onClick: () => { void copyText(store.textOf(menu.id)).then(() => toast("Đã sao chép", "success")); } }] : []),
          ...(group ? [{ label: group.kind === "person" ? "Không phải người này" : "Không phải nhà này", glyph: "close" as Glyph, onClick: () => void store.detach(group, menu.id) }] : []),
          { label: forever([menu.id]) ? "Xoá vĩnh viễn" : "Chuyển vào thùng rác", glyph: "trash" as Glyph, danger: true, onClick: () => setTrash([menu.id]) },
        ] : []} />

      {crop && <CropDialog id={crop} onClose={() => setCrop(null)} onPick={(box) => { const id = crop; setCrop(null); similar(id, box); }} />}
      <ConfirmDialog open={Boolean(trash)} onClose={() => setTrash(null)} destructive cancelLabel="Huỷ"
        title={forever(trash) ? `Xoá vĩnh viễn ${count(trash?.length ?? 0)} ảnh?` : `Chuyển ${count(trash?.length ?? 0)} ảnh vào thùng rác?`}
        message={forever(trash) ? "Ảnh trong dataset bị xoá hẳn khỏi ổ đĩa, không khôi phục được. Hãy xem lại từng ảnh trước khi xoá." : "Bạn có thể khôi phục từ mục Thùng rác."}
        confirmLabel={forever(trash) ? "Xoá vĩnh viễn" : "Chuyển vào thùng rác"}
        onConfirm={() => { const ids = trash ?? []; setTrash(null); store.trash(ids).then(() => toast(forever(ids) ? `Đã xoá ${count(ids.length)} ảnh` : `Đã chuyển ${count(ids.length)} ảnh vào thùng rác`, "success"), (e) => toast(e.message, "error")); }} />
      <SettingsDialog open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}

/** Máy chủ xoá thẳng file trong dataset, không qua thùng rác. */
const forever = (ids: string[] | null) => Boolean(ids?.some((i) => i.startsWith("dataset:")));

/** Clipboard API chỉ có trên https; máy chủ trong nhà thường là http. */
async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const area = Object.assign(document.createElement("textarea"), { value: text });
  document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
}

const Heading = ({ children, right }: { children: ReactNode; right?: ReactNode }) => (
  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, margin: "20px 0 10px" }}><h2 style={{ fontSize: 17, fontWeight: 600, margin: 0, minWidth: 0, ...ellipsis }}>{children}</h2>{right}</div>
);

interface TileActions { onOpen: (id: string, ids: string[]) => void; onMenu: (id: string, x: number, y: number) => void }

/** Ảnh mang mã đăng nhập trong địa chỉ. Mã hết hạn thì làm mới một lần rồi tải lại. */
function retryImage(e: React.SyntheticEvent<HTMLImageElement>) {
  const img = e.currentTarget, old = img.src;
  if (img.dataset.retried) return;
  img.dataset.retried = "1";
  api.get(Api.me).then(() => { img.src = old.replace(/access_token=[^&]*/, `access_token=${encodeURIComponent(api.token)}`); }, () => {});
}

/** Vẽ dần theo cuộn: thư viện lớn không làm trang nặng. */
function Grid({ ids, onOpen, onMenu, badge }: { ids: string[]; badge?: (id: string) => string | undefined } & TileActions) {
  const [shown, setShown] = useState(90);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || shown >= ids.length) return;
    const o = new IntersectionObserver((e) => { if (e[0].isIntersecting) setShown((n) => n + 90); }, { rootMargin: "800px" });
    o.observe(end.current);
    return () => o.disconnect();
  }, [shown, ids.length]);
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(150px, 30vw), 1fr))", gap: 4 }}>
        {ids.slice(0, shown).map((id) => {
          const name = photos.byId.get(id)?.name ?? "";
          return (
            <div key={id} style={{ position: "relative", aspectRatio: "1", background: "var(--bg-sunken)", borderRadius: 6, overflow: "hidden" }} onContextMenu={(e) => { e.preventDefault(); onMenu(id, e.clientX, e.clientY); }}>
              <button type="button" aria-label={name} onClick={() => onOpen(id, ids)} style={{ all: "unset", cursor: "pointer", position: "absolute", inset: 0 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src(id)} alt="" loading="lazy" decoding="async" onError={retryImage} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
              </button>
              {badge?.(id) && <span style={{ position: "absolute", left: 6, top: 6, background: "var(--accent-teal)", color: "#fff", fontSize: 12, fontWeight: 600, borderRadius: 4, padding: "2px 7px" }}>{badge(id)}</span>}
              <button type="button" aria-label={`Thao tác với ${name}`} onClick={(e) => onMenu(id, e.clientX, e.clientY)} style={{ position: "absolute", right: 4, bottom: 4, width: 32, height: 32, border: 0, borderRadius: 16, background: "rgba(0,0,0,.55)", display: "grid", placeItems: "center", cursor: "pointer" }}><Icon glyph="more" size={16} color="#fff" /></button>
            </div>
          );
        })}
      </div>
      <div ref={end} />
    </>
  );
}

/* ---- thanh tiến độ ---- */
function WorkBar() {
  const s = usePhotos(), j = s.job;
  if (j.running) return (
    <div style={{ ...card, marginBottom: 12, display: "flex", alignItems: "center", gap: 16 }}>
      <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, marginBottom: 8 }}>Đang xử lý {count(j.done)}/{count(j.total)} ảnh. Cứ để tab này mở.</div><ProgressLine value={j.total ? j.done / j.total : 0} />{j.error && <p style={{ fontSize: 13, color: "var(--warning)", margin: "8px 0 0" }}>{j.error}</p>}</div>
      <Button label="Dừng" variant="secondary" compact expand={false} onClick={() => s.stop()} />
    </div>
  );
  if (!s.pending && !j.error) return null;
  return (
    <div style={{ ...card, marginBottom: 12, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <div style={{ flex: "1 1 260px" }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>{count(s.pending)} ảnh chưa xử lý</div>
        <p style={{ fontSize: 14, color: "var(--fg-secondary)", margin: "4px 0 0" }}>{s.strong ? "Ảnh được xử lý ngay trên máy này, kết quả lưu ở máy chủ của bạn." : "Máy này hơi yếu nên sẽ chạy chậm. Mở trang này trên máy tính khoẻ để xử lý một lần, rồi mọi thiết bị đều tìm được."}</p>
        {j.error && <p style={{ fontSize: 13, color: "var(--warning)", margin: "6px 0 0" }}>{j.error}</p>}
      </div>
      {s.pending > 0 && <Button label="Xử lý ảnh" variant={s.strong ? "primary" : "secondary"} compact expand={false} onClick={() => void s.start()} />}
    </div>
  );
}

function ModelCard() {
  const s = usePhotos(), { user } = useSession(), toast = useToast();
  if (s.model.ready) return null;
  const admin = user?.role === "admin", mb = Math.round(s.model.done_bytes / 1e6);
  return (
    <div style={{ ...card, marginBottom: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 15 }}>Tìm bằng mô tả</div>
      <p style={{ fontSize: 14, color: "var(--fg-secondary)", margin: "4px 0 12px" }}>
        {s.model.downloading ? `Máy chủ đang tải ${mb}/${MODEL_MB} MB.` : admin ? `Gõ mô tả như "ngôi nhà mái đỏ cạnh biển" là ra ảnh. Máy chủ cần tải ${MODEL_MB} MB một lần, sau đó không cần Internet.` : "Quản trị viên cần tải gói này về máy chủ một lần thì mọi người mới dùng được."}
      </p>
      {s.model.downloading ? <ProgressLine value={mb / MODEL_MB} /> : admin && <Button label="Tải về máy chủ" compact expand={false} onClick={() => void s.fetchModel().then(() => { if (s.model.failed) toast("Máy chủ không tải được, hãy kiểm tra kết nối Internet", "error"); }, (e) => toast(e.message, "error"))} />}
    </div>
  );
}
function FaceCard() {
  const s = usePhotos();
  if (s.state.faces) return null;
  return (
    <div style={{ ...card, marginBottom: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 15 }}>Tìm theo khuôn mặt</div>
      <p style={{ fontSize: 14, color: "var(--fg-secondary)", margin: "4px 0 12px" }}>Gom ảnh của từng người để tìm theo tên. Dữ liệu chỉ nằm trên máy chủ của bạn và chỉ tài khoản này xem được.</p>
      <Button label="Bật" compact expand={false} onClick={() => void s.saveState({ faces: true })} />
    </div>
  );
}

/* ---- tab Tìm ---- */
const EXAMPLES = ["ngôi nhà mái đỏ cạnh biển", "con chó tháng trước", "hoá đơn năm nay", '"hợp đồng"'];
function SearchTab({ tile, go }: { tile: TileActions; go: (v: View) => void }) {
  const s = usePhotos();
  const [term, setTerm] = useState(""), [res, setRes] = useState<SearchResult | null>(null), [busy, setBusy] = useState(false), [fail, setFail] = useState("");
  const turn = useRef(0);
  const run = async (text: string) => {
    const now = ++turn.current; setTerm(text); setFail("");
    if (!text.trim()) { setRes(null); setBusy(false); return; }
    setBusy(true);
    try { const r = await s.search(text); if (now === turn.current) setRes(r); } catch (e) { if (now === turn.current) { setRes(null); setFail(e instanceof Error ? e.message : String(e)); } }
    if (now === turn.current) setBusy(false);
  };
  const topics = CATEGORIES.filter((c) => c[0] && s.inCategory(c[0]).length);
  const people = s.people.filter((p) => p.ids.length > 1 || p.name).slice(0, 12), houses = s.houses.filter((p) => p.ids.length > 1 || p.name).slice(0, 12);
  return (
    <>
      <form role="search" onSubmit={(e) => { e.preventDefault(); void run(term); }} style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--bg-sunken)", border: "1px solid var(--stroke)", borderRadius: "var(--r-pill)", padding: "0 6px 0 16px", height: 48, marginBottom: 14, maxWidth: 720 }}>
        <Icon glyph="search" size={18} color="var(--fg-secondary)" />
        <input value={term} onChange={(e) => { setTerm(e.target.value); if (!e.target.value) void run(""); }} placeholder="Người, vật, thời gian, chữ trong ảnh" aria-label="Tìm ảnh" enterKeyHint="search" style={{ flex: 1, minWidth: 0, background: "none", border: 0, outline: "none", color: "var(--fg-primary)", fontSize: 16, height: "100%" }} />
        {busy ? <span style={{ padding: 8 }}><Spinner size={18} /></span> : <Button label="Tìm" type="submit" compact expand={false} disabled={!term.trim()} />}
      </form>
      {fail && <ErrorState message={fail} />}
      {res ? (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>{[...res.chips.map((c) => c.label), ...(res.ranked ? [`Mô tả: ${res.rest}`] : [])].map((l) => <span key={l} style={{ border: "1px solid var(--accent)", color: "var(--accent)", borderRadius: 8, padding: "4px 10px", fontSize: 13 }}>{l}</span>)}</div>
          {res.needModel && <ModelCard />}
          {res.ranked && res.unknown.length > 0 && <Hint>Chưa hiểu: {res.unknown.join(", ")}. Thử từ khác hoặc gõ tiếng Anh.</Hint>}
          {res.ranked && res.waiting > 0 && <Hint>Còn {count(res.waiting)} ảnh chưa xử lý nên có thể thiếu kết quả.</Hint>}
          {res.ids.length > 0 ? <><Hint>{count(res.ids.length)} kết quả{res.ranked ? ", khớp nhất ở đầu" : ""}</Hint><Grid ids={res.ids.filter((i) => s.byId.has(i))} {...tile} /></> : !res.needModel && <EmptyState glyph="search" title="Không tìm thấy ảnh nào" message="Thử bớt từ hoặc bỏ thời gian." />}
        </>
      ) : !fail && (
        <>
          <ModelCard /><FaceCard />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{EXAMPLES.map((e) => <Tappable key={e} onClick={() => void run(e)} radius={8} style={{ border: "1px solid var(--stroke)", padding: "8px 12px", fontSize: 14 }}>{e}</Tappable>)}</div>
          <Hint>Đặt chữ trong ngoặc kép để tìm đúng chữ đó trong ảnh.</Hint>
          {people.length > 0 && <><Heading>Người</Heading><Groups list={people} go={(id) => go({ kind: "group", id })} /></>}
          {houses.length > 0 && <><Heading>Nhà</Heading><Groups list={houses} go={(id) => go({ kind: "group", id })} /></>}
          {topics.length > 0 && <><Heading>Chủ đề</Heading><div style={cards}>{topics.map((c) => { const ids = s.inCategory(c[0]); return <Cover key={c[0]} id={ids[0]} title={c[1]} sub={`${count(ids.length)} ảnh`} onClick={() => go({ kind: "category", id: c[0] })} />; })}</div></>}
        </>
      )}
    </>
  );
}
const Hint = ({ children }: { children: ReactNode }) => <p style={{ fontSize: 13, color: "var(--fg-secondary)", margin: "8px 0" }}>{children}</p>;

/* ---- người và nhà ---- */
const cards: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(140px, 42vw), 1fr))", gap: 14 };
function Cover({ id, title, sub, onClick }: { id: string; title: ReactNode; sub: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} style={{ all: "unset", cursor: "pointer", minWidth: 0 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src(id)} alt="" loading="lazy" style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: "var(--r-tile)", background: "var(--bg-sunken)", display: "block" }} />
      <div style={{ fontSize: 14, fontWeight: 500, marginTop: 6, ...ellipsis }}>{title}</div><div style={{ fontSize: 13, color: "var(--fg-secondary)" }}>{sub}</div>
    </button>
  );
}
/** Cắt khuôn mặt ra khỏi ảnh thu nhỏ bằng CSS, không cần máy chủ làm gì thêm. */
function FaceCrop({ id, box, size }: { id: string; box: number[]; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    const img = new Image();
    img.onload = () => {
      const c = ref.current; if (!live || !c) return;
      const w = box[2] * img.width, h = box[3] * img.height, side = Math.min(Math.max(w, h) * 1.6, img.width, img.height);
      const x = Math.min(img.width - side, Math.max(0, box[0] * img.width + w / 2 - side / 2)), y = Math.min(img.height - side, Math.max(0, box[1] * img.height + h / 2 - side / 2));
      c.width = c.height = size * 2; c.getContext("2d")!.drawImage(img, x, y, side, side, 0, 0, size * 2, size * 2);
    };
    img.src = src(id);
    return () => { live = false; };
  }, [id, box, size]);
  return <canvas ref={ref} aria-hidden style={{ width: size, height: size, borderRadius: "50%", background: "var(--bg-sunken)", display: "block" }} />;
}
const nameOf = (g: Group) => g.name ? g.name : <span style={{ color: "var(--fg-secondary)" }}>Đặt tên</span>;
function Groups({ list, go }: { list: Group[]; go: (id: string) => void }) {
  if (list[0]?.kind === "house") return <div style={cards}>{list.map((g) => <Cover key={g.id} id={g.cover.id} title={nameOf(g)} sub={`${count(g.ids.length)} ảnh`} onClick={() => go(g.id)} />)}</div>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: "18px 8px" }}>
      {list.map((g) => <button key={g.id} type="button" onClick={() => go(g.id)} style={{ all: "unset", cursor: "pointer", textAlign: "center", minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center" }}><FaceCrop id={g.cover.id} box={g.cover.box!} size={88} /><span style={{ fontSize: 14, fontWeight: 500, marginTop: 8, maxWidth: "100%", ...ellipsis }}>{nameOf(g)}</span><span style={{ fontSize: 13, color: "var(--fg-secondary)" }}>{count(g.ids.length)} ảnh</span></button>)}
    </div>
  );
}
function GroupsTab({ kind, go }: { kind: "person" | "house"; go: (id: string) => void }) {
  const s = usePhotos(), [all, setAll] = useState(false);
  const every = kind === "person" ? s.people : s.houses, list = all ? every : every.filter((g) => g.ids.length > 1 || g.name), same = kind === "person" ? s.maybeSame : null;
  return (
    <>
      {kind === "person" ? <FaceCard /> : <ModelCard />}
      {same && (
        <div style={{ ...card, marginBottom: 20 }}>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 12 }}>Có phải cùng một người?</div>
          <div style={{ display: "flex", gap: 16, marginBottom: 14 }}>{[same.a, same.b].map((g) => <div key={g.id} style={{ textAlign: "center", fontSize: 13 }}><FaceCrop id={g.cover.id} box={g.cover.box!} size={80} /><div style={{ marginTop: 6 }}>{g.name || "Chưa đặt tên"}</div></div>)}</div>
          <div style={{ display: "flex", gap: 8 }}><Button label="Cùng một người" compact expand={false} onClick={() => void s.merge(same.b, same.a)} /><Button label="Khác người" variant="secondary" compact expand={false} onClick={() => void s.saveState({ notSame: [...(s.state.notSame ?? []), same.key] })} /></div>
        </div>
      )}
      {list.length > 0 ? <Groups list={list} go={go} /> : <EmptyState glyph={kind === "person" ? "people" : "home"} title={kind === "person" ? "Chưa gom được ai" : "Chưa gom được ngôi nhà nào"} message="Mục này đầy dần khi ảnh được xử lý." />}
      {!all && every.length > list.length && <div style={{ display: "flex", justifyContent: "center", marginTop: 24 }}><Button label={`Hiện thêm ${count(every.length - list.length)} nhóm chỉ có 1 ảnh`} variant="secondary" compact expand={false} onClick={() => setAll(true)} /></div>}
    </>
  );
}
function GroupView({ group, tile, onMerged }: { group: Group; tile: TileActions; onMerged: (id: string) => void }) {
  const s = usePhotos(), [naming, setNaming] = useState(false), [name, setName] = useState(""), [merging, setMerging] = useState(false);
  const others = (group.kind === "person" ? s.people : s.houses).filter((g) => g.id !== group.id);
  const save = async () => {
    setNaming(false);
    const twin = others.find((g) => g.name && g.name.toLowerCase() === name.trim().toLowerCase());
    if (twin) { await s.merge(group, twin); onMerged(twin.id); } else await s.rename(group, name);
  };
  return (
    <>
      <Heading right={<div style={{ display: "flex", gap: 8 }}><Button label={group.name ? "Đổi tên" : "Đặt tên"} variant="secondary" compact expand={false} onClick={() => { setName(group.name); setNaming(true); }} />{others.length > 0 && <Button label="Gộp" variant="secondary" compact expand={false} onClick={() => setMerging(true)} />}</div>}>{group.name || "Chưa đặt tên"}</Heading>
      <Grid ids={group.ids} {...tile} />
      <Dialog open={naming} onClose={() => setNaming(false)} title={group.kind === "person" ? "Người này tên gì?" : "Gọi ngôi nhà này là gì?"}>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <TextField value={name} onChange={setName} label="Tên" hint={group.kind === "person" ? "Ví dụ: Mẹ" : "Ví dụ: Nhà ngoại"} autoFocus />
          <Hint>Trùng tên với nhóm khác thì hai nhóm sẽ được gộp.</Hint>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}><Button label="Huỷ" variant="secondary" onClick={() => setNaming(false)} /><Button label="Lưu" type="submit" /></div>
        </form>
      </Dialog>
      <Dialog open={merging} onClose={() => setMerging(false)} title="Gộp với nhóm nào?" maxWidth={560}><Groups list={others.slice(0, 120)} go={(id) => { const to = s.group(id)!; setMerging(false); void s.merge(group, to).then(() => onMerged(id)); }} /></Dialog>
    </>
  );
}
function SimilarView({ id, box, tile }: { id: string; box: number[] | null; tile: TileActions }) {
  const [ids, setIds] = useState<string[] | null>(null), [fail, setFail] = useState("");
  useEffect(() => { let live = true; photos.similar(id, box).then((r) => live && setIds(r), (e) => live && setFail(e.message)); return () => { live = false; }; }, [id, box]);
  return <><Heading>{box ? "Giống vùng đã chọn" : "Ảnh giống"}</Heading>{fail ? <ErrorState message={fail} /> : !ids ? <div style={{ padding: 48, display: "flex", justifyContent: "center" }}><Spinner /></div> : ids.length ? <><Hint>Giống nhất ở đầu</Hint><Grid ids={ids} {...tile} /></> : <EmptyState glyph="image" title="Không thấy ảnh nào giống" />}</>;
}

/** Kéo khung quanh một ngôi nhà, khuôn mặt hay đồ vật để tìm riêng phần đó. */
function CropDialog({ id, onClose, onPick }: { id: string; onClose: () => void; onPick: (box: number[]) => void }) {
  const [b, setB] = useState([0.2, 0.2, 0.6, 0.6]), ref = useRef<HTMLDivElement>(null), from = useRef<number[] | null>(null);
  const at = useCallback((e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map((v) => Math.min(1, Math.max(0, v))); }, []);
  const pct = (v: number) => `${v * 100}%`;
  return (
    <Dialog open onClose={onClose} title="Chọn vùng cần tìm" maxWidth={640}>
      <div ref={ref} style={{ position: "relative", width: "fit-content", margin: "0 auto 12px", touchAction: "none", cursor: "crosshair", overflow: "hidden", borderRadius: 8 }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = at(e); }} onPointerUp={() => { from.current = null; }}
        onPointerMove={(e) => { if (!from.current) return; const [x, y] = at(e), [a, c] = from.current; if (Math.abs(x - a) > 0.04 && Math.abs(y - c) > 0.04) setB([Math.min(a, x), Math.min(c, y), Math.abs(x - a), Math.abs(y - c)]); }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src(id)} alt="" draggable={false} style={{ display: "block", maxWidth: "100%", maxHeight: "55vh", userSelect: "none" }} />
        <div style={{ position: "absolute", left: pct(b[0]), top: pct(b[1]), width: pct(b[2]), height: pct(b[3]), border: "2px solid #fff", outline: "2000px solid rgba(0,0,0,.55)", pointerEvents: "none" }} />
      </div>
      <Hint>Kéo trên ảnh để vẽ khung quanh ngôi nhà, khuôn mặt hoặc đồ vật.</Hint>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}><Button label="Huỷ" variant="secondary" expand={false} onClick={onClose} /><Button label="Tìm vùng này" expand={false} onClick={() => onPick(b)} /></div>
    </Dialog>
  );
}

/* ---- dọn dẹp ---- */
function CleanTab({ tile, onTrash }: { tile: TileActions; onTrash: (ids: string[]) => void }) {
  const s = usePhotos(), dup = s.duplicates, extra = dup.flatMap((g) => g.slice(1)), blur = s.blurry;
  const size = (ids: string[]) => bytes(ids.reduce((n, i) => n + (s.byId.get(i)?.size_bytes ?? 0), 0));
  return (
    <>
      <Heading right={extra.length > 0 && <Button label={`Xoá ${count(extra.length)} bản thừa`} variant="danger" compact expand={false} onClick={() => onTrash(extra)} />}>Ảnh trùng</Heading>
      {dup.length === 0 ? <Hint>Không thấy ảnh trùng trong số ảnh đã xử lý.</Hint> : <><Hint>{count(dup.length)} nhóm, dọn được {size(extra)}. KiDrive giữ bản có nhiều điểm ảnh nhất, hoặc bản bạn đã gắn sao.</Hint>{dup.slice(0, 50).map((g) => <div key={g[0]} style={{ marginBottom: 14 }}><Grid ids={g} {...tile} badge={(id) => (id === g[0] ? "Giữ" : undefined)} /></div>)}</>}
      <Heading>Ảnh mờ</Heading>
      {blur.length === 0 ? <Hint>Không thấy ảnh mờ.</Hint> : <><Hint>{count(blur.length)} ảnh, {size(blur)}. Ảnh tối hoặc chụp trời trơn cũng có thể nằm ở đây, nên hãy xem lại từng ảnh.</Hint><Grid ids={blur} {...tile} /></>}
    </>
  );
}

/* ---- cài đặt ---- */
function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = usePhotos(), [wipe, setWipe] = useState(false), mode = s.state.text ?? "docs";
  return (
    <>
      <Dialog open={open && !wipe} onClose={onClose} title="Cài đặt tìm ảnh">
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 20 }}><div style={{ flex: 1 }}>Nhận diện khuôn mặt<div style={{ fontSize: 13, color: "var(--fg-secondary)" }}>Tắt sẽ xoá dữ liệu khuôn mặt và tên đã đặt</div></div><Switch value={Boolean(s.state.faces)} onChange={(v: boolean) => (v ? void s.saveState({ faces: true }) : setWipe(true))} /></div>
        <label style={{ display: "flex", alignItems: "center", gap: 16 }}><span style={{ flex: 1 }}>Đọc chữ trong ảnh</span>
          <select value={mode} onChange={(e) => void s.saveState({ text: e.target.value as "docs" | "all" | "off" })} style={{ background: "var(--bg-sunken)", color: "var(--fg-primary)", border: "1px solid var(--stroke)", borderRadius: 8, padding: "8px 10px", fontSize: 14 }}><option value="docs">Giấy tờ, ảnh màn hình</option><option value="all">Mọi ảnh (chậm)</option><option value="off">Tắt</option></select></label>
        <Hint>Ảnh: {count(s.nodes.length)}. Còn chờ xử lý: {count(s.pending)}.</Hint>
      </Dialog>
      <ConfirmDialog open={wipe} onClose={() => setWipe(false)} title="Tắt và xoá dữ liệu khuôn mặt?" message="Tên và các nhóm người sẽ mất. Ảnh không bị ảnh hưởng." cancelLabel="Huỷ" confirmLabel="Tắt và xoá" onConfirm={() => { setWipe(false); void s.forgetFaces(); }} />
    </>
  );
}
