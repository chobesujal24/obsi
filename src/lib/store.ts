import { useEffect, useState } from "react";
import { idbGet, idbPut, idbDelete } from "./db";

/* ─────────── tiny pub/sub + persisted state ─────────── */
const listeners = new Map<string, Set<() => void>>();
function sub(key: string, l: () => void) { if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key)!.add(l); return () => { listeners.get(key)!.delete(l); }; }
export function notify(key: string) { listeners.get(key)?.forEach((l) => l()); }
export function readLS<T>(key: string, fallback: T): T { try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : fallback; } catch { return fallback; } }
export function writeLS(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* quota */ } notify(key); }
export function usePersisted<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => readLS(key, initial));
  useEffect(() => sub(key, () => setV(readLS(key, initial))), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (nv: T | ((p: T) => T)) => {
    setV((prev) => {
      const next = typeof nv === "function" ? (nv as (p: T) => T)(prev) : nv;
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* quota */ }
      queueMicrotask(() => notify(key));
      return next;
    });
  };
  return [v, set];
}

/* ─────────── mode + themes ─────────── */
export type Mode = "system" | "light" | "dark";
/* A theme is a set of token overrides layered on top of the default theme (as in the original). */
export interface Theme { id: string; name: string; scheme: "light" | "dark" | "both"; vars: Record<string, string>; fonts?: string[]; builtin?: boolean }
export const BUILTIN_THEMES: Theme[] = [
  { id: "mono-minimal", name: "Mono Minimal", builtin: true, scheme: "dark", vars: { "--bg": "#000000", "--bg-2": "#0a0a0a", "--bg-rgb": "0, 0, 0", "--panel": "rgba(15,15,15,.84)", "--panel-rgb": "15, 15, 15", "--panel-solid": "#0f0f0f", "--sidebar-bg": "rgba(0,0,0,.9)", "--appbar-bg": "rgba(0,0,0,.8)", "--input-bg": "rgba(18,18,18,.95)", "--code-bg": "#0c0c0c", "--text": "#e5e5e5", "--text-strong": "#ffffff", "--muted": "#7e7e7e", "--accent": "#ffffff", "--accent-rgb": "255, 255, 255", "--accent-2": "#999999", "--accent-2-rgb": "153, 153, 153", "--bubble-user": "#ffffff", "--bubble-user-text": "#000000", "--stroke-rgb": "255, 255, 255", "--radius": "6px" } },
  { id: "paper", name: "Paper", builtin: true, scheme: "light", vars: { "--bg": "#f6f1e7", "--bg-2": "#ede6d8", "--bg-rgb": "246, 241, 231", "--panel": "rgba(255,252,246,.82)", "--panel-rgb": "255, 252, 246", "--panel-solid": "#fffcf6", "--sidebar-bg": "rgba(240,234,222,.88)", "--appbar-bg": "rgba(246,241,231,.82)", "--input-bg": "rgba(255,252,246,.95)", "--code-bg": "#efe8da", "--text": "#2b2620", "--text-strong": "#17130e", "--muted": "#857a6b", "--accent": "#3b2f22", "--accent-rgb": "59, 47, 34", "--accent-2": "#8a6d4e", "--accent-2-rgb": "138, 109, 78", "--bubble-user": "#e9e0cf", "--bubble-user-text": "#2b2620", "--stroke-rgb": "20, 20, 25", "--display": "'Fraunces', Georgia, serif", "--radius": "10px" }, fonts: ["https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600;700&display=swap"] },
  { id: "forest", name: "Forest", builtin: true, scheme: "dark", vars: { "--bg": "#0b100d", "--bg-2": "#121a15", "--bg-rgb": "11, 16, 13", "--panel": "rgba(18,26,21,.78)", "--panel-rgb": "18, 26, 21", "--panel-solid": "#121a15", "--sidebar-bg": "rgba(11,16,13,.9)", "--appbar-bg": "rgba(11,16,13,.8)", "--input-bg": "rgba(18,26,21,.95)", "--code-bg": "#0f1612", "--text": "#e2ede6", "--text-strong": "#f4faf6", "--muted": "#82998a", "--accent": "#8fd4a8", "--accent-rgb": "143, 212, 168", "--accent-2": "#5fae7e", "--accent-2-rgb": "95, 174, 126", "--bubble-user": "#8fd4a8", "--bubble-user-text": "#0b100d", "--stroke-rgb": "255, 255, 255" } },
  { id: "midnight", name: "Midnight", builtin: true, scheme: "dark", vars: { "--bg": "#070912", "--bg-2": "#0d1020", "--bg-rgb": "7, 9, 18", "--panel": "rgba(14,17,34,.78)", "--panel-rgb": "14, 17, 34", "--panel-solid": "#0e1122", "--sidebar-bg": "rgba(7,9,18,.9)", "--appbar-bg": "rgba(7,9,18,.8)", "--input-bg": "rgba(14,17,34,.95)", "--code-bg": "#0b0e1c", "--text": "#e6e8f5", "--text-strong": "#ffffff", "--muted": "#8a90ad", "--accent": "#9aa6ff", "--accent-rgb": "154, 166, 255", "--accent-2": "#6b7bff", "--accent-2-rgb": "107, 123, 255", "--bubble-user": "#9aa6ff", "--bubble-user-text": "#070912", "--stroke-rgb": "255, 255, 255", "--bg-gradient": "radial-gradient(60% 40% at 80% 0%, rgba(107,123,255,.18), transparent)" } },
  { id: "coffee", name: "Coffee shop", builtin: true, scheme: "dark", vars: { "--bg": "#17110d", "--bg-2": "#1f1712", "--bg-rgb": "23, 17, 13", "--panel": "rgba(36,27,21,.8)", "--panel-rgb": "36, 27, 21", "--panel-solid": "#241b15", "--sidebar-bg": "rgba(23,17,13,.9)", "--appbar-bg": "rgba(23,17,13,.8)", "--input-bg": "rgba(36,27,21,.95)", "--code-bg": "#1c1410", "--text": "#efe3d6", "--text-strong": "#fff6ec", "--muted": "#a28f7d", "--accent": "#d9a06b", "--accent-rgb": "217, 160, 107", "--accent-2": "#b47a4a", "--accent-2-rgb": "180, 122, 74", "--bubble-user": "#d9a06b", "--bubble-user-text": "#17110d", "--stroke-rgb": "255, 255, 255", "--display": "'Lora', Georgia, serif", "--radius": "16px" }, fonts: ["https://fonts.googleapis.com/css2?family=Lora:wght@400;600;700&display=swap"] },
];
export function getMode(): Mode { return (localStorage.getItem("obsidian_mode") as Mode) || "system"; }
export function isDark() { const m = getMode(); return m === "dark" || (m === "system" && matchMedia("(prefers-color-scheme: dark)").matches); }
export function setMode(m: Mode) { localStorage.setItem("obsidian_mode", m); applyTheme(); notify("mode"); }
export function getCustomThemes(): Theme[] { return readLS<Theme[]>("obsidian_custom_themes", []); }
export function getThemeId(): string { return localStorage.getItem("obsidian_theme") || "default"; }
export function setThemeId(id: string) { localStorage.setItem("obsidian_theme", id); applyTheme(); notify("theme"); }
export function saveCustomTheme(t: Theme) { writeLS("obsidian_custom_themes", [...getCustomThemes().filter((x) => x.id !== t.id), t]); setThemeId(t.id); }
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
  const t = preview ?? (BUILTIN_THEMES.find((x) => x.id === tid) || getCustomThemes().find((x) => x.id === tid));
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

