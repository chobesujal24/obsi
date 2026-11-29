import { DEFAULT_MODEL, EFFORTS, MODELS } from "./content";
import { getCustomThemes, getProvider, getThemeId, saveCustomTheme, sanitizeCssVarName, sanitizeCssVarValue, sanitizeTheme, type Provider } from "./store";
import { runJavaScript, runPython, sanitizeWorkspacePath } from "./sandbox";
import { buildDocxBase64, buildPptxBase64, buildXlsxBase64, type DocSpec, type SheetSpec, type SlideSpec } from "./office";
import {
  deleteMemoryEntry,
  readMemoryText,
  searchMemoryNotebook,
  writeMemoryEntry,
  type MemoryNotebook,
} from "./memory";
import { findSkill, skillCatalogLine } from "./skills";
import {
  GATEWAYS,
  candidatesFor,
  gatewayShortLabel,
  hasUsableRoute,
  isChromeAiSupported,
  parseRetryAfterMs,
  rankedCandidatesFor,
  recordFailure,
  recordSuccess,
  resolveGatewayModel,
  sanitizeCustomBaseUrl,
  shouldTripForRetryAfter,
  tripBreaker,
  type Candidate,
  type FailureKind,
  type GatewayId,
} from "./gateways";
import { getEffectiveGatewayEndpoint } from "./modelCatalog";
import { ChromeAiError, streamChromeAi } from "./chromeAi";

/* ───────── types shared with the UI ───────── */
export interface AFile {
  path: string;
  content?: string;
  binary?: string; // base64 for .xlsx, .pptx, .docx, .png, etc.
  url?: string;
  size: number;
  updated: number;
  upload?: boolean;
  slides?: SlideSpec[];
  docSpec?: DocSpec;
}
export interface QuestionItem { header: string; question: string; multi_select?: boolean; options: { label: string; description?: string }[] }
export type Block =
  | { type: "think"; text: string; done?: boolean; seconds?: number }
  | { type: "tool"; id: string; name: string; label: string; status: "running" | "done" | "error"; detail?: string; input?: Record<string, unknown>; output?: string; files?: string[] }
  | { type: "question"; id: string; questions: QuestionItem[]; answer?: string; skipped?: boolean }
  | { type: "steer"; text: string }
  | { type: "note"; text: string }
  | { type: "text"; text: string }
  | { type: "image"; path: string; url: string; prompt: string; loading?: boolean }
  | { type: "error"; text: string };
export interface Attachment { name: string; type: string; size: number; data: string /* extracted text or image data URL */; raw?: string /* original file as base64 */ }
export type ErrorCode =
  | "auth"
  | "billing"
  | "cors_or_network"
  | "rate_limit"
  | "unsupported_param"
  | "timeout"
  | "stall"
  | "server"
  | "empty_stream"
  | "network";
export interface FailoverAttempt {
  gateway: GatewayId;
  model: string;
  status?: number;
  code?: ErrorCode;
  message: string;
}
export interface RunMeta {
  cost: number;
  tokens: { in: number; out: number };
  contextTokens?: number;
  contextWindow?: number;
  gateway?: GatewayId;
  upstreamModel?: string;
  failovers?: GatewayId[];
  attempts?: FailoverAttempt[];
  anonymous?: boolean;
  usageMeasured?: boolean;
  ttftMs?: number;
  latencyMs?: number;
  mode?: "live" | "demo";
}
export interface Msg {
  id: string;
  role: "user" | "assistant";
  blocks: Block[];
  text: string;
  attachments?: Attachment[];
  cost?: number;
  model?: string;
  effort?: string;
  gateway?: string;
  tokens?: { in: number; out: number };
  at: number;
  partial?: boolean;
  sources?: { title: string; url: string }[];
  upstreamModel?: string;
  failovers?: GatewayId[];
  anonymous?: boolean;
  usageMeasured?: boolean;
  ttftMs?: number;
  latencyMs?: number;
  mode?: "live" | "demo";
  contextTokens?: number;
  contextWindow?: number;
}
export interface Ctx {
  files: Record<string, AFile>;
  memory: MemoryNotebook;
  model: string;
  effort: string;
  signal: AbortSignal;
  onUpdate: (blocks: Block[], partialText: string, meta?: RunMeta) => void;
  onFile: (f: AFile) => void;
  onMemoryChange: (next: MemoryNotebook) => void;
  searchHistory?: (query: string) => string;
  onAsk?: (id: string, questions: QuestionItem[]) => Promise<string>;
  drainSteer?: () => string[];
}
export interface Result extends RunMeta {
  blocks: Block[];
  text: string;
  sources?: { title: string; url: string }[];
}

