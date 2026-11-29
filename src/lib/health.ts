import type { GatewayId } from "./gateways";

/** Circuit breaker state for a specific (gateway, model) route. */
export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

/** Structured error classes emitted by the routing/streaming layer. */
export type FailureKind =
  | "auth"
  | "billing"
  | "rate_limit"
  | "cors_or_network"
  | "unsupported_param"
  | "timeout"
  | "stall"
  | "server"
  | "empty_stream"
  | "unknown";

/** Persisted per-(gateway, model) health and circuit breaker state. */
export interface RouteHealth {
  gateway: GatewayId;
  model: string;
  state: CircuitState;
  /** Composite EWMA health score from 0 (dead/tripped) to 100 (fast & healthy). */
  score: number;
  /** Exponentially weighted moving average success ratio in [0, 1]. */
  ewmaSuccess: number;
  /** Exponentially weighted moving average latency / TTFT in milliseconds. */
  ewmaLatencyMs: number;
  consecutiveFailures: number;
  totalSuccesses: number;
  totalFailures: number;
  /** Epoch timestamp (ms) after which an OPEN circuit transitions to HALF_OPEN. */
  cooldownUntil: number;
  lastSuccessAt?: number;
  lastFailureAt?: number;
  lastFailureKind?: FailureKind;
  lastFailureMessage?: string;
  /** True when direct browser fetch failed with a likely CORS / network block. */
  corsBlocked?: boolean;
}

export interface GatewayHealthSummary {
  gateway: GatewayId;
  state: CircuitState;
  worstState: CircuitState;
  minScore: number;
  avgScore: number;
  cooldownUntil: number;
  corsBlocked: boolean;
  routes: RouteHealth[];
}

export const HEALTH_STORAGE_KEY = "obsidian_gateway_health_v1";

/** Retry-After delays above 30s must trip the circuit immediately rather than sleeping inline. */
export const RETRY_AFTER_TRIP_THRESHOLD_MS = 30_000;

const EWMA_ALPHA = 0.3;
const DEFAULT_LATENCY_MS = 800;
const MAX_PERSISTED_ROUTES = 64;
const AUTH_COOLDOWN_MS = 5 * 60_000;
const BILLING_COOLDOWN_MS = 5 * 60_000;
const CORS_COOLDOWN_MS = 10 * 60_000;
const BASE_TRANSIENT_COOLDOWN_MS = 15_000;
const MAX_TRANSIENT_COOLDOWN_MS = 5 * 60_000;

const listeners = new Set<() => void>();
let cache: Map<string, RouteHealth> | null = null;

function canUseStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

function notifyHealth(): void {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* ignore listener errors */ }
  });
  if (typeof window !== "undefined") {
    try { window.dispatchEvent(new Event(HEALTH_STORAGE_KEY)); } catch { /* ignore */ }
  }
}

