import { useEffect, useState } from "react";
import { idbGet, idbPut, idbDelete } from "./db";
import { GATEWAY_ORDER, normalizeCustomBaseUrl, type CustomProviderConfig, type GatewayId } from "./gateways";
import { clearGatewayAuthFailures, resetAllHealth } from "./health";

export type { CustomProviderConfig };

/* ─────────── safe storage wrappers (QuotaExceededError / SecurityError) ─────────── */
export function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function lsSet(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}
export function lsDel(key: string): void {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}
export function ssGet(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
export function ssSet(key: string, value: string): boolean {
  try { sessionStorage.setItem(key, value); return true; } catch { return false; }
}
export function ssDel(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* ignore */ }
}

/* ─────────── tiny pub/sub + persisted state ─────────── */
const listeners = new Map<string, Set<() => void>>();
function sub(key: string, l: () => void) { if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key)!.add(l); return () => { listeners.get(key)!.delete(l); }; }
export function notify(key: string) { listeners.get(key)?.forEach((l) => l()); }
export function readLS<T>(key: string, fallback: T): T { try { const r = lsGet(key); return r ? JSON.parse(r) : fallback; } catch { return fallback; } }
export function writeLS(key: string, v: unknown): boolean {
  let ok = false;
  try { ok = lsSet(key, JSON.stringify(v)); } catch { ok = false; }
  notify(key);
  return ok;
}
export function usePersisted<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => readLS(key, initial));
  useEffect(() => sub(key, () => setV(readLS(key, initial))), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (nv: T | ((p: T) => T)) => {
    setV((prev) => {
      const next = typeof nv === "function" ? (nv as (p: T) => T)(prev) : nv;
      try { lsSet(key, JSON.stringify(next)); } catch { /* quota */ }
      queueMicrotask(() => notify(key));
      return next;
    });
  };
  return [v, set];
}