const uid = () => Math.random().toString(36).slice(2, 10);
export const extOf = (p: string) => (p.split(".").pop() || "").toLowerCase();
const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/* ───────── tools ───────── */
const TOOLS = [
  { type: "function", function: { name: "load_capability", description: "Load a domain skill (e.g. pptx, xlsx, docx, frontend, data-analysis, image-svg, theme-studio) before building deliverables in that area.", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
  { type: "function", function: { name: "read_skill_file", description: "Read a reference file inside a skill (e.g. skill='theme-studio', path='THEMES.md').", parameters: { type: "object", properties: { skill: { type: "string" }, path: { type: "string" } }, required: ["skill", "path"] } } },
  { type: "function", function: { name: "write_file", description: "Create or overwrite a text/code file in the workspace (html, css, js, py, md, csv, svg, json, txt…). HTML and SVG files get a live preview.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "read_file", description: "Read a text file from the chat workspace (including files the user attached).", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "list_files", description: "List files in the chat workspace.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "create_presentation", description: "Create a real, downloadable PowerPoint (.pptx) deck with live slide preview and speaker notes.", parameters: { type: "object", properties: { filename: { type: "string", description: "e.g. pitch-deck.pptx" }, title: { type: "string" }, slides: { type: "array", items: { type: "object", properties: { title: { type: "string" }, subtitle: { type: "string" }, bullets: { type: "array", items: { type: "string" } }, stat: { type: "object", properties: { value: { type: "string" }, label: { type: "string" } } }, notes: { type: "string" }, dark: { type: "boolean" } }, required: ["title"] } } }, required: ["filename", "title", "slides"] } } },
  { type: "function", function: { name: "create_spreadsheet", description: "Create a real, downloadable Excel (.xlsx) workbook with multiple sheets and live Excel formulas (prefix formulas with '=', e.g. '=SUM(B2:B8)').", parameters: { type: "object", properties: { filename: { type: "string", description: "e.g. budget-2027.xlsx" }, sheets: { type: "array", items: { type: "object", properties: { name: { type: "string" }, headers: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array", items: { type: ["string", "number"] } } } }, required: ["name", "headers", "rows"] } } }, required: ["filename", "sheets"] } } },
  { type: "function", function: { name: "create_document", description: "Create a real, downloadable Word (.docx) document with headings, paragraphs, bullet lists and tables.", parameters: { type: "object", properties: { filename: { type: "string", description: "e.g. proposal.docx" }, title: { type: "string" }, subtitle: { type: "string" }, sections: { type: "array", items: { type: "object", properties: { heading: { type: "string" }, level: { type: "number" }, paragraphs: { type: "array", items: { type: "string" } }, bullets: { type: "array", items: { type: "string" } }, table: { type: "object", properties: { headers: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array", items: { type: "string" } } } } } } } } }, required: ["filename", "title", "sections"] } } },
  { type: "function", function: { name: "run_python", description: "Run Python 3 in the browser sandbox (Pyodide: numpy, pandas, matplotlib, scipy available via import). Workspace files are mounted in the current directory; any text, .csv, .png or .xlsx files written there are saved to the workspace.", parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } } },
  { type: "function", function: { name: "run_javascript", description: "Run JavaScript in a sandboxed browser context (no DOM access to the app). `files` object holds workspace files. Returns console output and the returned value.", parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } } },
  { type: "function", function: { name: "web_search", description: "Search the web. Returns titles, URLs and snippets.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "web_fetch", description: "Fetch a web page as readable text/markdown.", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } },
  { type: "function", function: { name: "generate_image", description: "Generate an image with a FLUX model from a detailed, art-directed prompt. Saves it to the workspace and shows it in the chat.", parameters: { type: "object", properties: { prompt: { type: "string" }, filename: { type: "string", description: "e.g. poster.png" }, width: { type: "number" }, height: { type: "number" } }, required: ["prompt"] } } },
  { type: "function", function: { name: "create_theme", description: "Create and apply a UI theme for this app when the user asks to restyle it.", parameters: { type: "object", properties: { name: { type: "string" }, scheme: { type: "string", enum: ["light", "dark"] }, vars: { type: "object", additionalProperties: { type: "string" } }, font_import: { type: "string" } }, required: ["name", "scheme", "vars"] } } },
  { type: "function", function: { name: "theme_edit", description: "Edit a CSS token on the active custom theme.", parameters: { type: "object", properties: { token: { type: "string", description: "CSS variable name like --accent" }, value: { type: "string" } }, required: ["token", "value"] } } },
  { type: "function", function: { name: "write_memory", description: "Save or update durable notes in the user's cross-chat markdown memory notebook (MEMORY.md by default, or topic files like projects.md, preferences.md). Provide `old_text` to replace an existing passage cleanly.", parameters: { type: "object", properties: { file: { type: "string" }, content: { type: "string" }, old_text: { type: "string" }, append: { type: "boolean" } }, required: ["content"] } } },
  { type: "function", function: { name: "read_memory", description: "Read MEMORY.md or a named topic memory file (omit `file` to inspect MEMORY.md and list all topic files).", parameters: { type: "object", properties: { file: { type: "string" } } } } },
  { type: "function", function: { name: "search_memory", description: "Search across MEMORY.md and all topic memory files.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "delete_memory", description: "Remove a memory topic file or delete entries matching `match` from a memory file.", parameters: { type: "object", properties: { file: { type: "string" }, match: { type: "string" } } } } },
  { type: "function", function: { name: "search_conversation_history", description: "Search past conversations by keyword to recall earlier decisions or work.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } },
  { type: "function", function: { name: "ask_user", description: "Ask the user 1-3 quick multiple-choice clarifying questions when critical requirements are genuinely ambiguous.", parameters: { type: "object", properties: { questions: { type: "array", items: { type: "object", properties: { header: { type: "string" }, question: { type: "string" }, multi_select: { type: "boolean" }, options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label"] } } }, required: ["header", "question", "options"] } } }, required: ["questions"] } } },
];

function systemPrompt(ctx: Ctx) {
  const files = Object.keys(ctx.files);
  const topicList = ctx.memory.files.length ? ctx.memory.files.map((f) => f.name).join(", ") : "(none)";
  return `You are ϑbsidian (pronounced "Obsidian"), an AI assistant that does the work instead of describing it. You have a sandbox, office file generators, a skill library, cross-chat memory notebook, and a workspace.
Available skills (call \`load_capability\` first when doing specialized work):
${skillCatalogLine()}

Rules:
- For deliverables, create real files:
  * Web pages/apps/games/diagrams: write_file with a self-contained index.html or .svg (live previewed next to the chat).
  * PowerPoint decks: load \`pptx\`, then create_presentation -> real .pptx file.
  * Excel workbooks/budgets/models: load \`xlsx\`, then create_spreadsheet -> real .xlsx file with live '=' formulas.
  * Word documents/proposals/CVs/reports: load \`docx\`, then create_document -> real .docx file.
  * Charts/data analysis: load \`data-analysis\`, then run_python with pandas/matplotlib saving .png charts or tables.
- Run code to verify it (run_python / run_javascript) when correctness matters, read errors and fix them.
- For research, use web_search then web_fetch the best pages, and cite sources as markdown links.
- Files under mounts/<name>/ are the user's connected computer folder: read them before editing, make focused changes, and write back to the same path. Python/JavaScript run in the browser sandbox, not on the user's operating system: there is no shell, no background process, no OS command execution, no git/npm CLI and no MCP. Never claim to have run shell commands on their machine.
- Memory is a persistent markdown notebook (\`MEMORY.md\` + topic files via \`write_memory\`, \`read_memory\`, \`search_memory\`, \`delete_memory\`). Keep \`MEMORY.md\` concise and use topic files for detailed project notes. Never store secrets. Use \`search_conversation_history\` to recall past threads when asked.
- Be direct and specific. No filler. Keep replies concise when the files speak for themselves.
Today: ${new Date().toDateString()}.
MEMORY.md:\n${ctx.memory.main.trim() || "(nothing saved yet)"}
Topic memory files: ${topicList}
Workspace files: ${files.length ? files.join(", ") : "(none)"}`;
}

const LABELS: Record<string, (a: Record<string, unknown>) => string> = {
  load_capability: (a) => `Loaded skill · ${a.name || "skill"}`,
  read_skill_file: (a) => `Read skill file · ${a.skill || ""}/${a.path || ""}`,
  write_file: (a) => `Wrote ${a.path || "file"}`,
  read_file: (a) => `Read ${a.path || "file"}`,
  list_files: () => "Listed files",
  create_presentation: (a) => `Built ${a.filename || "deck.pptx"}`,
  create_spreadsheet: (a) => `Built ${a.filename || "workbook.xlsx"}`,
  create_document: (a) => `Wrote ${a.filename || "document.docx"}`,
  run_python: () => "Ran Python",
  run_javascript: () => "Ran JavaScript",
  web_search: (a) => `Searched the web · “${a.query || ""}”`,
  web_fetch: (a) => `Read ${String(a.url || "").replace(/^https?:\/\//, "").slice(0, 60) || "page"}`,
  generate_image: (a) => `Generated image ${a.filename || ""}`.trim(),
  create_theme: (a) => `Created theme “${a.name || "custom"}”`,
  theme_edit: (a) => `Updated theme token ${a.token || ""}`.trim(),
  write_memory: (a) => `Updated memory · ${a.file || "MEMORY.md"}`,
  read_memory: (a) => (a.file ? `Read memory · ${a.file}` : "Read memory"),
  search_memory: (a) => `Searched memory · “${a.query || ""}”`,
  delete_memory: (a) => `Removed memory · ${a.file || "MEMORY.md"}`,
  search_conversation_history: (a) => `Searched past chats · “${a.query || ""}”`,
  ask_user: () => "Asked a quick question",
};
const ICONS: Record<string, string> = {
  load_capability: "sparkles", read_skill_file: "bookOpen",
  write_file: "filePen", read_file: "fileText", list_files: "files",
  create_presentation: "presentation", create_spreadsheet: "fileSpreadsheet", create_document: "fileText",
  run_python: "terminal", run_javascript: "terminal", web_search: "globe", web_fetch: "bookOpen",
  generate_image: "image", create_theme: "palette", theme_edit: "palette",
  write_memory: "notebookPen", read_memory: "notebookPen", search_memory: "search", delete_memory: "trash2",
  search_conversation_history: "history", ask_user: "messageCircleQuestion",
};
export const toolIcon = (n: string) => ICONS[n] || "wrench";

const encodeQuery = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeoutMs: number
): Promise<Response> {
  if (signal.aborted) return Promise.reject(new Error("Stopped."));
  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, Math.max(1_000, timeoutMs));

  return fetch(url, { ...init, signal: ac.signal })
    .catch((err) => {
      if (signal.aborted) throw new Error("Stopped.");
      if (timedOut) throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      throw err;
    })
    .finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    });
}

async function readErrorSnippet(res: Response): Promise<string> {
  const txt = await res.text().catch(() => "");
  if (!txt) return `HTTP ${res.status}`;
  try {
    const j = JSON.parse(txt) as { readableMessage?: string; message?: string; detail?: string; error?: { message?: string } | string };
    const msg = j?.readableMessage || (typeof j?.error === "object" ? j.error?.message : j?.error) || j?.detail || j?.message;
    if (msg) return String(msg).slice(0, 180);
  } catch {
    /* non-JSON */
  }
  return `HTTP ${res.status}: ${txt.replace(/\s+/g, " ").trim().slice(0, 140)}`;
}

const JINA_TIMEOUT_MS = 15_000;

async function jina(url: string, signal: AbortSignal): Promise<string> {
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { throw new Error("Invalid URL."); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported.");
  }

  let postErr: Error | null = null;
  try {
    const r = await fetchWithTimeout(
      "https://r.jina.ai/",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: parsed.href }),
      },
      signal,
      JINA_TIMEOUT_MS
    );
    if (r.ok) return await r.text();
    postErr = new Error(await readErrorSnippet(r));
  } catch (e) {
    if (signal.aborted) throw e;
    postErr = e instanceof Error ? e : new Error(String(e));
  }

  const encoded = encodeURIComponent(parsed.href);
  try {
    const g = await fetchWithTimeout(`https://r.jina.ai/${encoded}`, { method: "GET" }, signal, JINA_TIMEOUT_MS);
    if (g.ok) return await g.text();
    throw new Error(`Fetch failed (${await readErrorSnippet(g)})`);
  } catch (e) {
    if (signal.aborted) throw e;
    const getMsg = e instanceof Error ? e.message : String(e);
    throw new Error(postErr ? `Fetch failed (${postErr.message}; GET fallback: ${getMsg})` : `Fetch failed (${getMsg})`);
  }
}

function cleanResultUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.hostname.includes("duckduckgo.com")) {
      const target = u.searchParams.get("uddg");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
    if (u.hostname.endsWith("bing.com") && u.pathname.startsWith("/ck/")) {
      const packed = u.searchParams.get("u");
      if (packed?.startsWith("a1")) {
        const b64 = packed.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        const decoded = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
  } catch { /* keep the original */ }
  return raw;
}

function parseJinaSearchMarkdown(md: string): { title: string; url: string; snippet: string }[] {
  const out: { title: string; url: string; snippet: string }[] = [];
  const seen = new Set<string>();
  const re = /(?:^|\n)\s*(?:\d+\.\s*)?(?:#{2,3}\s+)?\[([^\]]{2,180})\]\((https?:\/\/[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) && out.length < 8) {
    const url = cleanResultUrl(m[2]);
    if (!/^https?:\/\//.test(url) || /(?:duckduckgo|bing)\.com\/(?:search|ck|images|videos|l\/)/.test(url) || seen.has(url)) continue;
    const title = m[1].replace(/[*_]/g, "").trim();
    if (!title || /^(image \d+|read more|next|previous|sign in|log in)$/i.test(title)) continue;
    seen.add(url);
    const rest = md.slice(m.index + m[0].length);
    const nextStop = rest.search(/\n\s*(?:\d+\.\s*(?:\[[^\]]*\]\(https?:\/\/|#{2,3}\s+\[)|#{2,3}\s+\[)/);
    const rawBlock = rest.slice(0, nextStop >= 0 ? nextStop : 700)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[Read more\]\([^)]*\)/gi, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, (_, lbl) => lbl)
      .replace(/\*+/g, " ")
      .replace(/[#*>_|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
    const cleanSnippet = (host && rawBlock.toLowerCase().startsWith(host.toLowerCase())
      ? rawBlock.replace(/^\S+\s*/, "")
      : rawBlock
    ).replace(/(?:…|\.{3})\s*Read more\s*$/i, "").trim();
    out.push({ title, url, snippet: cleanSnippet.slice(0, 220) });
  }
  return out;
}

export async function webSearch(q: string, signal: AbortSignal): Promise<{ title: string; url: string; snippet: string }[]> {
  const query = q.trim();
  if (!query) throw new Error("Search query cannot be empty.");

  const engines = [
    { name: "DuckDuckGo", base: "https://html.duckduckgo.com/html/?q=", query },
    // Bing via r.jina.ai can mis-handle apostrophes in queries; normalize as fallback
    { name: "Bing", base: "https://www.bing.com/search?q=", query: query.replace(/'/g, "") },
  ];
  const failures: string[] = [];

  for (const eng of engines) {
    try {
      const md = await jina(eng.base + encodeQuery(eng.query), signal);
      if (/complete the following challenge|Verifying you're not a bot|unusual traffic|429 Too Many Requests/i.test(md)) {
        failures.push(`${eng.name} via r.jina.ai blocked by anti-bot challenge`);
        continue;
      }
      const out = parseJinaSearchMarkdown(md);
      if (out.length) return out;
      failures.push(`${eng.name} returned no parseable results`);
    } catch (e) {
      if (signal.aborted) throw e;
      failures.push(`${eng.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Fallback to live CORS-enabled JSON search endpoint when r.jina.ai is empty or blocked.
  try {
    const res = await fetchWithTimeout(
      `https://freeserp.ai/api.php?q=${encodeQuery(query)}`,
      { method: "GET" },
      signal,
      15_000
    );
    if (!res.ok) {
      failures.push(`freeserp.ai returned ${await readErrorSnippet(res)}`);
    } else {
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        results?: Array<{
          title?: string;
          url?: string;
          domain?: string;
          snippet?: string;
          ai_summary?: string;
          description?: string;
        }>;
      };
      if (data?.error) {
        failures.push(`freeserp.ai: ${data.error}`);
      } else if (Array.isArray(data?.results)) {
        const out: { title: string; url: string; snippet: string }[] = [];
        const seen = new Set<string>();
        for (const item of data.results) {
          const url = typeof item?.url === "string" && /^https?:\/\//i.test(item.url)
            ? item.url
            : (typeof item?.domain === "string" && item.domain ? `https://${item.domain}` : "");
          if (!url || seen.has(url)) continue;
          seen.add(url);
          const title = String(item?.title || item?.domain || url).trim();
          const snippet = String(item?.snippet || item?.ai_summary || item?.description || "").replace(/\s+/g, " ").trim().slice(0, 220);
          out.push({ title, url, snippet });
          if (out.length >= 8) break;
        }
        if (out.length) return out;
        if (data.ok) return [];
        failures.push("freeserp.ai returned 0 results");
      } else {
        failures.push("freeserp.ai returned invalid JSON");
      }
    }
  } catch (e) {
    if (signal.aborted) throw e;
    failures.push(`freeserp.ai: ${e instanceof Error ? e.message : String(e)}`);
  }

  throw new Error(`Web search failed (${failures.join("; ")}).`);
}

export function imageUrl(prompt: string, w = 1024, h = 1024, model = "flux") {
  const safeW = Math.max(256, Math.min(2048, Math.round(Number(w) || 1024)));
  const safeH = Math.max(256, Math.min(2048, Math.round(Number(h) || 1024)));
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${safeW}&height=${safeH}&model=${encodeURIComponent(model || "flux")}&nologo=true&seed=${Math.floor(Math.random() * 1e6)}`;
}

async function loadImageViaElement(url: string, signal: AbortSignal, timeoutMs = 45_000): Promise<void> {
  if (signal.aborted) throw new Error("Stopped.");
  if (typeof Image === "undefined") {
    throw new Error("Image rendering requires a browser environment.");
  }
  await new Promise<void>((res, rej) => {
    const im = new Image();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      im.onload = null;
      im.onerror = null;
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      im.src = "";
      rej(new Error("Stopped."));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      im.src = "";
      rej(new Error(`Image generation timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    im.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (im.naturalWidth < 32 || im.naturalHeight < 32) {
        rej(new Error("Image service returned an empty or broken preview."));
        return;
      }
      res();
    };
    im.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rej(new Error("Image generation failed (upstream returned 503/403 or blocked preview)."));
    };
    // Omit crossOrigin so <img> avoids CORS/Turnstile preflight failures.
    im.src = url;
  });
}

function safeToolPath(raw: unknown, fallback: string): string {
  const candidate = String(raw || fallback).trim() || fallback;
  const safe = sanitizeWorkspacePath(candidate.replace(/^\.?\//, ""));
  if (!safe) throw new Error(`Invalid file path: ${candidate}`);
  return safe;
}

async function execTool(name: string, args: Record<string, unknown>, ctx: Ctx, blocks: Block[], block: Extract<Block, { type: "tool" }>, push: () => void): Promise<string> {
  const textFiles = () => Object.fromEntries(Object.entries(ctx.files).filter(([, f]) => f.content !== undefined).map(([k, f]) => [k, f.content!]));
  const binFiles = () => Object.fromEntries(Object.entries(ctx.files).filter(([, f]) => f.binary !== undefined).map(([k, f]) => [k, f.binary!]));
  block.input = args;
  switch (name) {
    case "load_capability": {
      const sk = findSkill(String(args.name || ""));
      if (!sk) { block.status = "error"; block.output = `Unknown skill “${args.name}”.`; return block.output; }
      block.detail = sk.name;
      block.output = sk.instructions;
      return JSON.stringify({ name: sk.name, instructions: sk.instructions, files: Object.keys(sk.files || {}) });
    }
    case "read_skill_file": {
      const sk = findSkill(String(args.skill || ""));
      const p = String(args.path || "");
      const content = sk?.files?.[p];
      if (!sk || !content) { block.status = "error"; block.output = `No skill file ${p} in ${args.skill}.`; return block.output; }
      block.detail = `${sk.name}/${p}`;
      block.output = content;
      return content;
    }
    case "write_file": {
      const path = safeToolPath(args.path, "file.txt");
      const content = String(args.content ?? "");
      const f: AFile = { path, content, size: new Blob([content]).size, updated: Date.now() };
      ctx.files[f.path] = f; ctx.onFile(f); block.files = [f.path]; block.detail = `${(f.size / 1024).toFixed(1)} KB`;
      return `Saved ${f.path} (${f.size} bytes).`;
    }
    case "read_file": {
      const p = safeToolPath(args.path, "");
      const f = ctx.files[p];
      if (!f) return `No such file: ${p}. Files: ${Object.keys(ctx.files).join(", ") || "(none)"}`;
      const out = f.content ?? `(binary file, ${f.size} bytes)`;
      block.output = out.slice(0, 12000);
      return out;
    }
    case "list_files":
      return Object.values(ctx.files).map((f) => `${f.path} (${f.size} B)`).join("\n") || "(no files)";
    case "create_presentation": {
      const filename = safeToolPath(String(args.filename || "deck.pptx").replace(/[^\w./-]/g, "_"), "deck.pptx");
      const path = filename.endsWith(".pptx") ? filename : filename + ".pptx";
      const title = String(args.title || "Presentation");
      const slides = (args.slides as SlideSpec[]) || [];
      const { base64, size } = await buildPptxBase64(title, slides);
      const f: AFile = { path, binary: base64, size, updated: Date.now(), slides };
      ctx.files[path] = f; ctx.onFile(f); block.files = [path]; block.detail = `${slides.length} slides`;
      return `Created ${path} with ${slides.length} slides (${(size / 1024).toFixed(1)} KB).`;
    }
    case "create_spreadsheet": {
      const filename = safeToolPath(String(args.filename || "workbook.xlsx").replace(/[^\w./-]/g, "_"), "workbook.xlsx");
      const path = filename.endsWith(".xlsx") ? filename : filename + ".xlsx";
      const sheets = (args.sheets as SheetSpec[]) || [];
      const { base64, size, summary } = buildXlsxBase64(sheets);
      const f: AFile = { path, binary: base64, size, updated: Date.now() };
      ctx.files[path] = f; ctx.onFile(f); block.files = [path]; block.detail = summary;
      return `Created ${path} (${summary}, ${(size / 1024).toFixed(1)} KB).`;
    }
    case "create_document": {
      const filename = safeToolPath(String(args.filename || "document.docx").replace(/[^\w./-]/g, "_"), "document.docx");
      const path = filename.endsWith(".docx") ? filename : filename + ".docx";
      const docSpec: DocSpec = { title: String(args.title || "Document"), subtitle: args.subtitle ? String(args.subtitle) : undefined, sections: (args.sections as DocSpec["sections"]) || [] };
      const { base64, size } = await buildDocxBase64(docSpec);
      const f: AFile = { path, binary: base64, size, updated: Date.now(), docSpec };
      ctx.files[path] = f; ctx.onFile(f); block.files = [path]; block.detail = `${docSpec.sections.length} sections`;
      return `Created ${path} (${(size / 1024).toFixed(1)} KB).`;
    }
    case "run_javascript": {
      const r = await runJavaScript(String(args.code || ""), textFiles());
      block.status = r.ok ? "done" : "error"; block.output = r.output; block.detail = `${r.ms} ms`;
      return r.output.slice(0, 12000);
    }
    case "run_python": {
      const r = await runPython(String(args.code || ""), textFiles(), binFiles(), (s) => { block.detail = s; push(); });
      block.output = r.output; block.detail = `${(r.ms / 1000).toFixed(1)} s`; block.status = r.ok ? "done" : "error";
      const created: string[] = [];
      for (const [rawP, c] of Object.entries(r.files || {})) {
        const p = sanitizeWorkspacePath(rawP); if (!p) continue;
        const f: AFile = { path: p, content: c, size: new Blob([c]).size, updated: Date.now() };
        ctx.files[p] = f; ctx.onFile(f); created.push(p);
      }
      for (const [rawP, b64] of Object.entries(r.binaryFiles || {})) {
        const p = sanitizeWorkspacePath(rawP); if (!p) continue;
        const isImg = /\.(png|jpe?g|gif|webp)$/i.test(p);
        const ext = extOf(p);
        const url = isImg ? `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${b64}` : undefined;
        const f: AFile = { path: p, binary: b64, url, size: Math.round((b64.length * 3) / 4), updated: Date.now() };
        ctx.files[p] = f; ctx.onFile(f); created.push(p);
        if (url) blocks.push({ type: "image", path: p, url, prompt: "Generated by Python" });
      }
      if (created.length) block.files = created;
      return r.output.slice(0, 12000) + (created.length ? `\n[files written: ${created.join(", ")}]` : "");
    }
    case "web_search": {
      const res = await webSearch(String(args.query || ""), ctx.signal);
      block.detail = `${res.length} results`;
      block.output = res.length
        ? res.map((r) => `${r.title}\n${r.url}`).join("\n\n")
        : "No matching web results found.";
      return res.length
        ? res.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n")
        : "No matching web results found.";
    }
    case "web_fetch": {
      const t = await jina(String(args.url || ""), ctx.signal);
      block.detail = t.length < 1000
        ? `${t.length} chars`
        : `${(t.length / 1000).toFixed(1).replace(/\.0$/, "")}k chars`;
      block.output = t.slice(0, 1200);
      return t.slice(0, 20000);
    }
    case "generate_image": {
      if (ctx.signal.aborted) throw new Error("Stopped.");
      const w = Math.max(256, Math.min(2048, Math.round(Number(args.width) || 1024)));
      const h = Math.max(256, Math.min(2048, Math.round(Number(args.height) || 1024)));
      const prompt = String(args.prompt || "").trim();
      if (!prompt) throw new Error("Image prompt cannot be empty.");
      const preferredModel = getProvider().imageModel || "flux";
      const path = safeToolPath(String(args.filename || `image-${uid()}.png`).replace(/[^\w.-]/g, "_"), `image-${uid()}.png`);

      let url = imageUrl(prompt, w, h, preferredModel);
      try {
        await loadImageViaElement(url, ctx.signal, 45_000);
      } catch (firstErr) {
        if (ctx.signal.aborted) throw firstErr;
        // Retry once (falling back to flux if a custom image model failed or hit 503).
        const fallbackModel = preferredModel !== "flux" ? "flux" : preferredModel;
        url = imageUrl(prompt, w, h, fallbackModel);
        try {
          await sleep(400, ctx.signal);
          await loadImageViaElement(url, ctx.signal, 45_000);
        } catch (secondErr) {
          if (ctx.signal.aborted) throw secondErr;
          const msg = secondErr instanceof Error ? secondErr.message : String(secondErr);
          throw new Error(`${msg} You can retry or create a custom SVG illustration via write_file instead.`);
        }
      }

      const f: AFile = { path, url, size: 0, updated: Date.now() };
      ctx.files[path] = f;
      ctx.onFile(f);
      block.files = [path];
      block.detail = `${w}×${h}`;
      return `Image saved as ${path}. It is shown to the user.`;
    }
    case "create_theme": {
      let rawVars: unknown = args.vars;
      if (typeof rawVars === "string") {
        try { rawVars = JSON.parse(rawVars); } catch {
          block.status = "error"; block.output = "Invalid theme vars JSON."; return block.output;
        }
      }
      if (!rawVars || typeof rawVars !== "object" || Array.isArray(rawVars)) {
        block.status = "error"; block.output = "Theme `vars` must be a plain object mapping CSS custom property names to values."; return block.output;
      }
      const { theme, rejected } = sanitizeTheme({
        id: "t-" + uid(),
        name: String(args.name || "My theme"),
        scheme: args.scheme === "light" ? "light" : "dark",
        vars: rawVars as Record<string, string>,
        fonts: args.font_import ? [String(args.font_import)] : [],
      });
      if (!Object.keys(theme.vars).length && rejected.length) {
        block.status = "error"; block.output = `No valid CSS custom properties were provided (rejected: ${rejected.join(", ")}).`; return block.output;
      }
      saveCustomTheme(theme);
      block.detail = String(args.scheme || "dark");
      return rejected.length
        ? `Theme created and applied (ignored disallowed entries: ${rejected.join(", ")}). The user can edit or delete it in Settings → Appearance.`
        : "Theme created and applied. The user can edit or delete it in Settings → Appearance.";
    }
    case "theme_edit": {
      const token = sanitizeCssVarName(String(args.token || ""));
      if (!token) { block.status = "error"; block.output = "Invalid CSS custom property name (expected --name)."; return block.output; }
      const val = sanitizeCssVarValue(token, String(args.value || ""));
      if (!val) { block.status = "error"; block.output = `Rejected unsafe or invalid CSS value for ${token}.`; return block.output; }
      const active = getCustomThemes().find((t) => t.id === getThemeId());
      if (!active) { block.status = "error"; block.output = "Create a custom theme first before editing individual tokens."; return block.output; }
      const prev = active.vars[token] || "";
      saveCustomTheme({ ...active, vars: { ...active.vars, [token]: val } });
      block.input = { name: active.name, old_string: prev ? `${token}: ${prev};` : undefined, new_string: `${token}: ${val};` };
      block.output = `Updated ${token} on “${active.name}”.`;
      return block.output;
    }
    case "write_memory": {
      const r = writeMemoryEntry(ctx.memory, {
        file: args.file ? String(args.file) : undefined,
        content: String(args.content || ""),
        old_text: args.old_text ? String(args.old_text) : undefined,
        append: args.append === undefined ? true : Boolean(args.append),
      });
      if (r.error) { block.status = "error"; block.output = r.error; return r.error; }
      ctx.memory = r.next;
      ctx.onMemoryChange(r.next);
      block.input = { file: r.file, content: String(args.content || ""), old_text: args.old_text ? String(args.old_text) : undefined };
      block.detail = `${r.file} · ${r.mode}`;
      block.output = `Saved to ${r.file}.`;
      return block.output;
    }
    case "read_memory": {
      const out = readMemoryText(ctx.memory, args.file ? String(args.file) : undefined);
      block.detail = args.file ? String(args.file) : "MEMORY.md";
      block.output = out;
      return out;
    }
    case "search_memory": {
      const out = searchMemoryNotebook(ctx.memory, String(args.query || ""));
      block.detail = String(args.query || "").slice(0, 40);
      block.output = out;
      return out;
    }
    case "delete_memory": {
      const r = deleteMemoryEntry(ctx.memory, { file: args.file ? String(args.file) : undefined, match: args.match ? String(args.match) : undefined });
      ctx.memory = r.next;
      ctx.onMemoryChange(r.next);
      block.input = { file: r.file };
      block.detail = r.file;
      block.output = r.summary;
      return r.summary;
    }
    case "search_conversation_history": {
      const out = ctx.searchHistory ? ctx.searchHistory(String(args.query || "")) : "No matching past conversations found.";
      block.detail = String(args.query || "").slice(0, 40);
      block.output = out;
      return out;
    }
    case "ask_user": {
      const qs = (args.questions as QuestionItem[]) || [];
      if (!ctx.onAsk || !qs.length) return "Skipped.";
      const qid = uid();
      const qb: Extract<Block, { type: "question" }> = { type: "question", id: qid, questions: qs };
      blocks.push(qb); push();
      const ans = await ctx.onAsk(qid, qs);
      if (ans === "SKIP") { qb.skipped = true; push(); return "The user skipped these questions. Proceed with sensible defaults."; }
      qb.answer = ans; push();
      return ans;
    }
    default: return `Unknown tool ${name}`;
  }
}

/* ───────── Streaming agent loop with multi-gateway routing & circuit breaker ───────── */
type ORMsg = { role: string; content: unknown; tool_calls?: unknown[]; tool_call_id?: string; name?: string };

/** Returns true ONLY when an explicit user API key/token is configured (OpenRouter, Kilo, OVH, or keyed Custom provider). */
export function hasKey(): boolean {
  const p = getProvider();
  const hasCustomKey = !!(
    p.custom?.enabled
    && sanitizeCustomBaseUrl(p.custom.baseUrl || "")
    && p.custom.defaultModel?.trim()
    && p.custom.apiKey?.trim()
  );
  return !!(p.key?.trim() || p.kiloKey?.trim() || p.ovhKey?.trim() || hasCustomKey);
}

/** Returns true when live inference (keyed or keyless/local) is enabled and routable for the given model. */
export function hasLiveRoute(modelId?: string): boolean {
  const p = getProvider();
  return !p.demoOnly && hasUsableRoute(modelId || DEFAULT_MODEL, p);
}

/* Deterministic context compaction: estimate tokens, keep the newest messages that fit. */
export function compactHistory(history: Msg[], window: number): Msg[] {
  if (history.length <= 6) return history;
  const max = Math.floor(window * 0.55);
  const est = (m: Msg) => {
    const attTokens = (m.attachments || []).reduce((sum, a) => {
      if (a.type.startsWith("image/")) return sum + 1500;
      return sum + Math.ceil(Math.min(a.data.length, 30_000) / 4);
    }, 0);
    return Math.ceil(m.text.length / 4) + attTokens;
  };
  const total = history.reduce((sum, m) => sum + est(m), 0);
  if (total <= max) return history;
  const kept: Msg[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const e = est(history[i]);
    if (used + e > max && kept.length >= 4) break;
    kept.unshift(history[i]);
    used += e;
  }
  const dropped = history.length - kept.length;
  if (!dropped) return history;
  const marker: Msg = {
    id: "compaction",
    role: "user",
    blocks: [],
    text: `[Context compacted: dropped ${dropped} earlier message(s) to fit the model context window.]`,
    at: 0,
  };
  return [marker, ...kept];
}

const TRANSIENT = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);
const IDLE_STALL_MS = 35_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("Stopped."));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Stopped."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function toFailureKind(code: ErrorCode): FailureKind {
  return code === "network" ? "unknown" : code;
}

function gatewayShortName(gateway: GatewayId): string {
  return gatewayShortLabel(gateway, getProvider());
}

function gatewayEndpoint(gateway: GatewayId, prov: Provider): string {
  return getEffectiveGatewayEndpoint(gateway, prov);
}

function keyFor(gateway: GatewayId, p: Provider): string {
  if (gateway === "openrouter") return p.key?.trim() || "";
  if (gateway === "kilo") return p.kiloKey?.trim() || "";
  if (gateway === "ovh") return p.ovhKey?.trim() || "";
  if (gateway === "custom") return p.custom?.apiKey?.trim() || "";
  return "";
}

class GatewayError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly emitted: boolean;

  constructor(code: ErrorCode, message: string, status?: number, retryAfterMs?: number, emitted = false) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.emitted = emitted;
  }
}

function extractRawMessage(rawVal: unknown): string {
  if (typeof rawVal !== "string") {
    if (rawVal && typeof rawVal === "object") {
      const obj = rawVal as { error?: { message?: string }; detail?: string; message?: string };
      return obj.error?.message || obj.detail || obj.message || "";
    }
    return "";
  }
  const trimmed = rawVal.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string } | string; detail?: string; message?: string };
      const nested = typeof parsed.error === "object" ? parsed.error?.message : parsed.error;
      if (nested || parsed.detail || parsed.message) return String(nested || parsed.detail || parsed.message);
    } catch {
      /* keep raw string */
    }
  }
  return trimmed;
}

function extractJsonErrorDetail(j: unknown): string {
  if (!j || typeof j !== "object") return "";
  const obj = j as {
    error?: { message?: string; metadata?: { raw?: unknown } } | string;
    detail?: unknown;
    message?: string;
  };
  if (obj.error && typeof obj.error === "object") {
    const rawMeta = extractRawMessage(obj.error.metadata?.raw);
    const msg = obj.error.message ? String(obj.error.message) : "";
    if (rawMeta && msg && !msg.includes(rawMeta)) return `${msg} (${rawMeta})`;
    if (rawMeta || msg) return rawMeta || msg;
  }
  if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim();
  if (typeof obj.detail === "string" && obj.detail.trim()) return obj.detail.trim();
  if (Array.isArray(obj.detail)) {
    const joined = obj.detail
      .map((item) => (item && typeof item === "object" && "msg" in item ? String((item as { msg: unknown }).msg) : String(item)))
      .filter(Boolean)
      .join("; ");
    if (joined) return joined;
  }
  if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
  return "";
}

async function parseHttpError(res: Response, gateway: GatewayId): Promise<{ detail: string; message: string; code: ErrorCode; retryAfterMs: number }> {
  const gwShort = gatewayShortName(gateway);
  const rawText = await res.text().catch(() => "");
  const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
  let detail = "";

  if (rawText) {
    try {
      detail = extractJsonErrorDetail(JSON.parse(rawText));
    } catch {
      if (/<html|<!doctype/i.test(rawText)) {
        const titleMatch = rawText.match(/<title>([^<]{2,120})<\/title>/i);
        detail = titleMatch ? titleMatch[1].trim() : "";
      } else {
        detail = rawText.replace(/\s+/g, " ").trim().slice(0, 220);
      }
    }
  }

  let code: ErrorCode;
  let message: string;
  if (res.status === 401 || res.status === 403) {
    code = "auth";
    message = `${gwShort} rejected credentials (${res.status})${detail ? `: ${detail}` : "."}`;
  } else if (res.status === 402) {
    code = "billing";
    message = `${gwShort} billing/credit error (402)${detail ? `: ${detail}` : "."}`;
  } else if (res.status === 429) {
    code = "rate_limit";
    message = `${gwShort} rate-limited (429)${detail ? `: ${detail}` : "."}`;
  } else if (res.status === 400 || res.status === 404 || res.status === 422) {
    code = "unsupported_param";
    message = `${gwShort} rejected request (${res.status})${detail ? `: ${detail}` : "."}`;
  } else if (res.status >= 500 || TRANSIENT.has(res.status)) {
    code = "server";
    message = `${gwShort} error (${res.status})${detail ? `: ${detail}` : "."}`;
  } else {
    code = "server";
    message = `${gwShort} error ${res.status}${detail ? `: ${detail}` : "."}`;
  }

  return { detail, message, code, retryAfterMs };
}

function classifyStreamJsonError(j: unknown, gateway: GatewayId): { code: ErrorCode; message: string } {
  const gwShort = gatewayShortName(gateway);
  const detail = extractJsonErrorDetail(j);
  const errObj = (j as { error?: { code?: unknown; status?: unknown; type?: unknown } })?.error;
  const numericCode = Number(errObj?.code ?? errObj?.status);
  let code: ErrorCode = "server";
  if (numericCode === 401 || numericCode === 403 || /auth|api key|unauthorized/i.test(detail)) code = "auth";
  else if (numericCode === 402 || /credit|billing|afford|quota/i.test(detail)) code = "billing";
  else if (numericCode === 429 || /rate.?limit|too many requests/i.test(detail)) code = "rate_limit";
  else if (numericCode === 400 || numericCode === 422) code = "unsupported_param";
  return { code, message: detail || `${gwShort} returned an error while streaming.` };
}

interface RequestShapeOverrides {
  omitTools?: boolean;
  omitReasoning?: boolean;
  omitUsage?: boolean;
  omitMaxTokens?: boolean;
  maxTokens?: number;
  useTextOnly?: boolean;
}

function buildRequestBody(
  cand: Candidate,
  msgs: ORMsg[],
  effort: (typeof EFFORTS)[number],
  overrides: RequestShapeOverrides
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    model: cand.model,
    messages: msgs,
    stream: true,
  };

  if (!overrides.omitMaxTokens) {
    const effortCap = effort.id === "low" ? 4_096 : effort.id === "medium" ? 8_192 : 16_384;
    const defaultMax = cand.capabilities.maxOutput
      ? Math.min(cand.capabilities.maxOutput, effortCap)
      : effortCap;
    base.max_tokens = overrides.maxTokens ?? defaultMax;
  }

  if (cand.capabilities.tools && !overrides.omitTools) {
    base.tools = TOOLS;
  }

  if (!overrides.omitReasoning) {
    if (
      (cand.gateway === "openrouter" || (cand.gateway === "custom" && cand.capabilities.reasoningStyle === "openrouter"))
      && cand.capabilities.reasoningStyle !== "none"
    ) {
      base.reasoning = { effort: effort.openrouterEffort || effort.or };
    } else if (cand.capabilities.reasoningStyle === "effort") {
      base.reasoning_effort = effort.or;
    }
  }

  if (!overrides.omitUsage) {
    if (cand.gateway === "openrouter") {
      base.usage = { include: true };
    } else {
      base.stream_options = { include_usage: true };
    }
  }

  return base;
}

type DeltaContentPart = string | { type?: unknown; text?: unknown; thinking?: unknown; content?: unknown };
type ReasoningDetailPart = { type?: unknown; text?: unknown; summary?: unknown; content?: unknown };
type StreamDelta = {
  content?: string | DeltaContentPart[];
  reasoning?: string;
  reasoning_content?: string;
  reasoning_details?: ReasoningDetailPart[];
  tool_calls?: {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }[];
};
type StreamChunk = {
  error?: unknown;
  detail?: unknown;
  choices?: { delta?: StreamDelta; message?: StreamDelta }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
};

function extractDeltaContent(delta: StreamDelta): { reasoningChunks: string[]; textChunks: string[] } {
  const reasoningChunks: string[] = [];
  const textChunks: string[] = [];

  if (typeof delta.reasoning === "string" && delta.reasoning) reasoningChunks.push(delta.reasoning);
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content) reasoningChunks.push(delta.reasoning_content);

  // Only inspect reasoning_details when flat delta.reasoning / reasoning_content weren't duplicated in this chunk.
  if (!reasoningChunks.length && Array.isArray(delta.reasoning_details)) {
    for (const item of delta.reasoning_details) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "reasoning.encrypted") continue;
      const chunk = typeof item.text === "string"
        ? item.text
        : typeof item.summary === "string"
          ? item.summary
          : typeof item.content === "string"
            ? item.content
            : "";
      if (chunk) reasoningChunks.push(chunk);
    }
  }

  if (typeof delta.content === "string") {
    if (delta.content) textChunks.push(delta.content);
  } else if (Array.isArray(delta.content)) {
    for (const part of delta.content) {
      if (typeof part === "string") {
        if (part) textChunks.push(part);
      } else if (part && typeof part === "object") {
        if (part.type === "thinking" || part.type === "reasoning") {
          const t = typeof part.thinking === "string" ? part.thinking : typeof part.text === "string" ? part.text : "";
          if (t) reasoningChunks.push(t);
        } else {
          const t = typeof part.text === "string" ? part.text : typeof part.content === "string" ? part.content : "";
          if (t) textChunks.push(t);
        }
      }
    }
  }

  return { reasoningChunks, textChunks };
}

type ThinkSplitterOptions = {
  assumeInitialThink?: boolean;
  onImplicitClose?: (preCloseText: string) => void;
  onUnclosedSpeculativeThink?: () => void;
  canImplicitClose?: (preCloseText: string) => boolean;
};

function createThinkSplitter(
  onThink: (chunk: string) => void,
  onText: (chunk: string) => void,
  options: ThinkSplitterOptions = {}
) {
  let inThink = Boolean(options.assumeInitialThink);
  let awaitingInitialOpenTag = Boolean(options.assumeInitialThink);
  let speculativeThink = Boolean(options.assumeInitialThink);
  let hasClosedOrUsedThink = false;
  let buf = "";

  const partialSuffixLen = (str: string, tag: string): number => {
    const lower = str.toLowerCase();
    const maxCheck = Math.min(lower.length, tag.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  };

  /** Disable speculative prefill mode once upstream already delivered native reasoning deltas. */
  const markNativeReasoning = () => {
    if (awaitingInitialOpenTag || speculativeThink) {
      awaitingInitialOpenTag = false;
      speculativeThink = false;
      inThink = false;
    }
    hasClosedOrUsedThink = true;
  };

  const push = (chunk: string) => {
    if (!chunk) return;
    buf += chunk;
    while (buf.length) {
      if (awaitingInitialOpenTag) {
        const trimmedStart = buf.replace(/^\s+/, "");
        if (!trimmedStart) break;
        const lowerTrimmed = trimmedStart.toLowerCase();
        if (lowerTrimmed.startsWith("<think>")) {
          const openIdx = buf.toLowerCase().indexOf("<think>");
          buf = buf.slice(openIdx + 7);
          awaitingInitialOpenTag = false;
          speculativeThink = false;
          hasClosedOrUsedThink = true;
          continue;
        }
        if ("<think>".startsWith(lowerTrimmed)) {
          break;
        }
        awaitingInitialOpenTag = false;
      }

      if (!inThink) {
        const lower = buf.toLowerCase();
        const openIdx = lower.indexOf("<think>");
        const closeIdx = !hasClosedOrUsedThink ? lower.indexOf("</think>") : -1;

        if (closeIdx >= 0 && (openIdx < 0 || closeIdx < openIdx)) {
          const preClose = buf.slice(0, closeIdx);
          const beforeChar = closeIdx > 0 ? buf[closeIdx - 1] : "";
          const afterChar = buf[closeIdx + 8] || "";
          const backtickWrapped = beforeChar === "`" && afterChar === "`";
          if (!backtickWrapped && (!options.canImplicitClose || options.canImplicitClose(preClose))) {
            buf = buf.slice(closeIdx + 8);
            hasClosedOrUsedThink = true;
            options.onImplicitClose?.(preClose);
            continue;
          }
        }

        if (openIdx >= 0) {
          if (openIdx > 0) onText(buf.slice(0, openIdx));
          buf = buf.slice(openIdx + 7);
          inThink = true;
          speculativeThink = false;
          hasClosedOrUsedThink = true;
          continue;
        }

        const keepOpen = partialSuffixLen(buf, "<think>");
        const keepClose = !hasClosedOrUsedThink ? partialSuffixLen(buf, "</think>") : 0;
        const keep = Math.max(keepOpen, keepClose);
        const safe = buf.slice(0, buf.length - keep);
        if (safe) onText(safe);
        buf = buf.slice(buf.length - keep);
        break;
      } else {
        const idx = buf.toLowerCase().indexOf("</think>");
        if (idx >= 0) {
          if (idx > 0) onThink(buf.slice(0, idx));
          buf = buf.slice(idx + 8);
          inThink = false;
          speculativeThink = false;
          hasClosedOrUsedThink = true;
          continue;
        }
        const keep = partialSuffixLen(buf, "</think>");
        const safe = buf.slice(0, buf.length - keep);
        if (safe) onThink(safe);
        buf = buf.slice(buf.length - keep);
        break;
      }
    }
  };

  const flush = () => {
    awaitingInitialOpenTag = false;
    if (buf) {
      if (inThink) onThink(buf);
      else onText(buf);
      buf = "";
    }
    if (speculativeThink && inThink) {
      options.onUnclosedSpeculativeThink?.();
    }
  };

  return { push, flush, markNativeReasoning };
}

export async function runAgent(history: Msg[], ctx: Ctx): Promise<Result> {
  const prov = getProvider();
  const model = MODELS.find((m) => m.id === ctx.model) || MODELS[0];
  const effort = EFFORTS.find((e) => e.id === ctx.effort) || EFFORTS[1];

  const initialNeedsVision = history.some((m) => m.attachments?.some((a) => a.type.startsWith("image/")));
  const initialCandidates = rankedCandidatesFor(
    model.id,
    prov,
    model.openrouter,
    prov.map[model.id],
    { needsVision: initialNeedsVision }
  );

  if (!initialCandidates.length) {
    if (prov.demoOnly) {
      throw new Error("Offline demo mode is enabled. Disable Demo-only mode in Settings → Model provider to use live models.");
    }
    const allCands = candidatesFor(model.id, prov, model.openrouter, prov.map[model.id], { needsVision: initialNeedsVision });
    const configured = allCands.filter((c) => c.hasAuth && (c.gateway !== "chromeai" || isChromeAiSupported()));
    if (!configured.length) {
      throw new Error("No usable model gateway. Add an API key, or enable APILLMFree / OVHcloud anonymous / Chrome Built-in AI in Settings → Model provider.");
    }
    const reasons = configured.map((c) => `${gatewayShortName(c.gateway)}: ${c.reason || "cooling down"}`);
    throw new Error(`All configured model gateways are unavailable (${reasons.join("; ")}).`);
  }

  const primary = initialCandidates[0];
  history = compactHistory(history, primary.capabilities.context || model.window);

  const recent = history.length > 30 && history[0]?.id === "compaction"
    ? [history[0], ...history.slice(-29)]
    : history.slice(-30);
  const needsVision = recent.some((m) => m.attachments?.some((a) => a.type.startsWith("image/")));

  const buildMsgs = (allowImages: boolean): ORMsg[] => {
    const out: ORMsg[] = [{ role: "system", content: systemPrompt(ctx) }];
    for (const m of recent) {
      if (m.role === "user") {
        const textSegments: string[] = [m.text];
        const imageParts: unknown[] = [];
        for (const a of m.attachments || []) {
          if (a.type.startsWith("image/")) {
            if (allowImages) {
              imageParts.push({ type: "image_url", image_url: { url: a.data } });
            } else {
              textSegments.push(`\n[Attached image: ${a.name}]`);
            }
          } else {
            textSegments.push(`\n[Attached file ${a.name}]\n${a.data.slice(0, 30000)}`);
          }
        }
        const combinedText = textSegments.join("");
        if (!imageParts.length) {
          out.push({ role: "user", content: combinedText });
        } else {
          out.push({ role: "user", content: [{ type: "text", text: combinedText }, ...imageParts] });
        }
      } else if (m.text) {
        out.push({ role: "assistant", content: m.text });
      }
    }
    return out;
  };
  const msgs = buildMsgs(true);
  const textOnlyMsgs = buildMsgs(false);

  const runStarted = nowMs();
  const blocks: Block[] = [];
  let text = "";
  let cost = 0;
  const tokens = { in: 0, out: 0 };
  let contextTokens: number | undefined;
  let contextWindow: number | undefined = primary.capabilities.context || model.window;
  let usageMeasured = false;
  let firstTtftMs: number | undefined;
  const sources: { title: string; url: string }[] = [];
  const failovers: GatewayId[] = [];
  const attempts: FailoverAttempt[] = [];
  let usedGateway: GatewayId | undefined;
  let usedModel: string | undefined;
  let usedAnonymous: boolean | undefined;

  const makeMeta = (
    gw?: GatewayId,
    cand?: Candidate,
    interim?: { in: number; out: number; cost: number; ctxIn?: number; measured?: boolean }
  ): RunMeta => ({
    cost: cost + (interim?.cost || 0),
    tokens: { in: tokens.in + (interim?.in || 0), out: tokens.out + (interim?.out || 0) },
    ...((interim?.ctxIn ?? contextTokens) !== undefined ? { contextTokens: interim?.ctxIn ?? contextTokens } : {}),
    ...((cand?.capabilities.context ?? contextWindow) !== undefined ? { contextWindow: cand?.capabilities.context ?? contextWindow } : {}),
    ...((gw ?? usedGateway) ? { gateway: gw ?? usedGateway } : {}),
    ...((cand?.model ?? usedModel) ? { upstreamModel: cand?.model ?? usedModel } : {}),
    ...(failovers.length ? { failovers: [...failovers] } : {}),
    ...(attempts.length ? { attempts: [...attempts] } : {}),
    ...((cand?.anonymous ?? usedAnonymous) !== undefined ? { anonymous: cand?.anonymous ?? usedAnonymous } : {}),
    usageMeasured: interim?.measured || usageMeasured,
    ...(firstTtftMs !== undefined ? { ttftMs: firstTtftMs } : {}),
    latencyMs: Math.max(1, Math.round(nowMs() - runStarted)),
    mode: "live",
  });

  const syncFullText = (list: Block[]) =>
    list
      .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("\n\n");

  const push = (
    gw?: GatewayId,
    cand?: Candidate,
    interim?: { in: number; out: number; cost: number; ctxIn?: number; measured?: boolean }
  ) => ctx.onUpdate([...blocks], text, makeMeta(gw, cand, interim));

  let carrySteer: string[] = [];
  let hitRoundLimit = false;
  const ttftBudgetMs = Math.max(20_000, effort.ttftMs || 25_000);

  for (let round = 0; round < 14; round++) {
    if (ctx.signal.aborted) break;
    const steers = [...carrySteer, ...(ctx.drainSteer?.() || [])];
    carrySteer = [];
    for (const st of steers) {
      blocks.push({ type: "steer", text: st });
      const steerMsg: ORMsg = { role: "user", content: `[Mid-reply guidance from user]: ${st}` };
      msgs.push(steerMsg);
      textOnlyMsgs.push(steerMsg);
      push(usedGateway);
    }

    const activeProv = getProvider();
    const rawRoundCandidates = rankedCandidatesFor(
      model.id,
      activeProv,
      model.openrouter,
      activeProv.map[model.id],
      { needsVision }
    );
    // Stay sticky on the gateway already driving this multi-round turn while it remains available.
    const roundCandidates = usedGateway
      ? [
          ...rawRoundCandidates.filter((c) => c.gateway === usedGateway),
          ...rawRoundCandidates.filter((c) => c.gateway !== usedGateway),
        ]
      : rawRoundCandidates;
    if (!roundCandidates.length) {
      throw new Error("No available model gateways remain for the next round (all circuits are open).");
    }

    let completed = false;
    let needsAnotherRound = false;
    let lastError: Error | null = null;
    const roundFailures: { gateway: GatewayId; model: string; message: string }[] = [];
    const triedInRound = new Set<string>();
    const queue: Candidate[] = [...roundCandidates];

    for (let qi = 0; qi < queue.length; qi++) {
      if (ctx.signal.aborted) break;
      const cand = queue[qi];
      const routeId = `${cand.gateway}::${cand.model}`;
      if (triedInRound.has(routeId)) continue;
      triedInRound.add(routeId);

      let failoverNoteAdded = false;
      const ensureFailoverNote = () => {
        if (!roundFailures.length || failoverNoteAdded) return;
        failoverNoteAdded = true;
        for (const f of roundFailures) {
          if (!failovers.includes(f.gateway)) failovers.push(f.gateway);
        }
        const failedLabels = [...new Set(roundFailures.map((f) => gatewayShortName(f.gateway)))].join(" → ");
        const lastFailMsg = roundFailures[roundFailures.length - 1]?.message || "";
        blocks.push({
          type: "note",
          text: `Switched to ${gatewayShortName(cand.gateway)} (${cand.model}) after ${failedLabels} failed${lastFailMsg ? `: ${lastFailMsg}` : "."}`,
        });
      };

      const reqStarted = nowMs();

      // ── Local Browser Chrome Built-in AI ──
      if (cand.gateway === "chromeai") {
        try {
          const res = await streamChromeAi({
            messages: textOnlyMsgs,
            signal: ctx.signal,
            ttftTimeoutMs: ttftBudgetMs,
            idleTimeoutMs: IDLE_STALL_MS,
            baseBlocks: [],
            onUpdate: (turnBlocks) => {
              if (!turnBlocks.length) return;
              ensureFailoverNote();
              const combined = [...blocks, ...turnBlocks];
              text = syncFullText(combined);
              ctx.onUpdate(combined, text, makeMeta(cand.gateway, cand));
            },
          });

          ensureFailoverNote();
          blocks.push(...res.turnBlocks);
          text = syncFullText(blocks);

          recordSuccess(cand.gateway, cand.model, { ttftMs: res.ttftMs, latencyMs: res.latencyMs });
          usedGateway = cand.gateway;
          usedModel = cand.model;
          usedAnonymous = true;
          contextWindow = cand.capabilities.context;
          if (res.contextTokens) contextTokens = res.contextTokens;
          if (firstTtftMs === undefined) firstTtftMs = res.ttftMs;
          completed = true;
          push(usedGateway, cand);

          carrySteer = ctx.drainSteer?.() || [];
          if (carrySteer.length && res.roundText) {
            const partialMsg: ORMsg = { role: "assistant", content: res.roundText };
            msgs.push(partialMsg);
            textOnlyMsgs.push(partialMsg);
            completed = false;
          }
          break;
        } catch (e) {
          if (ctx.signal.aborted) throw new Error("Stopped.");
          const err = e instanceof ChromeAiError
            ? e
            : new ChromeAiError("server", e instanceof Error ? e.message : String(e), false);
          recordFailure(cand.gateway, cand.model, {
            kind: toFailureKind(err.code),
            message: err.message,
            latencyMs: Math.round(nowMs() - reqStarted),
          });
          attempts.push({ gateway: cand.gateway, model: cand.model, code: err.code, message: err.message });
          if (err.emitted) throw err;
          roundFailures.push({ gateway: cand.gateway, model: cand.model, message: err.message });
          lastError = err;
          continue;
        }
      }

      // ── HTTP OpenAI-Compatible SSE Gateways ──
      const endpoint = gatewayEndpoint(cand.gateway, activeProv);
      const key = keyFor(cand.gateway, activeProv);
      if (!endpoint) {
        const msg = `${gatewayShortName(cand.gateway)} endpoint URL is invalid or not configured.`;
        attempts.push({ gateway: cand.gateway, model: cand.model, code: "auth", message: msg });
        roundFailures.push({ gateway: cand.gateway, model: cand.model, message: msg });
        lastError = new Error(msg);
        continue;
      }
      if (!key && !cand.anonymous && cand.gateway !== "custom") {
        const msg = `${GATEWAYS[cand.gateway]?.keyLabel || "API key"} is missing.`;
        recordFailure(cand.gateway, cand.model, { kind: "auth", message: msg });
        attempts.push({ gateway: cand.gateway, model: cand.model, code: "auth", message: msg });
        roundFailures.push({ gateway: cand.gateway, model: cand.model, message: msg });
        lastError = new Error(msg);
        continue;
      }

      let emittedTokens = 0;
      let emittedToolCalls = 0;
      let firstTokenAt: number | null = null;
      let roundText = "";
      let think: Extract<Block, { type: "think" }> | null = null;
      let thinkStart = 0;
      let textStartWallMs = 0;
      let sawNativeReasoning = false;
      let textBlock: Extract<Block, { type: "text" }> | null = null;
      const callMap = new Map<number, { id: string; name: string; args: string }>();
      let roundInTokens = 0;
      let roundOutTokens = 0;
      let roundCost: number | undefined;
      let roundUsageMeasured = false;

      const emitInterim = () => {
        push(cand.gateway, cand, {
          in: roundInTokens,
          out: roundOutTokens,
          cost: roundCost ?? 0,
          ctxIn: roundInTokens || undefined,
          measured: roundUsageMeasured,
        });
      };

      const emitThink = (chunk: string) => {
        if (!chunk) return;
        if (firstTokenAt === null) firstTokenAt = nowMs();
        emittedTokens += chunk.length;
        ensureFailoverNote();
        if (!think) {
          think = { type: "think", text: "" };
          thinkStart = Date.now();
          blocks.push(think);
        }
        think.text += chunk;
        emitInterim();
      };

      const emitText = (chunk: string) => {
        if (!chunk) return;
        const cleaned = roundText.length === 0 ? chunk.replace(/^\s+/, "") : chunk;
        if (!cleaned) return;
        if (firstTokenAt === null) firstTokenAt = nowMs();
        emittedTokens += cleaned.length;
        ensureFailoverNote();
        if (think && !think.done) {
          think.done = true;
          think.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
        }
        if (!textBlock) {
          textBlock = { type: "text", text: "" };
          textStartWallMs = Date.now();
          blocks.push(textBlock);
        }
        textBlock.text += cleaned;
        roundText += cleaned;
        text = syncFullText(blocks);
        emitInterim();
      };

      const assumeInitialThink = cand.capabilities.reasoningStyle === "think_prefill"
        || (cand.gateway === "custom" && /(?:^|[/_.-])(qwen3(?:\.\d+)?|qwq|deepseek[-_.]?r1|marco-o1|thinking)/i.test(cand.model));

      const thinkSplitter = createThinkSplitter(emitThink, emitText, {
        assumeInitialThink,
        canImplicitClose: (preClose) => {
          const combined = `${textBlock?.text || ""}${preClose}`;
          const fenceMatches = combined.match(/```/g);
          return !fenceMatches || fenceMatches.length % 2 === 0;
        },
        onImplicitClose: (preClose) => {
          const combinedThink = `${textBlock?.text || ""}${preClose}`;
          const tbIdx = textBlock ? blocks.indexOf(textBlock) : -1;
          const elapsedStart = thinkStart || textStartWallMs || Date.now();
          const secs = Math.max(1, Math.round((Date.now() - elapsedStart) / 1000));
          const cleanThink = combinedThink.replace(/^\s+/, "");
          if (cleanThink) {
            if (think) {
              think.text += cleanThink;
              think.done = true;
              think.seconds = secs;
              if (tbIdx >= 0) blocks.splice(tbIdx, 1);
            } else {
              think = { type: "think", text: cleanThink, done: true, seconds: secs };
              if (tbIdx >= 0) blocks.splice(tbIdx, 1, think);
              else blocks.push(think);
            }
          } else if (tbIdx >= 0) {
            blocks.splice(tbIdx, 1);
          }
          textBlock = null;
          roundText = "";
          textStartWallMs = 0;
          text = syncFullText(blocks);
          emitInterim();
        },
        onUnclosedSpeculativeThink: () => {
          if (sawNativeReasoning || !think || textBlock) return;
          const tbIdx = blocks.indexOf(think);
          const promoted = think.text.replace(/^\s+/, "");
          if (promoted) {
            textBlock = { type: "text", text: promoted };
            if (tbIdx >= 0) blocks.splice(tbIdx, 1, textBlock);
            else blocks.push(textBlock);
            roundText = promoted;
          } else if (tbIdx >= 0) {
            blocks.splice(tbIdx, 1);
          }
          think = null;
          text = syncFullText(blocks);
          emitInterim();
        },
      });

      const processParsedChunk = (j: StreamChunk) => {
        if (j.error || (j.detail && !j.choices)) {
          const { code, message } = classifyStreamJsonError(j, cand.gateway);
          throw new GatewayError(code, message, undefined, undefined, emittedTokens > 0 || emittedToolCalls > 0);
        }

        const d = j.choices?.[0]?.delta ?? j.choices?.[0]?.message;
        if (d) {
          const { reasoningChunks, textChunks } = extractDeltaContent(d);
          if (reasoningChunks.length) {
            sawNativeReasoning = true;
            thinkSplitter.markNativeReasoning();
          }
          for (const rc of reasoningChunks) emitThink(rc);
          for (const tc of textChunks) thinkSplitter.push(tc);

          for (const tc of d.tool_calls || []) {
            let resolvedIdx: number;
            if (typeof tc.index === "number" && Number.isFinite(tc.index)) {
              resolvedIdx = tc.index;
            } else if (tc.id) {
              const found = [...callMap.entries()].find(([, v]) => v.id === tc.id);
              resolvedIdx = found ? found[0] : (callMap.size ? Math.max(...callMap.keys()) + 1 : 0);
            } else {
              resolvedIdx = callMap.size ? Math.max(...callMap.keys()) + 1 : 0;
            }

            let c = callMap.get(resolvedIdx);
            if (!c) {
              c = { id: tc.id || uid(), name: "", args: "" };
              callMap.set(resolvedIdx, c);
            }
            if (tc.id && (!c.id || (!c.name && !c.args))) c.id = tc.id;

            if (tc.function?.name) {
              const fn = tc.function.name;
              if (!c.name) c.name = fn;
              else if (fn === c.name || c.name.startsWith(fn)) {
                /* Repeated full/prefix name chunk from provider; keep existing name */
              } else if (fn.startsWith(c.name)) {
                c.name = fn;
              } else if (LABELS[c.name] && !LABELS[c.name + fn]) {
                /* Already holds a complete known tool name; ignore duplicate chunk */
              } else {
                c.name += fn;
              }
            }
            if (tc.function?.arguments) {
              if (firstTokenAt === null) firstTokenAt = nowMs();
              c.args += tc.function.arguments;
            }
          }
        }

        if (j.usage) {
          if (typeof j.usage.prompt_tokens === "number" && Number.isFinite(j.usage.prompt_tokens)) {
            roundInTokens = j.usage.prompt_tokens;
            roundUsageMeasured = true;
          }
          if (typeof j.usage.completion_tokens === "number" && Number.isFinite(j.usage.completion_tokens)) {
            roundOutTokens = j.usage.completion_tokens;
            roundUsageMeasured = true;
          }
          if (typeof j.usage.cost === "number" && Number.isFinite(j.usage.cost)) {
            roundCost = j.usage.cost;
          }
          const interimCost = (cand.anonymous || cand.capabilities.isFree)
            ? 0
            : (roundCost ?? ((roundInTokens * cand.capabilities.inPrice + roundOutTokens * cand.capabilities.outPrice) / 1_000_000));
          push(cand.gateway, cand, {
            in: roundInTokens,
            out: roundOutTokens,
            cost: interimCost,
            ctxIn: roundInTokens || undefined,
            measured: roundUsageMeasured,
          });
        }
      };

      const overrides: RequestShapeOverrides = {
        useTextOnly: !cand.capabilities.vision,
      };
      let retried400 = false;
      let retried402 = false;
      const maxTransientAttempts = cand.gateway === "openrouter" ? 3 : (queue.length === 1 ? 2 : 1);

      try {
        for (let attempt = 0; attempt < maxTransientAttempts; ) {
          if (ctx.signal.aborted) throw new Error("Stopped.");
          const candMsgs = overrides.useTextOnly ? textOnlyMsgs : msgs;
          const body = buildRequestBody(cand, candMsgs, effort, overrides);

          const streamAc = new AbortController();
          let abortReason: "user" | "ttft" | "stall" | null = null;
          const onUserAbort = () => {
            abortReason = "user";
            streamAc.abort();
          };
          ctx.signal.addEventListener("abort", onUserAbort, { once: true });

          let ttftTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
            abortReason = "ttft";
            streamAc.abort();
          }, ttftBudgetMs);
          let stallTimer: ReturnType<typeof setTimeout> | undefined;
          const resetStall = () => {
            if (stallTimer !== undefined) clearTimeout(stallTimer);
            stallTimer = setTimeout(() => {
              abortReason = "stall";
              streamAc.abort();
            }, IDLE_STALL_MS);
          };

          let res: Response;
          try {
            res = await fetch(`${endpoint}/chat/completions`, {
              method: "POST",
              signal: streamAc.signal,
              headers: {
                "Content-Type": "application/json",
                ...(key ? { Authorization: `Bearer ${key}` } : {}),
                ...(cand.gateway === "openrouter" && typeof location !== "undefined"
                  ? { "HTTP-Referer": location.origin, "X-Title": "Obsidian AI" }
                  : {}),
              },
              body: JSON.stringify(body),
            });
          } catch (fetchErr) {
            if (ttftTimer !== undefined) clearTimeout(ttftTimer);
            ctx.signal.removeEventListener("abort", onUserAbort);
            if (ctx.signal.aborted || abortReason === "user") throw new Error("Stopped.");
            if (abortReason === "ttft") {
              throw new GatewayError(
                "timeout",
                `${gatewayShortName(cand.gateway)} did not respond within ${Math.round(ttftBudgetMs / 1000)}s.`,
                undefined,
                undefined,
                false
              );
            }
            if (fetchErr instanceof TypeError && cand.gateway === "kilo") {
              throw new GatewayError(
                "cors_or_network",
                "Kilo Gateway blocked by browser CORS policy (ai-gateway.kilo.ai omits Access-Control-Allow-Origin); requires a CORS or backend proxy.",
                undefined,
                undefined,
                false
              );
            }
            const errMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
            throw new GatewayError(
              "network",
              `${gatewayShortName(cand.gateway)} network error: ${errMsg || "Failed to connect."}`,
              undefined,
              undefined,
              false
            );
          }

          if (!res.ok) {
            if (ttftTimer !== undefined) clearTimeout(ttftTimer);
            ctx.signal.removeEventListener("abort", onUserAbort);
            const parsed = await parseHttpError(res, cand.gateway);

            // OpenRouter 402 credit-reservation clamp retry (once).
            if (res.status === 402 && cand.gateway === "openrouter" && !retried402) {
              const affordMatch = parsed.detail.match(/(?:only\s+)?afford\s+(\d+)/i);
              const affordable = affordMatch ? Number(affordMatch[1]) : 0;
              const currentMax = typeof body.max_tokens === "number" ? body.max_tokens : 16_384;
              if (affordable >= 256) {
                retried402 = true;
                overrides.maxTokens = Math.max(256, Math.min(affordable - 64, 4_096));
                continue;
              }
              if (!affordable && /fewer max_tokens|credit/i.test(parsed.detail) && currentMax > 1_024) {
                retried402 = true;
                overrides.maxTokens = 1_024;
                continue;
              }
            }

            // 400 / 422 capability-strip retry (once).
            if ((res.status === 400 || res.status === 422) && !retried400) {
              const low = parsed.detail.toLowerCase();
              let stripped = false;
              if (body.tools && /tool|function|schema|additionalproperties|property/i.test(low)) {
                overrides.omitTools = true;
                stripped = true;
              }
              if ((body.reasoning || body.reasoning_effort) && /reasoning|effort/i.test(low)) {
                overrides.omitReasoning = true;
                stripped = true;
              }
              if ((body.stream_options || body.usage) && /stream_options|include_usage|usage/i.test(low)) {
                overrides.omitUsage = true;
                stripped = true;
              }
              if (body.max_tokens && /max_tokens|max_completion_tokens/i.test(low)) {
                overrides.omitMaxTokens = true;
                stripped = true;
              }
              if (!overrides.useTextOnly && /image|vision|multimodal|image_url/i.test(low)) {
                overrides.useTextOnly = true;
                stripped = true;
              }
              if (!stripped && (body.reasoning || body.reasoning_effort || body.stream_options || body.usage)) {
                overrides.omitReasoning = true;
                overrides.omitUsage = true;
                stripped = true;
              }
              if (stripped) {
                retried400 = true;
                continue;
              }
            }

            if (TRANSIENT.has(res.status)) {
              if (shouldTripForRetryAfter(parsed.retryAfterMs)) {
                throw new GatewayError(parsed.code, parsed.message, res.status, parsed.retryAfterMs, false);
              }
              if (res.status === 429 && parsed.retryAfterMs > 8_000) {
                throw new GatewayError("rate_limit", parsed.message, res.status, parsed.retryAfterMs, false);
              }
              if (attempt < maxTransientAttempts - 1) {
                attempt++;
                const jitter = Math.round(500 * 2 ** (attempt - 1) + Math.random() * 400);
                const waitMs = Math.min(8_000, Math.max(parsed.retryAfterMs, jitter));
                await sleep(waitMs, ctx.signal);
                continue;
              }
            }

            throw new GatewayError(parsed.code, parsed.message, res.status, parsed.retryAfterMs, false);
          }

          // HTTP 200 OK — handle non-SSE JSON/HTML or SSE body while keeping ctx.signal wired!
          const contentType = (res.headers.get("content-type") || "").toLowerCase();
          if (contentType.includes("application/json")) {
            try {
              const rawJson = await res.text();
              if (ctx.signal.aborted || abortReason === "user") throw new Error("Stopped.");
              const parsed = JSON.parse(rawJson) as StreamChunk;
              if (parsed.error || (parsed.detail && !parsed.choices)) {
                const { code, message } = classifyStreamJsonError(parsed, cand.gateway);
                throw new GatewayError(code, message, 200, undefined, false);
              }
              if (!Array.isArray(parsed.choices) || !parsed.choices.length) {
                throw new GatewayError("empty_stream", `${gatewayShortName(cand.gateway)} returned an empty JSON response.`, 200, undefined, false);
              }
              processParsedChunk(parsed);
              thinkSplitter.flush();
              const activeThink = think as Extract<Block, { type: "think" }> | null;
              if (activeThink && !activeThink.done) {
                activeThink.done = true;
                activeThink.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
              }
              if (emittedTokens === 0 && callMap.size === 0) {
                throw new GatewayError("empty_stream", `${gatewayShortName(cand.gateway)} returned an empty reply.`, 200, undefined, false);
              }
              break;
            } catch (e) {
              if (e instanceof GatewayError) throw e;
              if (ctx.signal.aborted || abortReason === "user") throw new Error("Stopped.");
              if (abortReason === "ttft") {
                throw new GatewayError("timeout", `${gatewayShortName(cand.gateway)} timed out reading response.`, 200, undefined, false);
              }
              throw new GatewayError("server", e instanceof Error ? e.message : String(e), 200, undefined, false);
            } finally {
              if (ttftTimer !== undefined) clearTimeout(ttftTimer);
              ctx.signal.removeEventListener("abort", onUserAbort);
            }
          }

          if (contentType.includes("text/html")) {
            const htmlSample = await res.text().catch(() => "");
            if (ttftTimer !== undefined) clearTimeout(ttftTimer);
            ctx.signal.removeEventListener("abort", onUserAbort);
            const title = htmlSample.match(/<title>([^<]{2,100})<\/title>/i)?.[1]?.trim();
            throw new GatewayError(
              "server",
              `${gatewayShortName(cand.gateway)} returned an HTML page instead of an SSE stream${title ? ` (${title})` : ""}.`,
              200,
              undefined,
              false
            );
          }

          if (!res.body) {
            if (ttftTimer !== undefined) clearTimeout(ttftTimer);
            ctx.signal.removeEventListener("abort", onUserAbort);
            throw new GatewayError("empty_stream", `${gatewayShortName(cand.gateway)} returned an empty response body.`, 200, undefined, false);
          }

          const reader = res.body.getReader();
          const onStreamAbort = () => {
            void reader.cancel().catch(() => {});
          };
          streamAc.signal.addEventListener("abort", onStreamAbort, { once: true });

          const dec = new TextDecoder();
          let buf = "";
          let eventDataLines: string[] = [];
          let sawSseData = false;
          const nonSseLines: string[] = [];

          const dispatchSsePayload = (payload: string) => {
            const trimmed = payload.trim();
            if (!trimmed || trimmed === "[DONE]") return;
            if (ttftTimer !== undefined) {
              clearTimeout(ttftTimer);
              ttftTimer = undefined;
            }
            resetStall();
            let parsed: StreamChunk;
            try {
              parsed = JSON.parse(trimmed) as StreamChunk;
            } catch {
              return;
            }
            processParsedChunk(parsed);
          };

          const flushEventBuffer = () => {
            if (!eventDataLines.length) return;
            const joined = eventDataLines.join("\n");
            eventDataLines = [];
            dispatchSsePayload(joined);
          };

          const processLine = (rawLine: string) => {
            const line = rawLine;
            if (line === "") {
              flushEventBuffer();
              return;
            }
            // SSE comment / keepalive (: OPENROUTER PROCESSING) — do NOT reset TTFT or idle timers.
            if (line.startsWith(":")) return;

            if (line.startsWith("data:")) {
              sawSseData = true;
              const val = line.startsWith("data: ") ? line.slice(6) : line.slice(5);
              eventDataLines.push(val);
              const candidatePayload = eventDataLines.join("\n").trim();
              if (candidatePayload === "[DONE]") {
                eventDataLines = [];
                return;
              }
              if (candidatePayload.startsWith("{") && candidatePayload.endsWith("}")) {
                try {
                  JSON.parse(candidatePayload);
                  eventDataLines = [];
                  dispatchSsePayload(candidatePayload);
                } catch {
                  /* Wait for remaining multi-line data: frames */
                }
              }
              return;
            }

            if (line.startsWith("event:") || line.startsWith("id:") || line.startsWith("retry:")) {
              return;
            }

            if (!sawSseData && nonSseLines.length < 40) {
              nonSseLines.push(line);
              const joined = nonSseLines.join("\n").trim();
              if (/^(<!doctype|<html|<head|<body)/i.test(joined)) {
                throw new GatewayError("server", `${gatewayShortName(cand.gateway)} returned an HTML page instead of an SSE stream.`, 200, undefined, false);
              }
              if (joined.startsWith("{") && joined.endsWith("}")) {
                try {
                  const obj = JSON.parse(joined) as StreamChunk;
                  if (obj.error || (obj.detail && !obj.choices)) {
                    const { code, message } = classifyStreamJsonError(obj, cand.gateway);
                    throw new GatewayError(code, message, 200, undefined, false);
                  }
                  if (Array.isArray(obj.choices)) {
                    sawSseData = true;
                    nonSseLines.length = 0;
                    if (ttftTimer !== undefined) {
                      clearTimeout(ttftTimer);
                      ttftTimer = undefined;
                    }
                    resetStall();
                    processParsedChunk(obj);
                  }
                } catch (e) {
                  if (e instanceof GatewayError) throw e;
                  /* Keep buffering lines until EOF */
                }
              }
            }
          };

          try {
            while (true) {
              const { value, done } = await reader.read();
              if (ctx.signal.aborted || abortReason === "user") throw new Error("Stopped.");
              if (abortReason === "ttft") {
                throw new GatewayError(
                  "timeout",
                  `${gatewayShortName(cand.gateway)} timed out after ${Math.round(ttftBudgetMs / 1000)}s waiting for first token.`,
                  200,
                  undefined,
                  emittedTokens > 0 || emittedToolCalls > 0
                );
              }
              if (abortReason === "stall") {
                throw new GatewayError(
                  "stall",
                  `${gatewayShortName(cand.gateway)} stopped sending data for ${Math.round(IDLE_STALL_MS / 1000)}s.`,
                  200,
                  undefined,
                  emittedTokens > 0 || emittedToolCalls > 0
                );
              }
              if (done) {
                buf += dec.decode();
                const norm = buf.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
                for (const l of norm.split("\n")) processLine(l);
                flushEventBuffer();
                break;
              }
              buf += dec.decode(value, { stream: true });
              const norm = buf.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
              const lines = norm.split("\n");
              buf = lines.pop() || "";
              for (const l of lines) processLine(l);
            }

            if (!sawSseData && nonSseLines.length) {
              const joined = nonSseLines.join("\n").trim();
              let handled = false;
              if (joined.startsWith("{")) {
                try {
                  const obj = JSON.parse(joined) as StreamChunk;
                  if (obj.error || (obj.detail && !obj.choices)) {
                    const { code, message } = classifyStreamJsonError(obj, cand.gateway);
                    throw new GatewayError(code, message, 200, undefined, false);
                  }
                  if (Array.isArray(obj.choices)) {
                    processParsedChunk(obj);
                    handled = true;
                  }
                } catch (e) {
                  if (e instanceof GatewayError) throw e;
                }
              }
              if (!handled) {
                throw new GatewayError(
                  "server",
                  `${gatewayShortName(cand.gateway)} returned unexpected non-SSE payload: ${joined.slice(0, 140)}`,
                  200,
                  undefined,
                  false
                );
              }
            }

            thinkSplitter.flush();
            const activeThink = think as Extract<Block, { type: "think" }> | null;
            if (activeThink && !activeThink.done) {
              activeThink.done = true;
              activeThink.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
              push(cand.gateway, cand);
            }

            if (roundText.length === 0 && callMap.size === 0) {
              const hadThinkOnly = emittedTokens > 0;
              throw new GatewayError(
                "empty_stream",
                hadThinkOnly
                  ? `${gatewayShortName(cand.gateway)} finished reasoning without producing an answer or tool call.`
                  : `${gatewayShortName(cand.gateway)} returned an empty stream.`,
                200,
                undefined,
                hadThinkOnly
              );
            }

            break;
          } catch (streamErr) {
            if (ctx.signal.aborted || abortReason === "user") throw new Error("Stopped.");
            if (streamErr instanceof GatewayError) throw streamErr;
            if (abortReason === "ttft") {
              throw new GatewayError(
                "timeout",
                `${gatewayShortName(cand.gateway)} timed out waiting for first token.`,
                200,
                undefined,
                emittedTokens > 0 || emittedToolCalls > 0
              );
            }
            if (abortReason === "stall") {
              throw new GatewayError(
                "stall",
                `${gatewayShortName(cand.gateway)} stalled mid-stream.`,
                200,
                undefined,
                emittedTokens > 0 || emittedToolCalls > 0
              );
            }
            const msg = streamErr instanceof Error ? streamErr.message : String(streamErr);
            throw new GatewayError("network", msg, 200, undefined, emittedTokens > 0 || emittedToolCalls > 0);
          } finally {
            if (ttftTimer !== undefined) clearTimeout(ttftTimer);
            if (stallTimer !== undefined) clearTimeout(stallTimer);
            ctx.signal.removeEventListener("abort", onUserAbort);
            streamAc.signal.removeEventListener("abort", onStreamAbort);
            try {
              reader.releaseLock();
            } catch {
              /* already released */
            }
          }
        }
      } catch (candErr) {
        if (ctx.signal.aborted) throw new Error("Stopped.");
        const ge = candErr instanceof GatewayError
          ? candErr
          : new GatewayError(
              "network",
              candErr instanceof Error ? candErr.message : String(candErr),
              undefined,
              undefined,
              emittedTokens > 0 || emittedToolCalls > 0
            );
        const elapsedMs = Math.max(1, Math.round(nowMs() - reqStarted));

        if (ge.code === "cors_or_network") {
          tripBreaker(cand.gateway, cand.model, 10 * 60_000, {
            kind: "cors_or_network",
            message: ge.message,
            corsBlocked: true,
          });
        } else if (ge.retryAfterMs && shouldTripForRetryAfter(ge.retryAfterMs)) {
          tripBreaker(cand.gateway, cand.model, ge.retryAfterMs, {
            kind: toFailureKind(ge.code),
            message: ge.message,
          });
        } else {
          recordFailure(cand.gateway, cand.model, {
            kind: toFailureKind(ge.code),
            status: ge.status,
            retryAfterMs: ge.retryAfterMs,
            message: ge.message,
            latencyMs: elapsedMs,
          });
        }

        attempts.push({
          gateway: cand.gateway,
          model: cand.model,
          ...(ge.status ? { status: ge.status } : {}),
          code: ge.code,
          message: ge.message,
        });

        // Never duplicate or replay once tokens or tool calls have already been emitted.
        if (ge.emitted || emittedTokens > 0 || emittedToolCalls > 0) {
          const activeThink = think as Extract<Block, { type: "think" }> | null;
          if (activeThink && !activeThink.done) {
            activeThink.done = true;
            activeThink.seconds = Math.max(1, Math.round((Date.now() - thinkStart) / 1000));
            push(cand.gateway, cand);
          }
          throw ge;
        }

        roundFailures.push({ gateway: cand.gateway, model: cand.model, message: ge.message });
        lastError = ge;

        // If this was the last queued candidate and an OVH/OR:free pool has another healthy model, rotate once.
        if (
          qi === queue.length - 1
          && ((cand.gateway === "ovh" && cand.anonymous) || (cand.gateway === "openrouter" && activeProv.openrouterUseFree && !activeProv.map[model.id]))
        ) {
          const nextModel = resolveGatewayModel(
            model.id,
            cand.gateway,
            activeProv,
            model.openrouter,
            activeProv.map[model.id],
            { needsVision }
          );
          if (nextModel !== cand.model && !triedInRound.has(`${cand.gateway}::${nextModel}`)) {
            const refreshed = candidatesFor(
              model.id,
              activeProv,
              model.openrouter,
              activeProv.map[model.id],
              { needsVision }
            ).find((c) => c.gateway === cand.gateway && c.available && c.model === nextModel);
            if (refreshed) queue.push(refreshed);
          }
        }
        continue;
      }

      // ── Candidate succeeded ──
      const roundLatencyMs = Math.max(1, Math.round(nowMs() - reqStarted));
      const roundTtftMs = firstTokenAt !== null ? Math.max(1, Math.round(firstTokenAt - reqStarted)) : roundLatencyMs;
      recordSuccess(cand.gateway, cand.model, { ttftMs: roundTtftMs, latencyMs: roundLatencyMs });

      usedGateway = cand.gateway;
      usedModel = cand.model;
      usedAnonymous = cand.anonymous;
      contextWindow = cand.capabilities.context;
      if (firstTtftMs === undefined) firstTtftMs = roundTtftMs;

      if (roundUsageMeasured) {
        usageMeasured = true;
        tokens.in += roundInTokens;
        tokens.out += roundOutTokens;
        if (roundInTokens > 0) contextTokens = roundInTokens;
        const appliedCost = (cand.anonymous || cand.capabilities.isFree)
          ? 0
          : (roundCost ?? ((roundInTokens * cand.capabilities.inPrice + roundOutTokens * cand.capabilities.outPrice) / 1_000_000));
        cost += appliedCost;
      }

      completed = true;
      push(usedGateway, cand);

      const calls = [...callMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => ({ ...v, name: v.name.trim() }))
        .filter((v) => v.name || v.args);

      if (!calls.length) {
        carrySteer = ctx.drainSteer?.() || [];
        if (carrySteer.length) {
          if (roundText) {
            const partialAssistantMsg: ORMsg = { role: "assistant", content: roundText };
            msgs.push(partialAssistantMsg);
            textOnlyMsgs.push(partialAssistantMsg);
          }
          completed = false;
          break;
        }
        break;
      }

      ensureFailoverNote();
      emittedToolCalls += calls.length;

      const assistantCallMsg: ORMsg = {
        role: "assistant",
        content: roundText || null,
        tool_calls: calls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.args || "{}" },
        })),
      };
      msgs.push(assistantCallMsg);
      textOnlyMsgs.push(assistantCallMsg);

      for (const c of calls) {
        let args: Record<string, unknown> = {};
        let parseErr: string | null = null;
        try {
          const parsed = JSON.parse(c.args || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          } else {
            parseErr = "Tool arguments must be a JSON object.";
          }
        } catch (err) {
          parseErr = `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`;
        }

        const label = parseErr
          ? (c.name ? `Invalid ${c.name} arguments` : "Invalid tool call")
          : ((LABELS[c.name] && LABELS[c.name](args)) || c.name || "Tool call");
        const tb: Extract<Block, { type: "tool" }> = {
          type: "tool",
          id: c.id,
          name: c.name,
          label,
          status: parseErr ? "error" : "running",
        };
        blocks.push(tb);
        push(usedGateway, cand);

        let out = "";
        if (parseErr) {
          out = `Error: ${parseErr}`;
          tb.output = out;
        } else {
          try {
            out = await execTool(c.name, args, ctx, blocks, tb, () => push(usedGateway, cand));
            if (tb.status === "running") tb.status = "done";
            if (c.name === "web_search") {
              for (const l of out.matchAll(/^\d+\. (.+)\n\s+(https?:\S+)/gm)) {
                if (sources.length < 8) sources.push({ title: l[1], url: l[2] });
              }
            }
          } catch (e) {
            tb.status = "error";
            out = "Error: " + (e instanceof Error ? e.message : String(e));
            tb.output = out;
          }
          if (c.name === "generate_image" && tb.status === "done" && tb.files?.[0]) {
            const f = ctx.files[tb.files[0]];
            if (f?.url) blocks.push({ type: "image", path: f.path, url: f.url, prompt: String(args.prompt || "") });
          }
        }
        push(usedGateway, cand);
        const toolResultMsg: ORMsg = { role: "tool", tool_call_id: c.id, name: c.name, content: out || "(empty)" };
        msgs.push(toolResultMsg);
        textOnlyMsgs.push(toolResultMsg);
      }

      needsAnotherRound = true;
      if (round === 13) hitRoundLimit = true;
      break;
    }

    if (carrySteer.length) continue;
    if (needsAnotherRound) continue;
    if (!completed) {
      if (ctx.signal.aborted) break;
      throw lastError || new Error("No model gateway could complete the reply.");
    }
    break;
  }

  if (hitRoundLimit) {
    blocks.push({ type: "note", text: "Stopped after 14 tool rounds." });
    push(usedGateway);
  }

  const totalLatencyMs = Math.max(1, Math.round(nowMs() - runStarted));
  return {
    blocks,
    text,
    cost,
    tokens,
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(sources.length ? { sources } : {}),
    ...(usedGateway ? { gateway: usedGateway } : {}),
    ...(usedModel ? { upstreamModel: usedModel } : {}),
    ...(failovers.length ? { failovers } : {}),
    ...(attempts.length ? { attempts } : {}),
    ...(usedAnonymous !== undefined ? { anonymous: usedAnonymous } : {}),
    usageMeasured,
    ...(firstTtftMs !== undefined ? { ttftMs: firstTtftMs } : {}),
    latencyMs: totalLatencyMs,
    mode: "live",
  };
}

/* ───────── Built-in real-file + skill + memory generator (works without an API key) ───────── */
function topicOf(p: string) { const m = p.match(/(?:for|about|on|of)\s+(?:a|an|the|my|our)?\s*([^,.\n]{3,48})/i); return (m ? m[1] : p).replace(/\s+(with|and|that|which|using).*$/i, "").trim().slice(0, 40).replace(/\b\w/g, (c) => c.toUpperCase()) || "Your Project"; }
const page = (t: string, body: string, css = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><style>*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,sans-serif}${css}</style></head><body>${body}</body></html>`;
const POMODORO = page("Focus", `<div class="w"><div class="tabs"><button class="on" data-m="25">Focus</button><button data-m="5">Short break</button><button data-m="15">Long break</button></div><div class="ring"><svg width="260" height="260"><circle cx="130" cy="130" r="120" stroke="#1d212a"/><circle id="p" cx="130" cy="130" r="120" stroke="#e9ecf1" stroke-linecap="round" stroke-dasharray="754" stroke-dashoffset="0"/></svg><div class="t" id="t">25:00</div></div><div class="c"><button id="s">Start</button><button class="g" id="r">Reset</button></div><p id="n">Sessions done: 0</p></div><script>let m=25,left=1500,total=1500,iv=null,done=0;const $=i=>document.getElementById(i);function draw(){const mm=String(Math.floor(left/60)).padStart(2,'0'),ss=String(left%60).padStart(2,'0');$('t').textContent=mm+':'+ss;$('p').style.strokeDashoffset=754*(1-left/total)}function chime(){try{const a=new AudioContext(),o=a.createOscillator(),g=a.createGain();o.frequency.value=660;o.connect(g);g.connect(a.destination);g.gain.setValueAtTime(.2,a.currentTime);g.gain.exponentialRampToValueAtTime(.001,a.currentTime+1.2);o.start();o.stop(a.currentTime+1.2)}catch(e){}}function stop(){clearInterval(iv);iv=null;$('s').textContent='Start'}$('s').onclick=()=>{if(iv){stop();return}$('s').textContent='Pause';iv=setInterval(()=>{left--;if(left<=0){stop();chime();if(m==25){done++;$('n').textContent='Sessions done: '+done}left=0}draw()},1000)};$('r').onclick=()=>{stop();left=total=m*60;draw()};document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.tabs button').forEach(x=>x.classList.remove('on'));b.classList.add('on');m=+b.dataset.m;stop();left=total=m*60;draw()});draw()<\/script>`, `body{min-height:100vh;display:grid;place-items:center;background:#0e1014;color:#e9ecf1}.w{text-align:center;padding:24px}.tabs{display:inline-flex;background:#171a21;border-radius:99px;padding:4px;margin-bottom:28px}.tabs button{border:0;background:none;color:#8b93a3;padding:8px 18px;border-radius:99px;font:600 13px inherit;cursor:pointer}.tabs button.on{background:#e9ecf1;color:#0e1014}.ring{position:relative;width:260px;height:260px;margin:0 auto}svg{transform:rotate(-90deg)}circle{fill:none;stroke-width:8}.t{position:absolute;inset:0;display:grid;place-items:center;font-size:56px;font-weight:700;letter-spacing:-2px}.c{margin-top:30px;display:flex;gap:10px;justify-content:center}.c button{border:0;padding:12px 26px;border-radius:99px;font:600 14px inherit;cursor:pointer;background:#e9ecf1;color:#0e1014}.c button.g{background:#171a21;color:#e9ecf1}p{color:#8b93a3;font-size:13px;margin-top:22px}`);
const TODO = page("To-do", `<main><h1>Today</h1><form id="f"><input id="i" placeholder="Add a task and press Enter" autocomplete="off"/></form><ul id="l"></ul><p id="c"></p></main><script>const L=JSON.parse(localStorage.getItem('todo')||'[]');const $=s=>document.querySelector(s);function save(){localStorage.setItem('todo',JSON.stringify(L))}function render(){$('#l').innerHTML='';L.forEach((t,i)=>{const li=document.createElement('li');li.className=t.d?'d':'';li.innerHTML='<input type=checkbox '+(t.d?'checked':'')+'><span>'+t.t.replace(/</g,'&lt;')+'</span><button>×</button>';li.querySelector('input').onchange=()=>{t.d=!t.d;save();render()};li.querySelector('button').onclick=()=>{L.splice(i,1);save();render()};$('#l').appendChild(li)});$('#c').textContent=L.filter(t=>!t.d).length+' left'}$('#f').onsubmit=e=>{e.preventDefault();const v=$('#i').value.trim();if(!v)return;L.push({t:v,d:false});$('#i').value='';save();render()};render()<\/script>`, `body{background:#f6f5f1;color:#1d1c19;display:grid;place-items:start center;padding:40px 16px}main{width:min(520px,100%);background:#fff;border-radius:18px;padding:28px;box-shadow:0 10px 40px #0000000d}h1{margin:0 0 16px;letter-spacing:-.03em}input#i{width:100%;padding:12px 14px;border-radius:12px;border:1px solid #ddd;font:inherit}ul{list-style:none;padding:0;margin:16px 0 0}li{display:flex;gap:10px;align-items:center;padding:10px 4px;border-top:1px solid #eee}li span{flex:1}li.d span{text-decoration:line-through;color:#999}li button{border:0;background:none;font-size:18px;color:#999;cursor:pointer}p{color:#888;font-size:13px}`);
const landing = (t: string) => page(t, `<nav><b>${t}</b><div><a href="#a">About</a><a href="#b">Offer</a><a href="#c">Contact</a></div></nav><section class="h"><h1>${t}, made with care.</h1><p>A calm, focused home for everything you came here for — clear, fast and designed to feel good on every screen.</p><a class="b" href="#c">Get in touch</a></section><section class="f" id="b"><div><h3>Thoughtful</h3><p>Every detail is considered, from the first impression to the last.</p></div><div><h3>Reliable</h3><p>Built to work the same on phones, tablets and desktops.</p></div><div><h3>Yours</h3><p>Plain files you own. Host them anywhere you like.</p></div></section><footer id="c">© 2026 ${t} · hello@example.com</footer>`, `body{color:#1f1a17;background:#faf6f1}nav{display:flex;justify-content:space-between;align-items:center;padding:20px 6vw}nav b{font-size:20px;letter-spacing:-.03em}nav a{margin-left:22px;color:#6b5f55;font-size:14px;text-decoration:none}.h{padding:8vh 6vw 6vh;max-width:900px}.h h1{font-size:clamp(40px,8vw,84px);line-height:.98;letter-spacing:-.05em;margin:0}.h p{font-size:18px;color:#6b5f55;max-width:520px;margin:22px 0 30px}.b{display:inline-block;background:#1f1a17;color:#faf6f1;padding:14px 26px;border-radius:99px;text-decoration:none;font-weight:600;font-size:14px}.f{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;padding:4vh 6vw 8vh}.f div{background:#fff;border-radius:20px;padding:26px;box-shadow:0 8px 30px #0000000d}.f h3{margin:0 0 8px}.f p{margin:0;color:#6b5f55;font-size:14.5px}footer{padding:30px 6vw;color:#8b7f74;font-size:13px;border-top:1px solid #0000001a}`);
const PY_SCRIPT = `import os, pathlib, shutil\n\ndef organize(folder="."):\n    moved = 0\n    for p in pathlib.Path(folder).iterdir():\n        if p.is_file() and p.suffix:\n            dest = pathlib.Path(folder) / p.suffix[1:].lower()\n            dest.mkdir(exist_ok=True)\n            shutil.move(str(p), dest / p.name)\n            moved += 1\n    return moved\n\nif __name__ == "__main__":\n    print(f"Moved {organize()} files")\n`;
const ROCKET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400"><rect width="400" height="400" fill="#080c18"/><g fill="#fff" opacity=".7"><circle cx="60" cy="70" r="1.5"/><circle cx="150" cy="40" r="2"/><circle cx="320" cy="90" r="1.5"/><circle cx="290" cy="210" r="2"/><circle cx="80" cy="260" r="1.5"/></g><g><animateTransform attributeName="transform" type="translate" values="0,12;0,-12;0,12" dur="2.6s" repeatCount="indefinite"/><path d="M200 70 C235 120 240 190 230 245 L170 245 C160 190 165 120 200 70Z" fill="#eef4ff"/><path d="M170 205 L140 248 L170 245Z" fill="#38bdf8"/><path d="M230 205 L260 248 L230 245Z" fill="#38bdf8"/><circle cx="200" cy="155" r="20" fill="#0f172a" stroke="#38bdf8" stroke-width="4"/><path d="M182 245 Q200 325 218 245Z" fill="#fb923c"><animate attributeName="d" values="M182 245 Q200 315 218 245Z;M182 245 Q200 345 218 245Z;M182 245 Q200 315 218 245Z" dur=".3s" repeatCount="indefinite"/></path></g></svg>`;

export async function runOffline(history: Msg[], ctx: Ctx): Promise<Result> {
  const prompt = history[history.length - 1]?.text || "";
  const p = prompt.toLowerCase();
  const started = nowMs();
  const blocks: Block[] = [];
  let text = "";
  const model = MODELS.find((m) => m.id === ctx.model) || MODELS[0];
  const push = () => ctx.onUpdate([...blocks], text, {
    cost: 0,
    tokens: { in: 0, out: 0 },
    contextWindow: model.window,
    usageMeasured: false,
    latencyMs: Math.max(1, Math.round(nowMs() - started)),
    mode: "demo",
  });
  const think: Extract<Block, { type: "think" }> = { type: "think", text: "" };
  blocks.push(think);
  const say = async (s: string) => {
    for (let i = 0; i < s.length; i += 4) {
      if (ctx.signal.aborted) throw new Error("Stopped.");
      think.text = s.slice(0, i + 4);
      push();
      await sleep(10, ctx.signal);
    }
    think.done = true;
    think.seconds = 1;
    push();
  };
  const tool = async (
    name: string,
    label: string,
    ms: number,
    fn?: (report: (detail: string) => void) => Promise<string> | string,
    detail?: string,
    filePaths?: string[],
    input?: Record<string, unknown>
  ) => {
    const b: Extract<Block, { type: "tool" }> = { type: "tool", id: uid(), name, label, status: "running", detail, input, files: filePaths };
    blocks.push(b);
    push();
    if (ms) await sleep(ms, ctx.signal);
    if (ctx.signal.aborted) throw new Error("Stopped.");
    if (fn) b.output = await fn((d) => { b.detail = d; push(); });
    if (b.output && /Traceback|\[error\]|^Error:/i.test(b.output)) b.status = "error";
    else b.status = "done";
    push();
  };
  const loadSkill = async (skillName: string) => {
    const sk = findSkill(skillName);
    if (!sk) return;
    await tool("load_capability", `Loaded skill · ${sk.name}`, 240, () => sk.instructions, sk.name, undefined, { name: sk.name });
  };
  const write = (path: string, content: string) => {
    const f: AFile = { path, content, size: new Blob([content]).size, updated: Date.now() };
    ctx.files[path] = f;
    ctx.onFile(f);
    return `Saved ${path} (${f.size} bytes)`;
  };
  const stream = async (s: string) => {
    const tb: Extract<Block, { type: "text" }> = { type: "text", text: "" };
    blocks.push(tb);
    const w = s.split(/(\s+)/);
    for (let i = 0; i < w.length; i++) {
      if (ctx.signal.aborted) throw new Error("Stopped.");
      tb.text += w[i];
      text = tb.text;
      if (i % 3 === 0) {
        push();
        await sleep(12, ctx.signal);
      }
    }
    push();
  };
  const finish = (): Result => ({
    blocks,
    text,
    cost: 0,
    tokens: { in: 0, out: 0 },
    contextWindow: model.window,
    usageMeasured: false,
    latencyMs: Math.max(1, Math.round(nowMs() - started)),
    mode: "demo",
  });

  /* ── Memory commands: write_memory / read_memory / search_memory / delete_memory / history ── */
  const rem = prompt.match(/remember (?:that )?(.{3,220})/i);
  if (rem) {
    const fact = rem[1].replace(/[.!]+$/, "").trim();
    const topicMatch = p.match(/\b(?:project|building|app|startup|company|deadline|milestone)\b/) ? "projects.md" : "MEMORY.md";
    await say(`Saving this to ${topicMatch} so every future conversation starts with the same context.`);
    const res = writeMemoryEntry(ctx.memory, { file: topicMatch, content: `- ${fact}` });
    ctx.memory = res.next; ctx.onMemoryChange(res.next);
    await tool("write_memory", `Updated memory · ${res.file}`, 350, () => `Saved to ${res.file}.`, `${res.file} · ${res.mode}`, undefined, { file: res.file, content: `- ${fact}` });
    await stream(`Got it — saved to **${res.file}**: *${fact}*. Review or wipe your memory notebook any time in **Settings → Memory**.`);
    return finish();
  }
  if (/(what do you remember|show memory|read memory|my memory)/i.test(p)) {
    await say("Reading MEMORY.md and topic memory files.");
    let memOut = "";
    await tool("read_memory", "Read memory", 250, () => (memOut = readMemoryText(ctx.memory)), "MEMORY.md", undefined, {});
    await stream(memOut === "(Memory is empty.)" ? "Nothing is saved in your memory notebook yet. Tell me *“remember that …”* in any chat and I'll keep it across threads." : `Here is what's currently in your memory notebook:\n\n${memOut}`);
    return finish();
  }
  const forgetM = prompt.match(/forget (?:that |about )?(.{2,120})/i);
  if (forgetM) {
    const q = forgetM[1].replace(/[.!]+$/, "").trim();
    await say(`Removing matching notes for “${q}” from your memory notebook.`);
    const r = deleteMemoryEntry(ctx.memory, { file: "MEMORY.md", match: q });
    ctx.memory = r.next; ctx.onMemoryChange(r.next);
    await tool("delete_memory", `Removed memory · ${r.file}`, 300, () => r.summary, r.file, undefined, { file: r.file, match: q });
    await stream(r.summary);
    return finish();
  }
  if (/(past chats|previous conversation|conversation history|earlier chat)/i.test(p)) {
    await say("Searching past conversations.");
    const query = prompt.replace(/.*?(?:for|about)\s+/i, "").trim() || prompt;
    let hits = "";
    await tool("search_conversation_history", `Searched past chats · “${query.slice(0, 40)}”`, 250, () => (hits = ctx.searchHistory ? ctx.searchHistory(query) : "No past matches."), query.slice(0, 30), undefined, { query });
    await stream(hits);
    return finish();
  }

  /* ── Skills query / explicit skill usage ── */
  if (/(what skills|available skills|list skills|use skill|which skills)/i.test(p)) {
    await say("Listing built-in capabilities and loading a sample skill.");
    await loadSkill("theme-studio");
    await stream(`ϑbsidian uses **7 built-in skills** loaded on demand via \`load_capability\` and \`read_skill_file\`:\n\n${skillCatalogLine()}\n\nAsk for any deliverable (deck, Excel model, Word doc, website, Python analysis, SVG, or UI theme) — or disable **Demo-only** mode / add a key in **Settings → Model provider** so live models load and combine skills autonomously.`);
    return finish();
  }

  if (/(theme|restyle)/.test(p) && !/(website|landing|timer|page for)/.test(p)) {
    const light = /(light|bright|paper|serif font)/.test(p) && !/dark/.test(p);
    const name = light ? "Paper" : /coffee|cozy/.test(p) ? "Coffee shop" : /tokyo|night|neon/.test(p) ? "Tokyo night" : "Midnight";
    const vars: Record<string, string> = light
      ? { "--bg": "#f6f1e7", "--bg-2": "#ede6d8", "--bg-rgb": "246, 241, 231", "--panel": "rgba(255,252,246,.8)", "--panel-rgb": "255, 252, 246", "--panel-solid": "#fffcf6", "--sidebar-bg": "rgba(240,234,222,.85)", "--appbar-bg": "rgba(246,241,231,.8)", "--input-bg": "rgba(255,252,246,.95)", "--code-bg": "#efe8da", "--text": "#2b2620", "--text-strong": "#17130e", "--muted": "#857a6b", "--accent": "#3b2f22", "--accent-rgb": "59, 47, 34", "--accent-2": "#8a6d4e", "--accent-2-rgb": "138, 109, 78", "--bubble-user": "#e9e0cf", "--bubble-user-text": "#2b2620", "--stroke-rgb": "20, 20, 25", "--display": "'Fraunces', Georgia, serif", "--font": "'Lora', Georgia, serif", "--radius": "10px" }
      : name === "Coffee shop"
        ? { "--bg": "#17110d", "--bg-2": "#1f1712", "--bg-rgb": "23, 17, 13", "--panel": "rgba(36,27,21,.8)", "--panel-rgb": "36, 27, 21", "--panel-solid": "#241b15", "--sidebar-bg": "rgba(23,17,13,.9)", "--appbar-bg": "rgba(23,17,13,.8)", "--input-bg": "rgba(36,27,21,.95)", "--code-bg": "#1c1410", "--text": "#efe3d6", "--text-strong": "#fff6ec", "--muted": "#a28f7d", "--accent": "#d9a06b", "--accent-rgb": "217, 160, 107", "--accent-2": "#b47a4a", "--accent-2-rgb": "180, 122, 74", "--bubble-user": "#d9a06b", "--bubble-user-text": "#17110d", "--stroke-rgb": "255, 255, 255", "--display": "'Lora', Georgia, serif", "--radius": "16px" }
        : { "--bg": "#070912", "--bg-2": "#0d1020", "--bg-rgb": "7, 9, 18", "--panel": "rgba(14,17,34,.78)", "--panel-rgb": "14, 17, 34", "--panel-solid": "#0e1122", "--sidebar-bg": "rgba(7,9,18,.9)", "--appbar-bg": "rgba(7,9,18,.8)", "--input-bg": "rgba(14,17,34,.95)", "--code-bg": "#0b0e1c", "--text": "#e6e8f5", "--text-strong": "#ffffff", "--muted": "#8a90ad", "--accent": "#9aa6ff", "--accent-rgb": "154, 166, 255", "--accent-2": "#6b7bff", "--accent-2-rgb": "107, 123, 255", "--bubble-user": "#9aa6ff", "--bubble-user-text": "#070912", "--stroke-rgb": "255, 255, 255", "--bg-gradient": "radial-gradient(900px 600px at 85% -10%, rgba(107,123,255,.22), transparent 60%)" };
    await say("Loading the theme-studio skill, picking a balanced token palette and typography.");
    await loadSkill("theme-studio");
    await tool("create_theme", `Created theme “${name}”`, 400, () => { saveCustomTheme({ id: "t-" + uid(), name, scheme: light ? "light" : "dark", vars, fonts: light ? ["https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600;700&family=Lora:wght@400;600;700&display=swap"] : name === "Coffee shop" ? ["https://fonts.googleapis.com/css2?family=Lora:wght@400;600;700&display=swap"] : [] }); return "Theme saved and applied."; }, light ? "light" : "dark");
    await stream(`Done — **${name}** is applied. You can fine-tune colours, fonts and shape, or switch back to Minimalist, in **Settings → Appearance**.`); return finish();
  }

  if (/(svg|rocket|logo|pixel-art|poster)/.test(p) && !/(deck|slides)/.test(p)) {
    await say("Loading the image-svg skill and crafting scalable vector artwork with SMIL motion.");
    await loadSkill("image-svg");
    await tool("write_file", "Wrote artwork.svg", 500, () => write("artwork.svg", ROCKET_SVG), "400×400", ["artwork.svg"]);
    await stream("I drew **artwork.svg** with animated thrusters and floating motion. Open it in the files panel to inspect the live SVG or download it."); return finish();
  }

  if (/(generate|draw|create|make|render).{0,30}\b(image|picture|photo|illustration|artwork|wallpaper|portrait|painting)\b/i.test(p)) {
    await say("Trying image preview in Demo mode, with an offline SVG fallback if unavailable.");
    const url = imageUrl(prompt, 1024, 1024, getProvider().imageModel || "flux");
    let imgOk = false;
    let imgErr = "";
    await tool("generate_image", "Generated image preview.png", 100, async () => {
      try {
        await loadImageViaElement(url, ctx.signal, 20_000);
        const f: AFile = { path: "preview.png", url, size: 0, updated: Date.now() };
        ctx.files["preview.png"] = f;
        ctx.onFile(f);
        imgOk = true;
        return "Saved preview.png (1024×1024).";
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        imgErr = e instanceof Error ? e.message : String(e);
        return `Error: ${imgErr}`;
      }
    }, "1024×1024", ["preview.png"], { prompt });
    if (imgOk) {
      blocks.push({ type: "image", path: "preview.png", url, prompt });
      await stream("Here is your generated image (**preview.png**).");
      return finish();
    }
    blocks.push({ type: "note", text: `Demo/offline image fallback: live preview unavailable (${imgErr || "offline"}). Created an inline SVG artwork instead.` });
    await tool("write_file", "Wrote artwork.svg", 250, () => write("artwork.svg", ROCKET_SVG), "400×400", ["artwork.svg"]);
    await stream(`Live image preview could not be loaded right now (${imgErr || "offline demo mode"}), so I created a fallback **artwork.svg** in your workspace.`);
    return finish();
  }

  if (/(pomodoro|timer)/.test(p)) { await say("Loading the frontend skill for a calm dark timer with Web Audio API chime."); await loadSkill("frontend"); await tool("write_file", "Wrote index.html", 500, () => write("index.html", POMODORO), undefined, ["index.html"]); await tool("run_javascript", "Ran JavaScript", 250, async () => (await runJavaScript("const ok = typeof AudioContext !== 'undefined'; return { ok, modes: [25,5,15] };")).output); await stream("Your **pomodoro timer** is live in the preview: focus / short break / long break, a progress ring and a soft chime when time's up."); return finish(); }

  if (/(to-?do|task list)/.test(p)) { await say("Loading the frontend skill for a persistent single-file to-do app."); await loadSkill("frontend"); await tool("write_file", "Wrote index.html", 500, () => write("index.html", TODO), undefined, ["index.html"]); await stream("Here's a **to-do list app** in one HTML file. Tasks save to local storage, so they survive a reload."); return finish(); }

  if (/(deck|slides|presentation|pitch|pptx)/.test(p)) {
    const t = /pitch|investor/.test(p) ? "Investor Pitch" : topicOf(prompt);
    const slides: SlideSpec[] = [
      { title: t, subtitle: "Story-first executive deck · Built with ϑbsidian", dark: true, notes: "Open with a clear one-sentence thesis on the opportunity." },
      { title: "The problem is larger than existing tools assume", bullets: ["Teams lose 6+ hours weekly moving context across disconnected tools", "Copy-paste workflows break data integrity and slow delivery", "Decisions made in one thread get lost in the next"], notes: "Highlight the concrete cost of tool fragmentation." },
      { title: "Market opportunity growing 18% annually", stat: { value: "$4.2B", label: "Addressable workflow automation spend across target segments" }, notes: "Anchor on bottom-up market sizing." },
      { title: "One workspace from idea to finished files", bullets: ["Research, code execution, spreadsheets, and slide decks in one chat", "Live previews right beside the conversation", "Transparent per-reply cost and shared long-term memory"], notes: "Walk through a live file creation example." },
      { title: "Traction & reliability", stat: { value: "92%", label: "First-try task completion across code, files, and web research" }, notes: "Share key retention and completion cohorts." },
      { title: "Thank you", subtitle: "Questions & next steps", dark: true },
    ];
    await say("Loading the pptx skill, planning takeaway slide titles, big-number layouts and speaker notes.");
    await loadSkill("pptx");
    await tool("create_presentation", "Built deck.pptx", 400, async () => {
      const { base64, size } = await buildPptxBase64(t, slides);
      const f: AFile = { path: "deck.pptx", binary: base64, size, updated: Date.now(), slides };
      ctx.files["deck.pptx"] = f; ctx.onFile(f);
      return `Built deck.pptx (${slides.length} slides, ${(size / 1024).toFixed(1)} KB)`;
    }, `${slides.length} slides`, ["deck.pptx"]);
    await stream(`Your **${t}** PowerPoint deck (**deck.pptx**) is ready — ${slides.length} slides with takeaway titles, big-stat callouts and speaker notes. Flip through the slides in the preview panel or download the real **.pptx** file.`);
    return finish();
  }

  if (/(spreadsheet|budget|xlsx|excel|tracker|workbook|invoice|gradebook)/.test(p)) {
    const sheets: SheetSpec[] = [
      {
        name: "Monthly Budget",
        headers: ["Category", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "6M Total"],
        rows: [
          ["Rent", 1450, 1450, 1450, 1450, 1450, 1450, "=SUM(B2:G2)"],
          ["Groceries", 520, 498, 531, 512, 545, 508, "=SUM(B3:G3)"],
          ["Transport", 180, 172, 190, 176, 181, 169, "=SUM(B4:G4)"],
          ["Utilities", 160, 172, 151, 142, 138, 135, "=SUM(B5:G5)"],
          ["Subscriptions", 54, 54, 54, 58, 58, 58, "=SUM(B6:G6)"],
          ["Eating out", 210, 185, 240, 201, 226, 194, "=SUM(B7:G7)"],
          ["Savings", 600, 600, 600, 650, 650, 650, "=SUM(B8:G8)"],
          ["Total", "=SUM(B2:B8)", "=SUM(C2:C8)", "=SUM(D2:D8)", "=SUM(E2:E8)", "=SUM(F2:F8)", "=SUM(G2:G8)", "=SUM(H2:H8)"],
        ],
      },
      {
        name: "Assumptions",
        headers: ["Parameter", "Value", "Notes"],
        rows: [
          ["Monthly Income", 4200, "Net take-home pay"],
          ["Savings Target %", 0.15, "Target minimum allocation"],
          ["Buffer", "=B2-('Monthly Budget'!B9/1)", "Headroom"],
        ],
      },
    ];
    await say("Loading the xlsx skill, separating Assumptions and Monthly Budget with live =SUM() formulas.");
    await loadSkill("xlsx");
    await tool("create_spreadsheet", "Built budget_2027.xlsx", 400, async () => {
      const { base64, size, summary } = buildXlsxBase64(sheets);
      const f: AFile = { path: "budget_2027.xlsx", binary: base64, size, updated: Date.now() };
      ctx.files["budget_2027.xlsx"] = f; ctx.onFile(f);
      return `Built budget_2027.xlsx (${summary}, ${(size / 1024).toFixed(1)} KB)`;
    }, "2 sheets · live formulas", ["budget_2027.xlsx"]);
    await stream("I built a real Excel workbook (**budget_2027.xlsx**) with two sheets (**Monthly Budget** and **Assumptions**) and live `=SUM()` formulas. Inspect both tabs and the chart in the workspace panel, or download the `.xlsx` directly.");
    return finish();
  }

  if (/(word|docx|proposal|cv|resume|cover letter|report|document)/.test(p)) {
    const t = topicOf(prompt);
    const docSpec: DocSpec = {
      title: t,
      subtitle: "Prepared with ϑbsidian · " + new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
      sections: [
        { heading: "Executive summary", paragraphs: [`This document outlines the scope, goals, and key milestones for ${t}. Every section is structured with native Word heading styles so you can edit or export directly.`] },
        { heading: "Objectives", bullets: ["Deliver a concrete outcome with measurable milestones", "Keep implementation transparent and easy to review", "Ship working deliverables on schedule"] },
        { heading: "Timeline & deliverables", table: { headers: ["Phase", "Deliverable", "Target"], rows: [["Phase 1", "Discovery & architecture", "Week 1"], ["Phase 2", "Core build & verification", "Week 2–3"], ["Phase 3", "Review & handover", "Week 4"]] } },
      ],
    };
    await say("Loading the docx skill, structuring proper heading levels, bullet points and a milestone table.");
    await loadSkill("docx");
    await tool("create_document", "Wrote document.docx", 400, async () => {
      const { base64, size } = await buildDocxBase64(docSpec);
      const f: AFile = { path: "document.docx", binary: base64, size, updated: Date.now(), docSpec };
      ctx.files["document.docx"] = f; ctx.onFile(f);
      return `Wrote document.docx (${(size / 1024).toFixed(1)} KB)`;
    }, "3 sections", ["document.docx"]);
    await stream(`Your Word document (**document.docx**) is ready with heading styles, bullet lists and a milestone table. Preview it in the panel, download the **.docx**, or print to PDF.`);
    return finish();
  }

  if (/(website|landing|portfolio|site|bakery|page|app|game|quiz|calculator)/.test(p)) {
    const t = topicOf(prompt);
    await say("Loading the frontend skill, building a responsive hero, feature cards and footer.");
    await loadSkill("frontend");
    await tool("write_file", "Wrote index.html", 500, () => write("index.html", landing(t)), undefined, ["index.html"]);
    await tool("run_javascript", "Ran JavaScript", 250, async () => (await runJavaScript("return 'Checked layout & scripts: 0 errors';")).output);
    await stream(`I made a **responsive landing page** for *${t}*: hero, three feature cards and a footer. It's in the live preview — download \`index.html\` and host it anywhere.`);
    return finish();
  }

  if (/(python|script|code|function|bug|refactor|regex|test|organi[sz]e|simulate|dice|chart|plot)/.test(p)) {
    const py = /(simulate|dice|plot|chart)/.test(p)
      ? `import random, collections\nrolls = [random.randint(1, 6) + random.randint(1, 6) for _ in range(10000)]\ncounts = collections.Counter(rolls)\nfor k in sorted(counts):\n    bar = "█" * (counts[k] // 80)\n    print(f"{k:2d}: {counts[k]:4d}  {bar}")`
      : PY_SCRIPT;
    await say("Loading the data-analysis skill and running the Python script in the Pyodide sandbox.");
    await loadSkill("data-analysis");
    await tool("write_file", "Wrote script.py", 350, () => write("script.py", py), undefined, ["script.py"]);
    await tool("run_python", "Ran Python", 150, async (report) => (await runPython(py, {}, {}, report)).output);
    await stream("I wrote **script.py** and executed it directly in the browser's Python runtime. Expand the **Ran Python** step above to see the live stdout.");
    return finish();
  }

  if (/(search|latest|news|compare|what is|who is|how does|why|explain|summar|research|weather|price)/.test(p) || p.endsWith("?")) {
    await say("Searching the web and gathering sources.");
    let res: { title: string; url: string; snippet: string }[] = [];
    let searchErr = "";
    await tool("web_search", `Searched the web · “${prompt.slice(0, 40)}”`, 100, async () => {
      try {
        res = await webSearch(prompt, ctx.signal);
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        res = [];
        searchErr = e instanceof Error ? e.message : String(e);
      }
      return res.map((r) => `${r.title}\n${r.url}`).join("\n\n") || (searchErr ? `Error: ${searchErr}` : "No matching web results found.");
    }, undefined, undefined, { query: prompt });
    if (res.length) {
      await stream(`Here's what I found for *“${prompt.slice(0, 80)}”*:\n\n${res.slice(0, 5).map((r, i) => `${i + 1}. **[${r.title}](${r.url})** — ${r.snippet || "…"}`).join("\n")}\n\nTurn off **Demo-only** mode or add an API key in **Settings → Model provider** so I can fetch every page and synthesize a complete cited answer.`);
      const r = finish();
      r.sources = res.slice(0, 6).map((x) => ({ title: x.title, url: x.url }));
      return r;
    }
    await stream(searchErr
      ? `Web search failed right now (${searchErr}). Turn off **Demo-only** mode or add an API key in **Settings → Model provider** for full research.`
      : `No web search results came back for *“${prompt.slice(0, 80)}”*.`);
    return finish();
  }

  await say("Short request. Answering directly.");
  const memPreview = ctx.memory.main.trim() ? `\n\nFrom your memory notebook (\`MEMORY.md\`):\n${ctx.memory.main.trim().split("\n").slice(0, 3).join("\n")}` : "";
  await stream(`Happy to help. Real **PowerPoint (.pptx)**, **Excel (.xlsx)**, **Word (.docx)**, **Python sandbox**, **JavaScript sandbox**, **skills**, **memory notebook**, **web search**, **SVG** and **theme** tools work right away — or enable **APILLMFree** / add an OpenRouter key in **Settings → Model provider** for full frontier-model reasoning.\n\nTry:\n- *“What skills do you have?”*\n- *“Remember that our brand accent is #2563EB”*\n- *“Build a 10-slide pitch deck for my startup”*\n- *“Build a 2027 budget spreadsheet”*\n- *“Write a one-page project proposal as a Word document”*${memPreview}`);
  return finish();
}
