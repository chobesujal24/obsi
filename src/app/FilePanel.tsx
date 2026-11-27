import { useEffect, useMemo, useRef, useState } from "react";
import type { AFile } from "../lib/ai";
import { base64ToUint8, parseWorkbookBase64 } from "../lib/office";
import { Icon, Md, cx, extOf, fileIcon, fmtSize } from "./ui";

export async function downloadFile(f: AFile) {
  let url = "";
  let revoke = false;
  if (f.binary) {
    url = URL.createObjectURL(new Blob([base64ToUint8(f.binary)], { type: "application/octet-stream" }));
    revoke = true;
  } else if (f.content !== undefined) {
    url = URL.createObjectURL(new Blob([f.content], { type: "application/octet-stream" }));
    revoke = true;
  } else if (f.url) {
    if (f.url.startsWith("data:") || f.url.startsWith("blob:")) url = f.url;
    else {
      // The download attribute is ignored for cross-origin images; fetch a local blob first.
      try {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error("download failed");
        url = URL.createObjectURL(await res.blob());
        revoke = true;
      } catch {
        window.open(f.url, "_blank", "noopener,noreferrer");
        return;
      }
    }
  } else return;
  const a = document.createElement("a");
  a.href = url;
  a.download = f.path.split("/").pop() || f.path;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function downloadZip(files: AFile[], name = "obsidian-files.zip") {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const f of files) {
    if (f.binary) zip.file(f.path, base64ToUint8(f.binary));
    else if (f.content !== undefined) zip.file(f.path, f.content);
    else if (f.url) { try { zip.file(f.path, await (await fetch(f.url)).blob()); } catch { /* skip */ } }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await zip.generateAsync({ type: "blob" }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const isHtml = (p: string) => ["html", "htm", "svg"].includes(extOf(p));
const isImg = (f: AFile) => !!f.url || ["png", "jpg", "jpeg", "gif", "webp"].includes(extOf(f.path));
const isMd = (p: string) => ["md", "markdown"].includes(extOf(p));
const isCsv = (p: string) => ["csv", "tsv"].includes(extOf(p));
const isXlsx = (p: string) => ["xlsx", "xls"].includes(extOf(p));
const isPptx = (p: string) => ["pptx", "ppt"].includes(extOf(p));
const isDocx = (p: string) => ["docx", "doc"].includes(extOf(p));

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  const tab = !text.includes("\n") || text.split(/\r?\n/, 1)[0].includes("\t");
  const sep = tab ? "\t" : ",";
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); if (row.some((c) => c !== "")) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) endCell();
    else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) endRow();
  return rows.slice(0, 300);
}
const csvToMd = (t: string) => {
  const rows = parseCsv(t);
  if (!rows.length) return "";
  const safe = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br/>");
  return [`| ${rows[0].map(safe).join(" | ")} |`, `| ${rows[0].map(() => "---").join(" | ")} |`, ...rows.slice(1).map((r) => `| ${rows[0].map((_, i) => safe(r[i] ?? "")).join(" | ")} |`)].join("\n");
};

