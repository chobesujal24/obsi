import { useEffect, useState } from "react";
import { MODELS } from "./content";
import { getProvider, PROVIDER_KEY } from "./store";

export interface ModelInfo {
  id: string;
  context: number;
  input: number;
  output: number;
  tools: boolean;
}

const CACHE_KEY = "obsidian_model_catalog_v1";
const TTL = 60 * 60 * 1000;
type Cache = { at: number; models: Record<string, ModelInfo> };

function cached(): Cache | null {
  try {
    const value = JSON.parse(localStorage.getItem(CACHE_KEY) || "null") as Cache | null;
    return value?.models ? value : null;
  } catch { return null; }
}
export function cachedModelInfo(id: string): ModelInfo | undefined { return cached()?.models[id]; }

export function selectedRoute(id: string): string {
  const model = MODELS.find((m) => m.id === id);
  const override = getProvider().map[id]?.trim();
  return override || model?.openrouter || "";
}

export function useModelCatalog() {
  const [models, setModels] = useState<Record<string, ModelInfo>>(() => cached()?.models || {});
  const [status, setStatus] = useState<"loading" | "live" | "cached" | "unavailable">(
    () => cached() ? "cached" : "loading"
  );
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const onProviderChange = () => setRevision((v) => v + 1);
    window.addEventListener(PROVIDER_KEY, onProviderChange);
    window.addEventListener("storage", onProviderChange);
    return () => {
      window.removeEventListener(PROVIDER_KEY, onProviderChange);
      window.removeEventListener("storage", onProviderChange);
    };
  }, []);

  useEffect(() => {
    const cache = cached();
    const routes = MODELS.map((m) => selectedRoute(m.id));
    if (cache && Date.now() - cache.at < TTL && routes.every((r) => !!cache.models[r])) {
      setModels(cache.models);
      setStatus("live");
      return;
    }
    const ac = new AbortController();
    setStatus(cache ? "cached" : "loading");
    fetch("https://openrouter.ai/api/v1/models", { signal: ac.signal })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((body: { data?: Array<{ id: string; context_length: number; pricing: { prompt: string; completion: string }; supported_parameters?: string[] }> }) => {
        const next: Record<string, ModelInfo> = {};
        const routeSet = new Set(routes);
        for (const item of body.data || []) {
          if (!routeSet.has(item.id) || !item.context_length) continue;
          next[item.id] = {
            id: item.id,
            context: item.context_length,
            input: Number(item.pricing?.prompt || 0) * 1_000_000,
            output: Number(item.pricing?.completion || 0) * 1_000_000,
            tools: item.supported_parameters?.includes("tools") ?? false,
          };
        }
        if (!Object.keys(next).length) throw new Error("Empty model catalog");
        setModels(next);
        setStatus("live");
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), models: next })); } catch { /* quota */ }
      })
      .catch(() => { if (!ac.signal.aborted) setStatus(cache ? "cached" : "unavailable"); });
    return () => ac.abort();
  }, [revision]);

  return { models, status, revision };
}