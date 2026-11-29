import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../lib/router";
import { MODELS, DEFAULT_MODEL, PLANS, FREE_UNVERIFIED, STARTER_ICONS, greeting, pickStarters } from "../lib/content";
import type { ScannedFile } from "../lib/mounts";
import { runAgent, runOffline, hasKey, type Msg, type AFile, type Attachment, type Block, type RunMeta } from "../lib/ai";
import { emptyMemory, normaliseMemory, type MemoryNotebook } from "../lib/memory";
import { usePersisted, takePendingPrompt, lsGet, lsSet, lsDel, ssGet, ssDel, ssSet, getProvider, PROVIDER_KEY, type User, type Provider } from "../lib/store";
import { useChatStore } from "../lib/chatStore";
import { ensurePermission, listHandles, pickFolder, saveHandle, scanFolder, supportsFolders, writeBack, type DirHandle } from "../lib/mounts";
import { getEffectiveModelInfo } from "../lib/modelCatalog";
import { gatewayShortLabel, hasUsableRoute, rankedCandidatesFor, subscribeHealth } from "../lib/gateways";
import { Icon, LogoMark, cx, cssVars, money } from "./ui";
import { Sidebar } from "./Sidebar";
import { Composer } from "./Composer";
import { AiMessage, UserMessage } from "./Messages";
import { FilePanel } from "./FilePanel";

export interface Chat { id: string; title: string; created: number; updated: number; pinned?: boolean; trashed?: number; messages: Msg[]; files: Record<string, AFile>; cost: number; mount?: string }
export interface Usage { month: string; spent: number; messages: number; images: number; tokensIn: number; tokensOut: number; daily: Record<string, number>; byModel: Record<string, number>; byChat: Record<string, { title: string; cost: number }> }
const uid = () => Math.random().toString(36).slice(2, 10);
export const monthKey = () => new Date().toISOString().slice(0, 7);
const dayKey = () => new Date().toISOString().slice(0, 10);
export const emptyUsage = (): Usage => ({ month: monthKey(), spent: 0, messages: 0, images: 0, tokensIn: 0, tokensOut: 0, daily: {}, byModel: {}, byChat: {} });
export const budgetFor = (u: Pick<User, "plan" | "verified">) => (u.verified ? PLANS.find((p) => p.id === u.plan)?.budget ?? 5 : FREE_UNVERIFIED.budget);
export const resetDate = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 1); };

