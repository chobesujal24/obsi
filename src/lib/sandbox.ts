/* Browser sandbox: JavaScript in a sealed iframe, Python via Pyodide (loaded on first use). */

export interface RunResult { ok: boolean; output: string; files?: Record<string, string>; binaryFiles?: Record<string, string>; ms: number }

const JS_RUNNER = `<!doctype html><script>
const logs=[];const fmt=a=>a.map(x=>{try{return typeof x==='string'?x:JSON.stringify(x,null,1)}catch{return String(x)}}).join(' ');
for(const k of ['log','info','warn','error','debug'])console[k]=(...a)=>logs.push((k==='error'?'[error] ':k==='warn'?'[warn] ':'')+fmt(a));
window.onerror=(m)=>logs.push('[error] '+m);
window.addEventListener('message',async e=>{const {code,id,files}=e.data||{};if(!code)return;const t0=performance.now();let ok=true;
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
    const done = (r: RunResult) => { window.removeEventListener("message", on); f.remove(); clearTimeout(t); resolve(r); };
    const on = (e: MessageEvent) => { if (e.source === f.contentWindow && e.data?.id === id) done({ ok: e.data.ok, output: e.data.output || "(no output)", ms: e.data.ms }); };
    window.addEventListener("message", on);
    const t = setTimeout(() => done({ ok: false, output: `[error] Timed out after ${timeout / 1000}s`, ms: timeout }), timeout);
    f.onload = () => f.contentWindow?.postMessage({ code, id, files }, "*");
    document.body.appendChild(f);
  });
}

/* ---- Pyodide ---- */
interface Pyodide {
  runPythonAsync(c: string): Promise<unknown>;
  FS: {
    writeFile(p: string, d: string | Uint8Array): void;
    readFile(p: string, o?: { encoding?: string }): string | Uint8Array;
    readdir(p: string): string[];
    mkdirTree(p: string): void;
    stat(p: string): { mode: number };
    isDir(m: number): boolean;
  };
  setStdout(o: { batched: (s: string) => void }): void;
  setStderr(o: { batched: (s: string) => void }): void;
  loadPackagesFromImports(c: string): Promise<void>;
}
declare global { interface Window { loadPyodide?: (o: { indexURL: string }) => Promise<Pyodide> } }
let pyodide: Promise<Pyodide> | null = null;
export let pyStatus = "idle";

const BIN_EXT = /\.(png|jpe?g|gif|webp|xlsx|xls|pptx|docx|pdf|zip)$/i;
function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

function timeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
export function loadPy(onStatus?: (s: string) => void): Promise<Pyodide> {
  if (pyodide) return pyodide;
  const init = (async () => {
    onStatus?.("Loading Python runtime…"); pyStatus = "loading";
    if (!window.loadPyodide) {
      await new Promise<void>((res, rej) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"; s.onload = () => res(); s.onerror = () => rej(new Error("Could not download the Python runtime")); document.head.appendChild(s); });
    }
    onStatus?.("Starting Python runtime…");
    const py = await window.loadPyodide!({ indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/" });
    onStatus?.("Preparing workspace…");
    py.FS.mkdirTree("/workspace");
    await py.runPythonAsync("import os; os.chdir('/workspace')");
    pyStatus = "ready"; onStatus?.("Running Python…");
    return py;
  })();
  // Never leave a chat waiting forever if a CDN or WASM runtime fails to initialise.
  pyodide = timeout(init, 45_000, "Python could not start within 45 seconds. Check your connection and try again.");
  pyodide.catch(() => { pyodide = null; pyStatus = "idle"; });
  return pyodide;
}

function walk(py: Pyodide, dir: string, textOut: Record<string, string>, binOut: Record<string, string>) {
  // Iterative traversal avoids recursive directory/symlink cycles in Emscripten's FS.
  const seen = new Set<string>();
  const stack: { dir: string; base: string; depth: number }[] = [{ dir, base: "", depth: 0 }];
  let count = 0;
  while (stack.length && count < 5000) {
    const cur = stack.pop()!;
    if (seen.has(cur.dir) || cur.depth > 12) continue;
    seen.add(cur.dir);
    let names: string[] = [];
    try { names = py.FS.readdir(cur.dir); } catch { continue; }
    for (const n of names) {
      if (n === "." || n === ".." || count++ >= 5000) continue;
      const p = cur.dir + "/" + n;
      try {
        const st = py.FS.stat(p);
        if (py.FS.isDir(st.mode)) stack.push({ dir: p, base: cur.base + n + "/", depth: cur.depth + 1 });
        else if (BIN_EXT.test(n)) binOut[cur.base + n] = uint8ToBase64(py.FS.readFile(p) as Uint8Array);
        else textOut[cur.base + n] = py.FS.readFile(p, { encoding: "utf8" }) as string;
      } catch { /* unreadable/binary entry */ }
    }
  }
}

export async function runPython(code: string, files: Record<string, string> = {}, binaryFiles: Record<string, string> = {}, onStatus?: (s: string) => void): Promise<RunResult> {
  const t0 = performance.now();
  try {
    const py = await loadPy(onStatus);
    for (const [name, content] of Object.entries(files)) {
      if (name.includes("/")) py.FS.mkdirTree("/workspace/" + name.split("/").slice(0, -1).join("/"));
      py.FS.writeFile("/workspace/" + name, content);
    }
    for (const [name, b64] of Object.entries(binaryFiles)) {
      if (name.includes("/")) py.FS.mkdirTree("/workspace/" + name.split("/").slice(0, -1).join("/"));
      const raw = atob(b64); const u8 = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
      py.FS.writeFile("/workspace/" + name, u8);
    }
    const beforeT: Record<string, string> = {}, beforeB: Record<string, string> = {};
    walk(py, "/workspace", beforeT, beforeB);
    const out: string[] = [];
    py.setStdout({ batched: (s) => out.push(s) }); py.setStderr({ batched: (s) => out.push(s) });
    onStatus?.("Installing imports…");
    try { await py.loadPackagesFromImports(code); } catch { /* best effort */ }
    onStatus?.("Executing Python…");
    let ok = true;
    try {
      const r = await py.runPythonAsync(code);
      if (r !== undefined && r !== null && String(r) !== "None") out.push("=> " + String(r));
    } catch (e) { ok = false; out.push(String(e)); }
    onStatus?.("Collecting output…");
    const afterT: Record<string, string> = {}, afterB: Record<string, string> = {};
    walk(py, "/workspace", afterT, afterB);
    onStatus?.("Comparing workspace files…");
    const changedT: Record<string, string> = {}, changedB: Record<string, string> = {};
    for (const [k, v] of Object.entries(afterT)) if (beforeT[k] !== v) changedT[k] = v;
    for (const [k, v] of Object.entries(afterB)) if (beforeB[k] !== v) changedB[k] = v;
    onStatus?.("Python finished");
    return { ok, output: out.join("\n").trim() || "(no output)", files: changedT, binaryFiles: changedB, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    return { ok: false, output: "[error] " + (e instanceof Error ? e.message : String(e)), ms: Math.round(performance.now() - t0) };
  }
}
