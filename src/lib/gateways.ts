/* Model routing across OpenAI-compatible, custom, and local browser gateways.
   Models are routed through a configurable failover chain (OpenRouter → Kilo Gateway →
   OVHcloud AI Endpoints → Custom → APILLMFree → Chrome Built-in AI) with capability-aware
   model translation and per-(gateway, model) circuit-breaker protection. */

import {
  clearGatewayAuthFailures,
  evaluateCircuitState,
  getGatewayHealthSummary,
  getHealthSnapshot,
  getRouteHealth,
  isCircuitOpen,
  listHealthSnapshots,
  parseRetryAfterMs,
  recordFailure,
  recordSuccess,
  resetAllHealth,
  routeKey,
  RETRY_AFTER_TRIP_THRESHOLD_MS,
  shouldTripForRetryAfter,
  subscribeHealth,
  tripBreaker,
  type CircuitState,
  type FailureKind,
  type GatewayHealthSummary,
  type RouteHealth,
} from "./health";

export {
  clearGatewayAuthFailures,
  evaluateCircuitState,
  getGatewayHealthSummary,
  getHealthSnapshot,
  getRouteHealth,
  isCircuitOpen,
  listHealthSnapshots,
  parseRetryAfterMs,
  recordFailure,
  recordSuccess,
  resetAllHealth,
  routeKey,
  RETRY_AFTER_TRIP_THRESHOLD_MS,
  shouldTripForRetryAfter,
  subscribeHealth,
  tripBreaker,
  type CircuitState,
  type FailureKind,
  type GatewayHealthSummary,
  type RouteHealth,
};

export type GatewayId = "openrouter" | "kilo" | "ovh" | "apillmfree" | "chromeai" | "custom";

export type ReasoningStyle = "none" | "openrouter" | "effort" | "think_prefill";

export interface CustomProviderConfig {
  enabled: boolean;
  name: string;
  baseUrl: string;
  apiKey?: string;
  defaultModel: string;
  modelMap?: Record<string, string>;
  supportsTools: boolean;
  supportsVision: boolean;
  reasoningStyle: ReasoningStyle;
  context?: number;
}

export interface ModelCapabilities {
  tools: boolean;
  vision: boolean;
  reasoningStyle: ReasoningStyle;
  context: number;
  maxOutput?: number;
  inPrice: number;
  outPrice: number;
  isFree: boolean;
}

export interface Gateway {
  id: GatewayId;
  label: string;
  short: string;
  baseUrl: string;
  docs: string;
  keyLabel: string;
  keyUrl: string;
  note: string;
  /** Optional operational caveat (e.g. browser CORS or IP rate limit). */
  caveat?: string;
  /** True when direct browser fetch() succeeds with Access-Control-Allow-Origin. */
  corsSupported: boolean;
  /** True when requests can be sent without a user API key (when opted in or keyless). */
  anonymous: boolean;
  /** True for purely keyless providers that accept no API key input. */
  keyless: boolean;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsStreaming: boolean;
  /** True for in-browser local inference (no external network traffic). */
  local: boolean;
}