export default function AppPage({ user }: { user: User }) {
  const K = (k: string) => `obsidian_${user.email}_${k}`;
  const dbKey = K("chats");
  const { chats, setChats, loaded, error: storageError, clearError, current: chatsRef } = useChatStore(dbKey);

  const [activeId, setActiveId] = useState<string | null>(null);
  const lastActiveKey = K("last_active");
  useEffect(() => {
    if (!loaded) return;
    const id = ssGet("obsidian_open_chat");
    if (id) ssDel("obsidian_open_chat");
    const saved = id || lsGet(lastActiveKey);
    const match = saved && chatsRef.current.find((c) => c.id === saved);
    if (match) {
      setActiveId(match.id);
      // Reopen the files panel for the restored chat so the conversation and
      // its artifacts come back together (like on a fresh boot).
      const files = Object.keys(match.files || {});
      if (files.length) { setSel(files[0]); setPanel(true); }
    }
  }, [loaded, lastActiveKey, chatsRef]);
  useEffect(() => { if (loaded) { if (activeId) lsSet(lastActiveKey, activeId); else lsDel(lastActiveKey); } }, [activeId, loaded, lastActiveKey]);

  const [rawMemory, setMemory] = usePersisted<MemoryNotebook | string[]>(K("memory"), emptyMemory());
  const memory = useMemo(() => normaliseMemory(rawMemory), [rawMemory]);
  const [usage, setUsage] = usePersisted<Usage>(K("usage"), emptyUsage());
  const [model, setModel] = usePersisted<string>("obsidian:model", DEFAULT_MODEL);
  const [effort, setEffort] = usePersisted<string>("obsidian:effort", "medium");
  const [panelW, setPanelW] = usePersisted<number | null>("obsidian:panel-w", null);
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 860px)").matches);
  const [collapsed, setCollapsed] = useState(mobile);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [live, setLive] = useState<{ chatId: string; msg: Msg } | null>(null);
  const [unread, setUnread] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState(false); const [sel, setSel] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [pending, setPending] = useState<string | undefined>(); const [dropped, setDropped] = useState<File[] | null>(null); const [dropping, setDropping] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const [welcomeKey, setWelcomeKey] = useState(0); const [atBottom, setAtBottom] = useState(true);
  const [provider, setProviderState] = useState<Provider>(() => getProvider());
  const [, setHealthTick] = useState(0);
  const abort = useRef<AbortController | null>(null); const scroller = useRef<HTMLDivElement>(null); const mounts = useRef(new Map<string, DirHandle>());
  const steerQueue = useRef<string[]>([]);
  const waiters = useRef(new Map<string, (ans: string) => void>());
  const activeRef = useRef(activeId); activeRef.current = activeId;
  const toastTimer = useRef<number | null>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);

  const active = chats.find((c) => c.id === activeId) || null;
  const readOnly = !!active?.trashed;
  const visible = chats.filter((c) => !c.trashed);
  const budget = budgetFor(user); const spent = usage.month === monthKey() ? usage.spent : 0; const pct = (spent / budget) * 100;
  const sent = chats.reduce((n, c) => n + c.messages.filter((m) => m.role === "user").length, 0);
  const left = user.verified ? Infinity : Math.max(0, FREE_UNVERIFIED.max_messages - sent);
  const hello = useMemo(() => greeting(user.share_username === false ? "" : user.username), [welcomeKey, user.username, user.share_username]); // eslint-disable-line react-hooks/exhaustive-deps
  const starters = useMemo(() => pickStarters(), [welcomeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const say = useCallback((msg: string, undo?: () => void) => {
    if (toastTimer.current !== null) clearTimeout(toastTimer.current);
    setToast({ msg, undo });
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast((t) => (t?.msg === msg ? null : t));
    }, undo ? 6000 : 3000);
  }, []);
  useEffect(() => () => { if (toastTimer.current !== null) clearTimeout(toastTimer.current); }, []);

  useEffect(() => {
    const dlg = lightboxRef.current;
    if (!dlg) return;
    if (zoom && !dlg.open) dlg.showModal();
    else if (!zoom && dlg.open) dlg.close();
  }, [zoom]);

  useEffect(() => {
    const syncProvider = () => setProviderState(getProvider());
    window.addEventListener(PROVIDER_KEY, syncProvider);
    window.addEventListener("storage", syncProvider);
    const unsubHealth = subscribeHealth(() => setHealthTick((t) => t + 1));
    return () => {
      window.removeEventListener(PROVIDER_KEY, syncProvider);
      window.removeEventListener("storage", syncProvider);
      unsubHealth();
    };
  }, []);
  useEffect(() => { const mq = matchMedia("(max-width: 860px)"); const f = () => { setMobile(mq.matches); if (mq.matches) setCollapsed(true); }; mq.addEventListener("change", f); return () => mq.removeEventListener("change", f); }, []);
  useEffect(() => { if (usage.month !== monthKey()) setUsage(emptyUsage()); }, [usage.month, setUsage]);
  useEffect(() => {
    const selected = MODELS.find((m) => m.id === model);
    if (selected?.min_plan === "plus" && user.plan !== "plus" && user.plan !== "ultra" && !hasKey()) setModel(DEFAULT_MODEL);
  }, [model, user.plan, provider, setModel]);
  useEffect(() => { const p = takePendingPrompt(); if (p) setPending(p); }, []);
  // Re-link folders that were connected before a reload (the browser asks for permission again).
  useEffect(() => {
    let alive = true;
    (async () => {
      const saved = await listHandles();
      if (!alive || !saved.length) return;
      let n = 0;
      for (const [chatId, h] of saved) { mounts.current.set(chatId, h); n++; }
      say(`${n} connected folder${n === 1 ? "" : "s"} remembered · use Sync in the files panel to refresh`);
    })();
    return () => { alive = false; };
  }, [say]);
  useEffect(() => { document.title = active ? `${active.title} · ϑbsidian` : "ϑbsidian"; }, [active?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = scroller.current; if (el && atBottom) el.scrollTop = el.scrollHeight; }, [active?.messages.length, live, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const newChat = useCallback(() => { setActiveId(null); setPanel(false); setSel(null); setWelcomeKey((k) => k + 1); if (mobile) setCollapsed(true); }, [mobile]);
  const newChatRef = useRef(newChat); newChatRef.current = newChat;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") { e.preventDefault(); newChatRef.current(); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === "b") { e.preventDefault(); setCollapsed((c) => !c); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  const patch = useCallback((id: string, fn: (c: Chat) => Chat) => setChats((cs) => cs.map((c) => (c.id === id ? fn(c) : c))), [setChats]);

  /* ───── run a reply ───── */
  const run = useCallback(async (chatId: string, history: Msg[]) => {
    const chat = chatsRef.current.find((c) => c.id === chatId);
    if (!chat) return;
    const ac = new AbortController(); abort.current = ac; setBusyId(chatId); setAtBottom(true);
    const files: Record<string, AFile> = { ...chat.files };
    const base: Msg = { id: uid(), role: "assistant", blocks: [], text: "", at: Date.now(), model, effort, partial: true };
    setLive({ chatId, msg: base });
    steerQueue.current = [];
    let lastBlocks: Block[] = [];
    let lastMeta: RunMeta | undefined;
    const searchHistory = (query: string) => {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits: string[] = [];
      for (const c of chatsRef.current) {
        if (c.trashed || c.id === chatId) continue;
        const m = c.messages.find((msg) => terms.some((t) => msg.text.toLowerCase().includes(t)));
        if (m || terms.some((t) => c.title.toLowerCase().includes(t))) {
          hits.push(`- **${c.title}**: ${(m?.text || "").replace(/\s+/g, " ").slice(0, 140)}`);
        }
        if (hits.length >= 6) break;
      }
      return hits.length ? hits.join("\n") : `No past conversations matched “${query}”.`;
    };
    const ctx = {
      files, memory, model, effort, signal: ac.signal,
      onUpdate: (blocks: Block[], text: string, meta?: RunMeta) => {
        lastBlocks = blocks;
        if (meta) lastMeta = meta;
        const m = meta ?? lastMeta;
        setLive({ chatId, msg: { ...base, ...(m || {}), blocks, text } });
      },
      onAsk: (qid: string) => new Promise<string>((res) => { waiters.current.set(qid, res); ac.signal.addEventListener("abort", () => res("SKIP"), { once: true }); }),
      drainSteer: () => { const q = [...steerQueue.current]; steerQueue.current = []; return q; },
      onFile: (f: AFile) => {
        patch(chatId, (c) => ({ ...c, files: { ...c.files, [f.path]: f } }));
        if (activeRef.current === chatId) { setSel(f.path); setPanel(true); }
        const mm = /^mounts\/([^/]+)\/(.+)$/.exec(f.path); const h = mm && mounts.current.get(chatId);
        if (mm && h && f.content !== undefined) (async () => { try { await writeBack(h, f.path, f.content!); } catch { say("Could not write that file back to the folder."); } })();
      },
      onMemoryChange: (next: MemoryNotebook) => setMemory(next),
      searchHistory,
    };
    const recordUsage = (costVal: number, tokIn: number, tokOut: number, imgs: number) => {
      if (!costVal && !tokIn && !tokOut && !imgs) return;
      setUsage((u) => ({
        ...u,
        month: monthKey(),
        spent: u.spent + costVal,
        messages: u.messages + 1,
        images: u.images + imgs,
        tokensIn: (u.tokensIn || 0) + tokIn,
        tokensOut: (u.tokensOut || 0) + tokOut,
        daily: { ...u.daily, [dayKey()]: (u.daily[dayKey()] || 0) + costVal },
        byModel: { ...u.byModel, [model]: (u.byModel[model] || 0) + costVal },
        byChat: { ...u.byChat, [chatId]: { title: chat.title, cost: (u.byChat[chatId]?.cost || 0) + costVal } },
      }));
    };
    let final: Msg;
    try {
      const currentProvider = getProvider();
      const canRunLive = !currentProvider.demoOnly && hasUsableRoute(model, currentProvider);
      const r = await (canRunLive ? runAgent(history, ctx) : runOffline(history, ctx));
      if (r.failovers && r.failovers.length) {
        const gwLabel = r.gateway ? gatewayShortLabel(r.gateway, currentProvider) : "a fallback gateway";
        say(`Failover: reply routed via ${gwLabel}`);
      }
      final = {
        ...base,
        blocks: r.blocks,
        text: r.text,
        cost: r.cost,
        tokens: r.tokens,
        sources: r.sources,
        gateway: r.gateway,
        upstreamModel: r.upstreamModel,
        failovers: r.failovers,
        anonymous: r.anonymous,
        usageMeasured: r.usageMeasured,
        ttftMs: r.ttftMs,
        latencyMs: r.latencyMs,
        mode: r.mode,
        contextTokens: r.contextTokens,
        contextWindow: r.contextWindow,
        partial: false,
      };
      const imgs = r.blocks.filter((b) => b.type === "image").length;
      recordUsage(r.cost, r.tokens.in, r.tokens.out, imgs);
    } catch (e) {
      const kept = lastBlocks.map((b) => (b.type === "tool" && b.status === "running" ? { ...b, status: "error" as const } : b.type === "think" ? { ...b, done: true } : b));
      const partialCost = lastMeta?.cost || 0;
      const partialTok = lastMeta?.tokens || { in: 0, out: 0 };
      const imgs = kept.filter((b) => b.type === "image").length;
      recordUsage(partialCost, partialTok.in, partialTok.out, imgs);
      const recoveredSources: { title: string; url: string }[] = [];
      for (const b of kept) {
        if (b.type === "tool" && b.name === "web_search" && b.status === "done" && b.output) {
          for (const l of b.output.matchAll(/^\d+\. (.+)\n\s+(https?:\S+)/gm)) {
            if (recoveredSources.length < 8 && !recoveredSources.some((s) => s.url === l[2])) {
              recoveredSources.push({ title: l[1], url: l[2] });
            }
          }
        }
      }
      final = {
        ...base,
        blocks: ac.signal.aborted ? kept : [...kept, { type: "error", text: e instanceof Error ? e.message : String(e) }],
        text: kept.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n\n"),
        cost: partialCost || undefined,
        tokens: partialTok.in || partialTok.out ? partialTok : undefined,
        gateway: lastMeta?.gateway,
        upstreamModel: lastMeta?.upstreamModel,
        failovers: lastMeta?.failovers,
        anonymous: lastMeta?.anonymous,
        usageMeasured: lastMeta?.usageMeasured,
        ttftMs: lastMeta?.ttftMs,
        latencyMs: lastMeta?.latencyMs,
        mode: lastMeta?.mode,
        contextTokens: lastMeta?.contextTokens,
        contextWindow: lastMeta?.contextWindow,
        ...(recoveredSources.length ? { sources: recoveredSources } : {}),
        partial: false,
      };
    }
    setLive(null); setBusyId(null);
    patch(chatId, (c) => ({ ...c, messages: [...c.messages, final], updated: Date.now(), cost: c.cost + (final.cost || 0) }));
    if (activeRef.current !== chatId) setUnread((s) => new Set(s).add(chatId));
    if (!ac.signal.aborted && document.hidden && lsGet("obsidian_notify") === "true" && "Notification" in window && Notification.permission === "granted") new Notification("Reply ready", { body: chat.title });
  }, [chatsRef, model, effort, memory, patch, say, setMemory, setUsage]);

  const send = useCallback((text: string, atts: Attachment[]) => {
    if (busyId) return;
    if (left <= 0) { say("Verify your email to keep chatting."); return; }
    const userMsg: Msg = { id: uid(), role: "user", blocks: [], text, attachments: atts.length ? atts : undefined, at: Date.now() };
    const uploads: Record<string, AFile> = {}; for (const a of atts) if (!a.type.startsWith("image/")) uploads[a.name] = { path: a.name, content: a.data, binary: a.raw, size: a.size, updated: Date.now(), upload: true };
    let id = activeId; const existing = id ? chatsRef.current.find((c) => c.id === id && !c.trashed) : undefined; let history: Msg[];
    const liveCount = chatsRef.current.filter((c) => !c.trashed).length;
    if (!existing && !user.verified && liveCount >= FREE_UNVERIFIED.max_chats) {
      say(`Verify your email to create more than ${FREE_UNVERIFIED.max_chats} chat.`);
      navigate("/verify");
      return;
    }
    if (!existing) {
      id = uid(); const chat: Chat = { id, title: (text || atts[0]?.name || "New chat").replace(/\s+/g, " ").slice(0, 60), created: Date.now(), updated: Date.now(), messages: [userMsg], files: uploads, cost: 0 };
      setChats((cs) => [chat, ...cs]); setActiveId(id); activeRef.current = id; history = [userMsg];
    } else { history = [...existing.messages, userMsg]; patch(id!, (c) => ({ ...c, messages: history, files: { ...c.files, ...uploads }, updated: Date.now() })); }
    setPending(undefined); if (mobile) setCollapsed(true);
    run(id!, history);
  }, [activeId, busyId, chatsRef, left, mobile, patch, run, say, setChats, user.verified]);

  const redo = (chatId: string, history: Msg[]) => { if (busyId) return; patch(chatId, (c) => ({ ...c, messages: history })); run(chatId, history); };

  /* ───── connect a folder (browser File System Access API) ───── */
  const mergeFolder = (id: string, files: ScannedFile[]) => patch(id, (c) => ({ ...c, files: { ...c.files, ...Object.fromEntries(files.map((f) => [f.path, f as AFile])) } }));
  const connectFolder = async () => {
    if (!supportsFolders()) return say("Connecting folders needs desktop Chrome, Edge, Brave or Opera.");
    const dir = await pickFolder(); if (!dir) return;
    say(`Reading “${dir.name}”…`);
    const scan = await scanFolder(dir);
    let id = activeId && chatsRef.current.find((c) => c.id === activeId && !c.trashed) ? activeId : null;
    const liveCount = chatsRef.current.filter((c) => !c.trashed).length;
    if (!id && !user.verified && liveCount >= FREE_UNVERIFIED.max_chats) { say(`Verify your email to create more than ${FREE_UNVERIFIED.max_chats} chat.`); navigate("/verify"); return; }
    const first: Msg = { id: uid(), role: "user", blocks: [], text: `I've connected my folder “${dir.name}” (mounts/${dir.name}/). It has ${scan.files.length} readable files.`, at: Date.now() };
    let history: Msg[];
    if (!id) {
      id = uid(); const chat: Chat = { id, title: dir.name, created: Date.now(), updated: Date.now(), messages: [first], files: {}, cost: 0, mount: dir.name };
      setChats((cs) => [chat, ...cs]); setActiveId(id); activeRef.current = id; history = [first];
    } else {
      const c = chatsRef.current.find((x) => x.id === id);
      if (!c) return;
      history = [...c.messages, first];
      patch(id, (x) => ({ ...x, messages: history, mount: dir.name }));
    }
    mounts.current.set(id, dir); saveHandle(id, dir);
    mergeFolder(id, scan.files);
    if (scan.files.length) { setSel(scan.files[0].path); setPanel(true); }
    say(`Connected “${dir.name}” — ${scan.files.length} files synced${scan.skipped ? `, ${scan.skipped} skipped` : ""}${scan.truncated ? " (first 400)" : ""}. The sandbox runs in this browser, not on your OS.`);
    if (!busyId && left > 0) run(id, history);
  };
  const syncFolder = async () => {
    if (!active?.mount) return;
    const h = mounts.current.get(active.id); if (!h) return say("Click “Connect folder” to re-link this folder.");
    if (!(await ensurePermission(h))) return say("Permission to read that folder was declined.");
    setSyncing(true); const scan = await scanFolder(h); mergeFolder(active.id, scan.files); setSyncing(false);
    say(`Synced “${active.mount}” — ${scan.files.length} files checked${scan.skipped ? `, ${scan.skipped} skipped` : ""}`);
  };

  /* ───── chat list ───── */
  const openChat = (id: string) => { setActiveId(id); setPanel(false); setSel(null); setAtBottom(true); setUnread((s) => { const n = new Set(s); n.delete(id); return n; }); if (mobile) setCollapsed(true); };
  const trash = (id: string) => { const c = chatsRef.current.find((x) => x.id === id); if (!c) return; if (busyId === id) abort.current?.abort(); patch(id, (x) => ({ ...x, trashed: Date.now(), pinned: false })); if (activeId === id) newChat(); say(`“${c.title.slice(0, 40)}” moved to Trash`, () => { patch(id, (x) => ({ ...x, trashed: undefined })); say("Chat restored"); }); };
  const restoreChat = (id: string) => { patch(id, (x) => ({ ...x, trashed: undefined })); say("Chat restored"); };
  const reorder = (from: string, to: string) => setChats((cs) => { const a = [...cs]; const i = a.findIndex((c) => c.id === from), j = a.findIndex((c) => c.id === to); if (i < 0 || j < 0) return cs; const [m] = a.splice(i, 1); a.splice(j, 0, m); return a; });

  const files = active?.files || {}; const fileCount = Object.keys(files).length;
  const lastAi = active
    ? [...active.messages].reverse().find((m) => m.role === "assistant" && (m.tokens !== undefined || m.contextTokens !== undefined || m.usageMeasured !== undefined))
    : undefined;
  const hasAiReply = active ? active.messages.some((m) => m.role === "assistant") : false;
  const mdl = MODELS.find((m) => m.id === model) ?? MODELS[0];
  const activeCandidate = rankedCandidatesFor(mdl.id, provider, mdl.openrouter, provider.map[mdl.id])[0];
  const liveInfo = activeCandidate
    ? getEffectiveModelInfo(activeCandidate.model, activeCandidate.gateway, { anonymous: activeCandidate.anonymous, provider })
    : getEffectiveModelInfo(mdl.id, "openrouter", { provider });
  const ctx = {
    tokens: lastAi?.contextTokens ?? (lastAi?.tokens ? lastAi.tokens.in + lastAi.tokens.out : 0),
    window: lastAi?.contextWindow ?? liveInfo?.context ?? mdl.window,
    cost: active?.cost || 0,
    measured: lastAi ? (lastAi.usageMeasured ?? Boolean(lastAi.tokens && (lastAi.tokens.in > 0 || lastAi.tokens.out > 0))) : false,
    hasReply: hasAiReply,
  };
  const explicitKey = hasKey();
  const liveRouting = !provider.demoOnly && hasUsableRoute(model, provider);
  const busyHere = !!busyId && busyId === activeId;
  const openFile = (p: string) => { setSel(p); setPanel(true); };
  const preview = (code: string, lang: string) => { if (!active) return; const path = lang === "svg" ? "preview.svg" : "preview.html"; patch(active.id, (c) => ({ ...c, files: { ...c.files, [path]: { path, content: code, size: code.length, updated: Date.now() } } })); openFile(path); };
  const guide = useCallback((t: string) => { steerQueue.current.push(t); say("Sent to ϑbsidian for the next step"); }, [say]);
  const answerQuestion = useCallback((qid: string, ans: string) => { const fn = waiters.current.get(qid); if (fn) { waiters.current.delete(qid); fn(ans); } }, []);
  const composer = (welcome: boolean) => <Composer key={welcome ? "w" + welcomeKey : active?.id} onSend={send} onGuide={guide} busy={busyHere} onStop={() => abort.current?.abort()} initial={welcome ? pending : undefined} autoFocus={!mobile}
    dropped={dropped} onDroppedTaken={() => setDropped(null)} model={model} setModel={setModel} effort={effort} setEffort={setEffort} plan={user.plan} onConnectFolder={connectFolder} ctx={ctx} />;
  const resetIn = Math.max(1, Math.ceil((+resetDate() - Date.now()) / 86400000));

  if (!loaded) return (
    <div className="app" style={{ display: "grid", placeItems: "center", height: "100%", background: "var(--bg)" }}>
      <span className="spin" style={{ width: 20, height: 20 }} />
    </div>
  );

  return (
    <>
      <div className="bg" aria-hidden="true" />
      <div className={cx("chat-app", { "sb-collapsed": collapsed, "panel-open": panel && !!active, mobile })} style={panelW ? cssVars({ "--panel-w": `${panelW}px` }) : undefined}>
        <Sidebar user={user} chats={visible} current={activeId} collapsed={collapsed} busyId={busyId} unread={unread}
          spendLine={`${money(spent)} of $${budget}`} spendPct={pct} resetsHint={user.verified ? `resets in ${resetIn}d` : "unverified"} usageTitle={`${(usage.tokensIn || 0).toLocaleString()} in · ${(usage.tokensOut || 0).toLocaleString()} out this month`}
          onCollapse={() => setCollapsed(true)} onNew={newChat} onOpen={openChat} onRename={(id, t) => patch(id, (c) => ({ ...c, title: t }))} onTogglePin={(id) => patch(id, (c) => ({ ...c, pinned: !c.pinned }))} onDelete={trash} onReorder={reorder} />
        {mobile && !collapsed && <button type="button" className="scrim" aria-label="Close sidebar" onClick={() => setCollapsed(true)} />}
        <main className="chat-main"
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
          onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDropping(false); if (busyId) say("Attachments can be sent once the reply finishes."); else setDropped([...e.dataTransfer.files]); }}>
          <header className="chat-top">
            <div className="ct-left">
              {collapsed && <><button type="button" className="ibtn" title="Open sidebar (⌘B)" aria-label="Open sidebar" onClick={() => setCollapsed(false)}><Icon n="panelLeft" /></button> <button type="button" className="ibtn" title="New chat (⌘⇧O)" aria-label="New chat" onClick={newChat}><Icon n="messageSquarePlus" /></button></>}
              {active && <div className="ct-title">{active.title}</div>}
              {active?.trashed && <span className="ct-badge"><Icon n="trash2" />In Trash</span>}
              {active?.mount && (
                <button
                  type="button"
                  className="ct-device"
                  title={`Open files for mounts/${active.mount}/`}
                  aria-label={`Open connected folder ${active.mount}`}
                  onClick={() => { if (!sel && fileCount) setSel(Object.keys(files)[0]); setPanel(true); }}
                >
                  <i className="dot" /><Icon n="laptop" /><span className="ct-dev-name">Connected folder</span> <span className="ct-dev-dir">{active.mount}</span>
                </button>
              )}
            </div>
            <div className="ct-right">
              {active && fileCount > 0 && <button type="button" className={cx("ibtn", { on: panel })} title="Workspace files" aria-label="Workspace files" aria-pressed={panel} onClick={() => setPanel(!panel)}><Icon n="panelRight" /></button>}
            </div>
          </header>

          {!active ? (
            <section className="welcome">
              <div className="welcome-inner">
                <div className="welcome-mark" aria-hidden="true"><LogoMark size={56} className="welcome-logo" /></div>
                <h1 className="welcome-title">{hello}</h1>
                {!user.verified && <div className="welcome-verify">Unverified accounts get {FREE_UNVERIFIED.max_chats} chat and {FREE_UNVERIFIED.max_messages} messages until you <button type="button" onClick={() => navigate("/verify")}>verify your email</button>.</div>}
                <div className="welcome-composer">{composer(true)}</div>
                <div className="starters">{starters.map((s) => <button key={s.text} type="button" className="starter" onClick={() => send(s.text, [])}><span className="starter-icon"><Icon n={STARTER_ICONS[s.cat] || "sparkles"} /></span> <span>{s.text}</span></button>)}</div>
                {liveRouting && !explicitKey && (
                  <div className="welcome-version">
                    <span className="clone-note">
                      Free Keyless Mode active · Add an OpenRouter or OVHcloud key in{" "}
                      <a href="#/account" style={{ textDecoration: "underline" }} onClick={(e) => { e.preventDefault(); ssSet("obsidian_section", "provider"); navigate("/account"); }}>
                        Settings → Model provider
                      </a>{" "}
                      for frontier models and higher limits
                    </span>
                  </div>
                )}
                {!liveRouting && (
                  <div className="welcome-version">
                    <span className="clone-note">
                      Demo mode (offline scripted){provider.demoOnly ? " · Demo-only mode enabled in " : " · No active route — configure one in "}
                      <a href="#/account" style={{ textDecoration: "underline" }} onClick={(e) => { e.preventDefault(); ssSet("obsidian_section", "provider"); navigate("/account"); }}>
                        Settings → Model provider
                      </a>
                      .
                    </span>
                  </div>
                )}
              </div>
            </section>
          ) : (<>
            <div className="chat-scroll" ref={scroller} onScroll={(e) => { const el = e.currentTarget; setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80); }}>
              <div className="chat-col">
                {readOnly && <div className="trash-banner"><span className="tb-icon"><Icon n="trash2" /></span> <div className="tb-text"><strong>This chat is in the Trash.</strong><span>Restore it to keep chatting. Files and messages are read-only.</span></div> <button type="button" className="btn btn-primary tb-btn" onClick={() => restoreChat(active.id)}><Icon n="undo2" />Restore</button></div>}
                {active.messages.map((m, i) => m.role === "user"
                  ? <UserMessage key={m.id} m={m} files={files} onOpen={openFile} onZoom={setZoom} onEdit={!busyId && !readOnly ? (t) => redo(active.id, [...active.messages.slice(0, i), { ...m, text: t }]) : undefined} />
                  : <AiMessage key={m.id} m={m} files={files} onOpen={openFile} onZoom={setZoom} onPreview={preview} onRegenerate={!busyId && !readOnly ? () => redo(active.id, active.messages.slice(0, i)) : undefined} />)}
                {live && live.chatId === active.id && <AiMessage m={live.msg} live files={files} onOpen={openFile} onZoom={setZoom} onAnswer={answerQuestion} />}
                {!busyHere && !readOnly && active.messages[active.messages.length - 1]?.role === "user" && left > 0 && (
                  <div className="msg-actions always"><div className="error-box" role="alert"><span className="error-icon"><Icon n="alertTriangle" /></span> <span className="error-text">This message didn't get a reply.</span> <button className="error-retry" type="button" onClick={() => run(active.id, active.messages)}><Icon n="rotateCw" /><span>Retry</span></button></div></div>)}
                {left <= 0 && <div className="trash-banner verify-banner"><span className="tb-icon"><Icon n="mail" /></span> <div className="tb-text"><strong>Verify your email to keep chatting.</strong> <span>Unverified accounts get {FREE_UNVERIFIED.max_chats} chat and {FREE_UNVERIFIED.max_messages} messages. We sent a link to {user.email}.</span></div> <button type="button" className="btn btn-primary tb-btn" onClick={() => navigate("/verify")}>Verify now</button></div>}
                <div className="chat-end" />
              </div>
            </div>
            <div className="dock">
              {!atBottom && <button type="button" className="to-bottom" aria-label="Scroll to bottom" onClick={() => { setAtBottom(true); scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }}><Icon n="arrowDown" /></button>}
              {!readOnly && composer(false)}
              {!readOnly && !user.verified && left > 0
                ? <div className="dock-hint verify-hint"><strong>{left} message{left === 1 ? "" : "s"} left</strong> until you verify your email · <button type="button" onClick={() => navigate("/verify")}>verify now</button></div>
                : !readOnly ? <div className="dock-hint">ϑbsidian can make mistakes — check important info. <a href="#/terms">Terms</a> · <a href="#/privacy">Privacy</a></div> : null}
            </div>
          </>)}
        </main>
        {panel && active && <FilePanel files={files} selected={sel} onSelect={setSel} onClose={() => setPanel(false)} onResize={setPanelW} mobile={mobile} mountName={active.mount} onSync={active.mount ? syncFolder : undefined} syncing={syncing} />}
        {dropping && <div className="drop-overlay" aria-hidden="true"><div className="drop-card"><span className="drop-icon"><Icon n="paperclip" /></span> <div><strong>Drop files to attach</strong><small>Images, PDFs, docs, spreadsheets, code…</small></div></div></div>}
        {(toast || storageError) && (
          <div className="toast" role={storageError ? "alert" : "status"}>
            <span>{storageError || toast?.msg}</span>
            {toast?.undo && !storageError && <button type="button" onClick={() => { toast.undo!(); }}>Undo</button>}
            {storageError && <button type="button" className="toast-close" aria-label="Dismiss storage warning" onClick={clearError}>Dismiss</button>}
          </div>
        )}
        <dialog
          ref={lightboxRef}
          className="lightbox"
          closedby="any"
          aria-label="Image preview"
          onClose={() => setZoom(null)}
          onClick={(e) => { if (e.target === e.currentTarget) setZoom(null); }}
        >
          <button type="button" className="lightbox-close" aria-label="Close preview" onClick={() => setZoom(null)}><Icon n="x" /></button>
          {zoom && <img alt="Attachment preview" src={zoom} onClick={() => setZoom(null)} />}
        </dialog>
      </div>
    </>
  );
}
