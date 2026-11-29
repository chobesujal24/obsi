import { useEffect, useId, useRef, useState } from "react";
import { navigate } from "../lib/router";
import { logout, ssSet, useMode, type Mode, type User } from "../lib/store";
import { Avatar, Icon, LogoMark, cx } from "./ui";
import type { Chat } from "./AppPage";

const go = (to: string, section?: string) => (e: React.MouseEvent) => { e.preventDefault(); if (section) ssSet("obsidian_section", section); navigate(to); };

export function Sidebar(p: {
  user: User; chats: Chat[]; current: string | null; collapsed: boolean; busyId: string | null; unread: Set<string>;
  spendLine: string; spendPct: number; resetsHint: string; usageTitle: string;
  onCollapse: () => void; onNew: () => void; onOpen: (id: string) => void; onRename: (id: string, t: string) => void; onTogglePin: (id: string) => void; onDelete: (id: string) => void; onReorder: (from: string, to: string) => void;
}) {
  const [q, setQ] = useState(""); const [editing, setEditing] = useState<string | null>(null); const [val, setVal] = useState("");
  const [drag, setDrag] = useState<string | null>(null); const [overId, setOverId] = useState<string | null>(null); const [menu, setMenu] = useState(false);
  const [mode, setMode] = useMode();
  const inp = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menu) return;
    const raf = requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLElement>("a, button");
      first?.focus();
    });
    const onPointer = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest(".sb-user")) setMenu(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenu(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);
  useEffect(() => { if (editing) { inp.current?.focus(); inp.current?.select(); } }, [editing]);

  const term = q.trim().toLowerCase();
  const list = term ? p.chats.filter((c) => c.title.toLowerCase().includes(term)) : p.chats;
  const ids = new Set(list.map((c) => c.id));
  const hits = term.length >= 2 ? p.chats.filter((c) => !ids.has(c.id)).map((c) => ({ c, m: c.messages.find((m) => m.text.toLowerCase().includes(term)) })).filter((x) => x.m).slice(0, 12) : [];
  const pinned = list.filter((c) => c.pinned), rest = list.filter((c) => !c.pinned);
  const mark = (s: string) => { const i = s.toLowerCase().indexOf(term); const from = Math.max(0, i - 30); const cut = s.slice(from, from + 110); const j = cut.toLowerCase().indexOf(term); return j < 0 ? <>{cut}</> : <>{from > 0 ? "…" : ""}{cut.slice(0, j)}<mark>{cut.slice(j, j + term.length)}</mark>{cut.slice(j + term.length)}</>; };
  const commit = (c: Chat) => { const t = val.trim(); setEditing(null); if (t && t !== c.title) p.onRename(c.id, t); };

  const row = (c: Chat) => (
    <div
      key={c.id}
      role="listitem"
      className={cx("sb-row", { active: c.id === p.current, dragging: drag === c.id, "drag-over": overId === c.id })}
      draggable={editing !== c.id}
      onDragStart={(e) => { if (editing || term) return e.preventDefault(); setDrag(c.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); }}
      onDragOver={(e) => { if (!drag || drag === c.id) return; e.preventDefault(); if (overId !== c.id) setOverId(c.id); }}
      onDragLeave={() => { if (overId === c.id) setOverId(null); }}
      onDrop={(e) => { e.preventDefault(); if (drag && drag !== c.id) p.onReorder(drag, c.id); setDrag(null); setOverId(null); }}
      onDragEnd={() => { setDrag(null); setOverId(null); }}
    >
      {editing === c.id ? (
        <input
          ref={inp}
          className="sb-rename"
          aria-label={`Rename ${c.title}`}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => commit(c)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              commit(c);
            } else if (e.key === "Escape") setEditing(null);
          }}
        />
      ) : (<>
        <button type="button" className="sb-open" title={c.title} onClick={() => p.onOpen(c.id)} onDoubleClick={() => { setEditing(c.id); setVal(c.title); }}>
          {p.busyId === c.id ? <span className="sb-live" title="Generating" /> : p.unread.has(c.id) ? <span className="sb-unread" title="New reply" /> : c.mount ? <span className="sb-dev" title={`On your computer · ${c.mount}`}><Icon n="laptop" /></span> : null}
          <span className="sb-title">{c.title}</span>
        </button>
        <div className="sb-actions">
          <button type="button" title={c.pinned ? "Unpin" : "Pin"} aria-label={c.pinned ? `Unpin ${c.title}` : `Pin ${c.title}`} onClick={(e) => { e.stopPropagation(); p.onTogglePin(c.id); }}><Icon n={c.pinned ? "pinOff" : "pin"} /></button>
          <button type="button" title="Rename" aria-label={`Rename ${c.title}`} onClick={(e) => { e.stopPropagation(); setEditing(c.id); setVal(c.title); }}><Icon n="pencil" /></button>
          <button type="button" className="danger" title="Move to Trash" aria-label={`Move ${c.title} to Trash`} onClick={(e) => { e.stopPropagation(); p.onDelete(c.id); }}><Icon n="trash2" /></button>
        </div>
      </>)}
    </div>
  );

  return (
    <aside className={cx("sidebar", { collapsed: p.collapsed })} aria-hidden={p.collapsed || undefined} inert={p.collapsed || undefined}>
      <div className="sb-head">
        <a className="sb-brand" href="#/app" title="New chat" onClick={(e) => { e.preventDefault(); p.onNew(); }}><LogoMark size={26} /><span className="sb-word">ϑbsidian</span></a>
        <button type="button" className="ibtn" title="Close sidebar" aria-label="Close sidebar" onClick={p.onCollapse}><Icon n="panelLeft" /></button>
      </div>
      <button type="button" className="sb-new" onClick={p.onNew}><Icon n="messageSquarePlus" /><span>New chat</span><kbd>⌘⇧O</kbd></button>
      <label className="sb-search"><Icon n="search" /> <input type="search" placeholder="Search chats" aria-label="Search chats" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="sb-list" role="list">
        {!p.chats.length ? <div className="sb-empty">Your conversations will appear here.</div> : !list.length && !hits.length ? <div className="sb-empty">No chats match “{q}”.</div> : null}
        {pinned.length > 0 && <><div className="sb-group">Pinned</div>{pinned.map(row)}</>}
        {rest.length > 0 && <><div className="sb-group">{term ? "Titles" : pinned.length ? "Chats" : "Recent"}</div>{rest.map(row)}</>}
        {hits.length > 0 && <><div className="sb-group">In messages</div>{hits.map(({ c, m }) => (
          <button key={c.id} type="button" className={cx("sb-hit", { active: c.id === p.current })} title={c.title} onClick={() => p.onOpen(c.id)}>
            <span className="sb-hit-title">{c.title}</span>
            <span className="sb-hit-snip"><span className="sb-hit-who">{m!.role === "user" ? "You" : "ϑ"}:</span> {mark(m!.text)}</span>
          </button>))}</>}
      </div>
      <div className="sb-foot">
        <a className={cx("sb-usage", { over: p.spendPct >= 100 })} href="#/account" title={p.usageTitle} onClick={go("/account", "usage")}>
          <div className="sb-usage-line"><span>{p.spendLine}</span><span className="muted">{p.resetsHint}</span></div>
          <div className="sb-meter"><i style={{ width: `${Math.max(2, Math.min(100, p.spendPct))}%` }} /></div>
        </a>
        <div
          className="sb-user"
          onBlur={(e) => { if (menu && !e.currentTarget.contains(e.relatedTarget as Node)) setMenu(false); }}
        >
          <button ref={triggerRef} type="button" className="um-trigger" aria-expanded={menu} aria-controls={menu ? menuId : undefined} onClick={() => setMenu(!menu)}><Avatar user={p.user} size={30} /> <span className="um-name">{p.user.username || "Account"}</span> <span className="um-chev"><Icon n="chevronDown" /></span></button>
          {menu && (
            <div ref={menuRef} id={menuId} className="um-pop" role="region" aria-label="Account menu">
              <div className="um-email">{p.user.email}</div>
              <a className="um-item" href="#/account" onClick={go("/account")}><Icon n="settings" /><span>Settings</span></a>
              <a className="um-item" href="#/account" onClick={go("/account", "appearance")}><Icon n="palette" /><span>Themes</span></a>
              <div className="um-item um-mode"><Icon n="monitor" /><span>Mode</span>
                <div className="seg xs" role="group" aria-label="Color mode">
                  {(["system", "light", "dark"] as Mode[]).map((m) => (
                    <button key={m} type="button" aria-label={`${m[0].toUpperCase() + m.slice(1)} mode`} aria-pressed={mode === m} title={m[0].toUpperCase() + m.slice(1)} className={mode === m ? "active" : undefined} onClick={() => setMode(m)}>
                      <Icon n={m === "system" ? "monitor" : m === "light" ? "sun" : "moon"} />
                    </button>
                  ))}
                </div>
              </div>
              <a className="um-item" href="#/account" onClick={go("/account", "trash")}><Icon n="trash2" /><span>Trash</span></a>
              <a className="um-item" href="#/account" onClick={go("/account", "usage")}><Icon n="creditCard" /><span>Usage &amp; plan</span></a>
              <a className="um-item" href="#/" onClick={go("/")}><Icon n="house" /><span>Home</span></a>
              <button type="button" className="um-item" onClick={() => { logout(); navigate("/login"); }}><Icon n="logOut" /><span>Log out</span></button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