/* ─────────── auth (accounts live in this browser) ─────────── */
export interface User { email: string; username: string; avatar_url?: string; plan: "free" | "starter" | "plus" | "ultra"; verified: boolean; created: number; share_username?: boolean; share_email?: boolean }
const USERS = "obsidian_users"; const SESSION = "obsidian_session";
type Rec = { password: string; user: User };
const readUsers = (): Record<string, Rec> => readLS(USERS, {});
async function hash(s: string) {
  if (globalThis.crypto?.subtle) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("obsidian:" + s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }
  return btoa(unescape(encodeURIComponent(s)));
}
export function currentUser(): User | null { const e = localStorage.getItem(SESSION); return e ? readUsers()[e]?.user ?? null : null; }
export function useUser(): User | null { const [u, setU] = useState(currentUser()); useEffect(() => sub("user", () => setU(currentUser())), []); return u; }
export async function register(email: string, password: string): Promise<string | null> {
  email = email.trim().toLowerCase();
  const users = readUsers();
  if (users[email]) return "An account with this email already exists.";
  let base = email.split("@")[0].replace(/\W/g, "_").slice(0, 20) || "user"; if (base.length < 3) base += "_user";
  let username = base, n = 1; const taken = new Set(Object.values(users).map((r) => r.user.username.toLowerCase()));
  while (taken.has(username.toLowerCase())) username = `${base}${++n}`;
  users[email] = { password: await hash(password), user: { email, username, plan: "free", verified: false, created: Date.now(), share_username: true, share_email: false } };
  writeLS(USERS, users); localStorage.setItem(SESSION, email); notify("user");
  return null;
}
export async function login(identifier: string, password: string): Promise<string | null> {
  const id = identifier.trim().toLowerCase(); const users = readUsers();
  const email = users[id] ? id : Object.keys(users).find((e) => users[e].user.username.toLowerCase() === id);
  if (!email || users[email].password !== (await hash(password))) return "Incorrect email, username or password.";
  localStorage.setItem(SESSION, email); notify("user"); return null;
}
export function logout() { localStorage.removeItem(SESSION); notify("user"); }
export function updateUser(patch: Partial<User>): string | null {
  const e = localStorage.getItem(SESSION); if (!e) return "Not signed in.";
  const users = readUsers(); if (!users[e]) return "Not signed in.";
  if (patch.username && Object.entries(users).some(([k, r]) => k !== e && r.user.username.toLowerCase() === patch.username!.toLowerCase())) return "That username is taken.";
  if (patch.email && patch.email !== e) return "Use updateEmail to migrate chat history.";
  users[e].user = { ...users[e].user, ...patch }; writeLS(USERS, users); notify("user"); return null;
}
export async function updateEmail(value: string): Promise<string | null> {
  const old = localStorage.getItem(SESSION);
  if (!old) return "Not signed in.";
  const email = value.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
  if (email === old) return null;
  const users = readUsers();
  if (users[email]) return "That email is already in use.";
  const previous = `obsidian_${old}_chats`;
  const next = `obsidian_${email}_chats`;
  const chats = await idbGet<unknown>(previous);
  try { if (chats) await idbPut(next, chats); }
  catch { return "Could not move your chat history. Email was not changed."; }
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(`obsidian_${old}_`)) {
      localStorage.setItem(key.replace(`obsidian_${old}_`, `obsidian_${email}_`), localStorage.getItem(key)!);
    }
  }
  users[email] = { ...users[old], user: { ...users[old].user, email, verified: false } };
  delete users[old];
  writeLS(USERS, users);
  localStorage.setItem(SESSION, email);
  notify("user");
  for (const key of Object.keys(localStorage)) if (key.startsWith(`obsidian_${old}_`)) localStorage.removeItem(key);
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
  /** Opt in to OVHcloud's anonymous 2-requests/minute tier. */
  ovhAnon?: boolean;
  /** Failover order for the Coal model. */
  coalChain?: import("./gateways").GatewayId[];
}
export const PROVIDER_KEY = "obsidian_provider";
const PROVIDER_DEFAULTS: Provider = { key: "", map: {}, imageModel: "flux", kiloKey: "", ovhKey: "", ovhAnon: false, coalChain: ["openrouter", "kilo", "ovh"] };
export function getProvider(): Provider {
  const raw = readLS<Partial<Provider>>(PROVIDER_KEY, {});
  return { ...PROVIDER_DEFAULTS, ...raw, map: raw.map || {}, coalChain: raw.coalChain?.length ? raw.coalChain : PROVIDER_DEFAULTS.coalChain };
}
export function setProvider(p: Provider) { writeLS(PROVIDER_KEY, p); window.dispatchEvent(new Event(PROVIDER_KEY)); }

/* ─────────── hand-off from the marketing site ─────────── */
export function setPendingPrompt(p: string) { if (p) sessionStorage.setItem("obsidian:prompt", p); }
export function takePendingPrompt(): string | null { const p = sessionStorage.getItem("obsidian:prompt"); sessionStorage.removeItem("obsidian:prompt"); return p; }
