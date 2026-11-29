import { useId, useState, type CSSProperties, type MouseEvent } from "react";
import { logoMarkSvg } from "../lib/brand";
import { ICONS } from "../lib/icons";
import type { User } from "../lib/store";

export const cx = (...a: (string | false | null | undefined | Record<string, boolean | undefined | null>)[]) =>
  a.flatMap((x) => (!x ? [] : typeof x === "string" ? [x] : Object.entries(x).filter(([, v]) => v).map(([k]) => k))).join(" ");
export const cssVars = (v: Record<string, string | number>) => v as CSSProperties;
export const money = (n: number) => "$" + (n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n > 0 ? n.toFixed(4) : "0.00");
export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const extOf = (p: string) => (p.includes(".") ? p.split(".").pop()!.toLowerCase() : "");

/* Strict URL validator for links, markdown, avatars, and downloads. */
export function safeUrl(raw: string, kind: "link" | "image" = "link"): string | null {
  const s = String(raw || "").trim();
  if (!s || /[\u0000-\u0020\u007f"'<>\\]/.test(s)) return null;
  if (kind === "link" && /^#[A-Za-z0-9_.:-]*$/.test(s)) return s;
  if (kind === "image" && /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
    if (kind === "link" && u.protocol === "mailto:" && !/[<>"']/.test(u.href)) return u.href;
    return null;
  } catch {
    return null;
  }
}

/* lucide icons, the same set the original app uses */
export function LogoMark({ size = 30, className = "logo-mark" }: { size?: number; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const svg = logoMarkSvg(id, size);
  return <span className={className} style={{ background: "transparent" }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
export function Icon({ n, size = 24 }: { n: string; size?: number }) {
  return <svg className="lucide" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: ICONS[n] || "" }} />;
}
export function fileIcon(path: string): string {
  const e = extOf(path);
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(e)) return "fileImage";
  if (["csv", "tsv", "xlsx", "xls"].includes(e)) return "fileSpreadsheet";
  if (["ppt", "pptx"].includes(e)) return "presentation";
  if (e === "json") return "fileJson";
  if (["zip", "tar", "gz"].includes(e)) return "fileArchive";
  if (["md", "txt", "doc", "docx", "pdf"].includes(e)) return "fileText";
  if (["html", "htm", "js", "ts", "tsx", "jsx", "py", "css", "sh", "sql", "yml", "yaml", "toml", "rs", "go", "java", "c", "cpp", "rb", "php"].includes(e)) return "fileCode";
  return "file";
}
export function Avatar({ user, size = 30 }: { user: Pick<User, "avatar_url" | "username" | "email">; size?: number }) {
  const safeAvatar = user.avatar_url ? safeUrl(user.avatar_url, "image") : null;
  if (safeAvatar) return <img className="avatar" src={safeAvatar} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />;
  return <span className="avatar" aria-hidden="true" style={{ width: size, height: size, borderRadius: "50%", display: "grid", placeItems: "center", flexShrink: 0, background: "var(--accent)", color: "var(--on-primary, var(--bg))", font: `600 ${Math.round(size * 0.42)}px/1 var(--display)` }}>{(user.username || user.email || "?").slice(0, 1).toUpperCase()}</span>;
}

/* ───────── markdown → the original's .md markup (incl. its code-block chrome) ───────── */
const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const KW = "const|let|var|function|return|if|else|for|while|import|from|export|default|class|new|async|await|def|lambda|try|except|finally|catch|throw|with|as|in|not|and|or|is|elif|pass|raise|yield|type|interface|extends|implements|public|private|static|void|switch|case|break|continue|do|of|typeof|struct|fn|use|pub|impl|match|select|where|insert|update|delete|create|table";
const LIT = "None|True|False|null|undefined|true|false|this|self|NaN";
function hl(code: string, lang: string): string {
  if (["", "text", "txt", "plaintext", "output", "console"].includes(lang)) return esc(code);
  if (["html", "xml", "svg", "vue"].includes(lang))
    return esc(code).replace(/(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?)([\w:-]+)|(&quot;(?:[^&\n]|&(?!quot;))*&quot;)/g, (m, c, lt, name, str) => (c ? `<span class="hljs-comment">${m}</span>` : str ? `<span class="hljs-string">${m}</span>` : `${lt}<span class="hljs-name">${name}</span>`));
  const hash = ["py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "rb", "ruby", "r", "dockerfile", "makefile", "ini"].includes(lang);
  const re = new RegExp(`(${hash ? "#[^\\n]*" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/"})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(${KW})\\b|\\b(${LIT})\\b|\\b([A-Za-z_]\\w*)(?=\\()`, "g");
  let out = "", last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? "comment" : m[2] ? "string" : m[3] ? "number" : m[4] ? "keyword" : m[5] ? "literal" : "title function_";
    out += `<span class="hljs-${cls}">${esc(m[0])}</span>`; last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}
function formatPlainInline(s: string): string {
  return esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
}
function inline(s: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    tokens.push(html);
    return `\u0000${tokens.length - 1}\u0000`;
  };
  let t = s.replace(/`([^`\n]+)`/g, (_, c) => stash(`<code>${esc(c)}</code>`));
  t = t.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, alt, rawUrl) => {
    const u = safeUrl(rawUrl, "image");
    return u ? stash(`<img src="${esc(u)}" alt="${esc(alt)}" loading="lazy"/>`) : esc(alt);
  });
  t = t.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, label, rawUrl) => {
    const u = safeUrl(rawUrl, "link");
    const safeLabel = formatPlainInline(label).replace(/\u0000(\d+)\u0000/g, (__, i) => tokens[+i] || "");
    if (!u) return safeLabel;
    const extAttrs = u.startsWith("#") ? "" : ' target="_blank" rel="noopener noreferrer"';
    return stash(`<a href="${esc(u)}"${extAttrs}>${safeLabel}</a>`);
  });
  t = formatPlainInline(t);
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[+i] || "");
}
export function codeBlockHtml(code: string, lang: string): string {
  const previewable = ["html", "svg"].includes(lang);
  return `<div class="code-block${previewable ? " previewable" : ""}" data-lang="${esc(lang)}"><div class="code-head"><span class="code-lang">${esc(lang || "text")}</span><div class="code-actions">${previewable ? '<button class="code-btn code-toggle" type="button" title="Toggle live preview">▷ Preview</button>' : ""}<button class="code-btn code-copy" type="button" title="Copy code">Copy</button></div></div><div class="code-body"><pre><code class="hljs">${hl(code, lang)}</code></pre></div></div>`;
}
export function renderMarkdown(text: string): string {
  const out: string[] = []; const lines = text.split("\n"); let i = 0;
  const isList = (l: string) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
  while (i < lines.length) {
    const l = lines[i]; const fence = l.match(/^\s*```+\s*([\w+#-]*)/);
    if (fence) { const buf: string[] = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]); i++; out.push(codeBlockHtml(buf.join("\n"), fence[1].toLowerCase())); }
    else if (isList(l)) {
      const ordered = /^\s*\d+[.)]/.test(l); const items: string[] = [];
      while (i < lines.length && (isList(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) { if (isList(lines[i])) items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, "")); else items[items.length - 1] += " " + lines[i].trim(); i++; }
      const li = items.map((x) => { const task = x.match(/^\[([ xX])\]\s+(.*)/); return task ? `<li><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}/> ${inline(task[2])}</li>` : `<li>${inline(x)}</li>`; }).join("");
      out.push(ordered ? `<ol>${li}</ol>` : `<ul>${li}</ul>`);
    } else if (/^#{1,6}\s/.test(l)) { const n = l.match(/^#+/)![0].length; out.push(`<h${n}>${inline(l.replace(/^#+\s+/, ""))}</h${n}>`); i++; }
    else if (/^\s*>/.test(l)) { const buf: string[] = []; while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, "")); out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`); }
    else if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const rows: string[][] = []; let n = 0;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { if (n++ !== 1) rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim())); i++; }
      out.push(`<div class="table-wrap"><table><thead><tr>${rows[0].map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(l)) { out.push("<hr/>"); i++; }
    else if (l.trim() === "") i++;
    else { const buf: string[] = []; while (i < lines.length && lines[i].trim() !== "" && !/^(\s*```|#{1,6}\s|\s*>|\s*\|.*\|\s*$)/.test(lines[i]) && !isList(lines[i])) buf.push(lines[i++]); out.push(`<p>${inline(buf.join("\n")).replace(/\n/g, "<br/>")}</p>`); }
  }
  return out.join("");
}
export function Md({ text, streaming, className, onPreview }: { text: string; streaming?: boolean; className?: string; onPreview?: (code: string, lang: string) => void }) {
  const [, force] = useState(0);
  const click = (e: MouseEvent) => {
    const t = e.target as HTMLElement; const block = t.closest(".code-block"); if (!block) return;
    const code = block.querySelector("code")?.textContent || "";
    if (t.closest(".code-copy")) { navigator.clipboard?.writeText(code); const b = t.closest(".code-copy")!; b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; force((x) => x + 1); }, 1200); }
    else if (t.closest(".code-toggle")) onPreview?.(code, block.getAttribute("data-lang") || "html");
  };
  return <div className={cx("md", className, { streaming })} onClick={click} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) + (streaming ? '<span class="caret" aria-hidden="true"></span>' : "") }} />;
}