/* ─────────── CSS & font theme sanitization ─────────── */
export function sanitizeFontUrl(raw: string): string | null {
  const s = String(raw || "").trim();
  if (!s || s.length > 500 || /[\s"'();{}<>\\]/.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.hostname !== "fonts.googleapis.com") return null;
    if (!u.pathname.startsWith("/css")) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function sanitizeCssVarName(name: string): string | null {
  const k = String(name || "").trim();
  return /^--[\w-]+$/.test(k) && k.length <= 64 ? k : null;
}

export function sanitizeBgImageUrl(raw: string): string | null {
  const s = String(raw || "").trim();
  if (!s || s.length > 2_000_000 || /[\r\n"'()\\<>]/.test(s)) return null;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:") return u.href;
    return null;
  } catch {
    return null;
  }
}

export function sanitizeCssVarValue(name: string, value: string): string | null {
  const k = sanitizeCssVarName(name);
  if (!k) return null;
  const v = String(value ?? "").trim();
  if (!v) return null;
  if (v === "none") return "none";
  if (k === "--bg-image") {
    const unwrapped = v.replace(/^url\(\s*["']?/, "").replace(/["']?\s*\)$/, "");
    const safeImg = sanitizeBgImageUrl(unwrapped);
    return safeImg ? `url("${safeImg}")` : null;
  }
  if (v.length > 500) return null;
  if (/[;{}<>@\\\r\n]/.test(v) || /\/\*|\*\/|expression\s*\(|javascript:|vbscript:|-moz-binding|@import/i.test(v)) return null;
  if (/url\s*\(/i.test(v)) return null;
  return v;
}

export function sanitizeTheme(t: Theme): { theme: Theme; rejected: string[] } {
  const rejected: string[] = [];
  const vars: Record<string, string> = {};
  if (t.vars && typeof t.vars === "object" && !Array.isArray(t.vars)) {
    for (const [rawK, rawV] of Object.entries(t.vars)) {
      const k = sanitizeCssVarName(rawK);
      const v = k ? sanitizeCssVarValue(k, String(rawV)) : null;
      if (k && v) vars[k] = v;
      else rejected.push(rawK);
    }
  }
  const fonts = (Array.isArray(t.fonts) ? t.fonts : [])
    .map((u) => sanitizeFontUrl(String(u)))
    .filter((u): u is string => !!u);
  const droppedFonts = (Array.isArray(t.fonts) ? t.fonts.length : 0) - fonts.length;
  if (droppedFonts > 0) rejected.push("font URL");
  return {
    theme: {
      ...t,
      name: String(t.name || "Custom theme").slice(0, 120),
      scheme: t.scheme === "light" || t.scheme === "dark" ? t.scheme : "both",
      vars,
      fonts,
    },
    rejected,
  };
}

/* ─────────── mode + themes ─────────── */
export type Mode = "system" | "light" | "dark";
/* A theme is a set of token overrides layered on top of the default theme (as in the original). */
export interface Theme { id: string; name: string; scheme: "light" | "dark" | "both"; vars: Record<string, string>; fonts?: string[]; builtin?: boolean }
export const BUILTIN_THEMES: Theme[] = [
  { id: "mono-minimal", name: "Mono Minimal", builtin: true, scheme: "dark", vars: { "--bg": "#000000", "--bg-2": "#0a0a0a", "--bg-rgb": "0, 0, 0", "--panel": "rgba(15,15,15,.84)", "--panel-rgb": "15, 15, 15", "--panel-solid": "#0f0f0f", "--sidebar-bg": "rgba(0,0,0,.9)", "--appbar-bg": "rgba(0,0,0,.8)", "--input-bg": "rgba(18,18,18,.95)", "--code-bg": "#0c0c0c", "--text": "#e5e5e5", "--text-strong": "#ffffff", "--muted": "#7e7e7e", "--accent": "#ffffff", "--accent-rgb": "255, 255, 255", "--accent-2": "#999999", "--accent-2-rgb": "153, 153, 153", "--bubble-user": "#ffffff", "--bubble-user-text": "#000000", "--stroke-rgb": "255, 255, 255", "--radius": "6px" } },
  { id: "paper", name: "Paper", builtin: true, scheme: "light", vars: { "--bg": "#f6f1e7", "--bg-2": "#ede6d8", "--bg-rgb": "246, 241, 231", "--panel": "rgba(255,252,246,.82)", "--panel-rgb": "255, 252, 246", "--panel-solid": "#fffcf6", "--sidebar-bg": "rgba(240,234,222,.88)", "--appbar-bg": "rgba(246,241,231,.82)", "--input-bg": "rgba(255,252,246,.95)", "--code-bg": "#efe8da", "--text": "#2b2620", "--text-strong": "#17130e", "--muted": "#6e6356", "--accent": "#3b2f22", "--accent-rgb": "59, 47, 34", "--accent-2": "#8a6d4e", "--accent-2-rgb": "138, 109, 78", "--bubble-user": "#e9e0cf", "--bubble-user-text": "#2b2620", "--stroke-rgb": "20, 20, 25", "--display": "'Fraunces', Georgia, serif", "--radius": "10px" }, fonts: ["https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600;700&display=swap"] },
  { id: "forest", name: "Forest", builtin: true, scheme: "dark", vars: { "--bg": "#0b100d", "--bg-2": "#121a15", "--bg-rgb": "11, 16, 13", "--panel": "rgba(18,26,21,.78)", "--panel-rgb": "18, 26, 21", "--panel-solid": "#121a15", "--sidebar-bg": "rgba(11,16,13,.9)", "--appbar-bg": "rgba(11,16,13,.8)", "--input-bg": "rgba(18,26,21,.95)", "--code-bg": "#0f1612", "--text": "#e2ede6", "--text-strong": "#f4faf6", "--muted": "#82998a", "--accent": "#8fd4a8", "--accent-rgb": "143, 212, 168", "--accent-2": "#5fae7e", "--accent-2-rgb": "95, 174, 126", "--bubble-user": "#8fd4a8", "--bubble-user-text": "#0b100d", "--stroke-rgb": "255, 255, 255" } },
  { id: "midnight", name: "Midnight", builtin: true, scheme: "dark", vars: { "--bg": "#070912", "--bg-2": "#0d1020", "--bg-rgb": "7, 9, 18", "--panel": "rgba(14,17,34,.78)", "--panel-rgb": "14, 17, 34", "--panel-solid": "#0e1122", "--sidebar-bg": "rgba(7,9,18,.9)", "--appbar-bg": "rgba(7,9,18,.8)", "--input-bg": "rgba(14,17,34,.95)", "--code-bg": "#0b0e1c", "--text": "#e6e8f5", "--text-strong": "#ffffff", "--muted": "#8a90ad", "--accent": "#9aa6ff", "--accent-rgb": "154, 166, 255", "--accent-2": "#6b7bff", "--accent-2-rgb": "107, 123, 255", "--bubble-user": "#9aa6ff", "--bubble-user-text": "#070912", "--stroke-rgb": "255, 255, 255", "--bg-gradient": "radial-gradient(60% 40% at 80% 0%, rgba(107,123,255,.18), transparent)" } },
  { id: "coffee", name: "Coffee shop", builtin: true, scheme: "dark", vars: { "--bg": "#17110d", "--bg-2": "#1f1712", "--bg-rgb": "23, 17, 13", "--panel": "rgba(36,27,21,.8)", "--panel-rgb": "36, 27, 21", "--panel-solid": "#241b15", "--sidebar-bg": "rgba(23,17,13,.9)", "--appbar-bg": "rgba(23,17,13,.8)", "--input-bg": "rgba(36,27,21,.95)", "--code-bg": "#1c1410", "--text": "#efe3d6", "--text-strong": "#fff6ec", "--muted": "#a28f7d", "--accent": "#d9a06b", "--accent-rgb": "217, 160, 107", "--accent-2": "#b47a4a", "--accent-2-rgb": "180, 122, 74", "--bubble-user": "#d9a06b", "--bubble-user-text": "#17110d", "--stroke-rgb": "255, 255, 255", "--display": "'Lora', Georgia, serif", "--radius": "16px" }, fonts: ["https://fonts.googleapis.com/css2?family=Lora:wght@400;600;700&display=swap"] },
];
export function getMode(): Mode { return (lsGet("obsidian_mode") as Mode) || "system"; }
export function isDark() { const m = getMode(); return m === "dark" || (m === "system" && matchMedia("(prefers-color-scheme: dark)").matches); }
export function setMode(m: Mode) { lsSet("obsidian_mode", m); applyTheme(); notify("mode"); }
export function getCustomThemes(): Theme[] { return readLS<Theme[]>("obsidian_custom_themes", []); }
export function getThemeId(): string { return lsGet("obsidian_theme") || "default"; }
export function setThemeId(id: string) { lsSet("obsidian_theme", id); applyTheme(); notify("theme"); }
export function saveCustomTheme(t: Theme) {
  const { theme } = sanitizeTheme(t);
  writeLS("obsidian_custom_themes", [...getCustomThemes().filter((x) => x.id !== theme.id), theme]);
  setThemeId(theme.id);
}
export function deleteCustomTheme(id: string) { writeLS("obsidian_custom_themes", getCustomThemes().filter((x) => x.id !== id)); if (getThemeId() === id) setThemeId("default"); else notify("theme"); }
function readableOn(hex: string): string {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return "";
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? "#0a0a0c" : "#ffffff";
}
let styleEl: HTMLStyleElement | null = null;
export function applyTheme(preview?: Theme | null) {
  const tid = getThemeId();
  const raw = preview ?? (BUILTIN_THEMES.find((x) => x.id === tid) || getCustomThemes().find((x) => x.id === tid));
  const t = raw ? sanitizeTheme(raw).theme : undefined;
  const dark = t && t.scheme !== "both" ? t.scheme === "dark" : isDark();
  document.documentElement.dataset.mode = dark ? "dark" : "light";
  if (!styleEl) { styleEl = document.createElement("style"); styleEl.id = "obsidian-theme-overrides"; document.head.appendChild(styleEl); }
  const vars = { ...(t?.vars || {}) };
  // Keep accent-filled buttons legible for custom themes that change --accent.
  if (vars["--accent"] && !vars["--on-primary"]) { const ink = readableOn(vars["--accent"]); if (ink) vars["--on-primary"] = ink; }
  styleEl.textContent = (t?.fonts || []).map((u) => `@import url("${u}");`).join("") + `:root:root:root{${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";")}}`;
}
export function initTheme() { applyTheme(); matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme()); }
export function useMode(): [Mode, (m: Mode) => void] { const [m, setM] = useState<Mode>(getMode()); useEffect(() => sub("mode", () => setM(getMode())), []); return [m, setMode]; }
export function useThemes(): { themes: Theme[]; current: string } {
  const [, tick] = useState(0);
  useEffect(() => { const a = sub("theme", () => tick((x) => x + 1)); const b = sub("obsidian_custom_themes", () => tick((x) => x + 1)); return () => { a(); b(); }; }, []);
  return { themes: getCustomThemes(), current: getThemeId() };
}

/* ─────────── pure-JS SHA-256 fallback (non-secure HTTP origins) ─────────── */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (v) => v.toString(16).padStart(8, "0")).join("");
}

/* ─────────── auth (accounts live in this browser) ─────────── */
export interface User { email: string; username: string; avatar_url?: string; plan: "free" | "starter" | "plus" | "ultra"; verified: boolean; created: number; share_username?: boolean; share_email?: boolean }
const USERS = "obsidian_users"; const SESSION = "obsidian_session";
type Rec = { password: string; user: User };
const readUsers = (): Record<string, Rec> => readLS(USERS, {});
async function hash(s: string) {
  if (globalThis.crypto?.subtle) {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("obsidian:" + s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  return sha256Hex("obsidian:" + s);
}
export function currentUser(): User | null { const e = lsGet(SESSION); return e ? readUsers()[e]?.user ?? null : null; }
export function useUser(): User | null { const [u, setU] = useState(currentUser()); useEffect(() => sub("user", () => setU(currentUser())), []); return u; }
export async function register(email: string, password: string): Promise<string | null> {
  email = email.trim().toLowerCase();
  const users = readUsers();
  if (users[email]) return "An account with this email already exists.";
  let base = email.split("@")[0].replace(/\W/g, "_").slice(0, 20) || "user"; if (base.length < 3) base += "_user";
  let username = base, n = 1; const taken = new Set(Object.values(users).map((r) => r.user.username.toLowerCase()));
  while (taken.has(username.toLowerCase())) username = `${base}${++n}`;
  const prevUsers = { ...users };
  users[email] = { password: await hash(password), user: { email, username, plan: "free", verified: false, created: Date.now(), share_username: true, share_email: false } };
  if (!writeLS(USERS, users) || !lsSet(SESSION, email)) {
    writeLS(USERS, prevUsers);
    return "Could not create account: browser storage is full or unavailable.";
  }
  notify("user");
  return null;
}
export async function login(identifier: string, password: string): Promise<string | null> {
  const id = identifier.trim().toLowerCase(); const users = readUsers();
  const email = users[id] ? id : Object.keys(users).find((e) => users[e].user.username.toLowerCase() === id);
  if (!email || users[email].password !== (await hash(password))) return "Incorrect email, username or password.";
  if (!lsSet(SESSION, email)) return "Could not sign in: browser storage is full or unavailable.";
  notify("user"); return null;
}
export function logout() { lsDel(SESSION); notify("user"); }
export function updateUser(patch: Partial<User>): string | null {
  const e = lsGet(SESSION); if (!e) return "Not signed in.";
  const users = readUsers(); if (!users[e]) return "Not signed in.";
  if (patch.username && Object.entries(users).some(([k, r]) => k !== e && r.user.username.toLowerCase() === patch.username!.toLowerCase())) return "That username is taken.";
  if (patch.email && patch.email !== e) return "Use updateEmail to migrate chat history.";
  users[e].user = { ...users[e].user, ...patch };
  if (!writeLS(USERS, users)) return "Could not save profile: browser storage is full.";
  notify("user"); return null;
}
export async function updateEmail(value: string): Promise<string | null> {
  const old = lsGet(SESSION);
  if (!old) return "Not signed in.";
  const email = value.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
  if (email === old) return null;
  const users = readUsers();
  if (!users[old]) return "Not signed in.";
  if (users[email]) return "That email is already in use.";
  const previous = `obsidian_${old}_chats`;
  const next = `obsidian_${email}_chats`;
  const chats = await idbGet<unknown>(previous);
  try { if (chats) await idbPut(next, chats); }
  catch { return "Could not move your chat history. Email was not changed."; }

  const createdKeys: string[] = [];
  const rollback = async () => {
    for (const k of createdKeys) lsDel(k);
    if (chats) await idbDelete(next);
  };
  let oldKeys: string[] = [];
  try { oldKeys = Object.keys(localStorage); } catch { /* ignore */ }
  for (const key of oldKeys) {
    if (key.startsWith(`obsidian_${old}_`)) {
      const targetKey = key.replace(`obsidian_${old}_`, `obsidian_${email}_`);
      const val = lsGet(key);
      if (val !== null) {
        if (!lsSet(targetKey, val)) {
          await rollback();
          return "Could not move settings: browser storage is full. Email was not changed.";
        }
        createdKeys.push(targetKey);
      }
    }
  }

  const prevUsers = { ...users };
  users[email] = { ...users[old], user: { ...users[old].user, email, verified: false } };
  delete users[old];
  if (!writeLS(USERS, users) || !lsSet(SESSION, email)) {
    writeLS(USERS, prevUsers);
    lsSet(SESSION, old);
    await rollback();
    return "Could not save updated email: browser storage is full.";
  }
  notify("user");
  for (const key of oldKeys) if (key.startsWith(`obsidian_${old}_`)) lsDel(key);
  if (chats) await idbDelete(previous);
  return null;
}
export async function resetPassword(email: string, next: string) { const users = readUsers(); const e = email.trim().toLowerCase(); if (!users[e]) return; users[e].password = await hash(next); writeLS(USERS, users); }
export function userExists(email: string) { return !!readUsers()[email.trim().toLowerCase()]; }

/* ─────────── model provider (bring your own key; clone-specific) ─────────── */
export interface Provider {
  /** OpenRouter key (legacy field keeps existing settings working). */
  key: string;
  /** Per-ϑbsidian-model OpenRouter route overrides. */
  map: Record<string, string>;
  imageModel: string;
  /** Kilo Gateway key. */
  kiloKey?: string;
  /** OVHcloud AI Endpoints access token. */
  ovhKey?: string;
  /** Opt in to OVHcloud's anonymous tier (strictly capped by IP/model in live headers). */
  ovhAnon?: boolean;
  /** Keyless remote fallback gateway (APILLMFree, enabled by default). */
  apillmfreeEnabled?: boolean;
  /** Explicit local opt-in for Chrome Built-in AI (LanguageModel Prompt API). */
  chromeAiEnabled?: boolean;
  /** Route OpenRouter models via verified :free equivalents when true. */
  openrouterUseFree?: boolean;
  /** Explicitly force offline scripted demo mode even when gateways are available. */
  demoOnly?: boolean;
  /** Gateways manually disabled by the user. */
  disabledGateways?: GatewayId[];
  /** Failover order across gateways (preserved field name for compatibility). */
  coalChain?: GatewayId[];
  /** User-configured OpenAI-compatible custom provider (URL + optional API key). */
  custom?: CustomProviderConfig;
  /** Saved named custom provider presets. */
  customPresets?: CustomProviderConfig[];
}
export const PROVIDER_KEY = "obsidian_provider";
export const PROVIDER_DEFAULTS: Provider = {
  key: "",
  map: {},
  imageModel: "flux",
  kiloKey: "",
  ovhKey: "",
  ovhAnon: false,
  apillmfreeEnabled: true,
  chromeAiEnabled: false,
  openrouterUseFree: false,
  demoOnly: false,
  disabledGateways: [],
  coalChain: ["openrouter", "kilo", "ovh", "custom", "apillmfree", "chromeai"],
  custom: {
    enabled: false,
    name: "Custom Provider",
    baseUrl: "",
    apiKey: "",
    defaultModel: "",
    modelMap: {},
    supportsTools: true,
    supportsVision: false,
    reasoningStyle: "effort",
    context: 128_000,
  },
  customPresets: [],
};

const KNOWN_GATEWAYS = new Set<GatewayId>(GATEWAY_ORDER);
function isGatewayId(value: unknown): value is GatewayId {
  return typeof value === "string" && KNOWN_GATEWAYS.has(value as GatewayId);
}

function normalizeCustomConfig(raw: unknown): CustomProviderConfig {
  const d = PROVIDER_DEFAULTS.custom!;
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Partial<CustomProviderConfig>) : {};
  const modelMap: Record<string, string> = {};
  if (c.modelMap && typeof c.modelMap === "object" && !Array.isArray(c.modelMap)) {
    for (const [k, v] of Object.entries(c.modelMap)) {
      if (typeof k === "string" && typeof v === "string" && v.trim()) {
        modelMap[k] = v.trim();
      }
    }
  }
  const reasoningStyle = c.reasoningStyle === "none"
    || c.reasoningStyle === "openrouter"
    || c.reasoningStyle === "effort"
    || c.reasoningStyle === "think_prefill"
    ? c.reasoningStyle
    : d.reasoningStyle;
  const context = typeof c.context === "number" && Number.isFinite(c.context) && c.context > 0
    ? Math.round(c.context)
    : d.context;
  return {
    enabled: typeof c.enabled === "boolean" ? c.enabled : d.enabled,
    name: typeof c.name === "string" ? c.name.slice(0, 80) : d.name,
    baseUrl: typeof c.baseUrl === "string" ? c.baseUrl : d.baseUrl,
    apiKey: typeof c.apiKey === "string" ? c.apiKey : d.apiKey,
    defaultModel: typeof c.defaultModel === "string" ? c.defaultModel : d.defaultModel,
    modelMap,
    supportsTools: typeof c.supportsTools === "boolean" ? c.supportsTools : d.supportsTools,
    supportsVision: typeof c.supportsVision === "boolean" ? c.supportsVision : d.supportsVision,
    reasoningStyle,
    context,
  };
}

function normalizeCoalChain(raw: unknown): GatewayId[] {
  const existing = Array.isArray(raw) ? [...new Set(raw.filter(isGatewayId))] : [];
  if (!existing.length) return [...GATEWAY_ORDER];
  if (!existing.includes("custom")) {
    const insertAt = existing.findIndex((g) => g === "apillmfree" || g === "chromeai");
    if (insertAt >= 0) existing.splice(insertAt, 0, "custom");
    else existing.push("custom");
  }
  return [...new Set([...existing, ...GATEWAY_ORDER])];
}

function customConfigChanged(a?: CustomProviderConfig, b?: CustomProviderConfig): boolean {
  if (!a && !b) return false;
  if (!a || !b) return true;
  if (
    a.enabled !== b.enabled
    || a.name !== b.name
    || a.baseUrl !== b.baseUrl
    || (a.apiKey || "") !== (b.apiKey || "")
    || a.defaultModel !== b.defaultModel
    || a.supportsTools !== b.supportsTools
    || a.supportsVision !== b.supportsVision
    || a.reasoningStyle !== b.reasoningStyle
    || a.context !== b.context
  ) {
    return true;
  }
  const mapA = a.modelMap || {};
  const mapB = b.modelMap || {};
  const keysA = Object.keys(mapA);
  const keysB = Object.keys(mapB);
  if (keysA.length !== keysB.length) return true;
  return keysA.some((k) => mapA[k] !== mapB[k]);
}

function normalizeProvider(raw: Partial<Provider> | null | undefined): Provider {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const map = src.map && typeof src.map === "object" && !Array.isArray(src.map) ? src.map : {};
  const coalChain = normalizeCoalChain(src.coalChain);
  const disabledGateways = Array.isArray(src.disabledGateways)
    ? [...new Set(src.disabledGateways.filter(isGatewayId))]
    : [];
  const custom = normalizeCustomConfig(src.custom);
  const customPresets = Array.isArray(src.customPresets)
    ? src.customPresets
        .filter((item) => item && typeof item === "object" && !Array.isArray(item))
        .map((item) => normalizeCustomConfig(item))
    : [];

  return {
    ...PROVIDER_DEFAULTS,
    ...src,
    key: typeof src.key === "string" ? src.key : PROVIDER_DEFAULTS.key,
    imageModel: typeof src.imageModel === "string" && src.imageModel ? src.imageModel : PROVIDER_DEFAULTS.imageModel,
    kiloKey: typeof src.kiloKey === "string" ? src.kiloKey : PROVIDER_DEFAULTS.kiloKey,
    ovhKey: typeof src.ovhKey === "string" ? src.ovhKey : PROVIDER_DEFAULTS.ovhKey,
    ovhAnon: typeof src.ovhAnon === "boolean" ? src.ovhAnon : PROVIDER_DEFAULTS.ovhAnon,
    apillmfreeEnabled: typeof src.apillmfreeEnabled === "boolean" ? src.apillmfreeEnabled : PROVIDER_DEFAULTS.apillmfreeEnabled,
    chromeAiEnabled: typeof src.chromeAiEnabled === "boolean" ? src.chromeAiEnabled : PROVIDER_DEFAULTS.chromeAiEnabled,
    openrouterUseFree: typeof src.openrouterUseFree === "boolean" ? src.openrouterUseFree : PROVIDER_DEFAULTS.openrouterUseFree,
    demoOnly: typeof src.demoOnly === "boolean" ? src.demoOnly : PROVIDER_DEFAULTS.demoOnly,
    map,
    disabledGateways,
    coalChain,
    custom,
    customPresets,
  };
}

export function getProvider(): Provider {
  return normalizeProvider(readLS<Partial<Provider>>(PROVIDER_KEY, {}));
}

export function setProvider(patch: Partial<Provider>) {
  const prev = getProvider();
  const hasCustomPatch = Object.prototype.hasOwnProperty.call(patch, "custom");
  const merged: Partial<Provider> = {
    ...prev,
    ...patch,
    ...(hasCustomPatch
      ? { custom: patch.custom ? { ...PROVIDER_DEFAULTS.custom!, ...patch.custom } : PROVIDER_DEFAULTS.custom }
      : {}),
  };
  const next = normalizeProvider(merged);
  if (prev.key !== next.key || prev.openrouterUseFree !== next.openrouterUseFree) clearGatewayAuthFailures("openrouter");
  if (prev.kiloKey !== next.kiloKey) clearGatewayAuthFailures("kilo");
  if (prev.ovhKey !== next.ovhKey || prev.ovhAnon !== next.ovhAnon) clearGatewayAuthFailures("ovh");
  if (prev.apillmfreeEnabled !== next.apillmfreeEnabled) clearGatewayAuthFailures("apillmfree");
  if (prev.chromeAiEnabled !== next.chromeAiEnabled) clearGatewayAuthFailures("chromeai");
  if (hasCustomPatch && customConfigChanged(prev.custom, next.custom)) {
    if (normalizeCustomBaseUrl(prev.custom?.baseUrl || "") !== normalizeCustomBaseUrl(next.custom?.baseUrl || "")) {
      resetAllHealth("custom");
    } else {
      clearGatewayAuthFailures("custom");
    }
  }
  writeLS(PROVIDER_KEY, next);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROVIDER_KEY));
}

/* ─────────── hand-off from the marketing site ─────────── */
export function setPendingPrompt(p: string) { if (p) ssSet("obsidian:prompt", p); }
export function takePendingPrompt(): string | null { const p = ssGet("obsidian:prompt"); ssDel("obsidian:prompt"); return p; }
