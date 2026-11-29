/* Browser sandbox: JavaScript and Python (Pyodide) run inside opaque-origin
   <iframe sandbox="allow-scripts"> containers with zero access to app DOM,
   localStorage, IndexedDB, cookies, or File System Access handles. */

export interface RunResult { ok: boolean; output: string; files?: Record<string, string>; binaryFiles?: Record<string, string>; ms: number }

const JS_RUNNER = `<!doctype html><script>
const logs=[];const fmt=a=>a.map(x=>{try{return typeof x==='string'?x:JSON.stringify(x,null,1)}catch{return String(x)}}).join(' ');
for(const k of ['log','info','warn','error','debug'])console[k]=(...a)=>logs.push((k==='error'?'[error] ':k==='warn'?'[warn] ':'')+fmt(a));
window.onerror=(m)=>logs.push('[error] '+m);
window.addEventListener('message',async e=>{if(e.source!==parent)return;const {code,id,files}=e.data||{};if(!code)return;const t0=performance.now();let ok=true;
try{const fn=new Function('files','return (async()=>{'+code+'\\n})()');const r=await fn(files||{});if(r!==undefined)logs.push('=> '+fmt([r]))}catch(err){ok=false;logs.push('[error] '+(err&&err.stack||err))}
parent.postMessage({id,ok,output:logs.join('\\n'),ms:Math.round(performance.now()-t0)},'*');});
<\/script>`;

export function runJavaScript(code: string, files: Record<string, string> = {}, timeout = 15000): Promise<RunResult> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", "allow-scripts");
    f.style.display = "none";
    f.srcdoc = JS_RUNNER;
    let settled = false;
    const done = (r: RunResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", on);
      f.remove();
      clearTimeout(t);
      resolve(r);
    };
    const on = (e: MessageEvent) => {
      if (e.source === f.contentWindow && e.data?.id === id) {
        done({ ok: e.data.ok, output: e.data.output || "(no output)", ms: e.data.ms });
      }
    };
    window.addEventListener("message", on);
    const t = setTimeout(() => done({ ok: false, output: `[error] Timed out after ${timeout / 1000}s`, ms: timeout }), timeout);
    f.onload = () => f.contentWindow?.postMessage({ code, id, files }, "*");
    document.body.appendChild(f);
  });
}

/* ---- Pyodide (opaque-origin sandboxed iframe) ---- */
export let pyStatus = "idle";

export function sanitizeWorkspacePath(raw: string): string | null {
  const norm = String(raw || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm || norm.includes("\0")) return null;
  const parts = norm.split("/").filter((seg) => seg !== "" && seg !== ".");
  if (!parts.length || parts.some((seg) => seg === "..")) return null;
  return parts.join("/");
}

const PY_RUNNER = `<!doctype html><html><head><meta charset="utf-8">
<script src="https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js" crossorigin="anonymous" referrerpolicy="no-referrer"><\/script>
</head><body><script>
const BIN_EXT = /\\.(png|jpe?g|gif|webp|xlsx|xls|pptx|docx|pdf|zip)$/i;
function uint8ToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
function walk(py, dir, textOut, binOut) {
  const seen = new Set();
  const stack = [{ dir, base: "", depth: 0 }];
  let count = 0;
  while (stack.length && count < 5000) {
    const cur = stack.pop();
    if (seen.has(cur.dir) || cur.depth > 12) continue;
    seen.add(cur.dir);
    let names = [];
    try { names = py.FS.readdir(cur.dir); } catch { continue; }
    for (const n of names) {
      if (n === "." || n === ".." || count++ >= 5000) continue;
      const p = cur.dir + "/" + n;
      try {
        const st = py.FS.stat(p);
        if (py.FS.isDir(st.mode)) stack.push({ dir: p, base: cur.base + n + "/", depth: cur.depth + 1 });
        else if (BIN_EXT.test(n)) binOut[cur.base + n] = uint8ToBase64(py.FS.readFile(p));
        else textOut[cur.base + n] = py.FS.readFile(p, { encoding: "utf8" });
      } catch {}
    }
  }
}
let pyInstance = null;
let pyPromise = null;
async function ensurePy(id) {
  if (pyInstance) return pyInstance;
  if (!pyPromise) {
    pyPromise = (async () => {
      if (typeof loadPyodide !== "function") throw new Error("Could not download the Python runtime");
      parent.postMessage({ id, type: "status", status: "Starting Python runtime…" }, "*");
      const py = await loadPyodide({ indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/" });
      py.FS.mkdirTree("/workspace");
      await py.runPythonAsync("import os; os.chdir('/workspace')");
      pyInstance = py;
      return py;
    })().catch((err) => { pyPromise = null; throw err; });
  }
  return pyPromise;
}
window.addEventListener("message", async (e) => {
  if (e.source !== parent) return;
  const msg = e.data || {};
  if (msg.type === "ping") { parent.postMessage({ id: msg.id, type: "pong" }, "*"); return; }
  if (msg.type !== "run") return;
  const id = msg.id;
  const status = (s) => parent.postMessage({ id, type: "status", status: s }, "*");
  try {
    status("Loading Python runtime…");
    const py = await ensurePy(id);
    status("Preparing workspace…");
    await py.runPythonAsync("import os, shutil\\nshutil.rmtree('/workspace', ignore_errors=True)\\nos.makedirs('/workspace', exist_ok=True)\\nos.chdir('/workspace')");
    for (const [name, content] of Object.entries(msg.files || {})) {
      if (name.includes("/")) py.FS.mkdirTree("/workspace/" + name.split("/").slice(0, -1).join("/"));
      py.FS.writeFile("/workspace/" + name, content);
    }
    for (const [name, b64] of Object.entries(msg.binaryFiles || {})) {
      if (name.includes("/")) py.FS.mkdirTree("/workspace/" + name.split("/").slice(0, -1).join("/"));
      const raw = atob(b64); const u8 = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
      py.FS.writeFile("/workspace/" + name, u8);
    }
    const beforeT = {}, beforeB = {};
    walk(py, "/workspace", beforeT, beforeB);
    const out = [];
    py.setStdout({ batched: (s) => out.push(s) });
    py.setStderr({ batched: (s) => out.push(s) });
    status("Installing imports…");
    try { await py.loadPackagesFromImports(msg.code); } catch {}
    status("Executing Python…");
    let ok = true;
    try {
      const r = await py.runPythonAsync(msg.code);
      if (r !== undefined && r !== null && String(r) !== "None") out.push("=> " + String(r));
    } catch (err) { ok = false; out.push(String(err)); }
    status("Collecting output…");
    const afterT = {}, afterB = {};
    walk(py, "/workspace", afterT, afterB);
    const changedT = {}, changedB = {};
    for (const [k, v] of Object.entries(afterT)) if (beforeT[k] !== v) changedT[k] = v;
    for (const [k, v] of Object.entries(afterB)) if (beforeB[k] !== v) changedB[k] = v;
    status("Python finished");
    parent.postMessage({ id, type: "result", ok, output: out.join("\\n").trim() || "(no output)", files: changedT, binaryFiles: changedB }, "*");
  } catch (err) {
    parent.postMessage({ id, type: "result", ok: false, output: "[error] " + (err && err.message || String(err)) }, "*");
  }
});
parent.postMessage({ type: "booted" }, "*");
<\/script></body></html>`;

