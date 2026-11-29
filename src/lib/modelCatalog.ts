import { useCallback, useEffect, useState } from "react";
import { MODELS } from "./content";
import {
  APILLMFREE_DEFAULT_MODEL,
  CHROMEAI_DEFAULT_MODEL,
  GATEWAYS,
  OPENROUTER_FREE_EQUIVALENTS,
  OPENROUTER_FREE_POOL,
  OVH_FALLBACK_POOL,
  gatewayShortLabel,
  isChromeAiSupported,
  isLocalCustomUrl,
  resolveCapabilities,
  resolveGatewayModel,
  sanitizeCustomBaseUrl,
  setLiveCapabilitiesProvider,
  type GatewayId,
} from "./gateways";
import { parseRetryAfterMs, recordFailure, shouldTripForRetryAfter, tripBreaker } from "./health";
import { getProvider, PROVIDER_KEY, type Provider } from "./store";

export interface ModelInfo {
  id: string;
  context: number;
  input: number;
  output: number;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  maxOutput?: number;
  isFree: boolean;
  gateway?: GatewayId;
}

export interface GatewayProbeResult {
  gateway: GatewayId;
  ok: boolean;
  reachable: boolean;
  corsSupported: boolean;
  anonymous: boolean;
  status?: number;
  latencyMs: number;
  modelCount?: number;
  models?: string[];
  discoveredModels?: string[];
  detail: string;
  message: string;
  availability?: "available" | "downloadable" | "downloading" | "unavailable";
  corsBlocked?: boolean;
  rateLimitRemaining?: number;
  rateLimitLimit?: number;
  retryAfterMs?: number;
}

export type ProbeResult = GatewayProbeResult;

export interface ProbeGatewayOptions {
  provider?: Provider;
  signal?: AbortSignal;
  timeoutMs?: number;
  updateHealth?: boolean;
}

const CACHE_KEY = "obsidian_model_catalog_v2";
const LEGACY_CACHE_KEY = "obsidian_model_catalog_v1";
const TTL = 60 * 60 * 1000;
type Cache = { at: number; models: Record<string, ModelInfo> };

type OpenRouterModelItem = {
  id: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[]; modality?: string };
  top_provider?: { max_completion_tokens?: number | null; context_length?: number };
};

function normalizeModelInfo(raw: Partial<ModelInfo> & { id: string }): ModelInfo {
  const input = typeof raw.input === "number" && Number.isFinite(raw.input) ? raw.input : 0;
  const output = typeof raw.output === "number" && Number.isFinite(raw.output) ? raw.output : 0;
  const isFree = typeof raw.isFree === "boolean"
    ? raw.isFree
    : raw.id === "openrouter/free" || raw.id.endsWith(":free") || (input === 0 && output === 0);
  return {
    id: raw.id,
    context: typeof raw.context === "number" && raw.context > 0 ? raw.context : 131_072,
    input,
    output,
    tools: Boolean(raw.tools),
    vision: Boolean(raw.vision),
    reasoning: Boolean(raw.reasoning),
    ...(typeof raw.maxOutput === "number" && raw.maxOutput > 0 ? { maxOutput: raw.maxOutput } : {}),
    isFree,
    ...(raw.gateway ? { gateway: raw.gateway } : {}),
  };
}

function readCacheKey(key: string): Cache | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value = JSON.parse(localStorage.getItem(key) || "null") as { at?: number; models?: Record<string, Partial<ModelInfo>> } | null;
    if (!value?.models || typeof value.models !== "object") return null;
    const models: Record<string, ModelInfo> = {};
    for (const [k, item] of Object.entries(value.models)) {
      if (item && typeof item.id === "string") models[k] = normalizeModelInfo({ ...item, id: item.id });
    }
    return { at: typeof value.at === "number" ? value.at : 0, models };
  } catch {
    return null;
  }
}

function cached(): Cache | null {
  return readCacheKey(CACHE_KEY) ?? readCacheKey(LEGACY_CACHE_KEY);
}

function writeCache(models: Record<string, ModelInfo>): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), models }));
  } catch {
    /* quota or SSR */
  }
}

/** Look up cached live catalog metadata for an upstream model id (optionally scoped by gateway). */
export function cachedModelInfo(id: string, gateway?: GatewayId): ModelInfo | undefined {
  const models = cached()?.models;
  if (!models) return undefined;
  if (gateway && gateway !== "openrouter") {
    return models[`${gateway}::${id}`] ?? models[id];
  }
  return models[id];
}