export const GATEWAYS: Record<GatewayId, Gateway> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    short: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    docs: "https://openrouter.ai/docs",
    keyLabel: "OpenRouter API key",
    keyUrl: "https://openrouter.ai/keys",
    note: "One key for hundreds of models (including :free tool/vision routes), with exact per-reply cost reporting.",
    corsSupported: true,
    anonymous: false,
    keyless: false,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
    local: false,
  },
  kilo: {
    id: "kilo",
    label: "Kilo Gateway",
    short: "Kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    docs: "https://kilo.ai/docs/gateway",
    keyLabel: "Kilo Gateway API key",
    keyUrl: "https://kilo.ai",
    note: "OpenAI-compatible gateway to hundreds of models. Browser CORS caveat: ai-gateway.kilo.ai omits Access-Control-Allow-Origin headers, so direct browser calls fail without a local/CORS proxy.",
    caveat: "Direct browser fetch is blocked by missing CORS headers on ai-gateway.kilo.ai; requires a CORS or backend proxy.",
    corsSupported: false,
    anonymous: false,
    keyless: false,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
    local: false,
  },
  ovh: {
    id: "ovh",
    label: "OVHcloud AI Endpoints",
    short: "OVHcloud",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    docs: "https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-function-calling",
    keyLabel: "OVHcloud AI Endpoints token",
    keyUrl: "https://endpoints.ai.cloud.ovh.net/",
    note: "EU-hosted open-weight models with browser CORS. Anonymous tier is strictly capped (live headers enforce 1 req/year/model per IP despite 2 RPM docs); an OVH token raises this to 400 RPM.",
    caveat: "Anonymous access hits an IP/model annual cap after ~1 request; opt-in only or supply an OVHcloud token.",
    corsSupported: true,
    anonymous: true,
    keyless: false,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
    local: false,
  },
  custom: {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    short: "Custom",
    baseUrl: "",
    docs: "https://platform.openai.com/docs/api-reference/chat",
    keyLabel: "Custom provider API key",
    keyUrl: "",
    note: "Any OpenAI-compatible base URL such as OpenAI, Groq, DeepSeek, Together, or local http://localhost:11434/v1 Ollama / LM Studio. API key is optional for local servers.",
    caveat: "Remote endpoints require HTTPS and browser CORS headers; HTTP is allowed only for localhost, 127.0.0.1, or [::1].",
    corsSupported: true,
    anonymous: false,
    keyless: false,
    supportsTools: true,
    supportsVision: true,
    supportsStreaming: true,
    local: false,
  },
  apillmfree: {
    id: "apillmfree",
    label: "APILLMFree",
    short: "APILLMFree",
    baseUrl: "https://api.apillmfree.com/v1",
    docs: "https://apillmfree.com",
    keyLabel: "No API key required",
    keyUrl: "https://apillmfree.com",
    note: "Keyless browser-CORS endpoint (free-ai) supporting streaming, tool calling, and reasoning. Shared third-party pool; text-only (attached images are described in text).",
    caveat: "Third-party shared pool (text-only); keep behind circuit breaker and failover.",
    corsSupported: true,
    anonymous: true,
    keyless: true,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
    local: false,
  },
  chromeai: {
    id: "chromeai",
    label: "Chrome Built-in AI",
    short: "Chrome AI",
    baseUrl: "",
    docs: "https://developer.chrome.com/docs/ai/built-in",
    keyLabel: "On-device browser AI",
    keyUrl: "https://developer.chrome.com/docs/ai/built-in",
    note: "On-device Gemini Nano via Chrome LanguageModel Prompt API (Chrome 138+ desktop). Private and zero-cost; requires explicit opt-in and local model availability.",
    caveat: "Local browser capability; requires supported desktop Chrome and explicit opt-in.",
    corsSupported: true,
    anonymous: true,
    keyless: true,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
    local: true,
  },
};

export const GATEWAY_ORDER: GatewayId[] = ["openrouter", "kilo", "ovh", "custom", "apillmfree", "chromeai"];

/**
 * Trim whitespace and strip trailing slashes or accidental `/chat/completions` / `/models` suffixes,
 * while preserving `/v1` or any custom proxy subpath cleanly.
 */
export function normalizeCustomBaseUrl(raw: string): string {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/\/+$/, "");
  s = s.replace(/\/(?:chat\/completions|models)$/i, "");
  s = s.replace(/\/+$/, "");
  return s;
}

/** True when `url` is an `http:` or `https:` URL targeting loopback (`localhost`, `127.0.0.1`, or `[::1]`). */
export function isLocalCustomUrl(url: string): boolean {
  const trimmed = String(url || "").trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

const VALID_HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])$/i;

/**
 * Validate and normalize a custom OpenAI-compatible base URL.
 * Allows `https://` for any valid host, or `http://` ONLY for `localhost` / `127.0.0.1` / `[::1]`.
 * Rejects malformed URLs, URL credentials (`username`/`password`), `javascript:`, `file:`, and remote `http://`.
 */
