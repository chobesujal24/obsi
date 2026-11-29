import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MODELS, EFFORTS } from "../lib/content";
import { Icon, cx, cssVars } from "./ui";
import { getEffectiveModelInfo, useModelCatalog, type ModelInfo } from "../lib/modelCatalog";
import { hasKey } from "../lib/ai";
import {
  GATEWAYS,
  candidatesFor,
  gatewayShortLabel,
  rankedCandidatesFor,
  subscribeHealth,
  type Candidate,
} from "../lib/gateways";
import { getProvider, PROVIDER_KEY, type Provider } from "../lib/store";

type PopGeo = {
  down: boolean;
  maxH: number;
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  origin: string;
};

const MODEL_ACCENT: Record<string, string> = {
  graphite: "#5b9dff",
  honey: "#f0b429",
  silver: "#9fb4c7",
  flint: "#4ade80",
  coal: "#9ca3af",
  opal: "#f0abfc",
  nightlight: "#a78bfa",
};

const windowLabel = (w: number) => {
  if (w >= 1_000_000) { const m = w / 1_000_000; return `${Number(m.toFixed(2))}M tokens`; }
  if (w >= 1_000) { const k = w / 1_000; return `${Number(k.toFixed(1))}k tokens`; }
  return `${w} tokens`;
};
const costLabel = (m: { input: number; output: number; isFree?: boolean }) =>
  m.isFree || (m.input === 0 && m.output === 0)
    ? "Free · $0.00"
    : `$${m.input.toFixed(2)} in · $${m.output.toFixed(2)} out / 1M`;