/** Return the effective normalized API base URL for a gateway (`custom` resolves via sanitizeCustomBaseUrl). */
export function getEffectiveGatewayEndpoint(id: GatewayId, provider: Provider = getProvider()): string {
  if (id === "custom") {
    return sanitizeCustomBaseUrl(provider.custom?.baseUrl || "") || "";
  }
  return GATEWAYS[id]?.baseUrl || "";
}

/** Return the active upstream route for an Obsidian model id (respects overrides and OpenRouter :free tier). */
export function selectedRoute(id: string, gateway: GatewayId = "openrouter"): string {
  const model = MODELS.find((m) => m.id === id);
  const p = getProvider();
  return resolveGatewayModel(id, gateway, p, model?.openrouter || "", p.map?.[id], {
    respectCircuitBreaker: false,
  });
}

/** Return complete ModelInfo combining live catalog metadata with static per-(gateway, model) capabilities. */
export function getEffectiveModelInfo(
  idOrUpstream: string,
  gateway: GatewayId = "openrouter",
  options?: { anonymous?: boolean; provider?: Provider }
): ModelInfo {
  const provider = options?.provider ?? getProvider();
  const obsidianModel = MODELS.find((m) => m.id === idOrUpstream);
  const upstreamId = obsidianModel
    ? resolveGatewayModel(obsidianModel.id, gateway, provider, obsidianModel.openrouter || "", provider.map?.[obsidianModel.id], {
        respectCircuitBreaker: false,
      })
    : idOrUpstream;
  const cachedEntry = cachedModelInfo(upstreamId, gateway);
  const caps = resolveCapabilities(
    gateway,
    upstreamId,
    cachedEntry
      ? {
          tools: cachedEntry.tools,
          vision: cachedEntry.vision,
          reasoning: cachedEntry.reasoning,
          context: cachedEntry.context,
          maxOutput: cachedEntry.maxOutput,
          inPrice: cachedEntry.input,
          outPrice: cachedEntry.output,
          isFree: cachedEntry.isFree,
        }
      : undefined,
    { anonymous: options?.anonymous, custom: provider.custom }
  );
  return {
    id: upstreamId,
    context: caps.context,
    input: caps.inPrice,
    output: caps.outPrice,
    tools: caps.tools,
    vision: caps.vision,
    reasoning: caps.reasoningStyle !== "none",
    ...(caps.maxOutput ? { maxOutput: caps.maxOutput } : {}),
    isFree: caps.isFree,
    gateway,
  };
}

// Wire live catalog metadata into gateways.resolveCapabilities without circular imports.
setLiveCapabilitiesProvider((gateway, model) => {
  const entry = cachedModelInfo(model, gateway);
  if (!entry) return undefined;
  return {
    tools: entry.tools,
    vision: entry.vision,
    reasoning: entry.reasoning,
    context: entry.context,
    maxOutput: entry.maxOutput,
    inPrice: entry.input,
    outPrice: entry.output,
    isFree: entry.isFree,
  };
});

function parseOpenRouterItem(item: OpenRouterModelItem): ModelInfo {
  const input = Number(item.pricing?.prompt || 0) * 1_000_000;
  const output = Number(item.pricing?.completion || 0) * 1_000_000;
  const safeInput = Number.isFinite(input) ? input : 0;
  const safeOutput = Number.isFinite(output) ? output : 0;
  const params = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];
  const modalities = Array.isArray(item.architecture?.input_modalities) ? item.architecture!.input_modalities : [];
  const maxOutputRaw = item.top_provider?.max_completion_tokens;
  const maxOutput = typeof maxOutputRaw === "number" && maxOutputRaw > 0 ? maxOutputRaw : undefined;
  const isFree = item.id === "openrouter/free" || item.id.endsWith(":free") || (safeInput === 0 && safeOutput === 0);

  return {
    id: item.id,
    context: item.context_length || item.top_provider?.context_length || 131_072,
    input: safeInput,
    output: safeOutput,
    tools: params.includes("tools"),
    vision: modalities.includes("image") || Boolean(item.architecture?.modality?.includes("image")),
    reasoning: params.includes("reasoning") || params.includes("include_reasoning"),
    ...(maxOutput ? { maxOutput } : {}),
    isFree,
    gateway: "openrouter",
  };
}

function openRouterRouteTargets(): Set<string> {
  const targets = new Set<string>();
  for (const m of MODELS) {
    targets.add(selectedRoute(m.id, "openrouter"));
    if (m.openrouter) targets.add(m.openrouter);
  }
  for (const id of Object.values(OPENROUTER_FREE_EQUIVALENTS)) targets.add(id);
  for (const id of OPENROUTER_FREE_POOL) targets.add(id);
  return targets;
}

