/* Model routing across OpenAI-compatible gateways.
   Coal is routed through a failover chain (OpenRouter → Kilo Gateway → OVHcloud
   AI Endpoints) so a provider outage shifts the reply to the next gateway. */

export type GatewayId = "openrouter" | "kilo" | "ovh";

export interface Gateway {
  id: GatewayId;
  label: string;
  short: string;
  baseUrl: string;
  docs: string;
  keyLabel: string;
  keyUrl: string;
  note: string;
  anonymous?: boolean;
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
    note: "One key for hundreds of models, with exact per-reply cost reporting.",
  },
  kilo: {
    id: "kilo",
    label: "Kilo Gateway",
    short: "Kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    docs: "https://kilo.ai/docs/gateway",
    keyLabel: "Kilo Gateway API key",
    keyUrl: "https://kilo.ai",
    note: "OpenAI-compatible gateway to hundreds of models; tool calling and streaming.",
  },
  ovh: {
    id: "ovh",
    label: "OVHcloud AI Endpoints",
    short: "OVHcloud",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    docs: "https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-function-calling",
    keyLabel: "OVHcloud AI Endpoints token",
    keyUrl: "https://endpoints.ai.cloud.ovh.net/",
    note: "EU-hosted open-weight models. Anonymous use is rate-limited to 2 requests/minute; a token raises the limit.",
    anonymous: true,
  },
};

export const GATEWAY_ORDER: GatewayId[] = ["openrouter", "kilo", "ovh"];

export interface GatewayKeys {
  key?: string;      // OpenRouter
  kiloKey?: string;
  ovhKey?: string;
  ovhAnon?: boolean;
  coalChain?: GatewayId[];
}

/** Upstream model id for Coal on each gateway. Kilo uses provider/model ids; OVH uses its own catalogue ids. */
export const COAL_MODELS: Record<GatewayId, string> = {
  openrouter: "openai/gpt-5-mini",
  kilo: "openai/gpt-5-mini",
  ovh: "Qwen3-32B",
};

/** Equivalent upstream id on Kilo for the other ϑbsidian models (used when no OpenRouter key is set). */
export const KILO_EQUIVALENTS: Record<string, string> = {
  nightlight: "openai/gpt-5-nano",
  graphite: "google/gemini-2.5-pro",
  honey: "anthropic/claude-haiku-4.5",
  silver: "anthropic/claude-sonnet-4.5",
  flint: "google/gemini-2.5-flash",
  coal: "openai/gpt-5-mini",
  opal: "anthropic/claude-opus-4.5",
};

export const OVH_EQUIVALENTS: Record<string, string> = {
  nightlight: "Qwen3-32B",
  graphite: "Meta-Llama-3_3-70B-Instruct",
  honey: "Qwen3-32B",
  silver: "Meta-Llama-3_3-70B-Instruct",
  flint: "Qwen3-32B",
  coal: "Qwen3-32B",
  opal: "Meta-Llama-3_3-70B-Instruct",
};

export interface Candidate {
  gateway: GatewayId;
  model: string;
  hasAuth: boolean;
  reason?: string;
}

export function gatewayHasAuth(id: GatewayId, p: GatewayKeys): boolean {
  if (id === "openrouter") return !!p.key?.trim();
  if (id === "kilo") return !!p.kiloKey?.trim();
  return p.ovhAnon !== false || !!p.ovhKey?.trim();
}

export function chainFor(_modelId: string, p: GatewayKeys): GatewayId[] {
  // Coal uses the order chosen in Settings; every other model follows the same
  // resilient order so an outage never leaves a chat without a reply.
  const configured = Array.isArray(p.coalChain) && p.coalChain.length ? p.coalChain : GATEWAY_ORDER;
  return [...new Set(configured)].filter((id) => GATEWAYS[id]);
}

/** Ordered failover candidates for a model, restricted to gateways that can authenticate. */
export function candidatesFor(modelId: string, p: GatewayKeys, openrouterModel: string, openrouterOverride?: string): Candidate[] {
  const chain = chainFor(modelId, p);
  const out: Candidate[] = [];
  for (const gateway of chain) {
    let model = gateway === "openrouter"
      ? (modelId === "coal" ? (openrouterOverride?.trim() || openrouterModel) : openrouterModel)
      : gateway === "kilo" ? KILO_EQUIVALENTS[modelId] || COAL_MODELS.kilo
        : OVH_EQUIVALENTS[modelId] || COAL_MODELS.ovh;
    const hasAuth = gatewayHasAuth(gateway, p);
    out.push({ gateway, model, hasAuth, reason: hasAuth ? undefined : `${GATEWAYS[gateway].keyLabel} not set` });
  }
  return out;
}

/** Whether a model has at least one usable gateway. */
export function hasUsableRoute(modelId: string, p: GatewayKeys): boolean {
  return chainFor(modelId, p).some((g) => gatewayHasAuth(g, p));
}