const formatCooldown = (ms: number) => {
  const secs = Math.max(1, Math.ceil(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.ceil(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.ceil(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.ceil(hrs / 24)}d`;
};

const soonestCooling = (list: Candidate[], now: number) =>
  list
    .filter((c) => c.hasAuth && c.circuitState === "OPEN" && !!c.cooldownUntil && c.cooldownUntil > now)
    .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0))[0];

const resolveCandidateInfo = (cand: Candidate | undefined, modelId: string, provider: Provider, catalog: Record<string, ModelInfo>): ModelInfo => {
  const base = cand
    ? getEffectiveModelInfo(cand.model, cand.gateway, { anonymous: cand.anonymous, provider })
    : getEffectiveModelInfo(modelId, "openrouter", { provider });
  const orMatch = cand?.gateway === "openrouter" ? catalog[cand.model] : undefined;
  if (!orMatch) return base;
  return {
    ...base,
    context: orMatch.context || base.context,
    input: base.isFree ? 0 : orMatch.input,
    output: base.isFree ? 0 : orMatch.output,
    tools: orMatch.tools,
  };
};

function computePopGeo(el: HTMLElement): PopGeo {
  const r = el.getBoundingClientRect();
  const margin = 10;
  // Open upward above the composer by default; only flip down when severely constrained above.
  const above = r.top - 12;
  const below = innerHeight - r.bottom - 12;
  const useDown = above < 200 && below > above;
  const availH = useDown ? below : above;
  const maxH = Math.max(240, Math.min(620, Math.round(availH)));
  const width = Math.min(392, innerWidth - margin * 2);
  const left = Math.round(Math.min(innerWidth - margin - width, Math.max(margin, r.right + 44 - width)));
  const originX = Math.max(16, Math.min(width - 16, Math.round(r.left + r.width / 2 - left)));
  return {
    down: useDown,
    maxH,
    left,
    top: useDown ? Math.round(r.bottom + 10) : undefined,
    bottom: useDown ? undefined : Math.round(innerHeight - r.top + 10),
    width: Math.round(width),
    origin: `${originX}px ${useDown ? "0%" : "100%"}`,
  };
}

export function ModelPicker({ model, setModel, effort, setEffort, plan }: {
  model: string; setModel: (m: string) => void; effort: string; setEffort: (e: string) => void; plan: string;
}) {
  const [open, setOpen] = useState(false);
  const [geo, setGeo] = useState<PopGeo>({ down: false, maxH: 560, left: 0, bottom: 80, width: 392, origin: "100% 100%" });
  const [query, setQuery] = useState("");
  const { models: catalog, status, revision } = useModelCatalog();
  const [provider, setProviderState] = useState<Provider>(() => getProvider());
  const [, setHealthTick] = useState(0);
  const popId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const syncProvider = () => setProviderState(getProvider());
    window.addEventListener(PROVIDER_KEY, syncProvider);
    window.addEventListener("storage", syncProvider);
    const unsubHealth = subscribeHealth(() => setHealthTick((t) => t + 1));
    return () => {
      window.removeEventListener(PROVIDER_KEY, syncProvider);
      window.removeEventListener("storage", syncProvider);
      unsubHealth();
    };
  }, []);

  const now = Date.now();
  const idx = Math.max(0, EFFORTS.findIndex((e) => e.id === effort));
  const eff = EFFORTS[idx];
  const m = MODELS.find((x) => x.id === model) ?? MODELS.find((x) => x.id === "flint")!;
  const pct = (idx / (EFFORTS.length - 1)) * 100;
  const explicitKey = hasKey();
  const plusOk = plan === "plus" || plan === "ultra" || explicitKey;
  const lockedAny = !plusOk && MODELS.some((x) => x.min_plan === "plus");

  const selectedCandidates = candidatesFor(m.id, provider, m.openrouter, provider.map[m.id], { now });
  const selectedRanked = rankedCandidatesFor(m.id, provider, m.openrouter, provider.map[m.id], { now });
  const activeSelectedCand = selectedRanked[0];
  const activeSelectedInfo = resolveCandidateInfo(activeSelectedCand, m.id, provider, catalog);
  const coolingSelected = soonestCooling(selectedCandidates, now);
  const anyCooling = open && MODELS.some((x) =>
    candidatesFor(x.id, provider, x.openrouter, provider.map[x.id], { now }).some(
      (c) => c.hasAuth && c.circuitState === "OPEN" && !!c.cooldownUntil && c.cooldownUntil > now
    )
  );

  useEffect(() => {
    if (!anyCooling) return;
    const id = window.setInterval(() => setHealthTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [anyCooling]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? MODELS.filter((x) => {
        const cands = candidatesFor(x.id, provider, x.openrouter, provider.map[x.id], { now });
        const searchHay = `${x.label} ${x.tagline} ${x.openrouter} ${cands.map((c) => `${c.gateway} ${GATEWAYS[c.gateway]?.label || ""} ${gatewayShortLabel(c.gateway, provider)} ${c.model}`).join(" ")}`.toLowerCase();
        return searchHay.includes(q);
      })
    : MODELS;

  const closePicker = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => btnRef.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    const onResize = () => { if (ref.current) setGeo(computePopGeo(ref.current)); };
    const onScroll = (e: Event) => {
      if (popRef.current?.contains(e.target as Node)) return;
      if (ref.current) setGeo(computePopGeo(ref.current));
    };
    const c = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !popRef.current?.contains(target)) closePicker(false);
    };
    const f = (e: FocusEvent) => {
      const target = e.target as Node;
      if (target && !ref.current?.contains(target) && !popRef.current?.contains(target)) closePicker(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closePicker(true); } };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", c);
    document.addEventListener("focusin", f);
    document.addEventListener("keydown", k);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", c);
      document.removeEventListener("focusin", f);
      document.removeEventListener("keydown", k);
    };
  }, [open]);

  const toggle = () => {
    if (!open && ref.current) setGeo(computePopGeo(ref.current));
    setOpen(!open);
  };

  return (
    <div
      className="mp"
      ref={ref}
      data-effort={eff.id}
      style={cssVars({ "--lvl": eff.lvl })}
    >
      <button
        ref={btnRef}
        type="button"
        className={cx("mp-btn", { open })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        title={`${m.label} · reasoning ${eff.label.toLowerCase()} — ${m.tagline}`}
        onClick={toggle}
      >
        <span className="mp-name">{m.label}</span>
        <span className="mp-bars" aria-label={`Reasoning: ${eff.label}`}>{EFFORTS.map((e, i) => <i key={e.id} className={i <= idx ? "on" : undefined} />)}</span>
        <span className="mp-chev"><Icon n="chevronDown" /></span>
      </button>

      {open && createPortal(
        <div
          ref={popRef}
          id={popId}
          className={cx("mp mp-portal mp-pop", { down: geo.down })}
          data-effort={eff.id}
          role="dialog"
          aria-label="Choose model and reasoning effort"
          style={{
            ...cssVars({ "--lvl": eff.lvl }),
            position: "fixed",
            zIndex: 95,
            top: geo.top,
            bottom: geo.bottom,
            left: geo.left,
            right: "auto",
            width: geo.width,
            maxHeight: geo.maxH,
            transformOrigin: geo.origin,
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type !== "range") {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              const first = filtered.find((x) => !(x.min_plan === "plus" && !plusOk));
              if (first) { e.preventDefault(); setModel(first.id); setQuery(""); closePicker(true); }
            }
          }}
        >
          <div className="mp-aura" aria-hidden="true" />
          <div className="mp-scroll">
            <div className="mp-sec mp-sec-row">
              <span>Model</span>
              <span className="mp-catalog-status">
                {provider.demoOnly
                  ? "Offline demo mode"
                  : activeSelectedCand
                    ? activeSelectedCand.gateway === "openrouter"
                      ? (status === "live" ? "Live OpenRouter catalog" : status === "loading" ? "Loading routes..." : status === "cached" ? "Cached OpenRouter" : "Static OpenRouter")
                      : `Active: ${gatewayShortLabel(activeSelectedCand.gateway, provider)}${activeSelectedInfo.isFree ? " (Free)" : ""}`
                    : coolingSelected
                      ? `Cooldown (${formatCooldown(coolingSelected.cooldownUntil! - now)})`
                      : "Demo fallback · no route"}
              </span>
            </div>
            <label className="mp-search">
              <Icon n="search" size={14} />
              <input ref={searchRef} aria-label="Search models" placeholder="Search models or routes" value={query} onChange={(e) => setQuery(e.target.value)} />
              {query && (
                <button type="button" className="mp-search-clear" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus({ preventScroll: true }); }}>
                  <Icon n="x" size={12} />
                </button>
              )}
            </label>

            <div className="mp-models">
              {filtered.map((x) => {
                const locked = x.min_plan === "plus" && !plusOk;
                const [tag, ...rest] = x.tagline.split(" · ");
                const allCandidates = candidatesFor(x.id, provider, x.openrouter, provider.map[x.id], { now });
                const ranked = rankedCandidatesFor(x.id, provider, x.openrouter, provider.map[x.id], { now });
                const activeCand = ranked[0];
                const coolingCand = soonestCooling(allCandidates, now);
                const displayInfo = resolveCandidateInfo(activeCand, x.id, provider, catalog);
                const activeGwLabel = activeCand ? gatewayShortLabel(activeCand.gateway, provider) : "";
                const modeSuffix = activeCand
                  ? activeCand.keyless
                    ? " · Keyless"
                    : activeCand.anonymous
                      ? " · Anonymous"
                      : activeCand.gateway === "custom" && !provider.custom?.apiKey?.trim()
                        ? " · Keyless"
                        : activeCand.model === "openrouter/free" || activeCand.model.endsWith(":free")
                          ? " · Free"
                          : ""
                  : "";
                const routeLine = activeCand
                  ? `${activeGwLabel} · ${activeCand.model}${modeSuffix}`
                  : provider.demoOnly
                    ? `Offline demo · ${x.openrouter}`
                    : coolingCand
                      ? `Cooldown (${formatCooldown(coolingCand.cooldownUntil! - now)}) · ${coolingCand.model}`
                      : `Demo fallback · no active gateway`;
                const metaLine = activeCand
                  ? `${windowLabel(displayInfo.context)} · ${costLabel(displayInfo)}${!displayInfo.tools ? " · No tools" : ""}${activeCand.circuitState === "HALF_OPEN" ? " · Probing" : ""}`
                  : `${windowLabel(x.window)} · ${coolingCand ? "Routes cooling down" : "Offline scripted"}`;
                return (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={x.id === m.id}
                    className={cx("mp-model", { active: x.id === m.id, locked })}
                    style={cssVars({ "--mc": MODEL_ACCENT[x.id] || "var(--accent)" })}
                    title={locked ? `${x.label} requires Plus or your own API key` : `${x.tagline} · ${routeLine}`}
                    onClick={() => { if (!locked) { setModel(x.id); setQuery(""); closePicker(true); } }}
                  >
                    <span className="mp-m-main">
                      <span className="mp-m-top">
                        <span className="mp-m-label">{x.label}</span>
                        <span className="mp-m-tag">{tag}</span>
                      </span>
                      {rest.length > 0 && <span className="mp-m-desc">{rest.join(" · ")}</span>}
                      <span className="mp-route">{routeLine}</span>
                      <span className="mp-meta">{metaLine}</span>
                      <span className="mp-chain" aria-label={`${x.label} failover chain`}>
                        {(() => {
                          const activeOrIssue = allCandidates.filter((c) => {
                            const isPrimary = activeCand?.gateway === c.gateway;
                            const isCooling = c.hasAuth && c.circuitState === "OPEN" && !!c.cooldownUntil && c.cooldownUntil > now;
                            const isBlocked = !c.available && c.reason && /CORS|Invalid|auth|billing/i.test(c.reason);
                            return isPrimary || c.available || isCooling || isBlocked;
                          });
                          const shown = activeOrIssue.length > 0 ? activeOrIssue : allCandidates.slice(0, 2);
                          const hidden = allCandidates.filter((c) => !shown.includes(c));
                          return (
                            <>
                              {shown.map((c) => {
                                const isPrimary = activeCand?.gateway === c.gateway;
                                const isCooling = c.hasAuth && c.circuitState === "OPEN" && !!c.cooldownUntil && c.cooldownUntil > now;
                                const isBlocked = !c.available && c.reason && /CORS|Invalid|auth|billing/i.test(c.reason);
                                const cls = isPrimary
                                  ? "mp-chain-node primary"
                                  : c.available
                                    ? (c.circuitState === "HALF_OPEN" ? "mp-chain-node warn" : "mp-chain-node on")
                                    : isCooling
                                      ? "mp-chain-node cool"
                                      : isBlocked
                                        ? "mp-chain-node err"
                                        : "mp-chain-node";
                                const tip = `${GATEWAYS[c.gateway]?.label || c.gateway} (${c.model})${c.reason ? ` — ${c.reason}` : isPrimary ? " — Active route" : c.circuitState === "HALF_OPEN" ? " — Probing recovery" : " — Ready backup"}`;
                                return (
                                  <span key={c.gateway} className={cls} title={tip}>
                                    {isPrimary && <span className="mp-chain-dot" aria-hidden="true" />}
                                    {gatewayShortLabel(c.gateway, provider)}{isCooling ? ` ${formatCooldown(c.cooldownUntil! - now)}` : ""}
                                  </span>
                                );
                              })}
                              {hidden.length > 0 && (
                                <span
                                  className="mp-chain-more"
                                  title={hidden.map((c) => `${GATEWAYS[c.gateway]?.label || c.gateway}${c.reason ? ` (${c.reason})` : ""}`).join(" · ")}
                                >
                                  +{hidden.length}
                                </span>
                              )}
                            </>
                          );
                        })()}
                      </span>
                    </span>
                    {locked ? <span className="mp-lock"><Icon n="lock" />{x.min_plan_label}</span> : x.id === m.id ? <span className="mp-check"><Icon n="check" /></span> : null}
                  </button>
                );
              })}
              {!filtered.length && <div className="mp-note">No matching models.</div>}
            </div>

            <div className="mp-section-divider" />
            <div className="mp-effort">
              <div className="mp-e-head"><span className="mp-sec">Reasoning</span> <span className="mp-e-label">{eff.label}</span></div>
              <div className="mp-slider" style={cssVars({ "--pct": `${pct}%` })}>
                <div className="mp-track">
                  <div className="mp-fill"><span className="mp-shine" /></div>
                  {idx >= 3 && <div className="mp-sparks">{Array.from({ length: 6 }, (_, i) => <i key={i} style={cssVars({ left: `${10 + i * 15}%`, animationDelay: `${i * 0.23}s` })} />)}</div>}
                </div>
                <input className="mp-range" type="range" min={0} max={EFFORTS.length - 1} step={1} value={idx} aria-label="Reasoning effort" aria-valuetext={eff.label} onChange={(e) => setEffort(EFFORTS[+e.target.value].id)} />
                <div className="mp-thumb" aria-hidden="true" />
              </div>
              <div className="mp-stops">{EFFORTS.map((e, i) => <button key={e.id} type="button" className={cx("mp-stop", { on: i <= idx, cur: i === idx })} style={{ left: `${(i / (EFFORTS.length - 1)) * 100}%` }} onClick={() => setEffort(e.id)}>{e.label}</button>)}</div>
              <p className="mp-e-hint">{eff.desc}</p>
            </div>
            {lockedAny && (
              <div className="mp-note">Silver &amp; Opal need Plus or your own API key (OpenRouter, Kilo Gateway, OVHcloud, or Custom provider). <a href="#/pricing" onClick={(e) => e.stopPropagation()}>See plans →</a></div>
            )}
          </div>
          <div className="mp-foot" key={revision}>
            <span>
              {activeSelectedCand
                ? `${gatewayShortLabel(activeSelectedCand.gateway, provider)} · ${windowLabel(activeSelectedInfo.context)} · ${costLabel(activeSelectedInfo)}`
                : provider.demoOnly
                  ? "Offline scripted demo"
                  : coolingSelected
                    ? `All routes cooling (${formatCooldown(coolingSelected.cooldownUntil! - now)})`
                    : "No active gateway · Demo mode"}
            </span>
            <span>
              {`Failover: ${selectedCandidates.map((c) => {
                const name = gatewayShortLabel(c.gateway, provider);
                if (c.hasAuth && c.circuitState === "OPEN" && c.cooldownUntil && c.cooldownUntil > now) {
                  return `${name} (${formatCooldown(c.cooldownUntil - now)})`;
                }
                if (!c.hasAuth) return `${name} (off)`;
                if (!c.available) return `${name} (n/a)`;
                return name;
              }).join(" → ")}`}
            </span>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