export function useModelCatalog() {
  const [models, setModels] = useState<Record<string, ModelInfo>>(() => cached()?.models || {});
  const [status, setStatus] = useState<"loading" | "live" | "cached" | "unavailable">(
    () => (cached() ? "cached" : "loading")
  );
  const [revision, setRevision] = useState(0);
  const [forceTick, setForceTick] = useState(0);

  const refresh = useCallback(() => setForceTick((v) => v + 1), []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onProviderChange = () => setRevision((v) => v + 1);
    window.addEventListener(PROVIDER_KEY, onProviderChange);
    window.addEventListener("storage", onProviderChange);
    return () => {
      window.removeEventListener(PROVIDER_KEY, onProviderChange);
      window.removeEventListener("storage", onProviderChange);
    };
  }, []);

  useEffect(() => {
    const cache = readCacheKey(CACHE_KEY);
    const activeRoutes = MODELS.map((m) => selectedRoute(m.id, "openrouter"));
    if (
      forceTick === 0
      && cache
      && Date.now() - cache.at < TTL
      && activeRoutes.every((r) => !!cache.models[r])
    ) {
      setModels(cache.models);
      setStatus("live");
      return;
    }

    const ac = new AbortController();
    const prev = cached();
    setStatus(prev ? "cached" : "loading");

    fetch(`${GATEWAYS.openrouter.baseUrl}/models`, { signal: ac.signal })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((body: { data?: OpenRouterModelItem[] }) => {
        const next: Record<string, ModelInfo> = { ...(prev?.models || {}) };
        const routeSet = openRouterRouteTargets();
        let matched = 0;
        for (const item of body.data || []) {
          if (!item?.id || !routeSet.has(item.id) || !item.context_length) continue;
          next[item.id] = parseOpenRouterItem(item);
          matched++;
        }
        if (!matched) throw new Error("Empty model catalog");
        setModels(next);
        setStatus("live");
        writeCache(next);
      })
      .catch(() => {
        if (!ac.signal.aborted) setStatus(prev ? "cached" : "unavailable");
      });

    return () => ac.abort();
  }, [revision, forceTick]);

  return { models, status, revision, refresh };
}

function createProbeSignal(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const ac = new AbortController();
  let didTimeout = false;
  const onAbort = () => ac.abort();
  if (external) {
    if (external.aborted) ac.abort();
    else external.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    didTimeout = true;
    ac.abort();
  }, Math.max(500, timeoutMs));

  return {
    signal: ac.signal,
    timedOut: () => didTimeout,
    cleanup: () => {
      clearTimeout(timer);
      if (external) external.removeEventListener("abort", onAbort);
    },
  };
}