function XlsxPreview({ f }: { f: AFile }) {
  const sheets = useMemo(() => (f.binary ? parseWorkbookBase64(f.binary) : []), [f.binary]);
  const [tab, setTab] = useState(0);
  useEffect(() => setTab(0), [f.path]);
  if (!sheets.length) return <div className="fp-placeholder"><Icon n="fileSpreadsheet" /><span>Could not parse workbook.</span></div>;
  const sh = sheets[tab] || sheets[0];
  const headers = sh.rows[0] || [];
  const body = sh.rows.slice(1);
  const num = (v: unknown) => { const n = parseFloat(String(v ?? "").replace(/[$,%\s]/g, "")); return Number.isFinite(n) ? n : 0; };
  // a compact chart of the numeric columns, excluding whole-row totals so the scale stays readable
  const numCols = headers
    .map((h, ci) => ({ label: String(h || `Col ${ci + 1}`), ci, sum: body.slice(0, -1).reduce((s, r) => s + num(r[ci]), 0) }))
    .filter((c) => c.ci > 0 && !/total|sum|subtotal/i.test(c.label) && c.sum > 0);
  const maxVal = Math.max(1, ...numCols.map((c) => c.sum));
  return (
    <div className="md fp-text table-view" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {sheets.length > 1 && (
        <div className="seg sm" style={{ alignSelf: "flex-start" }}>
          {sheets.map((s, i) => <button key={s.name} className={tab === i ? "active" : undefined} onClick={() => setTab(i)}>{s.name}</button>)}
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr>{headers.map((h, i) => <th key={i}>{String(h)}</th>)}</tr></thead>
          <tbody>{body.map((r, ri) => <tr key={ri} style={ri === body.length - 1 ? { fontWeight: 700, background: "rgba(var(--stroke-rgb),.05)" } : undefined}>{headers.map((_, ci) => <td key={ci} style={ci > 0 && !isNaN(Number(r[ci])) && r[ci] !== "" ? { fontVariantNumeric: "tabular-nums" } : undefined}>{String(r[ci] ?? "")}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {numCols.length > 0 && (
        <div style={{ padding: "12px 14px", border: "1px solid var(--stroke)", borderRadius: 10, background: "var(--bg)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 11.5, color: "var(--muted)", marginBottom: 12, fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase" }}>
            <span>Column totals</span><span style={{ fontWeight: 400, letterSpacing: 0, textTransform: "none" }}>{sh.name}</span>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 120 }}>
            {numCols.slice(0, 8).map((c) => (
              <div key={c.label} style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", height: "100%", justifyContent: "flex-end", gap: 5 }}>
                <span title={c.sum.toLocaleString()} style={{ fontSize: 10.5, color: "var(--text)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{c.sum >= 1000 ? `${(c.sum / 1000).toFixed(1)}k` : c.sum.toLocaleString()}</span>
                <div title={`${c.label}: ${c.sum.toLocaleString()}`} style={{ width: "100%", maxWidth: 40, borderRadius: "4px 4px 0 0", background: "linear-gradient(to top, var(--accent-2), var(--accent))", height: `${Math.max(6, (c.sum / maxVal) * 100)}%`, opacity: 0.9, minHeight: 6 }} />
                <span style={{ fontSize: 10.5, color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{c.label.slice(0, 7)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PptxPreview({ f }: { f: AFile }) {
  const slides = f.slides || [];
  if (!slides.length && f.content) return <Md className="fp-text" text={`**Text extracted from ${f.path}**\n\n${f.content}`} />;
  if (!slides.length) return <div className="fp-placeholder"><Icon n="presentation" /><span>PowerPoint presentation ready to download.</span><a className="btn-sm" href="#" onClick={(e) => { e.preventDefault(); downloadFile(f); }}><Icon n="download" /> Download</a></div>;
  return (
    <div className="fp-pages">
      {slides.map((s, i) => {
        const dark = s.dark ?? (i === 0 || i === slides.length - 1);
        return (
          <div key={i} style={{ borderRadius: 10, overflow: "hidden", border: "1px solid var(--stroke-2)", flexShrink: 0, boxShadow: "var(--shadow)" }}>
            <div style={{ aspectRatio: "16/9", padding: "7% 8%", display: "flex", flexDirection: "column", justifyContent: "center", gap: 10, position: "relative", background: dark ? "#0d0f14" : "#f8f8fa", color: dark ? "#fff" : "#141418" }}>
              {s.stat ? (
                <>
                  <div style={{ fontSize: "clamp(28px, 4.5vw, 52px)", fontWeight: 700, letterSpacing: "-0.04em", color: dark ? "#60a5fa" : "#2563eb", lineHeight: 1 }}>{s.stat.value}</div>
                  <h4 style={{ margin: 0, fontSize: "clamp(15px, 2vw, 22px)", fontWeight: 600 }}>{s.title}</h4>
                  {s.stat.label && <p style={{ margin: 0, fontSize: 13, opacity: 0.72 }}>{s.stat.label}</p>}
                </>
              ) : (
                <>
                  <h4 style={{ margin: 0, fontSize: i === 0 ? "clamp(18px, 2.6vw, 28px)" : "clamp(15px, 2vw, 22px)", fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.15 }}>{s.title}</h4>
                  {s.subtitle && <p style={{ margin: 0, fontSize: 13.5, opacity: 0.72 }}>{s.subtitle}</p>}
                  {s.bullets && s.bullets.length > 0 && (
                    <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 13, lineHeight: 1.6, opacity: 0.9 }}>
                      {s.bullets.map((b, bi) => <li key={bi}>{b}</li>)}
                    </ul>
                  )}
                </>
              )}
              <span style={{ position: "absolute", bottom: 10, right: 14, fontSize: 11, opacity: 0.5, fontFamily: "var(--mono)" }}>{i + 1}</span>
            </div>
            {s.notes && <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--muted)", background: "var(--panel-solid)", borderTop: "1px solid var(--stroke)" }}>Speaker notes: {s.notes}</div>}
          </div>
        );
      })}
    </div>
  );
}

function DocxPreview({ f }: { f: AFile }) {
  const d = f.docSpec;
  if (!d && f.content) return <Md className="fp-text" text={`**Text extracted from ${f.path}**\n\n${f.content}`} />;
  if (!d) return <div className="fp-placeholder"><Icon n="fileText" /><span>Word document ready to download.</span><a className="btn-sm" href="#" onClick={(e) => { e.preventDefault(); downloadFile(f); }}><Icon n="download" /> Download</a></div>;
  const md = [`# ${d.title}`, d.subtitle ? `*${d.subtitle}*` : "", ...d.sections.flatMap((s) => [
    s.heading ? `${s.level === 2 ? "##" : "#"} ${s.heading}` : "",
    ...(s.paragraphs || []),
    ...(s.bullets || []).map((b) => `- ${b}`),
    s.table ? [`| ${s.table.headers.join(" | ")} |`, `| ${s.table.headers.map(() => "---").join(" | ")} |`, ...s.table.rows.map((r) => `| ${r.join(" | ")} |`)].join("\n") : "",
  ])].filter(Boolean).join("\n\n");
  return <Md className="fp-text" text={md} />;
}

export function FilePanel({ files, selected, onSelect, onClose, onResize, mobile, mountName, onSync, syncing }: { files: Record<string, AFile>; selected: string | null; onSelect: (p: string | null) => void; onClose: () => void; onResize: (px: number | null) => void; mobile: boolean; mountName?: string; onSync?: () => void; syncing?: boolean }) {
  const list = Object.values(files).sort((a, b) => a.path.localeCompare(b.path));
  const f = selected ? files[selected] : null;
  const [src, setSrc] = useState(false); const [nonce, setNonce] = useState(0); const [drag, setDrag] = useState(false); const [openW, setOpenW] = useState(true);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => setSrc(false), [selected]);
  useEffect(() => {
    if (!drag) return;
    const mv = (e: MouseEvent) => onResize(Math.max(320, Math.min(innerWidth - 420, innerWidth - e.clientX)));
    const up = () => setDrag(false);
    addEventListener("mousemove", mv); addEventListener("mouseup", up); document.body.style.userSelect = "none";
    return () => { removeEventListener("mousemove", mv); removeEventListener("mouseup", up); document.body.style.userSelect = ""; };
  }, [drag, onResize]);
  const openInNewTab = (file: AFile) => {
    if (file.url) { window.open(file.url, "_blank", "noopener"); return; }
    const u = URL.createObjectURL(new Blob([file.content || ""], { type: isHtml(file.path) ? (extOf(file.path) === "svg" ? "image/svg+xml" : "text/html") : "text/plain" }));
    window.open(u, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(u), 10000);
  };
  const previewable = !!f && (isHtml(f.path) || isMd(f.path) || isCsv(f.path)) && !f.binary;
  const uploads = list.filter((x) => x.upload), work = list.filter((x) => !x.upload);
  const item = (x: AFile) => <button key={x.path} className={cx("fp-item fp-file", { active: x.path === selected })} title={x.path} onClick={() => onSelect(x.path)}><span className="fp-icon"><Icon n={fileIcon(x.path)} /></span> <span className="fp-path">{x.path}</span></button>;
  return (
    <aside ref={ref} className={cx("file-panel", { dragging: drag, mobile, browsing: !f })}>
      <div className="fp-resize" title="Drag to resize · double-click to reset" role="separator" aria-orientation="vertical" onMouseDown={(e) => { e.preventDefault(); setDrag(true); }} onDoubleClick={() => onResize(null)} />
      <header className="fp-head">
        {f && <button className="ibtn fp-back" title="Back to files" aria-label="Back to files" onClick={() => onSelect(null)}><Icon n="arrowLeft" /></button>}
        <div className="fp-title">{f ? <><span className="fp-ficon"><Icon n={fileIcon(f.path)} /></span> <span className="fp-name">{f.path.split("/").pop()}</span> <span className="fp-size">{f.url && !f.size ? "image" : fmtSize(f.size)}</span></> : <span className="fp-name">Files</span>}</div>
        <div className="fp-actions">
          {f && <>
            {previewable && <div className="seg sm"><button title="Preview" className={!src ? "active" : undefined} onClick={() => setSrc(false)}><Icon n="eye" /></button> <button title="Source" className={src ? "active" : undefined} onClick={() => setSrc(true)}><Icon n="code" /></button></div>}
            {mountName && onSync && <button className="ibtn" title={`Sync with “${mountName}” now`} disabled={syncing} onClick={onSync}><span className={syncing ? "spin" : undefined} style={{ display: "grid" }}><Icon n="folderSync" /></span></button>}
            {isHtml(f.path) && <button className="ibtn" title="Reload" onClick={() => setNonce(nonce + 1)}><Icon n="rotateCw" /></button>}
            {!f.binary && <a className="ibtn" title="Open in new tab" href="#" onClick={(e) => { e.preventDefault(); openInNewTab(f); }}><Icon n="externalLink" /></a>}
            <a className="ibtn" title="Download" href="#" onClick={(e) => { e.preventDefault(); downloadFile(f); }}><Icon n="download" /></a>
          </>}
          <button className="ibtn" title="Close" onClick={onClose}><Icon n="x" /></button>
        </div>
      </header>
      <div className="fp-body">
        <nav className="fp-list" aria-label="Chat files">
          <button className={cx("fp-group fp-group-toggle", { open: openW })} onClick={() => setOpenW(!openW)}><span className="fp-chev"><Icon n="chevronRight" /></span> <span>{mountName ? <>Connected folder <span style={{ color: "var(--muted)", fontWeight: 400 }}>· {mountName}</span></> : "Workspace"}</span></button>
          {mountName && onSync && <button className="fp-connect" style={{ margin: "0 0 4px" }} onClick={onSync} disabled={syncing}><span className={syncing ? "spin" : undefined} style={{ display: "grid" }}><Icon n="refreshCw" /></span><span>{syncing ? "Syncing…" : "Sync with this computer"}</span></button>}
          {openW && (work.length ? work.map(item) : <div className="fp-empty">This folder is empty so far.</div>)}
          {uploads.length > 0 && <><div className="fp-group">Uploads</div>{uploads.map(item)}</>}
          {list.length > 0 && <a className="fp-zip" title="Download every file as a zip" href="#" onClick={(e) => { e.preventDefault(); downloadZip(list); }}><Icon n="fileArchive" /><span>Download all</span></a>}
        </nav>
        <div className="fp-view">
          {!f ? <div className="fp-placeholder"><Icon n="files" /><span>Select a file to preview it.</span></div>
            : isImg(f) ? <div className="fp-image checker"><img src={f.url || `data:image/${extOf(f.path)};base64,${f.binary || f.content}`} alt={f.path} /></div>
            : isXlsx(f.path) && f.binary ? <XlsxPreview f={f} />
            : isPptx(f.path) ? <PptxPreview f={f} />
            : isDocx(f.path) ? <DocxPreview f={f} />
            : !src && isHtml(f.path) ? <iframe key={nonce} className="fp-frame" title={f.path} sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock" srcDoc={extOf(f.path) === "svg" ? `<!doctype html><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff">${f.content}</body>` : f.content} />
            : !src && isMd(f.path) ? <Md className="fp-text" text={f.content || ""} />
            : !src && isCsv(f.path) ? <Md className="fp-text table-view" text={csvToMd(f.content || "")} />
            : f.content !== undefined ? <Md className="fp-text" text={f.upload && f.binary ? `**Text extracted from ${f.path}**\n\n${f.content}` : "```" + (extOf(f.path) || "text") + "\n" + f.content + "\n```"} />
            : <div className="fp-placeholder"><Icon n="file" /> <span>No preview for this file type.</span> <a className="btn-sm" href="#" onClick={(e) => { e.preventDefault(); downloadFile(f); }}><Icon n="download" /> Download</a></div>}
        </div>
      </div>
    </aside>
  );
}
