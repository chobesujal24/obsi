import { useEffect, useRef, useState, type ReactNode } from "react";
import { MODELS, EFFORTS } from "../lib/content";
import type { Block, Msg, AFile } from "../lib/ai";
import { Icon, LogoMark, Md, cx, fileIcon, fmtSize, money, safeUrl } from "./ui";
import { downloadFile } from "./FilePanel";
import { GATEWAYS, gatewayShortLabel, type GatewayId } from "../lib/gateways";
import { getProvider, PROVIDER_KEY } from "../lib/store";

const IMAGE_MODEL_LABELS: Record<string, string> = {
  flux: "FLUX",
  turbo: "FLUX turbo",
  kontext: "FLUX Kontext",
};

type ThinkB = Extract<Block, { type: "think" }>; type ToolB = Extract<Block, { type: "tool" }>; type ImageB = Extract<Block, { type: "image" }>; type QuestionB = Extract<Block, { type: "question" }>;
const TOOL_ICON: Record<string, string> = { load_capability: "sparkles", read_skill_file: "bookOpen", write_file: "filePen", read_file: "fileText", list_files: "files", create_presentation: "presentation", create_spreadsheet: "fileSpreadsheet", create_document: "fileText", run_python: "terminal", run_javascript: "terminal", web_search: "globe", web_fetch: "bookOpen", generate_image: "image", write_memory: "notebookPen", read_memory: "notebookPen", search_memory: "search", delete_memory: "trash2", search_conversation_history: "history", remember: "brain", create_theme: "palette", theme_edit: "palette", ask_user: "messageCircleQuestion" };

function Collapse({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <div className={cx("collapse", { shown })}><div className="collapse-inner">{shown && children}</div></div>;
}

function Think({ b, live }: { b: ThinkB; live?: boolean }) {
  const active = !!live && !b.done; const [open, setOpen] = useState(false); const body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (active && body.current) body.current.scrollTop = body.current.scrollHeight; }, [b.text, active]);
  return (
    <div className={cx("blk think", { open, active })}>
      <button className="think-head" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="think-icon"><Icon n="brain" /></span> <span className={cx("think-label", { shimmering: active })}>{active ? "Thinking…" : b.seconds ? `Thought for ${b.seconds}s` : "Thought for a moment"}</span> <span className="chev"><Icon n="chevronRight" /></span>
      </button>
      <Collapse shown={open}><div className="think-body" ref={body}><Md text={b.text} streaming={active} /></div></Collapse>
    </div>
  );
}

export function FileCards({ list, onOpen }: { list: AFile[]; onOpen: (p: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="file-cards">
      {list.map((f) => { const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/") + 1) : ""; return (
        <button key={f.path} className="file-card" type="button" onClick={() => onOpen(f.path)}>
          <span className="fc-icon"><Icon n={fileIcon(f.path)} /></span>
          <span className="fc-main"><span className="fc-name">{f.path.split("/").pop()}</span> <span className="fc-sub">{dir && <span className="fc-dir">{dir}</span>}{f.url ? "Image" : fmtSize(f.size)}</span></span>
          <span className="fc-open"><Icon n="chevronRight" /></span>
        </button>); })}
    </div>
  );
}

