import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { navigate } from "../lib/router";
import { MODELS, PLANS } from "../lib/content";
import {
  usePersisted, useMode, useThemes, logout, updateUser, updateEmail, applyTheme,
  saveCustomTheme, deleteCustomTheme, setThemeId, getProvider, setProvider, isDark,
  sanitizeBgImageUrl, sanitizeCssVarName, sanitizeCssVarValue, ssGet, ssDel, ssSet,
  BUILTIN_THEMES, PROVIDER_DEFAULTS, PROVIDER_KEY, type Provider as ProviderConfig, type User, type Mode, type Theme,
} from "../lib/store";
import { Avatar, Icon, cx, cssVars, fmtSize, money, renderMarkdown, safeUrl } from "./ui";
import { forgetHandle } from "../lib/mounts";
import { useChatStore } from "../lib/chatStore";
import { emptyMemory, normaliseMemory, type MemoryNotebook } from "../lib/memory";
import { budgetFor, emptyUsage, monthKey, resetDate, type Chat, type Usage } from "./AppPage";
import {
  GATEWAYS,
  OPENROUTER_FREE_EQUIVALENTS,
  OVH_EQUIVALENTS,
  chainFor,
  gatewayHasAuth,
  gatewayShortLabel,
  getGatewayHealthSummary,
  isChromeAiSupported,
  isGatewayDisabled,
  resetAllHealth,
  sanitizeCustomBaseUrl,
  subscribeHealth,
  type CustomProviderConfig,
  type GatewayId,
} from "../lib/gateways";
import { probeGateway, selectedRoute, type GatewayProbeResult } from "../lib/modelCatalog";

const NAV: [string, string, string][] = [["profile", "user", "Profile"], ["appearance", "palette", "Appearance"], ["memory", "brain", "Memory"], ["privacy", "lock", "Privacy"], ["provider", "plug", "Model provider"], ["notifications", "bell", "Notifications"], ["trash", "trash2", "Trash"], ["usage", "creditCard", "Usage & plan"]];
const go = (to: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(to); };

export default function Account({ user }: { user: User }) {
  const K = (k: string) => `obsidian_${user.email}_${k}`;
  const { chats, setChats } = useChatStore(K("chats"));
  const [rawMemory, setMemory] = usePersisted<MemoryNotebook | string[]>(K("memory"), emptyMemory());
  const memory = useMemo(() => normaliseMemory(rawMemory), [rawMemory]);
  const [usage, setUsage] = usePersisted<Usage>(K("usage"), emptyUsage());
  const [resetUsed, setResetUsed] = usePersisted<boolean>(K("reset_used"), false);
  const [cur, setCur] = useState("profile"); const main = useRef<HTMLElement>(null);
  const jump = (id: string) => { setCur(id); document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  useEffect(() => { const s = ssGet("obsidian_section"); if (s) { ssDel("obsidian_section"); setTimeout(() => { setCur(s); document.getElementById(s)?.scrollIntoView({ block: "start" }); }, 60); } }, []);
  useEffect(() => {
    const root = main.current;
    const update = () => {
      const rootTop = root?.getBoundingClientRect().top ?? 0;
      let current = NAV[0][0];
      for (const [id] of NAV) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top - rootTop <= 170) current = id;
      }
      setCur(current);
    };
    // Capture both the settings pane and window scrolling (scrollIntoView may use either).
    document.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    update();
    return () => { document.removeEventListener("scroll", update, true); window.removeEventListener("resize", update); };
  }, []);
  return (
    <>
      <div className="bg" aria-hidden="true" />
      <div className="st-wrap">
        <aside className="st-nav">
          <a className="st-back" href="#/app" onClick={go("/app")}><Icon n="arrowUp" /><span>Back to chat</span></a>
          <div className="st-nav-title">Settings</div>
          {NAV.map(([id, ic, l]) => <a key={id} className={cx("st-link", { active: cur === id })} href={`#${id}`} onClick={(e) => { e.preventDefault(); jump(id); }}><Icon n={ic} /><span>{l}</span></a>)}
          <button type="button" className="st-link st-signout" onClick={() => { logout(); navigate("/login"); }}><Icon n="logOut" /><span>Sign out</span></button>
        </aside>
        <main className="st-main" ref={main}>
          <Profile user={user} />
          <Appearance />
          <section className="st-section" id="memory"><h2>Memory</h2> <p className="st-lead">ϑbsidian keeps a notebook of things worth remembering about you — your name, projects, preferences — and uses it in every conversation. Ask it to remember or forget something anytime.</p> <div className="st-card st-memory"><Memory memory={memory} setMemory={(fn) => setMemory((prev) => fn(normaliseMemory(prev)))} /></div></section>
          <section className="st-section" id="privacy"><h2>Privacy</h2> <p className="st-lead">Choose what ϑbsidian can see about you.</p>
            <div className="st-card">
              <label className="toggle-row"><div className="toggle-text"><div className="toggle-title">Share your username</div> <div className="toggle-sub">So ϑbsidian can address you by name.</div></div> <input type="checkbox" className="switch" checked={user.share_username !== false} onChange={(e) => updateUser({ share_username: e.target.checked })} /></label>
              <label className="toggle-row"><div className="toggle-text"><div className="toggle-title">Share your email</div> <div className="toggle-sub">Useful when drafting emails or documents with your contact details.</div></div> <input type="checkbox" className="switch" checked={!!user.share_email} onChange={(e) => updateUser({ share_email: e.target.checked })} /></label>
            </div>
          </section>
          <Provider />
          <Notifications />
          <section className="st-section" id="trash"><h2>Trash</h2> <p className="st-lead">Deleted chats land here. Open one to read it, or restore it to keep chatting — trashed chats are read-only.</p> <div className="st-card st-trash"><Trash chats={chats} setChats={setChats} /></div></section>
          <section className="st-section" id="usage"><h2>Usage &amp; plan</h2> <UsagePlan user={user} usage={usage} setUsage={setUsage} resetUsed={resetUsed} setResetUsed={setResetUsed} /></section>
        </main>
      </div>
    </>
  );
}

function Profile({ user }: { user: User }) {
  const [name, setName] = useState(user.username); const [email, setEmail] = useState(user.email); const [msg, setMsg] = useState<{ t: string; ok: boolean; f: string } | null>(null); const fi = useRef<HTMLInputElement>(null);
  const plan = PLANS.find((p) => p.id === user.plan)!;
  const saveName = () => { const n = name.trim(); const err = n.length < 3 ? "Use at least 3 characters." : n.length > 24 ? "Use at most 24 characters." : !/^\w+$/.test(n) ? "Only letters, numbers and underscores are allowed." : updateUser({ username: n }); setMsg({ t: err || "Username updated.", ok: !err, f: "name" }); };
  const saveEmail = async () => { const e = email.trim().toLowerCase(); const err = await updateEmail(e); setMsg({ t: err || (e === user.email ? "Email updated." : `Email updated. Verify ${e} to unlock the full allowance.`), ok: !err, f: "email" }); };
  const photo = (f: File) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return setMsg({ t: "Use a PNG, JPEG, WebP or GIF image.", ok: false, f: "pic" });
    if (f.size > 8 * 1048576) return setMsg({ t: "Images must be under 8 MB.", ok: false, f: "pic" });
    const r = new FileReader();
    r.onload = () => {
      const safe = safeUrl(String(r.result), "image");
      if (!safe) { setMsg({ t: "Invalid image data.", ok: false, f: "pic" }); return; }
      const err = updateUser({ avatar_url: safe });
      setMsg(err ? { t: err, ok: false, f: "pic" } : null);
    };
    r.readAsDataURL(f);
  };
  const note = (f: string) => msg?.f === f && <div className="st-hint" role="status" style={{ color: msg.ok ? "var(--ok)" : "var(--err)" }}>{msg.t}</div>;
  return (
    <section className="st-section" id="profile">
      <div className="st-profile">
        <button type="button" className="st-avatar" title="Change profile picture" aria-label="Change profile picture" onClick={() => fi.current?.click()}><Avatar user={user} size={72} /> <span className="st-avatar-ov"><Icon n="camera" /></span></button>
        <input ref={fi} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => e.target.files?.[0] && photo(e.target.files[0])} />
        <div className="st-profile-meta">
          <div className="st-profile-name">{user.username}</div> <div className="st-muted">{user.email}</div>
          <div className="st-badges"><span className="pill-badge">{plan.label} plan</span> {user.verified ? <span className="pill-badge ok">Verified</span> : <><span className="pill-badge warn">Unverified</span> <button type="button" className="st-textbtn" onClick={() => navigate("/verify")}>Verify now</button></>}</div>
          <div className="st-avatar-actions"><button type="button" className="st-textbtn" onClick={() => fi.current?.click()}>{user.avatar_url ? "Change photo" : "Upload photo"}</button>{user.avatar_url && <><span className="st-dot">·</span> <button type="button" className="st-textbtn muted" onClick={() => updateUser({ avatar_url: undefined })}>Remove</button></>}</div>
          {note("pic")}
        </div>
      </div>
      <div className="st-card">
        <div className="st-field"><div><label htmlFor="st-username" className="st-label">Username</label> <div className="st-hint">3–24 letters, numbers or underscores. Must be unique.</div></div>
          <div className="st-inputrow"><input id="st-username" className="st-input" type="text" maxLength={24} autoComplete="username" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} /> <button type="button" className="btn btn-primary st-save" disabled={name.trim() === user.username} onClick={saveName}>Save</button></div>{note("name")}</div>
        <div className="st-field"><div><label htmlFor="st-email" className="st-label">Email</label> <div className="st-hint">Changing it marks your account unverified until you confirm the new address.</div></div>
          <div className="st-inputrow"><input id="st-email" className="st-input" type="email" inputMode="email" autoComplete="email" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} /> <button type="button" className="btn btn-primary st-save" disabled={email.trim().toLowerCase() === user.email} onClick={saveEmail}>Save</button></div>{note("email")}</div>
      </div>
    </section>
  );
}

