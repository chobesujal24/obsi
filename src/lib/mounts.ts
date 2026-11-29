/* Connected folders (browser File System Access API).
   Handles are stored in IndexedDB so a folder can be re-linked after a reload
   (the browser still asks for permission again — that is by design). */

export type DirHandle = {
  name: string;
  kind?: string;
  entries(): AsyncIterable<[string, FileHandle | DirHandle]>;
  getDirectoryHandle(n: string, o?: { create: boolean }): Promise<DirHandle>;
  getFileHandle(n: string, o?: { create: boolean }): Promise<FileHandle>;
  queryPermission(o: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission(o: { mode: "read" | "readwrite" }): Promise<PermissionState>;
};
export type FileHandle = {
  kind?: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(d: string | Uint8Array): Promise<void>; close(): Promise<void> }>;
};

const DB = "obsidian_mounts";
const STORE = "handles";
export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".venv", "venv", "__pycache__", ".cache", "target", ".idea", ".vscode", ".turbo"]);
export const isSecret = (name: string) => /^\.env(\..*)?$/.test(name) || /\.(pem|key|p12|pfx)$/i.test(name) || /^(id_rsa|id_ed25519)$/.test(name);

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req.result); };
    t.onerror = () => { db.close(); rej(t.error || req.error); };
    t.onabort = () => { db.close(); rej(t.error || new Error("IndexedDB transaction aborted")); };
  });
}
export async function saveHandle(chatId: string, h: DirHandle) { try { await tx("readwrite", (s) => s.put(h, chatId)); } catch { /* private mode */ } }
export async function forgetHandle(chatId: string) { try { await tx("readwrite", (s) => s.delete(chatId)); } catch { /* */ } }
export async function listHandles(): Promise<[string, DirHandle][]> {
  try {
    const keys = await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
    const vals = await tx<DirHandle[]>("readonly", (s) => s.getAll());
    return keys.map((k, i) => [String(k), vals[i]]).filter(([, v]) => !!v) as [string, DirHandle][];
  } catch { return []; }
}
export function supportsFolders() {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}
export async function pickFolder(): Promise<DirHandle | null> {
  const picker = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<DirHandle> }).showDirectoryPicker;
  if (!picker) return null;
  try { return await picker({ id: "obsidian", mode: "readwrite" }); } catch { return null; }
}
export async function ensurePermission(h: DirHandle): Promise<boolean> {
  try { if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true; return (await h.requestPermission({ mode: "readwrite" })) === "granted"; }
  catch { return false; }
}

export interface ScannedFile { path: string; content: string; size: number; updated: number }
/** Reads up to `limit` text files, skipping dependency folders and secrets. */
export async function scanFolder(dir: DirHandle, opts: { limit?: number; maxBytes?: number } = {}): Promise<{ files: ScannedFile[]; skipped: number; truncated: boolean }> {
  const limit = opts.limit ?? 400, maxBytes = opts.maxBytes ?? 300_000;
  const files: ScannedFile[] = []; let skipped = 0, truncated = false;
  const walk = async (d: DirHandle, rel: string) => {
    for await (const [name, h] of d.entries()) {
      if (files.length >= limit) { truncated = true; return; }
      if (SKIP_DIRS.has(name) || isSecret(name)) continue;
      if (h.kind === "directory") { await walk(h as DirHandle, rel + name + "/"); continue; }
      try {
        const f = await (h as FileHandle).getFile();
        if (f.size > maxBytes) { skipped++; continue; }
        const t = await f.text();
        if (/\u0000/.test(t.slice(0, 2000))) { skipped++; continue; }
        files.push({ path: `mounts/${dir.name}/${rel}${name}`, content: t, size: f.size, updated: f.lastModified });
      } catch { skipped++; }
    }
  };
  try { await walk(dir, ""); } catch { /* permission lost mid-walk */ }
  return { files, skipped, truncated };
}
export async function writeBack(handle: DirHandle, path: string, content: string) {
  const rel = path.replace(/^mounts\/[^/]+\//, "");
  let d = handle;
  const parts = rel.split("/");
  for (const part of parts.slice(0, -1)) d = await d.getDirectoryHandle(part, { create: true });
  const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable(); await w.write(content); await w.close();
}