function SearchHits({ b }: { b: ToolB }) {
  const hits = (b.output || "").split(/\n\n+/).map((x) => x.split("\n")).map(([title, rawUrl]) => ({ title, url: safeUrl(rawUrl || "", "link") })).filter((x): x is { title: string; url: string } => !!x.title && !!x.url);
  const q = b.label.match(/“(.*)”/)?.[1] || b.label;
  return (
    <div className="tr-search svelte-1959dy6">
      <div className="tr-query"><Icon n="search" /><span>{q}</span><small>{hits.length} result{hits.length === 1 ? "" : "s"}</small></div>
      <ol className="tr-hits">{hits.map(({ title, url }) => { let host = url; try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep */ } return (
        <li key={url}><a href={url} target="_blank" rel="noopener noreferrer"><span className="tr-hit-site"><img alt="" loading="lazy" src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`} /> <span>{host}</span></span> <span className="tr-hit-title">{title}</span></a></li>); })}</ol>
    </div>
  );
}

function ToolDetail({ b }: { b: ToolB }) {
  const inp = b.input || {};
  const out = b.output || "";
  const failed = b.status === "error";
  if (b.name === "web_search" && !failed) return <SearchHits b={b} />;
  if (b.name === "load_capability" && !failed) return <div className="md skill-md"><Md text={out} /></div>;
  if (b.name === "write_memory") {
    const file = String(inp.file || "MEMORY.md");
    const oldText = inp.old_text ? String(inp.old_text) : "";
    const content = String(inp.content || out);
    return (
      <div className="tr-mem svelte-1959dy6">
        <div className="tr-mem-head svelte-1959dy6"><Icon n="notebookPen" /><span>{file}</span><span className="tr-fmeta svelte-1959dy6">{oldText ? "edited" : "saved"}</span></div>
        {oldText && <div className="tr-diff del md svelte-1959dy6"><Md text={oldText} /></div>}
        <div className="tr-diff add md svelte-1959dy6"><Md text={content} /></div>
        {failed && <div className="tr-note svelte-1959dy6">{out}</div>}
      </div>
    );
  }
  if (b.name === "delete_memory") {
    return (
      <div className="tr-mem svelte-1959dy6">
        <div className="tr-mem-head svelte-1959dy6"><Icon n="trash2" /><span>{String(inp.file || "MEMORY.md")}</span><span className="tr-fmeta svelte-1959dy6">deleted</span></div>
        {out && <div className="tr-note svelte-1959dy6">{out}</div>}
      </div>
    );
  }
  if (b.name === "theme_edit") {
    return (
      <div className="tr-mem svelte-1959dy6">
        <div className="tr-mem-head svelte-1959dy6"><Icon n="palette" /><span>{String(inp.name || "theme")}</span><span className="tr-fmeta svelte-1959dy6">edited</span></div>
        {inp.old_string ? <div className="tr-diff del tr-css svelte-1959dy6"><pre><code>{String(inp.old_string)}</code></pre></div> : null}
        {inp.new_string ? <div className="tr-diff add tr-css svelte-1959dy6"><pre><code>{String(inp.new_string)}</code></pre></div> : null}
        {out && <div className="tr-note svelte-1959dy6">{out}</div>}
      </div>
    );
  }
  if (["read_memory", "search_memory", "search_conversation_history"].includes(b.name) && !failed) {
    return <div className="md tr-md tr-box svelte-1959dy6"><Md text={out} /></div>;
  }
  if (b.name === "read_skill_file" && !failed) {
    return <div className="md tr-md tr-box svelte-1959dy6"><Md text={out} /></div>;
  }
  return <><div className="tool-out-label">Output</div> <pre className="tool-out">{out}</pre></>;
}

function Tool({ b, files, onOpen }: { b: ToolB; files: Record<string, AFile>; onOpen: (p: string) => void }) {
  const [open, setOpen] = useState(false);
  const running = b.status === "running", failed = b.status === "error"; const has = !!b.output || b.name === "write_memory";
  const produced = (b.files || []).map((p) => files[p]).filter((f): f is AFile => !!f && !(b.name === "generate_image"));
  return (
    <div className={cx("blk tool", { running, failed, open })}>
      <button className="tool-row" type="button" aria-expanded={has ? open : undefined} onClick={() => (has ? setOpen(!open) : produced[0] && onOpen(produced[0].path))}>
        <span className="tool-icon"><Icon n={TOOL_ICON[b.name] || "wrench"} /></span> <span className={cx("tool-label", { shimmering: running })}>{b.label}</span>
        {b.detail && <span className="tool-detail">{b.detail}</span>}
        <span className="tool-status">{running ? <span className="spin" /> : failed ? <span className="bad"><Icon n="circleX" /></span> : null}</span>
        {has && <span className="chev"><Icon n="chevronRight" /></span>}
      </button>
      <Collapse shown={open && has}>
        <div className="tool-detail-panel"><ToolDetail b={b} /></div>
      </Collapse>
      {!running && <FileCards list={produced} onOpen={onOpen} />}
    </div>
  );
}

function ImageCard({ b, onOpen, onZoom }: { b: ImageB; onOpen: (p: string) => void; onZoom: (u: string) => void }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [imgModel, setImgModel] = useState(() => getProvider().imageModel || "FLUX");
  useEffect(() => {
    const sync = () => setImgModel(getProvider().imageModel || "FLUX");
    window.addEventListener(PROVIDER_KEY, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PROVIDER_KEY, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const imgModelLabel = IMAGE_MODEL_LABELS[imgModel] || imgModel;
  const safeSrc = safeUrl(b.url, "image") || "";
  const imgSrc = retry > 0 && /^https?:/i.test(safeSrc)
    ? `${safeSrc}${safeSrc.includes("?") ? "&" : "?"}_r=${retry}`
    : safeSrc;
  useEffect(() => { setLoaded(false); setFailed(false); }, [b.url]);
  return (
    <figure className={cx("imgcard svelte-1szayj1", { done: !b.loading, loaded: !b.loading && loaded && !failed })}>
      <div className="ic-frame">
        {(b.loading || (!loaded && !failed)) && <div className="ic-canvas" aria-hidden="true"><span className="ic-blob b1" /><span className="ic-blob b2" /><span className="ic-blob b3" /> <span className="ic-grain" /></div>}
        {failed || !imgSrc ? (
          <div className="ic-fallback" role="status">
            <Icon n="image" />
            <span>Image failed to load.</span>
            {safeSrc && <button type="button" className="btn-sm" onClick={() => { setFailed(false); setLoaded(false); setRetry((r) => r + 1); }}><Icon n="rotateCw" /> Retry</button>}
          </div>
        ) : (
          <button className="ic-final-btn" type="button" aria-label={`View ${b.path} full size`} onClick={() => onZoom(imgSrc)}>
            <img className="ic-final" src={imgSrc} alt={b.prompt || b.path} onLoad={() => setLoaded(true)} onError={() => { setFailed(true); setLoaded(false); }} />
          </button>
        )}
        <div className="ic-actions">
          {!failed && imgSrc && <button type="button" title="View full size" aria-label="View full size" onClick={() => onZoom(imgSrc)}><Icon n="maximize2" /></button>}
          <button type="button" title="Show in Files" aria-label={`Show ${b.path} in Files`} onClick={() => onOpen(b.path)}><Icon n="folderOpen" /></button>
          {imgSrc && <button type="button" title="Download" aria-label={`Download ${b.path}`} onClick={() => void downloadFile({ path: b.path, url: safeSrc, size: 0, updated: Date.now() })}><Icon n="download" /></button>}
        </div>
      </div>
      <figcaption>
        {b.prompt && <button type="button" className={cx("ic-prompt", { expanded })} onClick={() => setExpanded(!expanded)}>{b.prompt}</button>}
        <span className="ic-meta"><span>{imgModelLabel}</span> <span className="ic-path">{b.path}</span></span>
      </figcaption>
    </figure>
  );
}

function QuestionCard({ b, onAnswer }: { b: QuestionB; onAnswer?: (id: string, ans: string) => void }) {
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [showOther, setShowOther] = useState<Record<string, boolean>>({});
  const done = b.answer !== undefined || b.skipped;
  const toggle = (hdr: string, lbl: string, multi?: boolean) => {
    if (done) return;
    setSel((s) => {
      const cur = s[hdr] || [];
      if (multi) return { ...s, [hdr]: cur.includes(lbl) ? cur.filter((x) => x !== lbl) : [...cur, lbl] };
      return { ...s, [hdr]: cur[0] === lbl ? [] : [lbl] };
    });
  };
  const submit = () => {
    const out = b.questions.map((q) => {
      const picks = [...(sel[q.header] || [])];
      if (other[q.header]?.trim()) picks.push(other[q.header].trim());
      return `${q.header}: ${picks.join(", ") || "(none)"}`;
    }).join("\n");
    onAnswer?.(b.id, out);
  };
  const ready = b.questions.some((q) => (sel[q.header]?.length || 0) > 0 || !!other[q.header]?.trim());
  return (
    <div className={cx("blk qcard", { live: !done, done })}>
      {b.questions.map((q) => (
        <div className="q" key={q.header}>
          <div className="q-head"><span className="q-tag">{q.header}</span>{q.multi_select && !done && <span className="q-multi">choose any</span>}</div>
          <p className="q-text">{q.question}</p>
          <div className="q-opts">
            {q.options.map((o) => {
              const on = (sel[q.header] || []).includes(o.label);
              return (
                <button key={o.label} type="button" className={cx("q-opt", { on })} disabled={done} onClick={() => toggle(q.header, o.label, q.multi_select)}>
                  <span className={cx("q-mark", { box: q.multi_select })}>{on && <Icon n="check" />}</span>
                  <span className="q-body"><span className="q-label">{o.label}</span>{o.description && <span className="q-desc">{o.description}</span>}</span>
                </button>
              );
            })}
            {!done && (showOther[q.header] ? (
              <input className="q-other" aria-label={`${q.header} custom answer`} placeholder="Your own answer…" value={other[q.header] || ""} onChange={(e) => setOther({ ...other, [q.header]: e.target.value })} autoFocus />
            ) : (
              <button type="button" className="q-opt q-other-btn" onClick={() => setShowOther({ ...showOther, [q.header]: true })}><span className="q-mark" /><span className="q-label">Something else…</span></button>
            ))}
          </div>
        </div>
      ))}
      {!done ? (
        <div className="q-actions">
          <button type="button" className="btn btn-primary q-send" disabled={!ready} onClick={submit}>Send answer</button>
          <button type="button" className="q-skip" onClick={() => onAnswer?.(b.id, "SKIP")}>Skip</button>
        </div>
      ) : (
        <div className="q-status">{b.skipped ? "Skipped by you." : b.answer}</div>
      )}
    </div>
  );
}

export function AiMessage({ m, live, files, onOpen, onZoom, onRegenerate, onPreview, onAnswer }: { m: Msg; live?: boolean; files: Record<string, AFile>; onOpen: (p: string) => void; onZoom: (u: string) => void; onRegenerate?: () => void; onPreview?: (code: string, lang: string) => void; onAnswer?: (id: string, ans: string) => void }) {
  const [copied, setCopied] = useState(false);
  const model = MODELS.find((x) => x.id === m.model)?.label || m.model; const eff = EFFORTS.find((x) => x.id === m.effort)?.label || m.effort;
  const out: ReactNode[] = []; let group: ReactNode[] = [];
  const flush = () => { if (group.length) { out.push(<div className="tool-group" key={"g" + out.length}>{group}</div>); group = []; } };
  m.blocks.forEach((b, i) => {
    if (b.type === "tool") { group.push(<Tool key={b.id} b={b} files={files} onOpen={onOpen} />); return; }
    flush();
    if (b.type === "think") out.push(<Think key={i} b={b} live={live} />);
    else if (b.type === "question") out.push(<QuestionCard key={b.id} b={b} onAnswer={onAnswer} />);
    else if (b.type === "note") out.push(<div key={i} className="blk note"><Icon n="refreshCw" /> <span>{b.text}</span></div>);
    else if (b.type === "steer") out.push(<div key={i} className="blk steer" title="Sent while ϑbsidian was working"><span className="steer-tag"><Icon n="cornerDownRight" />You, mid-reply</span> <span className="steer-text">{b.text}</span></div>);
    else if (b.type === "text") out.push(<Md key={i} text={b.text} streaming={live && i === m.blocks.length - 1} onPreview={onPreview} />);
    else if (b.type === "image") out.push(<ImageCard key={i} b={b} onOpen={onOpen} onZoom={onZoom} />);
    else if (b.type === "error") out.push(
      <div className="error-box" role="alert" key={i}><span className="error-icon"><Icon n="alertTriangle" /></span> <span className="error-text">{b.text || "Something went wrong."}</span>
        {onRegenerate && <button className="error-retry" type="button" onClick={onRegenerate}><Icon n="rotateCw" /><span>Retry</span></button>}</div>);
  });
  flush();
  const last = m.blocks[m.blocks.length - 1];
  const waiting = live && (!last || (last.type === "tool" && last.status !== "running") || (last.type === "think" && last.done));
  const safeSources = (m.sources || []).map((s) => ({ ...s, url: safeUrl(s.url, "link") })).filter((s): s is { title: string; url: string } => !!s.url);
  return (
    <div className={cx("msg ai", { streaming: live })}>
      <div className={cx("ai-mark", { live })} aria-hidden="true"><LogoMark size={28} className="ai-logo" /></div>
      <div className="ai-body">
        {out}
        {waiting && <div className="blk waiting"><span className="dots"><i /><i /><i /></span></div>}
        {!live && safeSources.length > 0 && (
          <div className="srcs" aria-label="Sources">
            {safeSources.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.url}><Icon n="externalLink" /><span className="src-lbl">{s.title}</span></a>)}
          </div>
        )}
        {!live && (() => {
          const provider = getProvider();
          const gwId = m.gateway as GatewayId | undefined;
          const gwShort = gwId ? gatewayShortLabel(gwId, provider) : "";
          const isFreeRoute = m.upstreamModel === "openrouter/free" || Boolean(m.upstreamModel?.endsWith(":free"));
          const tokenTip = m.usageMeasured === false
            ? "Tokens not reported by provider"
            : m.tokens && (m.tokens.in > 0 || m.tokens.out > 0)
              ? `${m.tokens.in.toLocaleString()} in · ${m.tokens.out.toLocaleString()} out tokens`
              : "";
          const latencyTip = [
            m.ttftMs ? `TTFT ${m.ttftMs >= 1000 ? `${(m.ttftMs / 1000).toFixed(2)}s` : `${Math.round(m.ttftMs)}ms`}` : "",
            m.latencyMs ? `Total ${m.latencyMs >= 1000 ? `${(m.latencyMs / 1000).toFixed(2)}s` : `${Math.round(m.latencyMs)}ms`}` : "",
          ].filter(Boolean).join(" · ");
          const failoverTip = m.failovers?.length
            ? `Failover path: ${m.failovers.map((g) => gatewayShortLabel(g as GatewayId, provider)).join(" → ")} → ${gwShort || "fallback"}`
            : "";
          const modelTitle = [
            `${model}${eff ? ` at ${eff} effort` : ""}`,
            m.upstreamModel ? `Upstream: ${m.upstreamModel}` : "",
            gwShort ? `Gateway: ${gwShort}` : "",
            tokenTip,
            latencyTip,
          ].filter(Boolean).join(" · ");
          const gwDisplayLong = gwId === ("custom" as GatewayId)
            ? gwShort
            : (gwId && GATEWAYS[gwId]?.label) || gwShort;
          const gatewayTitle = [
            gwShort ? `Served via ${gwDisplayLong}` : "Offline demo mode",
            m.upstreamModel ? `Model: ${m.upstreamModel}` : "",
            m.anonymous ? "Keyless / anonymous route" : "",
            isFreeRoute ? "OpenRouter :free tier" : "",
            failoverTip,
            tokenTip,
            latencyTip,
          ].filter(Boolean).join(" · ");
          const costTitle = [
            m.cost === 0 && (m.anonymous || isFreeRoute || m.mode === "demo") ? "Free ($0.00)" : "Cost of this reply",
            tokenTip,
            latencyTip,
          ].filter(Boolean).join(" · ");
          return (
            <div className="msg-actions">
              <button className="act" type="button" title={copied ? "Copied" : "Copy"} aria-label={copied ? "Copied reply" : "Copy reply"} onClick={() => { navigator.clipboard?.writeText(m.text); setCopied(true); setTimeout(() => setCopied(false), 1200); }}><Icon n={copied ? "check" : "copy"} /></button>
              {onRegenerate && <button className="act" type="button" title="Regenerate" aria-label="Regenerate reply" onClick={onRegenerate}><Icon n="rotateCw" /></button>}
              {model && <span className={cx("act-model", m.effort && `e-${m.effort}`)} title={modelTitle}><i /> {model}{eff ? ` · ${eff}` : ""}</span>}
              {(gwShort || m.upstreamModel) && (
                <span className="act-model act-gateway" title={gatewayTitle}>
                  {gwShort ? `via ${gwShort}` : ""}
                  {m.upstreamModel && <span className="act-upstream">{gwShort ? ` · ${m.upstreamModel}` : m.upstreamModel}</span>}
                </span>
              )}
              {m.mode === "demo" && <span className="act-model act-tag" title="Offline scripted reply">Demo</span>}
              {m.mode !== "demo" && m.anonymous && <span className="act-model act-tag" title="Keyless / anonymous inference">Keyless</span>}
              {isFreeRoute && <span className="act-model act-tag ok" title="OpenRouter :free model">:free</span>}
              {m.failovers && m.failovers.length > 0 && <span className="act-model act-tag warn" title={failoverTip}>Failover</span>}
              {m.cost !== undefined && <span className="act-cost" title={costTitle}>{money(m.cost)}</span>}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

export function UserMessage({ m, onEdit, onZoom, files, onOpen }: { m: Msg; onEdit?: (t: string) => void; onZoom: (u: string) => void; files?: Record<string, AFile>; onOpen?: (p: string) => void }) {
  const [edit, setEdit] = useState(false); const [t, setT] = useState(m.text); const [copied, setCopied] = useState(false); const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (edit && ta.current) { ta.current.style.height = "auto"; ta.current.style.height = ta.current.scrollHeight + "px"; } }, [edit, t]);
  const imgs = (m.attachments || []).filter((a) => a.type.startsWith("image/")), docs = (m.attachments || []).filter((a) => !a.type.startsWith("image/"));
  return (
    <div className="msg user">
      <div className="user-stack">
        {imgs.length > 0 && <div className={cx("u-images", { single: imgs.length === 1 })}>{imgs.map((a, i) => <button key={i} type="button" className="u-img" aria-label={`View ${a.name}`} onClick={() => onZoom(a.data)}><img loading="lazy" src={a.data} alt={a.name} /></button>)}</div>}
        {docs.length > 0 && (
          <div className="u-docs">
            {docs.map((a, i) => {
              const canOpen = !!onOpen && !!files?.[a.name];
              const inner = <><span className="att-icon"><Icon n={fileIcon(a.name)} /></span> <span className="att-name">{a.name}</span> <span className="att-size">{fmtSize(a.size)}</span></>;
              return canOpen
                ? <button key={i} type="button" className="att-chip" onClick={() => onOpen!(a.name)}>{inner}</button>
                : <div key={i} className="att-chip">{inner}</div>;
            })}
          </div>
        )}
        {edit ? (
          <div className="u-edit">
            <textarea ref={ta} rows={1} aria-label="Edit message" value={t} autoFocus onChange={(e) => setT(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Escape") setEdit(false);
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                setEdit(false);
                if (t.trim()) onEdit?.(t.trim());
              }
            }} />
            <div className="u-edit-bar"><button type="button" className="u-edit-cancel" onClick={() => { setEdit(false); setT(m.text); }}>Cancel</button> <button type="button" className="u-edit-send" onClick={() => { setEdit(false); if (t.trim()) onEdit?.(t.trim()); }}>Send</button></div>
          </div>
        ) : m.text ? <div className="bubble">{m.text}</div> : null}
        {!edit && (
          <div className="u-actions">
            <button className="act" type="button" title={copied ? "Copied" : "Copy"} aria-label={copied ? "Copied message" : "Copy message"} onClick={() => { navigator.clipboard?.writeText(m.text); setCopied(true); setTimeout(() => setCopied(false), 1200); }}><Icon n={copied ? "check" : "copy"} /></button>
            {onEdit && <button className="act" type="button" title="Edit message" aria-label="Edit message" onClick={() => setEdit(true)}><Icon n="pencil" /></button>}
          </div>
        )}
      </div>
    </div>
  );
}
