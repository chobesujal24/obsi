import { useEffect, useId, useRef, useState } from "react";
import { MODELS, EFFORTS } from "../lib/content";
import { Icon, cx, cssVars } from "./ui";
import { selectedRoute, useModelCatalog } from "../lib/modelCatalog";
import { hasKey } from "../lib/ai";
import { GATEWAYS, candidatesFor } from "../lib/gateways";
import { getProvider } from "../lib/store";

const MODEL_DOT: Record<string, string> = {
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
const costLabel = (m: { input: number; output: number }) => `$${m.input.toFixed(2)} in · $${m.output.toFixed(2)} out / 1M`;

export function ModelPicker({ model, setModel, effort, setEffort, plan }: {
  model: string; setModel: (m: string) => void; effort: string; setEffort: (e: string) => void; plan: string;
}) {
  const [open, setOpen] = useState(false);
  const [down, setDown] = useState(false);
  const [maxH, setMaxH] = useState(560);
  const [query, setQuery] = useState("");
  const { models: catalog, status, revision } = useModelCatalog();
  const popId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const idx = Math.max(0, EFFORTS.findIndex((e) => e.id === effort));
  const eff = EFFORTS[idx];
  const m = MODELS.find((x) => x.id === model) ?? MODELS.find((x) => x.id === "flint")!;
  const pct = (idx / (EFFORTS.length - 1)) * 100;
  const plusOk = plan === "plus" || plan === "ultra" || hasKey();
  const lockedAny = !plusOk && MODELS.some((x) => x.min_plan === "plus");
  const route = selectedRoute(m.id);
  const activeInfo = catalog[route];
  const q = query.trim().toLowerCase();
  const filtered = q
    ? MODELS.filter((x) => `${x.label} ${x.tagline} ${selectedRoute(x.id)} ${Object.keys(GATEWAYS).join(" ")}`.toLowerCase().includes(q))
    : MODELS;
  const provider = getProvider();
  const activeChain = candidatesFor(m.id, provider, m.openrouter, provider.map[m.id]);

  const closePicker = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => btnRef.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => searchRef.current?.focus());
    const c = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) closePicker(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closePicker(true); } };
    document.addEventListener("pointerdown", c);
    document.addEventListener("keydown", k);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", c);
      document.removeEventListener("keydown", k);
    };
  }, [open]);

  const toggle = () => {
    if (!open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      // Default to opening above the composer (as in the original); only flip
      // downward when there is too little room above it (e.g. pinned low in the chat).
      const above = r.top - 16, below = innerHeight - r.bottom - 16;
      const useDown = above < 260 && below > above;
      setDown(useDown);
      setMaxH(Math.max(240, Math.min(620, (useDown ? below : above) - 12)));
    }
    setOpen(!open);
  };

  return (
    <div
      className="mp"
      ref={ref}
      data-effort={eff.id}
      style={cssVars({ "--lvl": eff.lvl })}
      onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node)) closePicker(false); }}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && (e.target as HTMLInputElement).type !== "range") {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          const first = filtered.find((x) => !(x.min_plan === "plus" && !plusOk));
          if (first) { e.preventDefault(); setModel(first.id); setQuery(""); closePicker(true); }
        }
      }}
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
        <span className="mp-orb" aria-hidden="true" style={{ background: MODEL_DOT[m.id] || "var(--muted)" }} />
        <span className="mp-name">{m.label}</span>
        <span className="mp-bars" aria-label={`Reasoning: ${eff.label}`}>{EFFORTS.map((e, i) => <i key={e.id} className={i <= idx ? "on" : undefined} />)}</span>
        <span className="mp-chev"><Icon n="chevronDown" /></span>
      </button>
      {open && (
        <div id={popId} className={cx("mp-pop", { down })} role="dialog" aria-label="Choose model and reasoning effort" style={{ maxHeight: maxH }}>
          <div className="mp-aura" aria-hidden="true" />
          <div className="mp-scroll">
            <div className="mp-sec mp-sec-row"><span>Model</span> <span className="mp-catalog-status">{status === "live" ? "Live OpenRouter pricing" : status === "loading" ? "Loading routes..." : status === "cached" ? "Cached pricing" : "Catalog unavailable"}</span></div>
            <label className="mp-search"><Icon n="search" size={14} /><input ref={searchRef} aria-label="Search models" placeholder="Search models or routes" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            <div className="mp-models">
              {filtered.map((x) => {
                const locked = x.min_plan === "plus" && !plusOk;
                const [tag, ...rest] = x.tagline.split(" · ");
                const upstream = selectedRoute(x.id);
                const info = catalog[upstream];
                return (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={x.id === m.id}
                    className={cx("mp-model", { active: x.id === m.id, locked })}
                    title={locked ? `${x.label} requires Plus or your own API key` : `${x.tagline} · ${upstream}`}
                    onClick={() => { if (!locked) { setModel(x.id); setQuery(""); closePicker(true); } }}
                  >
                    <span className="mp-dot" aria-hidden="true" style={{ background: MODEL_DOT[x.id] || "var(--muted)" }} />
                    <span className="mp-m-main">
                      <span className="mp-m-top"><span className="mp-m-label">{x.label}</span> <span className="mp-m-tag">{tag}</span></span>
                      {rest.length > 0 && <span className="mp-m-desc">{rest.join(" · ")}</span>}
                      <span className="mp-route">{upstream}</span>
                      <span className="mp-meta">{info ? `${windowLabel(info.context)} · ${costLabel(info)}${!info.tools ? " · No tools" : ""}` : `${windowLabel(x.window)} · $${x.inPrice} in · $${x.outPrice} out / 1M (est.)`}</span>
                      {x.id === "coal" && (
                        <span className="mp-chain" aria-label="Coal failover chain">
                          {candidatesFor(x.id, provider, x.openrouter, provider.map[x.id]).map((c, i) => (
                            <span key={c.gateway} className={c.hasAuth ? "on" : undefined}>{i > 0 ? "→ " : ""}{GATEWAYS[c.gateway].short}</span>
                          ))}
                        </span>
                      )}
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
              <div className="mp-note">Silver &amp; Opal need Plus or your own API key (OpenRouter, Kilo Gateway, or OVHcloud). <a href="#/pricing" onClick={(e) => e.stopPropagation()}>See plans →</a></div>
            )}
          </div>
          <div className="mp-foot" key={revision}>
            <span>{activeInfo ? `${windowLabel(activeInfo.context)} · ${costLabel(activeInfo)}` : route}</span>
            <span>
              {m.id === "coal"
                ? `Failover: ${activeChain.map((c) => GATEWAYS[c.gateway].short + (c.hasAuth ? "" : " (no key)")).join(" → ")}`
                : "Higher effort uses more budget"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