export function sanitizeCustomBaseUrl(raw: string): string | null {
  const norm = normalizeCustomBaseUrl(raw);
  if (!norm || norm.length > 2048 || /[\s\r\n\t\0"'<>\\]/.test(norm)) return null;
  if (!/^https?:\/\/[^/?#]/i.test(norm)) return null;
  if (/^https?:\/\/[^/?#]*@/i.test(norm)) return null;
  try {
    const u = new URL(norm);
    if (u.username || u.password) return null;
    if (u.search || u.hash || /[?#]/.test(norm)) return null;
    if (u.port === "0") return null;
    if (u.protocol === "https:") {
      if (!u.hostname || !VALID_HOSTNAME_RE.test(u.hostname)) return null;
      return normalizeCustomBaseUrl(`${u.origin}${u.pathname}`);
    }
    if (u.protocol === "http:") {
      if (!isLocalCustomUrl(u.href)) return null;
      return normalizeCustomBaseUrl(`${u.origin}${u.pathname}`);
    }
    return null;
  } catch {
    return null;
  }
}

export interface GatewayKeys {
  key?: string;
  kiloKey?: string;
  ovhKey?: string;
  ovhAnon?: boolean;
  apillmfreeEnabled?: boolean;
  chromeAiEnabled?: boolean;
  openrouterUseFree?: boolean;
  demoOnly?: boolean;
  disabledGateways?: GatewayId[];
  coalChain?: GatewayId[];
  custom?: CustomProviderConfig;
}

/** Upstream model id for Coal on each gateway. */
export const COAL_MODELS: Record<GatewayId, string> = {
  openrouter: "openai/gpt-5-mini",
  kilo: "openai/gpt-5-mini",
  ovh: "gpt-oss-120b",
  custom: "custom-model",
  apillmfree: "free-ai",
  chromeai: "gemini-nano",
};

/** Equivalent upstream id on Kilo for the 7 ϑbsidian models. */
export const KILO_EQUIVALENTS: Record<string, string> = {
  nightlight: "openai/gpt-5-nano",
  graphite: "google/gemini-2.5-pro",
  honey: "anthropic/claude-haiku-4.5",
  silver: "anthropic/claude-sonnet-4.5",
  flint: "google/gemini-2.5-flash",
  coal: "openai/gpt-5-mini",
  opal: "anthropic/claude-opus-4.5",
};

/** Live-verified tool-capable OVHcloud AI Endpoints models (Qwen3-32B removed; it returns 404). */
export const OVH_EQUIVALENTS: Record<string, string> = {
  nightlight: "gpt-oss-20b",
  graphite: "qwen3-vl-30b-a3b",
  honey: "Qwen3.5-9B",
  silver: "Qwen3.8-27B",
  flint: "DeepSeek-V4.1-Flash-1017",
  coal: "gpt-oss-120b",
  opal: "Qwen3.5-397B-A17B",
};

export const OVH_VISION_MODEL = "qwen3-vl-30b-a3b";

/** Verified tool-capable OVH models rotated when an individual OVH model is cooling down or capped. */
export const OVH_FALLBACK_POOL: string[] = [
  "gpt-oss-120b",
  "DeepSeek-V4.1-Flash-1017",
  "Qwen3.8-27B",
  "Qwen3.5-9B",
  "gpt-oss-20b",
  "qwen3-vl-30b-a3b",
  "Qwen3.5-397B-A17B",
];

export const APILLMFREE_DEFAULT_MODEL = "free-ai";

export const APILLMFREE_MODELS: Record<string, string> = {
  nightlight: "free-ai",
  graphite: "free-ai",
  honey: "free-ai",
  silver: "free-ai",
  flint: "free-ai",
  coal: "free-ai",
  opal: "free-ai",
};

export const CHROMEAI_DEFAULT_MODEL = "gemini-nano";

export const CHROMEAI_MODELS: Record<string, string> = {
  nightlight: "gemini-nano",
  graphite: "gemini-nano",
  honey: "gemini-nano",
  silver: "gemini-nano",
  flint: "gemini-nano",
  coal: "gemini-nano",
  opal: "gemini-nano",
};

/** Verified OpenRouter :free equivalents with tool support (used when `openrouterUseFree` is true). */
export const OPENROUTER_FREE_EQUIVALENTS: Record<string, string> = {
  nightlight: "google/gemma-4-26b-a4b-it:free",
  graphite: "nvidia/nemotron-3.5-super-vl:free",
  honey: "google/gemma-4-31b-it:free",
  silver: "particle-ai/particle-1:free",
  flint: "nvidia/nemotron-3.5-super-vl:free",
  coal: "openrouter/free",
  opal: "nvidia/nemotron-3-ultra-550b-a55b:free",
};

export const OPENROUTER_FREE_POOL: string[] = [
  "openrouter/free",
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "particle-ai/particle-1:free",
  "baidu/ernie-5.5-flash-preview:free",
];

/** Static baseline capability table keyed by either `${gateway}::${model}` or shared upstream model id. */
export const MODEL_CAPABILITIES: Record<string, Partial<ModelCapabilities>> = {
  // OpenRouter & Kilo paid models
  "openai/gpt-5-nano": { tools: true, vision: true, reasoningStyle: "openrouter", context: 400_000, maxOutput: 32_768, inPrice: 0.05, outPrice: 0.4, isFree: false },
  "google/gemini-2.5-pro": { tools: true, vision: true, reasoningStyle: "openrouter", context: 1_048_576, maxOutput: 65_536, inPrice: 1.25, outPrice: 10, isFree: false },
  "anthropic/claude-haiku-4.5": { tools: true, vision: true, reasoningStyle: "openrouter", context: 200_000, maxOutput: 32_768, inPrice: 1, outPrice: 5, isFree: false },
  "anthropic/claude-sonnet-4.5": { tools: true, vision: true, reasoningStyle: "openrouter", context: 1_048_576, maxOutput: 64_000, inPrice: 3, outPrice: 15, isFree: false },
  "google/gemini-2.5-flash": { tools: true, vision: true, reasoningStyle: "openrouter", context: 1_048_576, maxOutput: 65_536, inPrice: 0.3, outPrice: 2.5, isFree: false },
  "openai/gpt-5-mini": { tools: true, vision: true, reasoningStyle: "openrouter", context: 400_000, maxOutput: 32_768, inPrice: 0.25, outPrice: 2, isFree: false },
  "anthropic/claude-opus-4.5": { tools: true, vision: true, reasoningStyle: "openrouter", context: 200_000, maxOutput: 32_768, inPrice: 5, outPrice: 25, isFree: false },

  // OpenRouter :free routes
  "openrouter/free": { tools: true, vision: true, reasoningStyle: "openrouter", context: 200_000, maxOutput: 16_384, inPrice: 0, outPrice: 0, isFree: true },
  "nvidia/nemotron-3.5-super-vl:free": { tools: true, vision: true, reasoningStyle: "openrouter", context: 1_000_000, maxOutput: 32_768, inPrice: 0, outPrice: 0, isFree: true },
  "google/gemma-4-31b-it:free": { tools: true, vision: true, reasoningStyle: "openrouter", context: 262_144, maxOutput: 16_384, inPrice: 0, outPrice: 0, isFree: true },
  "google/gemma-4-26b-a4b-it:free": { tools: true, vision: true, reasoningStyle: "openrouter", context: 262_144, maxOutput: 16_384, inPrice: 0, outPrice: 0, isFree: true },
  "nvidia/nemotron-3-ultra-550b-a55b:free": { tools: true, vision: false, reasoningStyle: "openrouter", context: 1_000_000, maxOutput: 32_768, inPrice: 0, outPrice: 0, isFree: true },
  "particle-ai/particle-1:free": { tools: true, vision: true, reasoningStyle: "openrouter", context: 1_000_000, maxOutput: 32_768, inPrice: 0, outPrice: 0, isFree: true },
  "baidu/ernie-5.5-flash-preview:free": { tools: true, vision: false, reasoningStyle: "openrouter", context: 1_000_000, maxOutput: 16_384, inPrice: 0, outPrice: 0, isFree: true },

  // OVHcloud verified models
  "ovh::gpt-oss-120b": { tools: true, vision: false, reasoningStyle: "effort", context: 131_072, maxOutput: 16_384, inPrice: 0.09, outPrice: 0.47, isFree: false },
  "ovh::gpt-oss-20b": { tools: true, vision: false, reasoningStyle: "effort", context: 131_072, maxOutput: 16_384, inPrice: 0.05, outPrice: 0.18, isFree: false },
  "ovh::Qwen3.5-9B": { tools: true, vision: false, reasoningStyle: "effort", context: 262_144, maxOutput: 16_384, inPrice: 0.12, outPrice: 0.18, isFree: false },
  "ovh::DeepSeek-V4.1-Flash-1017": { tools: true, vision: false, reasoningStyle: "none", context: 1_000_000, maxOutput: 32_768, inPrice: 0.31, outPrice: 1.25, isFree: false },
  "ovh::Qwen3.8-27B": { tools: true, vision: false, reasoningStyle: "effort", context: 262_144, maxOutput: 16_384, inPrice: 0.47, outPrice: 3.19, isFree: false },
  "ovh::qwen3-vl-30b-a3b": { tools: true, vision: true, reasoningStyle: "none", context: 32_768, maxOutput: 8_192, inPrice: 0.15, outPrice: 0.58, isFree: false },
  "ovh::Qwen3.5-397B-A17B": { tools: true, vision: false, reasoningStyle: "effort", context: 262_144, maxOutput: 16_384, inPrice: 0.71, outPrice: 4.25, isFree: false },
  "ovh::Meta-Llama-3_3-70B-Instruct": { tools: true, vision: false, reasoningStyle: "none", context: 131_072, maxOutput: 8_192, inPrice: 0.71, outPrice: 0.71, isFree: false },
  "ovh::Qwen2.5-VL-72B-Instruct": { tools: false, vision: true, reasoningStyle: "none", context: 32_768, maxOutput: 8_192, inPrice: 0.9, outPrice: 0.9, isFree: false },
  "ovh::nemotron3-omni-30b": { tools: true, vision: false, reasoningStyle: "effort", context: 131_072, maxOutput: 8_192, inPrice: 0.2, outPrice: 0.6, isFree: false },
  "ovh::laguna-xs-2.1": { tools: true, vision: false, reasoningStyle: "none", context: 131_072, maxOutput: 8_192, inPrice: 0.15, outPrice: 0.45, isFree: false },

  // Keyless remote & local browser models
  "apillmfree::free-ai": { tools: true, vision: false, reasoningStyle: "effort", context: 32_768, maxOutput: 8_192, inPrice: 0, outPrice: 0, isFree: true },
  "chromeai::gemini-nano": { tools: true, vision: false, reasoningStyle: "none", context: 16_384, maxOutput: 4_096, inPrice: 0, outPrice: 0, isFree: true },
};

export interface LiveCapabilitiesHint {
  tools?: boolean;
  vision?: boolean;
  reasoning?: boolean;
  reasoningStyle?: ReasoningStyle;
  context?: number;
  maxOutput?: number;
  inPrice?: number;
  outPrice?: number;
  isFree?: boolean;
}

type LiveCapabilitiesProvider = (gateway: GatewayId, model: string) => LiveCapabilitiesHint | undefined;
let liveCapabilitiesProvider: LiveCapabilitiesProvider | null = null;

/** Register a live catalog lookup (wired by modelCatalog.ts without introducing a circular import). */
export function setLiveCapabilitiesProvider(provider: LiveCapabilitiesProvider | null): void {
  liveCapabilitiesProvider = provider;
}

function inferVisionFromName(model: string): boolean {
  return /(?:^|[-_/:])(vl|vision|omni|gemini|claude-[345]|gpt-4o|gpt-5|pixtral|llava)(?:$|[-_/:.])/i.test(model);
}

/** Resolve normalized ModelCapabilities for any (gateway, model) pair, merging static and live catalog metadata. */
export function resolveCapabilities(
  gateway: GatewayId,
  model: string,
  live?: LiveCapabilitiesHint,
  options?: { anonymous?: boolean; custom?: CustomProviderConfig; provider?: GatewayKeys }
): ModelCapabilities {
  const gw = GATEWAYS[gateway];
  const staticCaps = MODEL_CAPABILITIES[`${gateway}::${model}`] ?? MODEL_CAPABILITIES[model];
  const catalogHint = live ?? liveCapabilitiesProvider?.(gateway, model);

  if (gateway === "custom") {
    const custom = options?.custom ?? options?.provider?.custom;
    const hasCustomKey = Boolean(custom?.apiKey?.trim());
    const isFreeCustom = Boolean(options?.anonymous || catalogHint?.isFree || !hasCustomKey);
    const inPrice = isFreeCustom ? 0 : (catalogHint?.inPrice ?? staticCaps?.inPrice ?? 0);
    const outPrice = isFreeCustom ? 0 : (catalogHint?.outPrice ?? staticCaps?.outPrice ?? 0);
    const customContext = typeof custom?.context === "number" && Number.isFinite(custom.context) && custom.context > 0
      ? Math.round(custom.context)
      : undefined;
    const context = customContext ?? catalogHint?.context ?? staticCaps?.context ?? 128_000;
    const maxOutput = catalogHint?.maxOutput ?? staticCaps?.maxOutput;
    return {
      tools: custom?.supportsTools ?? catalogHint?.tools ?? gw.supportsTools,
      vision: custom?.supportsVision ?? catalogHint?.vision ?? gw.supportsVision,
      reasoningStyle: custom?.reasoningStyle ?? catalogHint?.reasoningStyle ?? "effort",
      context,
      ...(maxOutput ? { maxOutput } : {}),
      inPrice,
      outPrice,
      isFree: isFreeCustom,
    };
  }

  const isFreeRoute = Boolean(
    options?.anonymous
    || gw.keyless
    || model === "openrouter/free"
    || model.endsWith(":free")
    || staticCaps?.isFree
    || catalogHint?.isFree
  );

  const inPrice = isFreeRoute ? 0 : (catalogHint?.inPrice ?? staticCaps?.inPrice ?? 0);
  const outPrice = isFreeRoute ? 0 : (catalogHint?.outPrice ?? staticCaps?.outPrice ?? 0);

  let reasoningStyle: ReasoningStyle = "none";
  if (gateway === "chromeai") {
    reasoningStyle = "none";
  } else if (gateway === "ovh") {
    reasoningStyle = staticCaps?.reasoningStyle === "effort" ? "effort" : "none";
  } else if (gateway === "apillmfree") {
    reasoningStyle = staticCaps?.reasoningStyle ?? "effort";
  } else {
    if (catalogHint?.reasoning === false || staticCaps?.reasoningStyle === "none") {
      reasoningStyle = "none";
    } else if (catalogHint?.reasoningStyle) {
      reasoningStyle = catalogHint.reasoningStyle;
    } else {
      reasoningStyle = staticCaps?.reasoningStyle ?? "openrouter";
    }
  }

  const tools = catalogHint?.tools ?? staticCaps?.tools ?? gw.supportsTools;
  const vision = gateway === "apillmfree" || gateway === "chromeai"
    ? false
    : (catalogHint?.vision ?? staticCaps?.vision ?? (gw.supportsVision && inferVisionFromName(model)));
  const context = catalogHint?.context ?? staticCaps?.context ?? (gateway === "chromeai" ? 16_384 : gateway === "apillmfree" ? 32_768 : 131_072);
  const maxOutput = catalogHint?.maxOutput ?? staticCaps?.maxOutput;

  return {
    tools,
    vision,
    reasoningStyle,
    context,
    ...(maxOutput ? { maxOutput } : {}),
    inPrice,
    outPrice,
    isFree: isFreeRoute || (inPrice === 0 && outPrice === 0),
  };
}

export interface Candidate {
  gateway: GatewayId;
  model: string;
  /** Effective display label (returns configured custom provider name when set). */
  label?: string;
  hasAuth: boolean;
  /** True when authenticated/enabled, supported on this runtime, not demoOnly, and circuit is not OPEN. */
  available: boolean;
  anonymous: boolean;
  keyless: boolean;
  corsSupported: boolean;
  capabilities: ModelCapabilities;
  healthScore: number;
  circuitState: CircuitState;
  cooldownUntil?: number;
  reason?: string;
}

/** Return the effective short display label for a gateway (using `p.custom.name` when set). */
export function gatewayShortLabel(id: GatewayId, p?: GatewayKeys): string {
  if (id === "custom") {
    const customName = p?.custom?.name?.trim();
    if (customName) return customName;
  }
  return GATEWAYS[id]?.short || id;
}

export interface CandidateOptions {
  needsVision?: boolean;
  respectCircuitBreaker?: boolean;
  now?: number;
}

/** Check whether Chrome Built-in AI (`LanguageModel`) is exposed in the current runtime. */
export function isChromeAiSupported(): boolean {
  try {
    const lm = (globalThis as { LanguageModel?: { availability?: unknown; create?: unknown } }).LanguageModel;
    return !!lm && (typeof lm.availability === "function" || typeof lm.create === "function");
  } catch {
    return false;
  }
}

export function isGatewayDisabled(id: GatewayId, p: GatewayKeys): boolean {
  return Array.isArray(p.disabledGateways) && p.disabledGateways.includes(id);
}

/** Whether a gateway is configured/enabled to send requests (ignoring transient circuit-breaker state). */
export function gatewayHasAuth(id: GatewayId, p: GatewayKeys): boolean {
  if (p.demoOnly || isGatewayDisabled(id, p)) return false;
  if (id === "openrouter") return !!p.key?.trim();
  if (id === "kilo") return !!p.kiloKey?.trim();
  if (id === "ovh") return !!p.ovhAnon || !!p.ovhKey?.trim();
  if (id === "custom") return !!(p.custom?.enabled && sanitizeCustomBaseUrl(p.custom.baseUrl || "") && p.custom.defaultModel?.trim());
  if (id === "apillmfree") return p.apillmfreeEnabled !== false;
  if (id === "chromeai") return !!p.chromeAiEnabled;
  return false;
}

/** Ordered gateway chain for a model, preserving user order and appending newly added gateways. */
export function chainFor(_modelId: string, p: GatewayKeys): GatewayId[] {
  const configured = Array.isArray(p.coalChain) && p.coalChain.length ? p.coalChain : GATEWAY_ORDER;
  return [...new Set([...configured, ...GATEWAY_ORDER])].filter((id): id is GatewayId => Boolean(GATEWAYS[id]));
}

/** Resolve the upstream model identifier for a given Obsidian model and gateway. */
export function resolveGatewayModel(
  modelId: string,
  gateway: GatewayId,
  p: GatewayKeys,
  openrouterModel = "",
  openrouterOverride?: string,
  options?: { needsVision?: boolean; respectCircuitBreaker?: boolean; now?: number }
): string {
  const now = options?.now ?? Date.now();
  const respectBreaker = options?.respectCircuitBreaker !== false;

  if (gateway === "openrouter") {
    const override = openrouterOverride?.trim();
    if (override) return override;
    if (p.openrouterUseFree) {
      const preferred = OPENROUTER_FREE_EQUIVALENTS[modelId] || "openrouter/free";
      if (!respectBreaker || !isCircuitOpen("openrouter", preferred, now)) return preferred;
      const alt = OPENROUTER_FREE_POOL.find((m) => {
        if (isCircuitOpen("openrouter", m, now)) return false;
        if (options?.needsVision) return resolveCapabilities("openrouter", m).vision;
        return true;
      }) || OPENROUTER_FREE_POOL.find((m) => !isCircuitOpen("openrouter", m, now));
      return alt || preferred;
    }
    return modelId === "coal" ? (openrouterModel || COAL_MODELS.openrouter) : openrouterModel;
  }

  if (gateway === "kilo") {
    return KILO_EQUIVALENTS[modelId] || COAL_MODELS.kilo;
  }

  if (gateway === "ovh") {
    const preferred = options?.needsVision
      ? OVH_VISION_MODEL
      : (OVH_EQUIVALENTS[modelId] || COAL_MODELS.ovh);
    if (!respectBreaker || !isCircuitOpen("ovh", preferred, now)) return preferred;
    const alt = OVH_FALLBACK_POOL.find((m) => !isCircuitOpen("ovh", m, now));
    return alt || preferred;
  }

  if (gateway === "custom") {
    return p.custom?.modelMap?.[modelId]?.trim() || p.custom?.defaultModel?.trim() || "custom-model";
  }

  if (gateway === "apillmfree") {
    return APILLMFREE_MODELS[modelId] || APILLMFREE_DEFAULT_MODEL;
  }

  return CHROMEAI_MODELS[modelId] || CHROMEAI_DEFAULT_MODEL;
}

/** Ordered failover candidates for a model, annotated with auth, circuit-breaker health, and capabilities. */
export function candidatesFor(
  modelId: string,
  p: GatewayKeys,
  openrouterModel: string,
  openrouterOverride?: string,
  options?: CandidateOptions
): Candidate[] {
  const now = options?.now ?? Date.now();
  const chain = chainFor(modelId, p);
  const out: Candidate[] = [];

  for (const gateway of chain) {
    const gw = GATEWAYS[gateway];
    const shortLabel = gatewayShortLabel(gateway, p);
    const model = resolveGatewayModel(modelId, gateway, p, openrouterModel, openrouterOverride, options);
    const disabled = isGatewayDisabled(gateway, p);
    const hasAuth = gatewayHasAuth(gateway, p);
    const anonymous = gateway === "apillmfree"
      || gateway === "chromeai"
      || (gateway === "ovh" && !!p.ovhAnon && !p.ovhKey?.trim());
    const runtimeSupported = gateway !== "chromeai" || isChromeAiSupported();
    const health = getRouteHealth(gateway, model, now);
    const circuitState = evaluateCircuitState(health, now);
    const circuitBlocked = options?.respectCircuitBreaker !== false && circuitState === "OPEN";
    const available = hasAuth && runtimeSupported && !circuitBlocked;

    let reason: string | undefined;
    if (p.demoOnly) {
      reason = "Offline demo mode enabled";
    } else if (disabled) {
      reason = `${shortLabel} disabled in Settings`;
    } else if (!hasAuth) {
      if (gateway === "apillmfree") reason = "APILLMFree disabled";
      else if (gateway === "chromeai") reason = "Chrome Built-in AI not enabled";
      else if (gateway === "ovh") reason = "OVHcloud token not set (anonymous fallback off)";
      else if (gateway === "custom") {
        if (!p.custom?.enabled) reason = `${shortLabel} not enabled`;
        else if (!p.custom.baseUrl?.trim()) reason = `${shortLabel} base URL not set`;
        else if (!sanitizeCustomBaseUrl(p.custom.baseUrl)) reason = `${shortLabel} URL invalid (use https:// or local http://localhost)`;
        else reason = `${shortLabel} default model not set`;
      } else reason = `${gw.keyLabel} not set`;
    } else if (!runtimeSupported) {
      reason = "Chrome LanguageModel API unavailable in this browser";
    } else if (circuitBlocked) {
      reason = health.corsBlocked
        ? "Blocked by browser CORS policy (proxy needed)"
        : `Circuit open until ${new Date(health.cooldownUntil).toLocaleTimeString()}`;
    }

    const capabilities = resolveCapabilities(gateway, model, undefined, { anonymous, custom: p.custom });

    out.push({
      gateway,
      model,
      label: shortLabel,
      hasAuth,
      available,
      anonymous,
      keyless: gw.keyless,
      corsSupported: gw.corsSupported,
      capabilities,
      healthScore: health.score,
      circuitState,
      ...(circuitState === "OPEN" && health.cooldownUntil ? { cooldownUntil: health.cooldownUntil } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  return out;
}

/**
 * Filter/order candidates by usability and health: keeps configured priority order for healthy
 * CLOSED routes while pushing HALF_OPEN or degraded routes behind healthy alternatives.
 */
export function rankedCandidatesFor(
  modelId: string,
  p: GatewayKeys,
  openrouterModel: string,
  openrouterOverride?: string,
  options?: CandidateOptions
): Candidate[] {
  const all = candidatesFor(modelId, p, openrouterModel, openrouterOverride, options);
  const usable = all.filter((c) => c.available);
  return usable.sort((a, b) => {
    const stateRank = (c: Candidate) => (c.circuitState === "CLOSED" ? 0 : 1);
    const rDiff = stateRank(a) - stateRank(b);
    if (rDiff !== 0) return rDiff;
    // Prefer direct CORS-compatible gateways over known-CORS-blocked gateways if both tie.
    if (a.corsSupported !== b.corsSupported) return a.corsSupported ? -1 : 1;
    // Keep configured chain order when both are healthy (>= 70); break severe degradation by score.
    const aHealthy = a.healthScore >= 70;
    const bHealthy = b.healthScore >= 70;
    if (aHealthy !== bHealthy) return aHealthy ? -1 : 1;
    return 0;
  });
}

/** Whether a model has at least one configured, enabled, and runtime-supported gateway. */
export function hasUsableRoute(modelId: string, p: GatewayKeys): boolean {
  if (p.demoOnly) return false;
  return chainFor(modelId, p).some(
    (g) => gatewayHasAuth(g, p) && (g !== "chromeai" || isChromeAiSupported())
  );
}

/** Whether at least one gateway can serve live inference (keyed, anonymous opt-in, or keyless). */
export function hasActiveGateway(p: GatewayKeys): boolean {
  return hasUsableRoute("flint", p);
}