/** Build the canonical map key for a (gateway, model) pair. */
export function routeKey(gateway: GatewayId, model: string): string {
  return `${gateway}::${model}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeScore(
  ewmaSuccess: number,
  ewmaLatencyMs: number,
  state: CircuitState,
  consecutiveFailures: number
): number {
  const latFactor = clamp(1 - Math.max(0, ewmaLatencyMs - 500) / 14_500, 0, 1);
  let raw = ewmaSuccess * 80 + latFactor * 20 - Math.min(30, consecutiveFailures * 8);
  if (state === "OPEN") raw = Math.min(raw, 15);
  else if (state === "HALF_OPEN") raw = Math.min(raw, 55);
  return clamp(Math.round(raw), 0, 100);
}

function defaultEntry(gateway: GatewayId, model: string): RouteHealth {
  return {
    gateway,
    model,
    state: "CLOSED",
    score: 100,
    ewmaSuccess: 1,
    ewmaLatencyMs: DEFAULT_LATENCY_MS,
    consecutiveFailures: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    cooldownUntil: 0,
  };
}

function isValidState(s: unknown): s is CircuitState {
  return s === "CLOSED" || s === "OPEN" || s === "HALF_OPEN";
}

function normalizeEntry(raw: Partial<RouteHealth> | null | undefined): RouteHealth | null {
  if (!raw || typeof raw !== "object" || typeof raw.gateway !== "string" || typeof raw.model !== "string") {
    return null;
  }
  const base = defaultEntry(raw.gateway as GatewayId, raw.model);
  const state: CircuitState = isValidState(raw.state) ? raw.state : "CLOSED";
  const ewmaSuccess = typeof raw.ewmaSuccess === "number" && Number.isFinite(raw.ewmaSuccess)
    ? clamp(raw.ewmaSuccess, 0, 1)
    : base.ewmaSuccess;
  const ewmaLatencyMs = typeof raw.ewmaLatencyMs === "number" && Number.isFinite(raw.ewmaLatencyMs) && raw.ewmaLatencyMs > 0
    ? raw.ewmaLatencyMs
    : base.ewmaLatencyMs;
  const consecutiveFailures = typeof raw.consecutiveFailures === "number" && raw.consecutiveFailures >= 0
    ? Math.floor(raw.consecutiveFailures)
    : 0;
  const totalSuccesses = typeof raw.totalSuccesses === "number" && raw.totalSuccesses >= 0
    ? Math.floor(raw.totalSuccesses)
    : 0;
  const totalFailures = typeof raw.totalFailures === "number" && raw.totalFailures >= 0
    ? Math.floor(raw.totalFailures)
    : 0;
  const cooldownUntil = typeof raw.cooldownUntil === "number" && Number.isFinite(raw.cooldownUntil) && raw.cooldownUntil > 0
    ? raw.cooldownUntil
    : 0;

  return {
    ...base,
    state,
    ewmaSuccess,
    ewmaLatencyMs,
    consecutiveFailures,
    totalSuccesses,
    totalFailures,
    cooldownUntil,
    score: computeScore(ewmaSuccess, ewmaLatencyMs, state, consecutiveFailures),
    lastSuccessAt: typeof raw.lastSuccessAt === "number" ? raw.lastSuccessAt : undefined,
    lastFailureAt: typeof raw.lastFailureAt === "number" ? raw.lastFailureAt : undefined,
    lastFailureKind: raw.lastFailureKind,
    lastFailureMessage: typeof raw.lastFailureMessage === "string" ? raw.lastFailureMessage.slice(0, 240) : undefined,
    corsBlocked: raw.corsBlocked === true ? true : undefined,
  };
}

function ensureStore(): Map<string, RouteHealth> {
  if (cache) return cache;
  const map = new Map<string, RouteHealth>();
  if (canUseStorage()) {
    try {
      const raw = localStorage.getItem(HEALTH_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, Partial<RouteHealth>> | null;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const entryRaw of Object.values(parsed)) {
            const norm = normalizeEntry(entryRaw);
            if (norm) map.set(routeKey(norm.gateway, norm.model), norm);
          }
        }
      }
    } catch {
      /* ignore corrupt storage or SecurityError */
    }
  }
  cache = map;
  return map;
}

function persistStore(map: Map<string, RouteHealth>): void {
  if (!canUseStorage()) return;
  const entries = [...map.entries()];
  if (entries.length > MAX_PERSISTED_ROUTES) {
    entries.sort((a, b) => {
      const atA = Math.max(a[1].lastSuccessAt ?? 0, a[1].lastFailureAt ?? 0, a[1].cooldownUntil);
      const atB = Math.max(b[1].lastSuccessAt ?? 0, b[1].lastFailureAt ?? 0, b[1].cooldownUntil);
      return atB - atA;
    });
    const trimmed = entries.slice(0, MAX_PERSISTED_ROUTES);
    map.clear();
    for (const [k, v] of trimmed) map.set(k, v);
  }
  const obj = Object.fromEntries(map.entries());
  try {
    localStorage.setItem(HEALTH_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // On QuotaExceededError, drop half of the oldest records and retry once.
    try {
      const sorted = [...map.entries()].sort((a, b) => {
        const atA = Math.max(a[1].lastSuccessAt ?? 0, a[1].lastFailureAt ?? 0);
        const atB = Math.max(b[1].lastSuccessAt ?? 0, b[1].lastFailureAt ?? 0);
        return atB - atA;
      });
      const half = Object.fromEntries(sorted.slice(0, Math.max(8, Math.floor(sorted.length / 2))));
      localStorage.setItem(HEALTH_STORAGE_KEY, JSON.stringify(half));
    } catch {
      /* storage unavailable or completely full */
    }
  }
}

/** Parse a Retry-After header (integer/decimal seconds or HTTP date) into milliseconds. */
export function parseRetryAfterMs(headerValue: string | number | null | undefined, now = Date.now()): number {
  if (typeof headerValue === "number") {
    return Number.isFinite(headerValue) && headerValue > 0 ? Math.round(headerValue) : 0;
  }
  const trimmed = String(headerValue || "").trim();
  if (!trimmed) return 0;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1_000) : 0;
  }
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? Math.max(0, ts - now) : 0;
}

/** Whether a Retry-After duration exceeds the 30s inline-sleep ceiling and must trip immediately. */
export function shouldTripForRetryAfter(retryAfterMs: number): boolean {
  return Number.isFinite(retryAfterMs) && retryAfterMs > RETRY_AFTER_TRIP_THRESHOLD_MS;
}

/** Evaluate effective circuit state at `now`, transitioning expired OPEN circuits to HALF_OPEN. */
export function evaluateCircuitState(
  entry: Pick<RouteHealth, "state" | "cooldownUntil">,
  now = Date.now()
): CircuitState {
  if (entry.state === "OPEN") {
    return now >= entry.cooldownUntil ? "HALF_OPEN" : "OPEN";
  }
  return entry.state;
}

function viewEntry(entry: RouteHealth, now = Date.now()): RouteHealth {
  const state = evaluateCircuitState(entry, now);
  if (state === entry.state) return { ...entry };
  return {
    ...entry,
    state,
    score: computeScore(entry.ewmaSuccess, entry.ewmaLatencyMs, state, entry.consecutiveFailures),
  };
}

/** True when a route is actively cooling down in OPEN state and should be skipped. */
export function isCircuitOpen(gateway: GatewayId, model: string, now = Date.now()): boolean {
  const map = ensureStore();
  const entry = map.get(routeKey(gateway, model));
  if (!entry) return false;
  return evaluateCircuitState(entry, now) === "OPEN";
}

/** Read the current health record for a single (gateway, model) pair. */
export function getRouteHealth(gateway: GatewayId, model: string, now = Date.now()): RouteHealth {
  const map = ensureStore();
  const entry = map.get(routeKey(gateway, model));
  return entry ? viewEntry(entry, now) : defaultEntry(gateway, model);
}

/** Return a point-in-time map of all tracked (gateway, model) health records keyed by routeKey. */
export function getHealthSnapshot(now = Date.now()): Record<string, RouteHealth> {
  const map = ensureStore();
  const out: Record<string, RouteHealth> = {};
  for (const [k, v] of map.entries()) {
    out[k] = viewEntry(v, now);
  }
  return out;
}

/** Return all tracked route health records as an array. */
export function listHealthSnapshots(now = Date.now()): RouteHealth[] {
  return Object.values(getHealthSnapshot(now));
}

/** Aggregate health metrics across all tracked models for a single gateway. */
export function getGatewayHealthSummary(gateway: GatewayId, now = Date.now()): GatewayHealthSummary {
  const routes = listHealthSnapshots(now).filter((r) => r.gateway === gateway);
  if (!routes.length) {
    return {
      gateway,
      state: "CLOSED",
      worstState: "CLOSED",
      minScore: 100,
      avgScore: 100,
      cooldownUntil: 0,
      corsBlocked: false,
      routes: [],
    };
  }
  const hasClosed = routes.some((r) => r.state === "CLOSED");
  const hasHalfOpen = routes.some((r) => r.state === "HALF_OPEN");
  const hasOpen = routes.some((r) => r.state === "OPEN");
  const worstState: CircuitState = hasOpen ? "OPEN" : hasHalfOpen ? "HALF_OPEN" : "CLOSED";
  const state: CircuitState = hasClosed ? "CLOSED" : hasHalfOpen ? "HALF_OPEN" : "OPEN";
  const minScore = Math.min(...routes.map((r) => r.score));
  const avgScore = Math.round(routes.reduce((sum, r) => sum + r.score, 0) / routes.length);
  const cooldownUntil = Math.max(0, ...routes.filter((r) => r.state === "OPEN").map((r) => r.cooldownUntil));
  const corsBlocked = routes.some((r) => r.corsBlocked && r.state !== "CLOSED");
  return { gateway, state, worstState, minScore, avgScore, cooldownUntil, corsBlocked, routes };
}

/** Record a successful request/stream for (gateway, model), closing any HALF_OPEN/OPEN breaker. */
export function recordSuccess(
  gateway: GatewayId,
  model: string,
  metrics?: { latencyMs?: number; ttftMs?: number; now?: number }
): RouteHealth {
  const now = metrics?.now ?? Date.now();
  const map = ensureStore();
  const key = routeKey(gateway, model);
  const prev = map.get(key) ?? defaultEntry(gateway, model);

  const obsLatency = metrics?.ttftMs ?? metrics?.latencyMs;
  const ewmaLatencyMs = typeof obsLatency === "number" && Number.isFinite(obsLatency) && obsLatency > 0
    ? (prev.totalSuccesses === 0 ? obsLatency : prev.ewmaLatencyMs * (1 - EWMA_ALPHA) + obsLatency * EWMA_ALPHA)
    : prev.ewmaLatencyMs;
  const ewmaSuccess = clamp(prev.ewmaSuccess * (1 - EWMA_ALPHA) + EWMA_ALPHA, 0, 1);
  const next: RouteHealth = {
    gateway,
    model,
    state: "CLOSED",
    ewmaSuccess,
    ewmaLatencyMs: Math.round(ewmaLatencyMs),
    consecutiveFailures: 0,
    totalSuccesses: prev.totalSuccesses + 1,
    totalFailures: prev.totalFailures,
    cooldownUntil: 0,
    lastSuccessAt: now,
    lastFailureAt: prev.lastFailureAt,
    lastFailureKind: prev.lastFailureKind,
    lastFailureMessage: prev.lastFailureMessage,
    corsBlocked: undefined,
    score: 0,
  };
  next.score = computeScore(next.ewmaSuccess, next.ewmaLatencyMs, next.state, next.consecutiveFailures);
  map.set(key, next);
  persistStore(map);
  notifyHealth();
  return viewEntry(next, now);
}

/** Immediately trip a (gateway, model) circuit breaker to OPEN for `cooldownMs`. */
export function tripBreaker(
  gateway: GatewayId,
  model: string,
  cooldownMs: number,
  reason?: { kind?: FailureKind; message?: string; corsBlocked?: boolean; now?: number }
): RouteHealth {
  const now = reason?.now ?? Date.now();
  const map = ensureStore();
  const key = routeKey(gateway, model);
  const prev = map.get(key) ?? defaultEntry(gateway, model);
  const safeCooldown = Math.max(0, Math.round(Number.isFinite(cooldownMs) ? cooldownMs : 0));
  const consecutiveFailures = Math.max(1, prev.consecutiveFailures);
  const ewmaSuccess = clamp(prev.ewmaSuccess * (1 - EWMA_ALPHA), 0, 1);

  const next: RouteHealth = {
    ...prev,
    state: safeCooldown > 0 ? "OPEN" : "HALF_OPEN",
    ewmaSuccess,
    consecutiveFailures,
    cooldownUntil: Math.max(prev.cooldownUntil, now + safeCooldown),
    lastFailureAt: now,
    lastFailureKind: reason?.kind ?? prev.lastFailureKind ?? "unknown",
    lastFailureMessage: reason?.message ? reason.message.slice(0, 240) : prev.lastFailureMessage,
    corsBlocked: reason?.corsBlocked ?? (reason?.kind === "cors_or_network" ? true : prev.corsBlocked),
    score: 0,
  };
  next.score = computeScore(next.ewmaSuccess, next.ewmaLatencyMs, next.state, next.consecutiveFailures);
  map.set(key, next);
  persistStore(map);
  notifyHealth();
  return viewEntry(next, now);
}

/**
 * Record a failed attempt for (gateway, model), updating EWMA telemetry and tripping the breaker
 * immediately on Retry-After > 30s, auth/billing/CORS blocks, HALF_OPEN probe failures, or repeated errors.
 */
export function recordFailure(
  gateway: GatewayId,
  model: string,
  info?: {
    kind?: FailureKind;
    status?: number;
    retryAfterMs?: number;
    message?: string;
    latencyMs?: number;
    now?: number;
  }
): RouteHealth {
  const now = info?.now ?? Date.now();
  const kind: FailureKind = info?.kind ?? (
    info?.status === 401 || info?.status === 403 ? "auth"
      : info?.status === 402 ? "billing"
        : info?.status === 429 ? "rate_limit"
          : info?.status === 400 ? "unsupported_param"
            : info?.status && info.status >= 500 ? "server"
              : "unknown"
  );

  const map = ensureStore();
  const key = routeKey(gateway, model);
  const prev = map.get(key) ?? defaultEntry(gateway, model);
  const prevEffectiveState = evaluateCircuitState(prev, now);

  const consecutiveFailures = prev.consecutiveFailures + 1;
  const totalFailures = prev.totalFailures + 1;
  const ewmaSuccess = clamp(prev.ewmaSuccess * (1 - EWMA_ALPHA), 0, 1);
  const ewmaLatencyMs = typeof info?.latencyMs === "number" && Number.isFinite(info.latencyMs) && info.latencyMs > 0
    ? Math.round(prev.ewmaLatencyMs * (1 - EWMA_ALPHA) + info.latencyMs * EWMA_ALPHA)
    : prev.ewmaLatencyMs;

  const retryAfterMs = typeof info?.retryAfterMs === "number" && Number.isFinite(info.retryAfterMs) && info.retryAfterMs > 0
    ? Math.round(info.retryAfterMs)
    : 0;

  let nextState: CircuitState = prevEffectiveState === "HALF_OPEN" ? "OPEN" : "CLOSED";
  let cooldownUntil = prevEffectiveState === "HALF_OPEN"
    ? now + Math.min(MAX_TRANSIENT_COOLDOWN_MS, BASE_TRANSIENT_COOLDOWN_MS * 2 ** Math.min(consecutiveFailures - 1, 4))
    : 0;
  let corsBlocked = prev.corsBlocked;

  if (shouldTripForRetryAfter(retryAfterMs)) {
    // Honor long Retry-After (>30s, e.g. OVH anonymous cap) immediately without sleeping.
    nextState = "OPEN";
    cooldownUntil = Math.max(prev.cooldownUntil, now + retryAfterMs);
  } else if (kind === "cors_or_network") {
    nextState = "OPEN";
    corsBlocked = true;
    cooldownUntil = now + Math.max(CORS_COOLDOWN_MS, retryAfterMs);
  } else if (kind === "auth") {
    nextState = "OPEN";
    cooldownUntil = now + Math.max(AUTH_COOLDOWN_MS, retryAfterMs);
  } else if (kind === "billing") {
    nextState = "OPEN";
    cooldownUntil = now + Math.max(BILLING_COOLDOWN_MS, retryAfterMs);
  } else if (kind === "rate_limit" && (retryAfterMs > 0 || consecutiveFailures >= 2 || prevEffectiveState === "HALF_OPEN")) {
    const exp = BASE_TRANSIENT_COOLDOWN_MS * 2 ** Math.min(Math.max(0, consecutiveFailures - 1), 4);
    nextState = "OPEN";
    cooldownUntil = now + Math.min(MAX_TRANSIENT_COOLDOWN_MS, Math.max(retryAfterMs, exp));
  } else if (kind === "unsupported_param") {
    if (prevEffectiveState === "HALF_OPEN" || consecutiveFailures >= 3) {
      nextState = "OPEN";
      cooldownUntil = now + BASE_TRANSIENT_COOLDOWN_MS;
    }
  } else if (prevEffectiveState === "HALF_OPEN" || consecutiveFailures >= 2) {
    const exp = BASE_TRANSIENT_COOLDOWN_MS * 2 ** Math.min(Math.max(0, consecutiveFailures - 2), 4);
    nextState = "OPEN";
    cooldownUntil = now + Math.min(MAX_TRANSIENT_COOLDOWN_MS, Math.max(retryAfterMs, exp));
  }

  const next: RouteHealth = {
    gateway,
    model,
    state: nextState,
    ewmaSuccess,
    ewmaLatencyMs,
    consecutiveFailures,
    totalSuccesses: prev.totalSuccesses,
    totalFailures,
    cooldownUntil,
    lastSuccessAt: prev.lastSuccessAt,
    lastFailureAt: now,
    lastFailureKind: kind,
    lastFailureMessage: info?.message ? info.message.slice(0, 240) : prev.lastFailureMessage,
    corsBlocked,
    score: 0,
  };
  next.score = computeScore(next.ewmaSuccess, next.ewmaLatencyMs, next.state, next.consecutiveFailures);
  map.set(key, next);
  persistStore(map);
  notifyHealth();
  return viewEntry(next, now);
}

/** Clear auth/CORS/rate-limit circuit trips for a gateway (e.g. after updating keys or settings). */
export function clearGatewayAuthFailures(gateway?: GatewayId): void {
  const map = ensureStore();
  let changed = false;
  for (const [k, entry] of map.entries()) {
    if (gateway && entry.gateway !== gateway) continue;
    if (entry.state !== "CLOSED" || entry.corsBlocked || entry.lastFailureKind === "auth" || entry.lastFailureKind === "billing") {
      const next: RouteHealth = {
        ...entry,
        state: "CLOSED",
        consecutiveFailures: 0,
        cooldownUntil: 0,
        corsBlocked: undefined,
        score: computeScore(entry.ewmaSuccess, entry.ewmaLatencyMs, "CLOSED", 0),
      };
      map.set(k, next);
      changed = true;
    }
  }
  if (changed) {
    persistStore(map);
    notifyHealth();
  }
}

/** Reset persisted health & circuit breaker records (all gateways, or a single gateway if specified). */
export function resetAllHealth(gateway?: GatewayId): void {
  const map = ensureStore();
  if (!gateway) {
    map.clear();
    if (canUseStorage()) {
      try { localStorage.removeItem(HEALTH_STORAGE_KEY); } catch { /* ignore */ }
    }
  } else {
    for (const [k, v] of map.entries()) {
      if (v.gateway === gateway) map.delete(k);
    }
    persistStore(map);
  }
  notifyHealth();
}

/** Subscribe to health or circuit breaker changes. Returns an unsubscribe callback. */
export function subscribeHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
