import { useEffect, useId, useRef, useState } from "react";
import type { Attachment } from "../lib/ai";
import { Icon, cx, fileIcon, fmtSize, money } from "./ui";
import { ModelPicker } from "./ModelPicker";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";

/* ───────── context ring ───────── */
export function CtxRing({ tokens, window: win, cost, measured, hasReply, live }: { tokens: number; window: number; cost: number; measured: boolean; hasReply?: boolean; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const safeWin = Math.max(1, win || 1);
  const p = Math.min(1, Math.max(0, tokens) / safeWin);
  const c = 2 * Math.PI * 7;
  const compactAt = Math.round(safeWin * 0.8);
  const winLabel = safeWin >= 1e6 ? `${Number((safeWin / 1e6).toFixed(2))}M` : `${Math.round(safeWin / 1e3)}k`;
  const notReported = !measured && hasReply !== false;
  return (
    <span
      className="ctx-ring svelte-1ldacjb"
      role="group"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}
    >
      <button
        type="button"
        className={cx("ctx-btn", { warm: measured && p > 0.6, hot: measured && p > 0.85, live })}
        aria-label={measured
          ? `Context ${Math.round(p * 100)}% full: ${tokens.toLocaleString()} of ${safeWin.toLocaleString()} tokens. Chat cost ${money(cost)}.`
          : notReported
            ? `Usage not reported by this provider (${winLabel}-token window). Chat cost ${money(cost)}.`
            : `Context size appears after the next reply. Chat cost ${money(cost)}.`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={() => setOpen(!open)}
        onBlur={() => setOpen(false)}
      >
        <svg viewBox="0 0 18 18" aria-hidden="true"><circle className="ctx-track" cx="9" cy="9" r="7" />{measured && <circle className="ctx-arc" cx="9" cy="9" r="7" strokeDasharray={`${Math.max(0.8, c * p)} ${c}`} transform="rotate(-90 9 9)" />}</svg>
      </button>
      {open && (
        <div id={tipId} className="ctx-pop" role="tooltip">
          <div className="ctx-row ctx-head"><span>Context</span> <b>{measured ? `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%` : notReported ? "Unreported" : "—"}</b></div>
          {measured ? (<>
            <div className="ctx-bar"><span style={{ width: `${Math.max(1, p * 100)}%` }} /></div>
            <div className="ctx-row"><span>Tokens in context</span><b>{tokens.toLocaleString()}</b></div>
            <div className="ctx-row"><span>Compacts at</span><b>{compactAt.toLocaleString()}</b></div>
            <div className="ctx-row"><span>Window</span><b>{winLabel}-token window</b></div>
          </>) : (
            <>
              <p className="ctx-note">{notReported ? "Usage not reported by this provider." : "Measured after the next reply."}</p>
              <div className="ctx-row"><span>Window</span><b>{winLabel}-token window</b></div>
            </>
          )}
          <p className="ctx-note">Near the limit, older messages are trimmed to fit the model's context window.</p>
          <div className="ctx-sep" />
          <div className="ctx-row ctx-head"><span>Chat cost</span><b>{money(cost)}</b></div>
          <p className="ctx-note">Every reply in this chat, including compacted and regenerated ones.</p>
        </div>
      )}
    </span>
  );
}

/* ───────── composer ───────── */
const MAX_MB = 20;
const bytesToBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};
async function extractPdf(buf: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, 40); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(`=== Page ${n} ===\n` + content.items.map((i) => ("str" in i ? i.str : "")).join(" ").replace(/\s+/g, " ").trim());
    }
    return pages.join("\n\n");
  } finally {
    await doc.destroy();
  }
}
async function extractOfficeXml(buf: ArrayBuffer, kind: "docx" | "pptx"): Promise<string> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  const parser = new DOMParser();
  const names = Object.keys(zip.files).filter((n) => kind === "docx"
    ? /^word\/(document|footnotes|endnotes|header\d+|footer\d+)\.xml$/.test(n)
    : /^ppt\/slides\/slide\d+\.xml$/.test(n) || /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const out: string[] = [];
  for (const name of names) {
    const xml = await zip.file(name)!.async("string");
    const doc = parser.parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) continue;
    const texts = [...doc.getElementsByTagNameNS("*", "t")].map((e) => e.textContent || "").filter(Boolean);
    if (texts.length) out.push(`=== ${name} ===\n${texts.join(" ")}`);
  }
  return out.join("\n\n");
}
export async function readAttachments(list: File[], have: number): Promise<{ atts: Attachment[]; error: string | null }> {
  if (have + list.length > 10) return { atts: [], error: "Up to 10 files per message." };
  const atts: Attachment[] = []; let error: string | null = null;
  for (const f of list) {
    if (f.size > MAX_MB * 1048576) { error = `“${f.name}” is too large (max ${MAX_MB} MB).`; continue; }
    const isImg = f.type.startsWith("image/");
    try {
      if (isImg) {
        const data = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
        atts.push({ name: f.name, type: f.type, size: f.size, data });
        continue;
      }
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      if (["pdf", "docx", "pptx", "xlsx", "xls"].includes(ext)) {
        const buf = await f.arrayBuffer();
        const raw = bytesToBase64(new Uint8Array(buf));
        let data = "";
        if (ext === "pdf") data = await extractPdf(buf);
        else if (ext === "docx" || ext === "pptx") data = await extractOfficeXml(buf, ext);
        else {
          const XLSX = await import("xlsx");
          const wb = XLSX.read(buf, { type: "array" });
          data = wb.SheetNames.map((n) => `=== Sheet: ${n} ===\n${XLSX.utils.sheet_to_csv(wb.Sheets[n])}`).join("\n\n");
        }
        atts.push({ name: f.name, type: "text/plain", size: f.size, data: data.slice(0, 250_000), raw });
        continue;
      }
      if (["doc", "ppt"].includes(ext)) { error = `“${f.name}” uses the old .${ext} format. Save it as .${ext}x and attach it again.`; continue; }
      const data = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });
      // eslint-disable-next-line no-control-regex
      if (/[\x00-\x08]/.test(data.slice(0, 2000))) { error = `“${f.name}” isn't a supported file type.`; continue; }
      atts.push({ name: f.name, type: f.type || "text/plain", size: f.size, data });
    } catch (e) {
      error = `Could not read “${f.name}”: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return { atts, error };
}
export function Composer(p: {
  onSend: (t: string, atts: Attachment[]) => void; onGuide?: (t: string) => void; busy: boolean; onStop: () => void; initial?: string; autoFocus?: boolean; dropped?: File[] | null; onDroppedTaken?: () => void;
  model: string; setModel: (m: string) => void; effort: string; setEffort: (e: string) => void; plan: string; onConnectFolder: () => void;
  ctx: { tokens: number; window: number; cost: number; measured: boolean; hasReply?: boolean };
}) {
  const [text, setText] = useState(p.initial || ""); const [atts, setAtts] = useState<Attachment[]>([]); const [err, setErr] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null); const fi = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = ta.current; if (el) { el.style.height = "auto"; const sh = el.scrollHeight; el.style.height = Math.min(sh, 260) + "px"; el.style.overflowY = sh > 260 ? "auto" : "hidden"; } }, [text]);
  useEffect(() => { if (p.initial) { setText(p.initial); setTimeout(() => ta.current?.focus(), 60); } }, [p.initial]);
  useEffect(() => { if (p.autoFocus) ta.current?.focus(); }, [p.autoFocus]);
  const add = async (files: File[]) => { const r = await readAttachments(files, atts.length); setAtts((a) => [...a, ...r.atts]); setErr(r.error); if (r.error) setTimeout(() => setErr(null), 4000); };
  useEffect(() => { if (p.dropped?.length) { add(p.dropped); p.onDroppedTaken?.(); } }, [p.dropped]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => {
    const t = text.trim();
    if (p.busy) { if (t && p.onGuide) { p.onGuide(t); setText(""); } return; }
    if (!t && !atts.length) return;
    p.onSend(t, atts); setText(""); setAtts([]);
  };
  return (
    <div className={cx("composer", { busy: p.busy })} onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); add(fs); } }}>
      {atts.length > 0 && (
        <div className="tray" aria-label="Attachments">
          {atts.map((a, i) => (
            <div key={i} className={cx("tray-item", { image: a.type.startsWith("image/") })}>
              {a.type.startsWith("image/") ? <img src={a.data} alt={a.name} /> : <><span className="ti-icon"><Icon n={fileIcon(a.name)} /></span> <span className="ti-meta"><span className="ti-name">{a.name}</span> <span className="ti-size">{fmtSize(a.size)}</span></span></>}
              <button type="button" className="ti-x" title={`Remove ${a.name}`} aria-label={`Remove ${a.name}`} onClick={() => setAtts(atts.filter((_, j) => j !== i))}><Icon n="x" /></button>
            </div>
          ))}
        </div>
      )}
      {err && <div className="tray-error" role="alert">{err}</div>}
      <textarea ref={ta} rows={1} maxLength={30000} aria-label="Message" placeholder={p.busy ? "Guide the reply while it works…" : "Message ϑbsidian…"} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            submit();
          }
        }} />
      <div className="composer-bar">
        <button className="cbtn" type="button" title="Attach files — images, PDFs, docs, code (or paste / drop)" aria-label="Attach files" onClick={() => fi.current?.click()}><Icon n="paperclip" /></button>
        <input ref={fi} type="file" multiple hidden onChange={(e) => { if (e.target.files) add([...e.target.files]); e.target.value = ""; }} />
        <button className="cbtn" type="button" title="Connect a folder from this computer — ϑbsidian reads and edits its files (Chromium browsers; the sandbox still runs in your browser)" aria-label="Connect folder" onClick={p.onConnectFolder}><Icon n="folderPlus" /></button>
        <span className="composer-spacer" />
        <CtxRing {...p.ctx} live={p.busy} />
        <ModelPicker model={p.model} setModel={p.setModel} effort={p.effort} setEffort={p.setEffort} plan={p.plan} />
        {p.busy ? (
          text.trim() && p.onGuide ? (
            <>
              <button className="send guide" type="button" title="Send now: ϑbsidian takes it into account without stopping (Enter)" aria-label="Guide the reply" onClick={submit}><Icon n="arrowUp" /></button>
              <button className="send stop mini" type="button" title="Stop generating" aria-label="Stop generating" onClick={p.onStop}><span className="stop-square" /></button>
            </>
          ) : (
            <button className="send stop" type="button" title="Stop generating" aria-label="Stop generating" onClick={p.onStop}><span className="stop-square" /></button>
          )
        ) : (
          <button className="send" type="button" aria-label="Send" disabled={!text.trim() && !atts.length} onClick={submit}><Icon n="arrowUp" /></button>
        )}
      </div>
    </div>
  );
}