let pyFrame: HTMLIFrameElement | null = null;
let pyReady: Promise<HTMLIFrameElement> | null = null;
let pyQueue: Promise<unknown> = Promise.resolve();

function destroyPyFrame() {
  if (pyFrame) {
    pyFrame.remove();
    pyFrame = null;
  }
  pyReady = null;
  pyStatus = "idle";
}

function ensurePyFrame(timeoutMs = 45_000): Promise<HTMLIFrameElement> {
  if (pyReady) return pyReady;
  pyStatus = "loading";
  pyReady = new Promise<HTMLIFrameElement>((resolve, reject) => {
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", "allow-scripts");
    f.style.display = "none";
    f.srcdoc = PY_RUNNER;
    pyFrame = f;
    let done = false;
    const finish = (ok: boolean, err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      if (ok) resolve(f);
      else {
        destroyPyFrame();
        reject(err || new Error("Python sandbox failed to start."));
      }
    };
    const timer = setTimeout(() => finish(false, new Error("Python could not start within 45 seconds. Check your connection and try again.")), timeoutMs);
    const onMsg = (e: MessageEvent) => {
      if (e.source === f.contentWindow && e.data?.type === "booted") finish(true);
    };
    window.addEventListener("message", onMsg);
    f.onerror = () => finish(false, new Error("Could not initialize Python sandbox."));
    document.body.appendChild(f);
  });
  return pyReady;
}

export async function runPython(
  code: string,
  files: Record<string, string> = {},
  binaryFiles: Record<string, string> = {},
  onStatus?: (s: string) => void
): Promise<RunResult> {
  const task = async (): Promise<RunResult> => {
    const t0 = performance.now();
    const cleanFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      const safe = sanitizeWorkspacePath(k);
      if (safe) cleanFiles[safe] = v;
    }
    const cleanBins: Record<string, string> = {};
    for (const [k, v] of Object.entries(binaryFiles)) {
      const safe = sanitizeWorkspacePath(k);
      if (safe) cleanBins[safe] = v;
    }
    try {
      onStatus?.("Loading Python runtime…");
      const frame = await ensurePyFrame(45_000);
      const id = Math.random().toString(36).slice(2);
      return await new Promise<RunResult>((resolve) => {
        let settled = false;
        let idleTimer = setTimeout(() => {}, 0);
        const resetTimer = (ms: number) => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            window.removeEventListener("message", onMsg);
            destroyPyFrame();
            resolve({ ok: false, output: "[error] Python execution timed out.", ms: Math.round(performance.now() - t0) });
          }, ms);
        };
        const onMsg = (e: MessageEvent) => {
          if (e.source !== frame.contentWindow || e.data?.id !== id) return;
          if (e.data.type === "status") {
            pyStatus = e.data.status === "Python finished" ? "ready" : "loading";
            onStatus?.(String(e.data.status || ""));
            resetTimer(45_000);
            return;
          }
          if (e.data.type === "result") {
            if (settled) return;
            settled = true;
            clearTimeout(idleTimer);
            window.removeEventListener("message", onMsg);
            pyStatus = "ready";
            resolve({
              ok: Boolean(e.data.ok),
              output: String(e.data.output || "(no output)"),
              files: e.data.files,
              binaryFiles: e.data.binaryFiles,
              ms: Math.round(performance.now() - t0),
            });
          }
        };
        window.addEventListener("message", onMsg);
        resetTimer(45_000);
        frame.contentWindow?.postMessage({ type: "run", id, code, files: cleanFiles, binaryFiles: cleanBins }, "*");
      });
    } catch (e) {
      return { ok: false, output: "[error] " + (e instanceof Error ? e.message : String(e)), ms: Math.round(performance.now() - t0) };
    }
  };
  const next = pyQueue.then(task, task);
  pyQueue = next.catch(() => {});
  return next;
}