function parseRateLimitInt(val: string | null): number | undefined {
  if (!val) return undefined;
  const n = Number(val.trim());
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function extractModelIds(body: unknown): string[] {
  const b = body as { data?: unknown[]; models?: unknown[] } | unknown[] | null | undefined;
  const list = Array.isArray((b as { data?: unknown[] })?.data)
    ? (b as { data: unknown[] }).data
    : Array.isArray((b as { models?: unknown[] })?.models)
      ? (b as { models: unknown[] }).models
      : Array.isArray(b)
        ? b
        : [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    let id = "";
    if (typeof item === "string") {
      id = item.trim();
    } else if (item && typeof item === "object") {
      const obj = item as { id?: unknown; model?: unknown; name?: unknown };
      if (typeof obj.id === "string") id = obj.id.trim();
      else if (typeof obj.model === "string") id = obj.model.trim();
      else if (typeof obj.name === "string") id = obj.name.trim();
    }
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function extractProbeErrorMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const obj = body as { error?: { message?: unknown } | unknown; message?: unknown; detail?: unknown };
  if (obj.error && typeof obj.error === "object" && typeof (obj.error as { message?: unknown }).message === "string") {
    return (obj.error as { message: string }).message.trim().slice(0, 100);
  }
  if (typeof obj.error === "string") return obj.error.trim().slice(0, 100);
  if (typeof obj.message === "string") return obj.message.trim().slice(0, 100);
  if (typeof obj.detail === "string") return obj.detail.trim().slice(0, 100);
  return "";
}

function isProviderArg(arg: ProbeGatewayOptions | Provider | undefined): arg is Provider {
  if (!arg || typeof arg !== "object") return false;
  return "key" in arg || "imageModel" in arg || "coalChain" in arg || "custom" in arg;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

async function probeChromeAi(started: number): Promise<GatewayProbeResult> {
  if (!isChromeAiSupported()) {
    const detail = "Chrome Built-in AI (LanguageModel) is unavailable in this browser.";
    return {
      gateway: "chromeai",
      ok: false,
      reachable: false,
      corsSupported: true,
      anonymous: true,
      latencyMs: Math.round(nowMs() - started),
      availability: "unavailable",
      detail,
      message: detail,
    };
  }
  try {
    const lm = (globalThis as { LanguageModel?: { availability?: () => Promise<string> } }).LanguageModel;
    const rawAvail = lm?.availability ? await lm.availability() : "unavailable";
    const availability = rawAvail === "available" || rawAvail === "downloadable" || rawAvail === "downloading"
      ? rawAvail
      : "unavailable";
    const ok = availability !== "unavailable";
    const detail = availability === "available"
      ? "On-device Gemini Nano ready"
      : availability === "downloading"
        ? "On-device model downloading…"
        : availability === "downloadable"
          ? "Downloadable on user gesture (~1.5 GB)"
          : "Device/browser does not support Gemini Nano";
    return {
      gateway: "chromeai",
      ok,
      reachable: ok,
      corsSupported: true,
      anonymous: true,
      latencyMs: Math.round(nowMs() - started),
      modelCount: ok ? 1 : 0,
      models: ok ? [CHROMEAI_DEFAULT_MODEL] : [],
      discoveredModels: ok ? [CHROMEAI_DEFAULT_MODEL] : [],
      availability,
      detail,
      message: detail,
    };
  } catch (e) {
    const detail = e instanceof Error ? e.message.slice(0, 120) : "LanguageModel check failed";
    return {
      gateway: "chromeai",
      ok: false,
      reachable: false,
      corsSupported: true,
      anonymous: true,
      latencyMs: Math.round(nowMs() - started),
      availability: "unavailable",
      detail,
      message: detail,
    };
  }
}

/** Live health/CORS/auth probe for any configured gateway (supports custom OpenAI-compatible & Ollama endpoints). */
export async function probeGateway(id: GatewayId, opts?: ProbeGatewayOptions): Promise<GatewayProbeResult>;
export async function probeGateway(id: GatewayId, provider: Provider, signal?: AbortSignal): Promise<GatewayProbeResult>;
export async function probeGateway(
  id: GatewayId,
  optsOrProvider?: ProbeGatewayOptions | Provider,
  signalArg?: AbortSignal
): Promise<GatewayProbeResult> {
  const opts: ProbeGatewayOptions = isProviderArg(optsOrProvider)
    ? { provider: optsOrProvider, signal: signalArg }
    : (optsOrProvider ?? {});
  const started = nowMs();
  const elapsed = () => Math.round(nowMs() - started);
  const gw = GATEWAYS[id];
  const p = opts.provider ?? getProvider();

  if (id === "chromeai") return probeChromeAi(started);

  const key = id === "openrouter"
    ? p.key?.trim()
    : id === "kilo"
      ? p.kiloKey?.trim()
      : id === "ovh"
        ? p.ovhKey?.trim()
        : id === "custom"
          ? p.custom?.apiKey?.trim()
          : "";

  if (id === "ovh" && !key && !p.ovhAnon) {
    const detail = "No OVHcloud token set and anonymous fallback is off.";
    return {
      gateway: id,
      ok: false,
      reachable: false,
      corsSupported: gw.corsSupported,
      anonymous: false,
      latencyMs: 0,
      detail,
      message: detail,
    };
  }

  const endpoint = getEffectiveGatewayEndpoint(id, p);
  if (id === "custom" && !endpoint) {
    const rawUrl = p.custom?.baseUrl?.trim();
    const detail = rawUrl
      ? "Invalid custom provider URL (use https://, or http:// only for localhost/127.0.0.1/[::1] without URL credentials)."
      : "Custom provider base URL is not set.";
    return {
      gateway: id,
      ok: false,
      reachable: false,
      corsSupported: gw.corsSupported,
      anonymous: false,
      latencyMs: 0,
      detail,
      message: detail,
    };
  }

  const { signal, cleanup, timedOut } = createProbeSignal(opts.timeoutMs ?? 10_000, opts.signal);
  try {
    const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
    const res = await fetch(`${endpoint}/models`, { headers, signal });
    const body = await res.json().catch(() => null);
    const models = extractModelIds(body);
    const modelCount = models.length;
    const rateLimitRemaining = parseRateLimitInt(res.headers.get("ratelimit-remaining") ?? res.headers.get("x-ratelimit-remaining"));
    const rateLimitLimit = parseRateLimitInt(res.headers.get("ratelimit-limit") ?? res.headers.get("x-ratelimit-limit"));
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));

    let ok = res.ok;
    let status = res.status;
    const errMsg = !res.ok ? extractProbeErrorMessage(body) : "";
    let detail = res.ok
      ? `${modelCount || "reachable"} · ${elapsed()}ms`
      : errMsg ? `HTTP ${res.status}: ${errMsg}` : `HTTP ${res.status}`;

    const flintOpenRouter = MODELS.find((m) => m.id === "flint")?.openrouter || "";
    const targetModel = id === "apillmfree"
      ? APILLMFREE_DEFAULT_MODEL
      : id === "ovh"
        ? OVH_FALLBACK_POOL[0]
        : resolveGatewayModel("flint", id, p, flintOpenRouter, p.map?.flint, { respectCircuitBreaker: false });

    // OpenRouter /models is public even with a bad key; verify key via /auth/key when supplied.
    if (id === "openrouter" && res.ok) {
      if (!key) {
        ok = false;
        detail = `Reachable (${modelCount} models) · no API key set`;
      } else {
        const authRes = await fetch(`${endpoint}/auth/key`, { headers, signal }).catch(() => null);
        if (authRes && !authRes.ok) {
          ok = false;
          status = authRes.status;
          detail = `Invalid OpenRouter API key (HTTP ${authRes.status})`;
          if (opts.updateHealth) {
            recordFailure("openrouter", targetModel, { kind: "auth", status: authRes.status, message: detail });
          }
        }
      }
    } else if (id === "kilo" && res.ok && !key) {
      ok = false;
      detail = `Reachable (${modelCount} models) · no Kilo API key set`;
    } else if (!res.ok && opts.updateHealth) {
      if (shouldTripForRetryAfter(retryAfterMs)) {
        tripBreaker(id, targetModel, retryAfterMs, { kind: "rate_limit", message: detail });
      } else if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        recordFailure(id, targetModel, { status: res.status, retryAfterMs, message: detail });
      }
    }

    if (id === "apillmfree" && res.ok && shouldTripForRetryAfter(retryAfterMs)) {
      ok = false;
      detail = `Rate-limited (${Math.ceil(retryAfterMs / 1000)}s cooldown)`;
    }

    return {
      gateway: id,
      ok,
      reachable: res.ok,
      corsSupported: gw.corsSupported,
      anonymous: gw.anonymous && !key,
      status,
      latencyMs: elapsed(),
      modelCount,
      models: models.slice(0, 50),
      discoveredModels: models,
      detail,
      message: detail,
      ...(rateLimitRemaining !== undefined ? { rateLimitRemaining } : {}),
      ...(rateLimitLimit !== undefined ? { rateLimitLimit } : {}),
      ...(retryAfterMs > 0 ? { retryAfterMs } : {}),
    };
  } catch (e) {
    const isCorsBlock = id === "kilo" && e instanceof TypeError && !opts.signal?.aborted && !timedOut();
    const label = gatewayShortLabel(id, p);
    const detail = timedOut()
      ? `${label} probe timed out`
      : isCorsBlock
        ? "Blocked by browser CORS policy (ai-gateway.kilo.ai omits Access-Control-Allow-Origin); needs a CORS/dev proxy."
        : id === "custom" && e instanceof TypeError && !opts.signal?.aborted
          ? (isLocalCustomUrl(endpoint)
              ? `Local server unreachable at ${endpoint} (check that it is running and allows CORS)`
              : `Network or browser CORS error reaching ${endpoint}`)
          : e instanceof Error
            ? e.message.slice(0, 120)
            : "Unreachable";

    if (opts.updateHealth && isCorsBlock) {
      tripBreaker("kilo", selectedRoute("flint", "kilo"), 10 * 60_000, {
        kind: "cors_or_network",
        message: detail,
        corsBlocked: true,
      });
    }

    return {
      gateway: id,
      ok: false,
      reachable: false,
      corsSupported: isCorsBlock ? false : gw.corsSupported,
      anonymous: gw.anonymous && !key,
      latencyMs: elapsed(),
      corsBlocked: isCorsBlock,
      detail,
      message: detail,
    };
  } finally {
    cleanup();
  }
}
