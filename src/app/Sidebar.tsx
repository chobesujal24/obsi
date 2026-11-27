import { useEffect, useRef, useState } from "react";
import { navigate } from "../lib/router";
import { logout, useMode, type Mode, type User } from "../lib/store";
import { Avatar, Icon, LogoMark, cx } from "./ui";
import type { Chat } from "./AppPage";

const go = (to: string, section?: string) => (e: React.MouseEvent) => { e.preventDefault(); if (section) sessionStorage.setItem("obsidian_section", section); navigate(to); };

export function Sidebar(p: {
  user: User; chats: Chat[]; current: string | null; collapsed: boolean; busyId: string | null; unread: Set<string>;
  spendLine: string; spendPct: number; resetsHint: string; usageTitle: string;
  onCollapse: () => void; onNew: () => void; onOpen: (id: string) => void; onRename: (id: string, t: string) => void; onTogglePin: (id: string) => void; onDelete: (id: string) => void; onReorder: (from: string, to: string) => void;
}) {
  const [q, setQ] = useState(""); const [editing, setEditing] = useState<string | null>(null); const [val, setVal] = useState("");
  const [drag, setDrag] = useState<string | null>(null); const [menu, setMenu] = useState(false);
  const [mode, setMode] = useMode(); const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!menu) return; const c = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".sb-user")) setMenu(false); }; window.addEventListener("click", c); return () => window.removeEventListener("click", c); }, [menu]);
  useEffect(() => { if (editing) { inp.current?.focus(); inp.current?.select(); } }, [editing]);

  const term = q.trim().toLowerCase();
  const list = term ? p.chats.filter((c) => c.title.toLowerCase().includes(term)) : p.chats;
  const ids = new Set(list.map((c) => c.id));
  const hits = term.length >= 2 ? p.chats.filter((c) => !ids.has(c.id)).map((c) => ({ c, m: c.messages.find((m) => m.text.toLowerCase().includes(term)) })).filter((x) => x.m).slice(0, 12) : [];
  const pinned = list.filter((c) => c.pinned), rest = list.filter((c) => !c.pinned);
  const mark = (s: string) => { const i = s.toLowerCase().indexOf(term); const from = Math.max(0, i - 30); const cut = s.slice(from, from + 110); const j = cut.toLowerCase().indexOf(term); return j < 0 ? <>{cut}</> : <>{from > 0 ? "…" : ""}{cut.slice(0, j)}<mark>{cut.slice(j, j + term.length)}</mark>{cut.slice(j + term.length)}</>; };
  const commit = (c: Chat) => { const t = val.trim(); setEditing(null); if (t && t !== c.title) p.onRename(c.id, t); };

  const row = (c: Chat) => (
    <div key={c.id} role="listitem" className={cx("sb-row", { active: c.id === p.current, dragging: drag === c.id })} draggable={editing !== c.id}
      onDragStart={(e) => { if (editing || term) return e.preventDefault(); setDrag(c.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); }}
      onDragOver={(e) => { if (!drag || drag === c.id) return; e.preventDefault(); p.onReorder(drag, c.id); }} onDrop={(e) => { e.preventDefault(); setDrag(null); }} onDragEnd={() => setDrag(null)}>
      {editing === c.id ? (
        <input ref={inp} className="sb-rename" value={val} onChange={(e) => setVal(e.target.value)} onBlur={() => commit(c)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") commit(c); else if (e.key === "Escape") setEditing(null); }} />
      ) : (<>
        <button className="sb-open" title={c.title} onClick={() => p.onOpen(c.id)} onDoubleClick={() => { setEditing(c.id); setVal(c.title); }}>
          {p.busyId === c.id ? <span className="sb-live" title="Generating" /> : p.unread.has(c.id) ? <span className="sb-unread" title="New reply" /> : c.mount ? <span className="sb-dev" title={`On your computer · ${c.mount}`}><Icon n="laptop" /></span> : null}
          <span className="sb-title">{c.title}</span>
        </button>
        <div className="sb-actions">
          <button title={c.pinned ? "Unpin" : "Pin"} onClick={(e) => { e.stopPropagation(); p.onTogglePin(c.id); }}><Icon n={c.pinned ? "pinOff" : "pin"} /></button>
          <button title="Rename" onClick={(e) => { e.stopPropagation(); setEditing(c.id); setVal(c.title); }}><Icon n="pencil" /></button>
          <button className="danger" title="Move to Trash" onClick={(e) => { e.stopPropagation(); p.onDelete(c.id); }}><Icon n="trash2" /></button>
        </div>
      </>)}
    </div>
  );

  return (
    <aside className={cx("sidebar", { collapsed: p.collapsed })}>
      <div className="sb-head">
        <a className="sb-brand" href="#/app" title="New chat" onClick={(e) => { e.preventDefault(); p.onNew(); }}><LogoMark size={26} /><span className="sb-word">ϑbsidian</span></a>
        <button className="ibtn" title="Close sidebar" aria-label="Close sidebar" onClick={p.onCollapse}><Icon n="panelLeft" /></button>
      </div>
      <button className="sb-new" onClick={p.onNew}><Icon n="messageSquarePlus" /><span>New chat</span><kbd>⌘⇧O</kbd></button>
      <label className="sb-search"><Icon n="search" /> <input type="search" placeholder="Search chats" aria-label="Search chats" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="sb-list" role="list">
        {!p.chats.length ? <div className="sb-empty">Your conversations will appear here.</div> : !list.length && !hits.length ? <div className="sb-empty">No chats match “{q}”.</div> : null}
        {pinned.length > 0 && <><div className="sb-group">Pinned</div>{pinned.map(row)}</>}
        {rest.length > 0 && <><div className="sb-group">{term ? "Titles" : pinned.length ? "Chats" : "Recent"}</div>{rest.map(row)}</>}
        {hits.length > 0 && <><div className="sb-group">In messages</div>{hits.map(({ c, m }) => (
          <button key={c.id} className={cx("sb-hit", { active: c.id === p.current })} title={c.title} onClick={() => p.onOpen(c.id)}>
            <span className="sb-hit-title">{c.title}</span>
            <span className="sb-hit-snip"><span className="sb-hit-who">{m!.role === "user" ? "You" : "ϑ"}:</span> {mark(m!.text)}</span>
          </button>))}</>}
      </div>
      <div className="sb-foot">
        <a className={cx("sb-usage", { over: p.spendPct >= 100 })} href="#/account" title={p.usageTitle} onClick={go("/account", "usage")}>
          <div className="sb-usage-line"><span>{p.spendLine}</span><span className="muted">{p.resetsHint}</span></div>
          <div className="sb-meter"><i style={{ width: `${Math.max(2, Math.min(100, p.spendPct))}%` }} /></div>
        </a>
        <div className="sb-user">
          <button className="um-trigger" aria-expanded={menu} onClick={() => setMenu(!menu)}><Avatar user={p.user} size={30} /> <span className="um-name">{p.user.username || "Account"}</span> <span className="um-chev"><Icon n="chevronDown" /></span></button>
          {menu && (
            <div className="um-pop" role="menu">
              <div className="um-email">{p.user.email}</div>
              <a className="um-item" href="#/account" role="menuitem" onClick={go("/account")}><Icon n="settings" /><span>Settings</span></a>
              <a className="um-item" href="#/account" role="menuitem" onClick={go("/account", "appearance")}><Icon n="palette" /><span>Themes</span></a>
              <div className="um-item um-mode"><Icon n="monitor" /><span>Mode</span>
                <div className="seg xs">{(["system", "light", "dark"] as Mode[]).map((m) => <button key={m} title={m[0].toUpperCase() + m.slice(1)} className={mode === m ? "active" : undefined} onClick={() => setMode(m)}><Icon n={m === "system" ? "monitor" : m === "light" ? "sun" : "moon"} /></button>)}</div>
              </div>
              <a className="um-item" href="#/account" role="menuitem" onClick={go("/account", "trash")}><Icon n="trash2" /><span>Trash</span></a>
              <a className="um-item" href="#/account" role="menuitem" onClick={go("/account", "usage")}><Icon n="creditCard" /><span>Usage &amp; plan</span></a>
              <a className="um-item" href="#/" role="menuitem" onClick={go("/")}><Icon n="house" /><span>Home</span></a>
              <button className="um-item" role="menuitem" onClick={() => { logout(); navigate("/login"); }}><Icon n="logOut" /><span>Log out</span></button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