/* ───────── appearance + theme editor ───────── */
const COLOURS: [string, string][] = [["--bg", "Background"], ["--panel-solid", "Panels"], ["--sidebar-bg", "Sidebar"], ["--input-bg", "Composer"], ["--code-bg", "Code blocks"], ["--text", "Text"], ["--text-strong", "Headings"], ["--muted", "Muted text"], ["--accent", "Accent"], ["--accent-2", "Accent 2"], ["--bubble-user", "Your bubble"], ["--bubble-user-text", "Your bubble text"]];
const FONTS: [string, string, string][] = [["Inter", "'Inter', system-ui, sans-serif", ""], ["System", "system-ui, -apple-system, 'Segoe UI', sans-serif", ""], ["Geist", "'Geist', system-ui, sans-serif", "Geist:wght@400;500;600;700"], ["Space Grotesk", "'Space Grotesk', system-ui, sans-serif", "Space+Grotesk:wght@400;500;600;700"], ["DM Sans", "'DM Sans', system-ui, sans-serif", "DM+Sans:wght@400;500;600;700"], ["Nunito", "'Nunito', system-ui, sans-serif", "Nunito:wght@400;600;700"], ["Fraunces", "'Fraunces', Georgia, serif", "Fraunces:wght@400;600;700"], ["Playfair", "'Playfair Display', Georgia, serif", "Playfair+Display:wght@400;600;700"], ["Lora", "'Lora', Georgia, serif", "Lora:wght@400;600;700"]];
const MONOS: [string, string, string][] = [["JetBrains Mono", "'JetBrains Mono', ui-monospace, monospace", ""], ["IBM Plex Mono", "'IBM Plex Mono', ui-monospace, monospace", "IBM+Plex+Mono:wght@400;500;600"], ["Comic Neue", "'Comic Neue', 'Comic Sans MS', cursive", "Comic+Neue:wght@400;700"]];
const toHex = (v: string) => { v = v.trim(); if (/^#[0-9a-f]{6}$/i.test(v)) return v; if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + v.slice(1).split("").map((c) => c + c).join(""); const m = v.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/); return m ? "#" + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, "0")).join("") : "#888888"; };
const rgbOf = (hex: string) => { const n = parseInt(toHex(hex).slice(1), 16); return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`; };
const RGB_OF: Record<string, string> = { "--bg": "--bg-rgb", "--panel-solid": "--panel-rgb", "--accent": "--accent-rgb", "--accent-2": "--accent-2-rgb" };

function ThemeEditor({ initial, isNew, onClose }: { initial: Theme; isNew: boolean; onClose: () => void }) {
  const [t, setT] = useState<Theme>(initial); const [tab, setTab] = useState("Colours"); const [nk, setNk] = useState(""); const [nv, setNv] = useState("");
  const [bgUrlInput, setBgUrlInput] = useState(() => (initial.vars["--bg-image"] || "").replace(/^url\("?|"?\)$/g, "").replace(/^none$/, ""));
  const [err, setErr] = useState<string | null>(null);
  const formatRaw = (th: Theme) => `:root {\n  color-scheme: ${th.scheme === "dark" ? "dark" : "light"};\n${Object.entries(th.vars).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}`;
  const [rawCss, setRawCss] = useState(() => formatRaw(initial));
  const dlgRef = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const pressedOutside = useRef(false);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);
  useEffect(() => { applyTheme(t); }, [t]);
  useEffect(() => { if (tab === "Raw") setRawCss(formatRaw(t)); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = () => { applyTheme(); onClose(); };
  const computed = (k: string) => t.vars[k] ?? getComputedStyle(document.documentElement).getPropertyValue(k).trim();
  const set = (k: string, v: string) => {
    const cleanKey = sanitizeCssVarName(k);
    const cleanVal = cleanKey ? sanitizeCssVarValue(cleanKey, v) : null;
    if (!cleanKey || !cleanVal) {
      setErr(`Invalid or disallowed value for ${k}.`);
      return false;
    }
    setErr(null);
    setT((x) => {
      const vars = { ...x.vars, [cleanKey]: cleanVal };
      if (RGB_OF[cleanKey] && /^#/.test(cleanVal)) vars[RGB_OF[cleanKey]] = rgbOf(cleanVal);
      if (cleanKey === "--bg" && /^#/.test(cleanVal)) vars["--bg-2"] = cleanVal;
      return { ...x, vars };
    });
    return true;
  };
  const setFont = (k: string, f: [string, string, string]) => setT((x) => ({ ...x, vars: { ...x.vars, [k]: f[1] }, fonts: f[2] ? [...new Set([...(x.fonts || []), `https://fonts.googleapis.com/css2?family=${f[2]}&display=swap`])] : x.fonts }));
  const scheme = (s: "light" | "dark") => setT((x) => ({ ...x, scheme: s, vars: { ...x.vars, "--stroke-rgb": s === "dark" ? "255, 255, 255" : "20, 20, 25" } }));
  const num = (k: string, d: number) => parseFloat(computed(k)) || d;
  const chips = (k: string, list: [string, string, string][]) => <div className="te-chips">{list.map((f) => <button key={f[0]} type="button" className={cx("te-chip", { active: computed(k).includes(f[0] === "System" ? "system-ui, -apple" : f[0].split(" ")[0]) })} style={{ fontFamily: f[1] }} onClick={() => setFont(k, f)}>{f[0]}</button>)}</div>;
  const save = () => {
    if (!t.name.trim()) {
      setErr("Enter a theme name.");
      nameRef.current?.focus();
      return;
    }
    saveCustomTheme({ ...t, name: t.name.trim() });
    onClose();
  };
  const isOutside = (e: React.PointerEvent<HTMLDialogElement>, el: HTMLDialogElement) => {
    const r = el.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return createPortal(
    <dialog
      ref={dlgRef}
      className="te"
      closedby="any"
      aria-labelledby="te-dialog-title"
      onCancel={(e) => { e.preventDefault(); cancel(); }}
      onPointerDown={(e) => { if (!("closedBy" in HTMLDialogElement.prototype)) pressedOutside.current = isOutside(e, e.currentTarget); }}
      onPointerUp={(e) => { if (!("closedBy" in HTMLDialogElement.prototype) && pressedOutside.current && isOutside(e, e.currentTarget)) cancel(); pressedOutside.current = false; }}
    >
      <header className="te-head">
        <div className="te-title">
          <span id="te-dialog-title" className="te-kicker">{isNew ? "New theme" : "Edit theme"}</span>
          <input ref={nameRef} className="te-name" aria-label="Theme name" placeholder="Theme name" maxLength={120} value={t.name} onChange={(e) => { setT({ ...t, name: e.target.value }); if (err) setErr(null); }} />
        </div>
        <button type="button" className="ibtn" title="Close (Esc)" aria-label="Close theme editor" onClick={cancel}><Icon n="x" /></button>
      </header>
      <div className="te-bar">
        <div className="seg" title="Which variant you are editing — also pins the live preview">
          <button type="button" className={t.scheme !== "dark" ? "active" : undefined} onClick={() => scheme("light")}><Icon n="sun" /><span>Light</span></button>
          <button type="button" className={t.scheme === "dark" ? "active" : undefined} onClick={() => scheme("dark")}><Icon n="moon" /><span>Dark</span></button>
        </div>
        <span className="te-variant-note">{t.scheme === "dark" ? "Dark UI" : "Light UI"} · changes preview live</span>
      </div>
      <nav className="te-tabs" aria-label="Theme editor sections">{["Colours", "Background", "Fonts", "Shape", "Advanced", "Raw"].map((x) => <button key={x} type="button" className={tab === x ? "active" : undefined} onClick={() => setTab(x)}>{x}</button>)}</nav>
      <div className="te-body">
        {tab === "Colours" && COLOURS.map(([k, l]) => (
          <div className="cf" key={k}>
            <label className="cf-swatch" style={cssVars({ "--c": computed(k) })}><input type="color" aria-label={`${l} colour picker`} value={toHex(computed(k))} onChange={(e) => set(k, e.target.value)} /></label>
            <div className="cf-main"><div className="cf-label">{l}</div> <input className="cf-text" type="text" aria-label={`${l} value`} spellCheck={false} value={computed(k)} onChange={(e) => set(k, e.target.value)} /></div>
          </div>))}
        {tab === "Background" && <>
          <div className="te-group">Image</div>
          <div className="te-bgimg">
            <div className="te-bgthumb" style={{ backgroundImage: t.vars["--bg-image"] }} />
            <div className="te-bgctl">
              <input
                className="te-input"
                type="url"
                aria-label="Background image URL"
                placeholder="https://… image URL"
                value={bgUrlInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setBgUrlInput(val);
                  if (!val.trim()) {
                    setErr(null);
                    setT((x) => ({ ...x, vars: { ...x.vars, "--bg-image": "none" } }));
                    return;
                  }
                  const safe = sanitizeBgImageUrl(val);
                  if (!safe) { setErr("Use an https:// image URL or safe PNG/JPEG/WebP data URI."); return; }
                  setErr(null);
                  setT((x) => ({ ...x, vars: { ...x.vars, "--bg-image": `url("${safe}")` } }));
                }}
              />
            </div>
          </div>
          <div className="te-fields">
            <label className="te-f"><span>Opacity · {num("--bg-image-opacity", 1)}</span> <input type="range" min={0} max={1} step={0.05} value={num("--bg-image-opacity", 1)} onChange={(e) => set("--bg-image-opacity", e.target.value)} /></label>
            <label className="te-f"><span>Blur · {num("--bg-image-blur", 0)}px</span> <input type="range" min={0} max={40} step={1} value={num("--bg-image-blur", 0)} onChange={(e) => set("--bg-image-blur", e.target.value + "px")} /></label>
          </div>
          <div className="te-group">Overlay (legibility tint over the image)</div>
          <div className="te-chips">{([["None", "none"], ["Darken", "rgba(0,0,0,.45)"], ["Lighten", "rgba(255,255,255,.45)"], ["Fade down", "linear-gradient(rgba(0,0,0,0), rgba(0,0,0,.7))"]] as const).map(([l, v]) => <button key={l} type="button" className={cx("te-chip", { active: (t.vars["--bg-overlay"] || "none") === v })} onClick={() => set("--bg-overlay", v)}>{l}</button>)}</div>
          <div className="te-group">Ambient gradient</div>
          <textarea className="te-input te-mono" aria-label="Ambient gradient CSS" rows={3} placeholder="none" value={t.vars["--bg-gradient"] || ""} onChange={(e) => set("--bg-gradient", e.target.value || "none")} />
          <p className="te-hint">Any CSS gradients painted over the background colour, e.g. <code>radial-gradient(900px 600px at 10% -10%, rgba(120,90,255,.25), transparent 60%)</code>. With an image, make panels translucent in Colours so it shows through.</p>
        </>}
        {tab === "Fonts" && <>
          <div className="te-group">Body &amp; UI</div>{chips("--font", FONTS)}
          <div className="te-group">Headings</div>{chips("--display", FONTS)}
          <div className="te-group">Code</div>{chips("--mono", MONOS)}
          <div className="te-group">Text size · {num("--font-size", 15)}px</div> <input type="range" aria-label="Text size" min={13} max={19} step={0.5} value={num("--font-size", 15)} onChange={(e) => set("--font-size", e.target.value + "px")} />
        </>}
        {tab === "Shape" && <>
          <div className="te-group">Corner radius · {num("--radius", 14)}px</div> <input type="range" aria-label="Corner radius" min={0} max={28} step={1} value={num("--radius", 14)} onChange={(e) => set("--radius", e.target.value + "px")} />
          <div className="te-radius-demo"><span /><span /><span /></div>
          <div className="te-group">Panel blur · {num("--blur", 18)}px</div> <input type="range" aria-label="Panel blur" min={0} max={40} step={1} value={num("--blur", 18)} onChange={(e) => set("--blur", e.target.value + "px")} />
          <div className="te-group">Shadow</div> <textarea className="te-input te-mono" aria-label="Shadow CSS" rows={2} value={computed("--shadow")} onChange={(e) => set("--shadow", e.target.value)} />
        </>}
        {tab === "Advanced" && <>
          <p className="te-hint">Every token this theme overrides. Add any other token by name.</p>
          {Object.entries(t.vars).map(([k, v]) => <div className="te-adv" key={k}><code>{k}</code> <input className="te-input te-mono" aria-label={`${k} value`} type="text" value={v} onChange={(e) => set(k, e.target.value)} /> <button type="button" className="ibtn" title={`Remove ${k}`} aria-label={`Remove ${k}`} onClick={() => setT((x) => { const vars = { ...x.vars }; delete vars[k]; return { ...x, vars }; })}><Icon n="x" /></button></div>)}
          <div className="te-adv add">
            <input className="te-input te-mono" aria-label="New CSS variable name" placeholder="--name" value={nk} onChange={(e) => setNk(e.target.value)} />
            <input className="te-input te-mono" aria-label="New CSS variable value" placeholder="value" value={nv} onChange={(e) => setNv(e.target.value)} />
            <button type="button" className="btn-sm" onClick={() => {
              const cleanK = sanitizeCssVarName(nk);
              const cleanV = cleanK ? sanitizeCssVarValue(cleanK, nv) : null;
              if (!cleanK || !cleanV) { setErr("Enter a valid --variable-name and safe CSS value."); return; }
              if (set(cleanK, cleanV)) { setNk(""); setNv(""); }
            }}>Add</button>
          </div>
        </>}
        {tab === "Raw" && <>
          <textarea className="te-input te-mono" aria-label="Raw CSS variables" rows={16} spellCheck={false} value={rawCss} onChange={(e) => {
            const src = e.target.value;
            setRawCss(src);
            const vars: Record<string, string> = {};
            const rejected: string[] = [];
            for (const m of src.matchAll(/(--[\w-]+)\s*:\s*([^;}\n]+);/g)) {
              const cleanK = sanitizeCssVarName(m[1]);
              const cleanV = cleanK ? sanitizeCssVarValue(cleanK, m[2]) : null;
              if (cleanK && cleanV) vars[cleanK] = cleanV;
              else rejected.push(m[1]);
            }
            setErr(rejected.length ? `Ignored disallowed values for: ${rejected.join(", ")}` : null);
            const sm = src.match(/color-scheme\s*:\s*(light|dark)/i);
            setT((prev) => ({ ...prev, scheme: sm ? (sm[1].toLowerCase() as "light" | "dark") : prev.scheme, vars }));
          }} />
          <p className="te-hint">The full theme source — overrides layered on top of the default theme. You can also ask ϑbsidian in chat to design or edit a theme for you.</p>
        </>}
      </div>
      <footer className="te-foot">
        {err && <span className="te-err" role="alert">{err}</span>}
        <button type="button" className="btn btn-ghost" onClick={cancel}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={save}>{isNew ? "Create theme" : "Save"}</button>
      </footer>
    </dialog>,
    document.body
  );
}

function Appearance() {
  const [mode, setMode] = useMode(); const { themes, current } = useThemes(); const [edit, setEdit] = useState<{ t: Theme; isNew: boolean } | null>(null);
  const blank = (from?: Theme): Theme => ({ id: "t-" + Math.random().toString(36).slice(2, 8), name: from ? `${from.name} copy` : "My theme", scheme: from?.scheme ?? (isDark() ? "dark" : "light"), vars: { ...(from?.vars || {}) }, fonts: from?.fonts });
  const card = (t: Theme | null) => {
    const id = t?.id ?? "default";
    const name = t?.name ?? "Minimalist";
    const pick = () => setThemeId(id);
    return (
      <article key={id} className={cx("st-theme", { active: current === id })}>
        <button type="button" className="st-theme-pick" aria-pressed={current === id} onClick={pick}>
          <div className="st-mini" style={cssVars(t ? { "--mb": t.vars["--bg"] || "var(--bg)", "--mt": t.vars["--text"] || "var(--text)", "--ma": t.vars["--accent"] || "var(--accent)", "--ma2": t.vars["--bubble-user"] || t.vars["--accent-2"] || "var(--bubble-user)" } : isDark() ? { "--mb": "#0a0a0a", "--mt": "#e8e8e8", "--ma": "#ededed", "--ma2": "#ececec" } : { "--mb": "#fafafa", "--mt": "#26262b", "--ma": "#1c1c22", "--ma2": "#d9d9de" })}><div className="st-mini-side" /> <div className="st-mini-main"><i className="l1" /><i className="l2" /><i className="bub" /><i className="l3" /> <b className="send" /></div></div>
          <span className="st-theme-name">{name}</span>
        </button>
        <div className="st-theme-foot">
          <span className="st-theme-meta">{current === id && <span className="st-theme-check" aria-label="Active theme"><Icon n="check" /></span>}</span>
          <span className="st-theme-actions">
            <button type="button" title={t ? "Edit" : "Customise a copy"} aria-label={t ? `Edit ${name}` : `Customise a copy of ${name}`} onClick={() => setEdit(t ? { t, isNew: false } : { t: { ...blank(), name: "Minimalist copy" }, isNew: true })}><Icon n="pencil" /></button>
            {t && <button type="button" title="Delete" aria-label={`Delete ${name}`} onClick={() => { if (confirm(`Delete theme "${t.name}"?`)) deleteCustomTheme(t.id); }}><Icon n="trash2" /></button>}
          </span>
        </div>
      </article>
    );
  };
  return (
    <section className="st-section" id="appearance"><h2>Appearance</h2> <p className="st-lead">Themes restyle all of ϑbsidian — colours, background, fonts and shape. Pick one, customise it, or ask ϑbsidian in chat to design one for you.</p>
      <div className="st-card st-mode"><div><div className="st-label">Mode</div> <div className="st-hint">Follow your system, or pin light or dark on this device.</div></div>
        <div className="seg">{(["system", "light", "dark"] as Mode[]).map((m) => <button key={m} type="button" aria-pressed={mode === m} className={mode === m ? "active" : undefined} onClick={() => setMode(m)}><Icon n={m === "system" ? "monitor" : m === "light" ? "sun" : "moon"} /><span>{m[0].toUpperCase() + m.slice(1)}</span></button>)}</div></div>
      <div className="st-subhead">Built-in</div> <div className="st-themes">{card(null)}{BUILTIN_THEMES.map((bt) => (
        <article key={bt.id} className={cx("st-theme", { active: current === bt.id })}>
          <button type="button" className="st-theme-pick" aria-pressed={current === bt.id} onClick={() => setThemeId(bt.id)}>
            <div className="st-mini" style={cssVars({ "--mb": bt.vars["--bg"], "--mt": bt.vars["--text"], "--ma": bt.vars["--accent"], "--ma2": bt.vars["--bubble-user"] })}><div className="st-mini-side" /> <div className="st-mini-main"><i className="l1" /><i className="l2" /><i className="bub" /><i className="l3" /> <b className="send" /></div></div>
            <span className="st-theme-name">{bt.name}</span>
          </button>
          <div className="st-theme-foot">
            <span className="st-theme-meta">{current === bt.id && <span className="st-theme-check" aria-label="Active theme"><Icon n="check" /></span>}</span>
            <span className="st-theme-actions">
              <button type="button" title="Customise a copy" aria-label={`Customise a copy of ${bt.name}`} onClick={() => setEdit({ t: blank(bt), isNew: true })}><Icon n="pencil" /></button>
            </span>
          </div>
        </article>
      ))}</div>
      <div className="st-subhead">Your themes <button type="button" className="btn-sm" onClick={() => setEdit({ t: blank(), isNew: true })}><Icon n="plus" />New theme</button></div>
      {themes.length ? <div className="st-themes">{themes.map(card)}</div> : <div className="st-empty">No custom themes yet. Create one, or try asking: <em>“make me a cozy dark theme with a serif font”</em>.</div>}
      {edit && <ThemeEditor initial={edit.t} isNew={edit.isNew} onClose={() => setEdit(null)} />}
    </section>
  );
}

function Memory({ memory, setMemory }: { memory: MemoryNotebook; setMemory: (f: (m: MemoryNotebook) => MemoryNotebook) => void }) {
  const [arm, setArm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.main);
  useEffect(() => { if (!editing) setDraft(memory.main); }, [memory.main, editing]);
  const empty = !memory.main.trim() && memory.files.length === 0;
  return (<>
    {empty && !editing ? (
      <div className="st-empty">Nothing saved yet. It fills in as you chat.</div>
    ) : (
      <>
        {editing ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label htmlFor="st-mem-md" className="st-label">MEMORY.md</label>
            <textarea id="st-mem-md" className="st-input mono" rows={8} value={draft} placeholder="- Prefer British spelling&#10;- Working on ..." onChange={(e) => setDraft(e.target.value)} style={{ height: "auto", padding: 10 }} />
            <div className="st-row" style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => { setMemory((m) => ({ ...m, main: draft.trim() })); setEditing(false); }}>Save</button>
              <button type="button" className="btn-sm" onClick={() => { setDraft(memory.main); setEditing(false); }}>Cancel</button>
            </div>
          </div>
        ) : memory.main.trim() ? (
          <div className="md st-memory-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(memory.main) }} />
        ) : null}
        {memory.files.map((f) => (
          <details className="st-memfile" key={f.name}>
            <summary>
              <Icon n="fileText" /><span>{f.name}</span><small>{fmtSize(f.content.length)}</small>
            </summary>
            <div className="md st-memory-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(f.content) }} />
            <div style={{ marginTop: 8, display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="st-textbtn muted" onClick={() => setMemory((m) => ({ ...m, files: m.files.filter((x) => x.name !== f.name) }))}>Remove {f.name}</button>
            </div>
          </details>
        ))}
      </>
    )}
    <div className="st-memory-actions" style={{ gap: 8 }}>
      {!editing && <button type="button" className="btn-sm" onClick={() => setEditing(true)}><Icon n="pencil" />{memory.main.trim() ? "Edit MEMORY.md" : "Add note"}</button>}
      {!empty && (
        <button type="button" className={cx("btn-sm", { danger: arm })} onClick={() => { if (arm) { setMemory(() => emptyMemory()); setArm(false); } else { setArm(true); setTimeout(() => setArm(false), 4000); } }}>
          <Icon n="trash2" /> {arm ? "Click again to forget everything" : "Forget everything"}
        </button>
      )}
    </div>
  </>);
}

type GatewayTestMap = Record<string, { state: "idle" | "testing" | "ok" | "error"; detail?: string; res?: GatewayProbeResult }>;
const keepChromeTest = (prev: GatewayTestMap): GatewayTestMap => (prev.chromeai ? { chromeai: prev.chromeai } : {});

const QUICK_CUSTOM_PRESETS: CustomProviderConfig[] = [
  {
    enabled: true,
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKey: "",
    defaultModel: "llama-3.3-70b-versatile",
    modelMap: {},
    supportsTools: true,
    supportsVision: false,
    reasoningStyle: "none",
    context: 131_072,
  },
  {
    enabled: true,
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    defaultModel: "deepseek-chat",
    modelMap: {},
    supportsTools: true,
    supportsVision: false,
    reasoningStyle: "effort",
    context: 128_000,
  },
  {
    enabled: true,
    name: "Together",
    baseUrl: "https://api.together.xyz/v1",
    apiKey: "",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    modelMap: {},
    supportsTools: true,
    supportsVision: false,
    reasoningStyle: "none",
    context: 131_072,
  },
  {
    enabled: true,
    name: "Ollama (local)",
    baseUrl: "http://localhost:11434/v1",
    apiKey: "",
    defaultModel: "llama3.2",
    modelMap: {},
    supportsTools: true,
    supportsVision: false,
    reasoningStyle: "none",
    context: 128_000,
  },
];

function Provider() {
  const [p, setP] = useState<ProviderConfig>(() => getProvider());
  const [contextDraft, setContextDraft] = useState(() => String(p.custom?.context ?? 128_000));
  const [show, setShow] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState(false);
  const [tests, setTests] = useState<GatewayTestMap>({});
  const [, setHealthTick] = useState(0);

  useEffect(() => {
    const syncProvider = () => setP(getProvider());
    window.addEventListener(PROVIDER_KEY, syncProvider);
    window.addEventListener("storage", syncProvider);
    const unsubHealth = subscribeHealth(() => setHealthTick((t) => t + 1));
    let alive = true;
    void probeGateway("chromeai").then((res) => {
      if (!alive) return;
      setTests((t) => (t.chromeai ? t : { ...t, chromeai: { state: res.ok ? "ok" : "error", detail: res.detail, res } }));
    });
    return () => {
      alive = false;
      window.removeEventListener(PROVIDER_KEY, syncProvider);
      window.removeEventListener("storage", syncProvider);
      unsubHealth();
    };
  }, []);

  const now = Date.now();
  const chain = chainFor("flint", p);
  const anyCooling = chain.some((id) => getGatewayHealthSummary(id, now).cooldownUntil > now);
  useEffect(() => {
    if (!anyCooling) return;
    const id = window.setInterval(() => setHealthTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [anyCooling]);

  const save = (patch?: Partial<ProviderConfig>) => {
    const next = { ...p, ...patch };
    setP(next);
    setProvider(next);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1600);
  };

  const moveChain = (i: number, dir: -1 | 1) => {
    const next = [...chain];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    save({ coalChain: next });
  };

  const toggleDisabled = (id: GatewayId) => {
    const cur = new Set(p.disabledGateways || []);
    if (cur.has(id)) cur.delete(id);
    else cur.add(id);
    save({ disabledGateways: [...cur] });
  };

  const test = async (id: GatewayId) => {
    setTests((t) => ({ ...t, [id]: { state: "testing" } }));
    const res = await probeGateway(id, { provider: p, updateHealth: true });
    setTests((t) => ({
      ...t,
      [id]: {
        state: res.ok ? "ok" : "error",
        detail: res.detail,
        res,
      },
    }));
  };

  const clearKeys = () => {
    const baseCustom = p.custom || PROVIDER_DEFAULTS.custom!;
    const next: ProviderConfig = {
      ...getProvider(),
      key: "",
      kiloKey: "",
      ovhKey: "",
      ovhAnon: false,
      openrouterUseFree: false,
      demoOnly: false,
      disabledGateways: [],
      coalChain: [...(PROVIDER_DEFAULTS.coalChain || [])],
      custom: { ...baseCustom, apiKey: "", enabled: false },
    };
    setP(next);
    setProvider(next);
    resetAllHealth();
    setTests(keepChromeTest);
  };

  const customCfg: CustomProviderConfig = p.custom || PROVIDER_DEFAULTS.custom!;
  useEffect(() => {
    setContextDraft(String(customCfg.context ?? 128_000));
  }, [customCfg.context]);
  const patchCustom = (patch: Partial<CustomProviderConfig>, persist = false) => {
    const nextCustom: CustomProviderConfig = { ...customCfg, ...patch };
    if (persist) save({ custom: nextCustom });
    else setP({ ...p, custom: nextCustom });
  };
  const customPresets = p.customPresets || [];
  const saveCustomPreset = () => {
    const label = customCfg.name.trim() || "Custom Preset";
    const entry: CustomProviderConfig = { ...customCfg, name: label, enabled: true };
    const nextPresets = [...customPresets.filter((x) => x.name.toLowerCase() !== label.toLowerCase()), entry];
    save({ custom: entry, customPresets: nextPresets });
  };
  const applyPreset = (preset: CustomProviderConfig, keepKey = false) => {
    const nextCustom: CustomProviderConfig = {
      ...PROVIDER_DEFAULTS.custom!,
      ...preset,
      apiKey: keepKey ? customCfg.apiKey : (preset.apiKey ?? ""),
      enabled: true,
    };
    setTests((prev) => {
      const next = { ...prev };
      delete next.custom;
      return next;
    });
    save({ custom: nextCustom });
  };
  const deletePreset = (name: string) => {
    save({ customPresets: customPresets.filter((x) => x.name !== name) });
  };
  const customUrlTrimmed = customCfg.baseUrl.trim();
  const customUrlInvalid = !!customUrlTrimmed && !sanitizeCustomBaseUrl(customUrlTrimmed);
  const discoveredCustomModels = tests.custom?.res?.discoveredModels || [];

  const gatewayStatus = (id: GatewayId): { label: string; tone: "ok" | "warn" | "bad" | "muted"; detail?: string } => {
    const summary = getGatewayHealthSummary(id, now);
    const disabled = isGatewayDisabled(id, p);
    const hasAuth = gatewayHasAuth(id, p);
    const authRoute = summary.routes.find((r) => r.state !== "CLOSED" && r.lastFailureKind === "auth");
    const billingRoute = summary.routes.find((r) => r.state !== "CLOSED" && r.lastFailureKind === "billing");
    if (summary.corsBlocked) {
      return { label: "CORS blocked", tone: "bad", detail: summary.routes.find((r) => r.corsBlocked)?.lastFailureMessage };
    }
    if (authRoute) {
      return { label: "Auth error", tone: "bad", detail: authRoute.lastFailureMessage };
    }
    if (billingRoute) {
      return { label: "Billing error", tone: "bad", detail: billingRoute.lastFailureMessage };
    }
    if ((summary.state === "OPEN" || summary.worstState === "OPEN") && summary.cooldownUntil > now) {
      const secs = Math.max(1, Math.ceil((summary.cooldownUntil - now) / 1000));
      return { label: `Cooldown ${secs}s`, tone: "warn", detail: summary.routes.find((r) => r.state === "OPEN")?.lastFailureMessage };
    }
    if (summary.state === "HALF_OPEN" || summary.worstState === "HALF_OPEN") {
      return { label: "Recovering", tone: "warn" };
    }
    if (p.demoOnly) return { label: "Demo mode", tone: "muted" };
    if (disabled) return { label: "Disabled", tone: "muted" };
    if (id === "chromeai" && !isChromeAiSupported()) return { label: "Unavailable", tone: "muted" };
    if (!hasAuth) return { label: "Not configured", tone: "muted" };
    return { label: "Healthy", tone: "ok" };
  };

  const renderTestBadge = (id: GatewayId) => {
    const t = tests[id];
    if (!t || t.state === "idle" || t.state === "testing") return null;
    return (
      <span className={cx("pill-badge", t.state === "ok" ? "ok" : "bad")}>
        {t.state === "ok" ? `✓ ${t.detail}` : t.detail}
      </span>
    );
  };

  const keyField = (id: GatewayId, label: string, value: string, patch: (v: string) => void) => {
    const gw = GATEWAYS[id];
    return (
      <div className="st-field" key={id}>
        <div>
          <label htmlFor={`st-key-${id}`} className="st-label">{label}</label>
          <div className="st-hint">
            {gw.note}{" "}
            {id !== "ovh" && (
              <>
                Create one at <a href={gw.keyUrl} target="_blank" rel="noopener noreferrer">{gw.keyUrl.replace(/^https?:\/\//, "")}</a>.{" "}
              </>
            )}
            The key stays in this browser.
          </div>
          {!gw.corsSupported && (
            <div className="st-hint mg-caveat" role="note">
              <strong>Browser CORS caveat</strong> (<code>corsSupported: false</code>): {gw.caveat || "Direct browser requests are blocked without a CORS proxy."}
            </div>
          )}
        </div>
        <div className="st-inputrow">
          <input
            id={`st-key-${id}`}
            className="st-input mono"
            type={show[id] ? "text" : "password"}
            placeholder={id === "ovh" ? "Optional OVHcloud token (400 RPM)" : "sk-…"}
            spellCheck={false}
            value={value}
            onChange={(e) => patch(e.target.value.trim())}
          />
          <button type="button" className="btn-sm" aria-pressed={!!show[id]} aria-label={`${show[id] ? "Hide" : "Show"} ${label}`} onClick={() => setShow({ ...show, [id]: !show[id] })}>
            <Icon n={show[id] ? "eyeOff" : "eye"} />{show[id] ? "Hide" : "Show"}
          </button>
          <button type="button" className="btn-sm" onClick={() => void test(id)} disabled={tests[id]?.state === "testing"}>
            {tests[id]?.state === "testing" ? "Testing…" : "Test"}
          </button>
          {renderTestBadge(id)}
        </div>
      </div>
    );
  };

  const chromeAvail = tests.chromeai?.res?.availability;
  const chromeTone = chromeAvail === "available" ? "ok" : chromeAvail === "downloadable" || chromeAvail === "downloading" ? "warn" : "bad";

  return (
    <section className="st-section" id="provider">
      <h2>Model provider</h2>
      <p className="st-lead">
        Not part of the original: this clone has no server, so replies run directly from your browser. Keyless mode works out of the box via APILLMFree when enabled, or add your own OpenRouter / OVHcloud / Kilo key for frontier models and higher rate limits. Keys stay in this browser.
      </p>

      <div className="st-card">
        <div className="st-label">Free Keyless Providers</div>
        <p className="st-hint">Run live AI in your browser without a BYOK key, or opt in to local/anonymous routes.</p>

        <div className="toggle-row">
          <div className="toggle-text">
            <div className="toggle-title">
              APILLMFree <span className="pill-badge ok" style={{ marginLeft: 6 }}>Default ON</span>
            </div>
            <div className="toggle-sub">{GATEWAYS.apillmfree.note}</div>
            <div className="mg-inline-actions">
              <button type="button" className="btn-sm" onClick={() => void test("apillmfree")} disabled={tests.apillmfree?.state === "testing"}>
                {tests.apillmfree?.state === "testing" ? "Testing…" : "Test APILLMFree"}
              </button>
              {renderTestBadge("apillmfree")}
            </div>
          </div>
          <input
            type="checkbox"
            className="switch"
            aria-label="Enable APILLMFree keyless provider"
            checked={p.apillmfreeEnabled !== false}
            onChange={(e) => save({ apillmfreeEnabled: e.target.checked })}
          />
        </div>

        <div className="toggle-row">
          <div className="toggle-text">
            <div className="toggle-title">OVHcloud Anonymous (opt-in)</div>
            <div className="toggle-sub">
              No token needed, but live OVH headers enforce a strict <strong>1 req/year/model IP cap</strong> (despite 2 RPM docs). Add an OVHcloud token below for <strong>400 RPM</strong>.
            </div>
            <div className="mg-inline-actions">
              <button type="button" className="btn-sm" onClick={() => void test("ovh")} disabled={tests.ovh?.state === "testing"}>
                {tests.ovh?.state === "testing" ? "Testing…" : "Test OVHcloud"}
              </button>
              {renderTestBadge("ovh")}
            </div>
          </div>
          <input
            type="checkbox"
            className="switch"
            aria-label="Allow anonymous OVHcloud calls"
            checked={!!p.ovhAnon}
            onChange={(e) => save({ ovhAnon: e.target.checked })}
          />
        </div>

        <div className="toggle-row">
          <div className="toggle-text">
            <div className="toggle-title">Chrome Built-in AI (<code>LanguageModel</code>)</div>
            <div className="toggle-sub">{GATEWAYS.chromeai.note}</div>
            <div className="mg-inline-actions">
              <button type="button" className="btn-sm" onClick={() => void test("chromeai")} disabled={tests.chromeai?.state === "testing"}>
                {tests.chromeai?.state === "testing" ? "Checking…" : "Check device"}
              </button>
              {tests.chromeai && tests.chromeai.state !== "testing" && (
                <span className={cx("pill-badge", chromeTone)}>{tests.chromeai.detail}</span>
              )}
            </div>
          </div>
          <input
            type="checkbox"
            className="switch"
            aria-label="Enable Chrome Built-in AI"
            checked={!!p.chromeAiEnabled}
            onChange={(e) => save({ chromeAiEnabled: e.target.checked })}
          />
        </div>

        <label className="toggle-row">
          <div className="toggle-text">
            <div className="toggle-title">Use OpenRouter <code>:free</code> models</div>
            <div className="toggle-sub">
              Routes OpenRouter models through verified <code>:free</code> tool-capable models (e.g. <code>{OPENROUTER_FREE_EQUIVALENTS.flint}</code>, <code>openrouter/free</code>). Requires an OpenRouter API key.
            </div>
          </div>
          <input type="checkbox" className="switch" checked={!!p.openrouterUseFree} onChange={(e) => save({ openrouterUseFree: e.target.checked })} />
        </label>

        <label className="toggle-row">
          <div className="toggle-text">
            <div className="toggle-title">Demo-only offline mode</div>
            <div className="toggle-sub">Forces scripted offline demo replies and disables all live gateway requests.</div>
          </div>
          <input type="checkbox" className="switch" checked={!!p.demoOnly} onChange={(e) => save({ demoOnly: e.target.checked })} />
        </label>
      </div>

      <div className="st-card" style={{ marginTop: 12 }}>
        <div className="st-label">BYOK API Keys</div>
        <p className="st-hint">Add your own key for frontier models, multimodal vision, and higher rate limits.</p>
        {keyField("openrouter", "OpenRouter API key", p.key, (v) => setP({ ...p, key: v }))}
        {keyField("kilo", "Kilo Gateway API key", p.kiloKey || "", (v) => setP({ ...p, kiloKey: v }))}
        {keyField("ovh", "OVHcloud AI Endpoints token (400 RPM)", p.ovhKey || "", (v) => setP({ ...p, ovhKey: v }))}
        <div className="st-row" style={{ marginTop: 4 }}>
          <button type="button" className="btn btn-primary st-save" onClick={() => save()}>{saved ? "Saved" : "Save providers"}</button>
          <button type="button" className="btn-sm" onClick={clearKeys}>Clear keys</button>
        </div>
      </div>

      <div className="st-card" style={{ marginTop: 12 }}>
        <div className="toggle-row" style={{ paddingTop: 0 }}>
          <div className="toggle-text">
            <div className="toggle-title">Custom AI Provider (OpenAI-Compatible URL + API Key)</div>
            <div className="toggle-sub">{GATEWAYS.custom.note}</div>
          </div>
          <input
            type="checkbox"
            className="switch"
            aria-label="Enable custom OpenAI-compatible provider"
            checked={!!customCfg.enabled}
            onChange={(e) => patchCustom({ enabled: e.target.checked }, true)}
          />
        </div>

        <div className="st-field" style={{ marginTop: 6 }}>
          <div className="st-label">Quick presets &amp; saved profiles</div>
          <div className="mg-presets">
            {QUICK_CUSTOM_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                className={cx("btn-sm", { active: customCfg.baseUrl === preset.baseUrl })}
                onClick={() => applyPreset(preset, customCfg.baseUrl === preset.baseUrl)}
              >
                {preset.name}
              </button>
            ))}
            {customPresets.map((preset) => (
              <span className="mg-preset-chip" key={`saved-${preset.name}`}>
                <button type="button" className="btn-sm" onClick={() => applyPreset(preset, false)}>
                  {preset.name}
                </button>
                <button
                  type="button"
                  className="mg-preset-del"
                  title={`Delete preset ${preset.name}`}
                  aria-label={`Delete preset ${preset.name}`}
                  onClick={() => deletePreset(preset.name)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>

        <div className="st-keyrow" style={{ marginTop: 10 }}>
          <label htmlFor="st-custom-name" className="st-muted">Name</label>
          <input
            id="st-custom-name"
            className="st-input"
            placeholder="Custom Provider"
            maxLength={80}
            value={customCfg.name}
            onChange={(e) => patchCustom({ name: e.target.value })}
          />

          <label htmlFor="st-custom-url" className="st-muted">Base URL</label>
          <div>
            <input
              id="st-custom-url"
              className="st-input mono"
              type="url"
              placeholder="https://api.openai.com/v1 or http://localhost:11434/v1"
              spellCheck={false}
              value={customCfg.baseUrl}
              onChange={(e) => patchCustom({ baseUrl: e.target.value })}
            />
            {customUrlInvalid && (
              <div className="st-hint" style={{ color: "var(--err)", marginTop: 4 }} role="alert">
                Enter a valid <code>https://</code> URL (or <code>http://localhost</code> / <code>127.0.0.1</code> / <code>[::1]</code>) with no embedded credentials or query string.
              </div>
            )}
          </div>

          <label htmlFor="st-custom-key" className="st-muted">API Key</label>
          <div className="st-inputrow">
            <input
              id="st-custom-key"
              className="st-input mono"
              type={show.custom ? "text" : "password"}
              placeholder="Optional for local servers (e.g. Ollama)"
              spellCheck={false}
              value={customCfg.apiKey || ""}
              onChange={(e) => patchCustom({ apiKey: e.target.value.trim() })}
            />
            <button type="button" className="btn-sm" aria-pressed={!!show.custom} aria-label={`${show.custom ? "Hide" : "Show"} Custom provider API key`} onClick={() => setShow({ ...show, custom: !show.custom })}>
              <Icon n={show.custom ? "eyeOff" : "eye"} />{show.custom ? "Hide" : "Show"}
            </button>
          </div>

          <label htmlFor="st-custom-model" className="st-muted">Default model</label>
          <div className="st-inputrow">
            <input
              id="st-custom-model"
              className="st-input mono"
              placeholder="e.g. gpt-4o-mini, llama-3.3-70b-versatile, qwen2.5:14b"
              spellCheck={false}
              value={customCfg.defaultModel}
              onChange={(e) => patchCustom({ defaultModel: e.target.value.trim() })}
            />
            <button type="button" className="btn-sm" onClick={() => void test("custom")} disabled={tests.custom?.state === "testing"}>
              {tests.custom?.state === "testing" ? "Testing…" : "Test & Fetch Models"}
            </button>
            {renderTestBadge("custom")}
          </div>
        </div>

        {discoveredCustomModels.length > 0 && (
          <div className="mg-discovered">
            <div className="st-hint" style={{ marginBottom: 6 }}>
              Discovered {discoveredCustomModels.length} model{discoveredCustomModels.length === 1 ? "" : "s"} — click one to set Default Model:
            </div>
            <div className="mg-model-chips">
              {discoveredCustomModels.slice(0, 48).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={cx("mg-model-chip", { active: customCfg.defaultModel === id })}
                  onClick={() => patchCustom({ defaultModel: id }, true)}
                >
                  {id}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="mg-custom-caps">
          <label className="mg-cap-toggle">
            <input type="checkbox" className="switch" checked={customCfg.supportsTools} onChange={(e) => patchCustom({ supportsTools: e.target.checked }, true)} />
            <span>Supports tools</span>
          </label>
          <label className="mg-cap-toggle">
            <input type="checkbox" className="switch" checked={customCfg.supportsVision} onChange={(e) => patchCustom({ supportsVision: e.target.checked }, true)} />
            <span>Supports vision</span>
          </label>
          <label className="mg-cap-select">
            <span className="st-muted">Reasoning</span>
            <select
              className="st-input"
              aria-label="Custom provider reasoning style"
              value={customCfg.reasoningStyle}
              onChange={(e) => patchCustom({ reasoningStyle: e.target.value as CustomProviderConfig["reasoningStyle"] }, true)}
            >
              <option value="none">None</option>
              <option value="think_prefill">Local &lt;think&gt; prefill</option>
              <option value="effort">OpenAI effort (reasoning_effort)</option>
              <option value="openrouter">OpenRouter style</option>
            </select>
          </label>
          <label className="mg-cap-select">
            <span className="st-muted">Context</span>
            <input
              type="number"
              className="st-input mono"
              aria-label="Custom provider context window"
              min={1024}
              step={1024}
              value={contextDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setContextDraft(raw);
                const n = Number(raw);
                if (raw.trim() !== "" && Number.isFinite(n) && n >= 1024) {
                  patchCustom({ context: Math.round(n) });
                }
              }}
              onBlur={() => {
                const n = Number(contextDraft);
                const committed = contextDraft.trim() !== "" && Number.isFinite(n) && n >= 1024
                  ? Math.round(n)
                  : (customCfg.context ?? 128_000);
                setContextDraft(String(committed));
                if (committed !== customCfg.context) patchCustom({ context: committed });
              }}
            />
          </label>
        </div>

        <details className="mg-custom-map">
          <summary className="st-hint" style={{ cursor: "pointer" }}>Per-model overrides (optional)</summary>
          <div className="st-keyrow" style={{ marginTop: 8 }}>
            {MODELS.map((m) => (
              <Fragment key={`custom-${m.id}`}>
                <label htmlFor={`st-cmap-${m.id}`} className="st-muted">{m.label}</label>
                <input
                  id={`st-cmap-${m.id}`}
                  className="st-input mono"
                  placeholder={customCfg.defaultModel || "Default model"}
                  spellCheck={false}
                  value={customCfg.modelMap?.[m.id] || ""}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    const nextMap = { ...(customCfg.modelMap || {}) };
                    if (v) nextMap[m.id] = v;
                    else delete nextMap[m.id];
                    patchCustom({ modelMap: nextMap });
                  }}
                />
              </Fragment>
            ))}
          </div>
        </details>

        <div className="st-row" style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-primary st-save" onClick={() => save({ custom: customCfg })}>{saved ? "Saved" : "Save custom provider"}</button>
          <button type="button" className="btn-sm" onClick={saveCustomPreset}>Save as preset</button>
          <button type="button" className="btn-sm" onClick={() => save({ custom: { ...PROVIDER_DEFAULTS.custom! } })}>Reset custom</button>
        </div>
      </div>

      <div className="st-card" style={{ marginTop: 12 }}>
        <div className="mg-header-row">
          <div>
            <div className="st-label">Gateway Health &amp; Failover Chain</div>
            <p className="st-hint" style={{ marginTop: 2 }}>
              Failover order applies across <strong>all models</strong> (Nightlight, Graphite, Honey, Silver, Flint, Coal, and Opal). Each model tries enabled gateways in priority order and shifts before any tokens stream; partially streamed replies are never duplicated.
            </p>
          </div>
          <button type="button" className="btn-sm mg-reset-btn" onClick={() => { resetAllHealth(); setTests(keepChromeTest); }}>
            <Icon n="rotateCw" /> Reset circuit breakers
          </button>
        </div>

        <div className="mg-pipeline" role="list" aria-label="Gateway failover chain">
          {chain.map((id, i) => {
            const gw = GATEWAYS[id];
            const disabled = isGatewayDisabled(id, p);
            const st = gatewayStatus(id);
            const summary = getGatewayHealthSummary(id, now);
            const gwLabel = id === "custom" && p.custom?.name?.trim() ? p.custom.name.trim() : gw.label;
            const metaTags = [
              gw.keyless ? "Keyless" : null,
              gw.local ? "On-device" : null,
              !gw.corsSupported ? "Browser CORS blocked" : null,
            ].filter(Boolean);
            const issueText = (st.detail && st.tone !== "ok" ? st.detail : null) || (!gw.corsSupported ? gw.caveat : null);
            return (
              <div className={cx("mg-gw-row", { off: disabled })} key={id} role="listitem">
                <div className="mg-gw-left">
                  <span className="mg-order">{String(i + 1).padStart(2, "0")}</span>
                  <div className="mg-gw-info">
                    <div className="mg-gw-title-line">
                      <b>{gwLabel}</b>
                      {metaTags.length > 0 && (
                        <span className="mg-gw-meta">{metaTags.join(" · ")}</span>
                      )}
                    </div>
                    {issueText && (
                      <div className={cx("mg-gw-sub", { warn: st.tone === "warn", bad: st.tone === "bad" || !gw.corsSupported })}>
                        {issueText}
                      </div>
                    )}
                  </div>
                </div>
                <div className="mg-gw-right">
                  <div className="mg-gw-health">
                    <span className={cx("mg-status-pill", st.tone)}>
                      <span className="mg-status-dot" aria-hidden="true" />
                      <span>{st.label}</span>
                      {summary.routes.length > 0 && (
                        <span className="mg-status-score" title={`Route health score: ${summary.avgScore}/100`}>
                          {summary.avgScore}%
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="mg-gw-ctrl">
                    <div className="mg-stepper" role="group" aria-label={`Reorder ${gatewayShortLabel(id, p)}`}>
                      <button type="button" title="Move earlier" aria-label={`Move ${gatewayShortLabel(id, p)} earlier`} onClick={() => moveChain(i, -1)} disabled={i === 0}>↑</button>
                      <button type="button" title="Move later" aria-label={`Move ${gatewayShortLabel(id, p)} later`} onClick={() => moveChain(i, 1)} disabled={i === chain.length - 1}>↓</button>
                    </div>
                    <input
                      type="checkbox"
                      className="switch"
                      title={disabled ? `Enable ${gatewayShortLabel(id, p)}` : `Disable ${gatewayShortLabel(id, p)}`}
                      aria-label={`Enable ${gatewayShortLabel(id, p)}`}
                      checked={!disabled}
                      onChange={() => toggleDisabled(id)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mg-routes-bar">
          <span className="mg-routes-label">Active Flint routes</span>
          <span className="mg-routes-items">
            <span>OpenRouter <code>{selectedRoute("flint", "openrouter")}</code></span>
            <span>OVHcloud <code>{OVH_EQUIVALENTS.flint}</code></span>
            {gatewayHasAuth("custom", p) && <span>{gatewayShortLabel("custom", p)} <code>{selectedRoute("flint", "custom")}</code></span>}
            <span>APILLMFree <code>free-ai</code></span>
            <span>Chrome AI <code>gemini-nano</code></span>
          </span>
        </div>
      </div>

      <div className="st-card" style={{ marginTop: 12 }}>
        <div className="st-label">OpenRouter model mapping</div>
        <p className="st-hint">
          Upstream OpenRouter model for each ϑbsidian model. Leave blank for the default shown.{p.openrouterUseFree ? " Custom overrides here take precedence over :free routing." : " Other gateways use their built-in capability-aware equivalents."}
        </p>
        <div className="st-keyrow">
          {MODELS.map((m) => (
            <Fragment key={m.id}>
              <label htmlFor={`st-map-${m.id}`} className="st-muted">{m.label}</label>
              <input id={`st-map-${m.id}`} className="st-input mono" placeholder={m.openrouter} spellCheck={false} value={p.map[m.id] || ""} onChange={(e) => setP({ ...p, map: { ...p.map, [m.id]: e.target.value.trim() } })} />
            </Fragment>
          ))}
          <label htmlFor="st-img-model" className="st-muted">Images</label>
          <select id="st-img-model" className="st-input" value={p.imageModel} onChange={(e) => setP({ ...p, imageModel: e.target.value })}>
            <option value="flux">FLUX</option>
            <option value="turbo">FLUX turbo</option>
            <option value="kontext">FLUX Kontext</option>
          </select>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button type="button" className="btn btn-primary st-save" onClick={() => save()}>{saved ? "Saved" : "Save mapping"}</button>
          <button type="button" className="btn-sm" onClick={() => save({ map: {} })}>Reset defaults</button>
        </div>
      </div>
    </section>
  );
}

function Notifications() {
  const supported = typeof Notification !== "undefined"; const [perm, setPerm] = useState(supported ? Notification.permission : "denied");
  const [on, setOn] = usePersisted<boolean>("obsidian_notify", false); const [note, setNote] = useState<string | null>(null); const live = on && perm === "granted";
  const toggle = async () => { if (!supported) return; if (live) return setOn(false); const r = await Notification.requestPermission(); setPerm(r); if (r === "granted") setOn(true); };
  return (
    <section className="st-section" id="notifications"><h2>Notifications</h2> <p className="st-lead">Get a notification on this device when ϑbsidian asks you something, needs your OK, or finishes a reply while you're away from your screens. Answer from here and the work carries on.</p>
      <div className="st-card"><div className="toggle-row nt-row svelte-1bo6th4"><div className="toggle-text"><label htmlFor="st-notify-switch" className="toggle-title">Notifications on this device</label>
        <div className="toggle-sub">{!supported ? "This browser can't receive notifications from websites." : perm === "denied" ? "Blocked in this browser's settings for this site: allow notifications there, then come back." : live ? "On. They only arrive when no ϑbsidian window has had your attention for a couple of minutes." : "Off."}</div>
        {live && <div className="nt-actions"><button type="button" className="btn-sm" onClick={() => { new Notification("ϑbsidian", { body: "Notifications are working." }); setNote("Sent: it should appear in a moment."); }}><Icon n="bell" />Test</button> <button type="button" className="btn-sm" onClick={() => setOn(false)}>Turn off</button></div>}
        {note && <div className="toggle-sub" role="status">{note}</div>}</div>
        <input id="st-notify-switch" type="checkbox" className="switch" checked={live} disabled={!supported} onChange={toggle} /></div></div>
    </section>
  );
}

function Trash({ chats, setChats }: { chats: Chat[]; setChats: (f: (c: Chat[]) => Chat[]) => void }) {
  const list = chats.filter((c) => c.trashed).sort((a, b) => b.trashed! - a.trashed!);
  const ago = (t: number) => { const d = Math.floor((Date.now() - t) / 86400000); return d <= 0 ? "Deleted today" : `Deleted ${d} day${d === 1 ? "" : "s"} ago`; };
  if (!list.length) return <div className="st-empty">The Trash is empty.</div>;
  return (<>{list.map((c) => (
    <div className="st-trash-row" key={c.id}><span className="st-trash-icon"><Icon n="messageSquare" /></span> <div className="st-trash-meta"><span className="st-trash-title">{c.title}</span> <span className="st-muted">{ago(c.trashed!)} · {c.messages.length} messages</span></div>
      <a className="btn-sm" href="#/app" onClick={(e) => { e.preventDefault(); ssSet("obsidian_open_chat", c.id); navigate("/app"); }}><Icon n="arrowLeft" />Open</a>
      <button type="button" className="btn-sm" onClick={() => { setChats((cs) => cs.map((x) => (x.id === c.id ? { ...x, trashed: undefined } : x))); }}><Icon n="undo2" />Restore</button>
      <button type="button" className="btn-sm danger" onClick={() => { if (confirm(`Permanently delete “${c.title}”? This cannot be undone.`)) { setChats((cs) => cs.filter((x) => x.id !== c.id)); forgetHandle(c.id); } }}><Icon n="trash2" />Delete</button></div>))}</>);
}

function UsagePlan({ user, usage, setUsage, resetUsed, setResetUsed }: { user: User; usage: Usage; setUsage: (u: Usage) => void; resetUsed: boolean; setResetUsed: (b: boolean) => void }) {
  const budget = budgetFor(user); const plan = PLANS.find((p) => p.id === user.plan)!; const u = usage.month === monthKey() ? usage : emptyUsage();
  const days = useMemo(() => { const d = new Date(); const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); return Array.from({ length: n }, (_, i) => `${monthKey()}-${String(i + 1).padStart(2, "0")}`); }, []);
  const max = Math.max(1e-6, ...days.map((d) => u.daily[d] || 0));
  const byModel = Object.entries(u.byModel).sort((a, b) => b[1] - a[1]); const byChat = Object.values(u.byChat).sort((a, b) => b.cost - a.cost).slice(0, 6);
  const row = (name: string, amt: number, total: number, key: string) => <div className="st-ub-row" key={key}><span className="st-ub-name">{name}</span> <span className="st-ub-bar"><span style={{ width: `${Math.max(2, (amt / Math.max(total, 1e-9)) * 100)}%` }} /></span> <span className="st-ub-amt">{money(amt)} <small>{Math.round((amt / Math.max(u.spent, 1e-9)) * 100)}%</small></span></div>;
  return (
    <div className="st-card">
      <div className="st-usage-top"><span className="st-usage-amt">{money(u.spent)} <small>of ${budget} · {plan.label} plan</small></span> <span className="st-muted">Resets {resetDate().toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span></div>
      <div className="sb-meter" style={{ margin: "10px 0 14px" }}><i style={{ display: "block", height: "100%", borderRadius: 99, background: u.spent >= budget ? "var(--err)" : "var(--accent)", width: `${Math.min(100, Math.max(1, (u.spent / budget) * 100))}%` }} /></div>
      <div className="st-images"><span className="st-images-label"><Icon n="image" />AI images</span> {user.verified ? <span className="st-muted">{u.images} of {plan.images_per_month} this month</span> : <span className="st-muted">Verify your email to create and edit images</span>}</div>
      <div className="st-resets"><div className="st-resets-head"><span className="st-images-label"><Icon n="refreshCw" />Usage reset</span> <span className="st-muted">{resetUsed ? "used" : "1 ready to use"}</span></div>
        {!resetUsed && <div className="st-reset-row"><span className="st-muted">No expiry</span> <button className="btn-ghost-sm" type="button" onClick={() => { if (confirm("Use your usage reset now? Your spend, AI image count and usage breakdown go back to zero, and the reset is used up.")) { setUsage(emptyUsage()); setResetUsed(true); } }}>Use now</button></div>}
        <p className="st-hint">Using it starts a fresh usage cycle now: spend, AI images and the usage breakdown go back to zero, with the same monthly budget.</p></div>
      <div className="st-ub"><div className="st-ub-title">This month, day by day</div>
        <div className="st-ub-days" role="img" aria-label="Spend per day this month">{days.map((d) => <span className="st-ub-day" key={d} title={`${d.slice(8)} · ${money(u.daily[d] || 0)}`}><span style={{ height: `${u.daily[d] ? Math.max(4, (u.daily[d] / max) * 100) : 0}%` }} /></span>)}</div>
        <div className="st-ub-axis"><span>1</span><span>{days.length}</span></div>
        <div className="st-ub-title">By model</div>{byModel.length ? byModel.map(([m, c]) => row(MODELS.find((x) => x.id === m)?.label || m, c, byModel[0][1], m)) : <div className="st-empty">Nothing yet this month.</div>}
        <div className="st-ub-title">Costliest chats</div>{byChat.length ? byChat.map((c, i) => row(c.title, c.cost, byChat[0].cost, "c" + i)) : <div className="st-empty">Nothing yet this month.</div>}</div>
      <p className="st-hint" style={{ marginTop: 12 }}>Billed per token at the chosen model's rates (pick the model and reasoning effort in the chat's model picker), including images and files you attach, and AI images you create. Prompt caching makes follow-up messages much cheaper. <a href="#/pricing" onClick={go("/pricing")}>See plans →</a></p>
    </div>
  );
}
