import Lenis from "lenis";
import { navigate } from "../lib/router";
import { setPendingPrompt } from "../lib/store";

/* Re-creates the client behaviour of the original marketing pages on top of
   their real prerendered markup (nav menus, smooth scroll, reveals, word
   animations, folds, FAQ accordion, dashboard zoom). */

export const USE_CASE_NAV: [string, string][] = [
  ["Presentations", "/ai-presentation-maker"], ["Spreadsheets", "/ai-spreadsheet-generator"], ["Documents", "/ai-document-writer"],
  ["Websites & apps", "/ai-website-builder"], ["Data analysis", "/ai-data-analysis"], ["Images", "/ai-image-generator"], ["Coding agent", "/ai-coding-agent"],
];
import { mountUniverse } from "./Universe";
import { LOGO_MARK_SVG } from "../lib/brand";

const ARROW_DARK = "data:image/svg+xml;utf8," + encodeURIComponent('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="12" fill="#000"/><path d="M9 15l6-6M10 9h5v5" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');


export function hydrate(root: HTMLElement, opts: { home: boolean; authed: boolean }): () => void {
  const off: (() => void)[] = [];
  const on = <T extends EventTarget>(el: T, ev: string, fn: (e: Event) => void, o?: AddEventListenerOptions) => { el.addEventListener(ev, fn, o); off.push(() => el.removeEventListener(ev, fn, o)); };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const page = root.querySelector<HTMLElement>(".svt-page");

  /* background: real 3D Three.js + postprocessing animated globe on home; still frame on inner pages */
  if (page) {
    const existing = page.querySelector(".svt-still, .svt-universe");
    if (!existing) {
      const bg = document.createElement("div");
      bg.setAttribute("aria-hidden", "true");
      if (opts.home) {
        bg.className = "svt-universe svelte-mntfjy";
        page.insertBefore(bg, page.firstChild);
        const unmount = mountUniverse(bg);
        off.push(() => { unmount(); bg.remove(); });
      } else {
        bg.className = "svt-still";
        page.insertBefore(bg, page.firstChild);
        off.push(() => bg.remove());
      }
    }
  }

  /* smooth scrolling (the original uses Lenis with these settings) */
  let lenis: Lenis | null = null;
  if (!reduced) {
    lenis = new Lenis({ lerp: 0.05, smoothWheel: true, syncTouch: false });
    let raf = 0; const loop = (t: number) => { lenis!.raf(t); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop);
    off.push(() => { cancelAnimationFrame(raf); lenis!.destroy(); });
  }
  const ease = (e: number) => (e === 1 ? 1 : 1 - 2 ** (-10 * e));
  const scrollToHash = (h: string) => {
    if (!h.startsWith("#")) return false;
    const t = h === "#top" ? null : document.getElementById(h.slice(1));
    if (h !== "#top" && !t) return false;
    if (lenis) lenis.scrollTo(t ?? 0, { offset: t ? -100 : 0, duration: 1.4, easing: ease, force: true });
    else scrollTo({ top: t ? t.getBoundingClientRect().top + scrollY - 100 : 0, behavior: "smooth" });
    return true;
  };
  /* start every page at the top (the router scrolls on hash changes, but a reload restores position) */
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  window.scrollTo(0, 0);
  const pendingAnchor = sessionStorage.getItem("obsidian_anchor");
  if (pendingAnchor && opts.home) { sessionStorage.removeItem("obsidian_anchor"); setTimeout(() => scrollToHash(pendingAnchor), 350); }

  /* nav */
  const nav = root.querySelector<HTMLElement>(".bscnav");
  const cta = opts.authed ? { label: "Open app", href: "/app" } : { label: "Log in / Sign up", href: "/login" };
  const anchor = (h: string) => (opts.home ? h : "/" + h);
  let menu: HTMLElement | null = null, sheet: HTMLElement | null = null;
  const closeMenu = () => { menu?.remove(); menu = null; nav?.querySelector("button[aria-haspopup]")?.setAttribute("aria-expanded", "false"); };
  const closeSheet = () => { sheet?.remove(); sheet = null; nav?.querySelector(".bscnav-burger")?.setAttribute("aria-expanded", "false"); };
  if (nav) {
    // Upgrade the original geometric mark to the ϑbsidian obsidian-shard logo.
    const mark = nav.querySelector<SVGElement>(".bscnav-mark");
    if (mark) mark.outerHTML = LOGO_MARK_SVG.replace("<svg ", '<svg class="bscnav-mark" ');
    const ctaA = nav.querySelector<HTMLAnchorElement>(".bscnav-cta-pad a");
    if (ctaA && ctaA.firstChild) { ctaA.firstChild.textContent = cta.label; ctaA.setAttribute("href", cta.href); }
    const menuBtn = nav.querySelector<HTMLButtonElement>("button[aria-haspopup]");
    if (menuBtn) on(menuBtn, "click", () => {
      if (menu) return closeMenu();
      menu = document.createElement("div"); menu.className = "bscnav-menu";
      for (const [t, h] of USE_CASE_NAV) { const a = document.createElement("a"); a.href = h; a.setAttribute("href", h); a.textContent = t; menu.appendChild(a); }
      menuBtn.parentElement!.appendChild(menu); menuBtn.setAttribute("aria-expanded", "true");
    });
    on(document, "pointerdown", (e) => { if (menu && !menuBtn?.parentElement?.contains(e.target as Node)) closeMenu(); });
    on(document, "keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") { closeMenu(); closeSheet(); } });
    const burger = nav.querySelector<HTMLButtonElement>(".bscnav-burger");
    if (burger) on(burger, "click", () => {
      if (sheet) return closeSheet();
      sheet = document.createElement("div"); sheet.className = "bscnav-sheet";
      const link = (label: string, href: string, sub = false) => { const a = document.createElement("a"); a.className = "bscnav-mlink" + (sub ? " bscnav-mlink--sub" : ""); a.setAttribute("href", href); a.textContent = label; return a; };
      sheet.appendChild(link("Platform", anchor("#platform")));
      sheet.appendChild(link("AI agents", anchor("#ai-agents")));
      const wrap = document.createElement("div");
      const tg = document.createElement("button"); tg.type = "button"; tg.className = "bscnav-mtoggle"; tg.setAttribute("aria-expanded", "false");
      tg.innerHTML = 'Use cases <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
      wrap.appendChild(tg);
      tg.addEventListener("click", () => {
        const open = tg.getAttribute("aria-expanded") === "true";
        tg.setAttribute("aria-expanded", String(!open));
        if (open) wrap.querySelectorAll(".bscnav-mlink--sub").forEach((n) => n.remove());
        else for (const [t, h] of USE_CASE_NAV) wrap.appendChild(link(t, h, true));
      });
      sheet.appendChild(wrap);
      sheet.appendChild(link("Pricing", "/pricing"));
      const c = document.createElement("a"); c.className = "bsc-pill bsc-pill--light bscnav-mcta"; c.setAttribute("href", cta.href); c.textContent = cta.label;
      const im = document.createElement("img"); im.src = ARROW_DARK; im.alt = ""; c.appendChild(im);
      const real = nav.querySelector<HTMLImageElement>(".bscnav-cta-pad img"); if (real) im.src = real.src;
      sheet.appendChild(c); nav.appendChild(sheet); burger.setAttribute("aria-expanded", "true");
    });
  }

  /* links: client-side navigation */
  on(root, "click", (e) => {
    // React-rendered auth links prevent the default themselves; don't navigate a second time.
    if (e.defaultPrevented) return;
    const a = (e.target as HTMLElement).closest("a"); if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!href || href.startsWith("mailto:") || /^https?:/.test(href)) return;
    e.preventDefault(); closeMenu(); closeSheet();
    if (href.startsWith("#")) { scrollToHash(href); return; }
    if (href.startsWith("/#")) { sessionStorage.setItem("obsidian_anchor", href.slice(1)); navigate("/"); return; }
    if (href.startsWith("/api/")) return;
    if (a.classList.contains("bscu-prompt")) { setPendingPrompt((a.querySelector("span")?.textContent || "").replace(/^“|”$/g, "")); navigate(opts.authed ? "/app" : "/register"); return; }
    navigate(href);
  });

  /* reveal on scroll */
  const seenIO = (cls: string, threshold: number) => {
    const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { en.target.classList.add(cls); io.unobserve(en.target); } }), { threshold });
    off.push(() => io.disconnect()); return io;
  };
  const rev = seenIO("svt-in", 0.12); root.querySelectorAll(".svt-reveal").forEach((el) => rev.observe(el));
  const rise = seenIO("svt-seen", 0.35); root.querySelectorAll(".svt-rise").forEach((el) => rise.observe(el));
  if (!matchMedia("(max-width: 767px)").matches) {
    const dash = seenIO("bsdb-skal--vaxt", 0.12); root.querySelectorAll(".bsdb-skal").forEach((el) => dash.observe(el));
  }

  /* dashboard mock scales to fit on phones */
  const skal = root.querySelector<HTMLElement>(".bsdb-skal"), db = skal?.querySelector<HTMLElement>(".bsdb");
  if (skal && db) {
    const mq = matchMedia("(max-width: 767px)");
    const fit = () => {
      if (!mq.matches) { skal.style.height = ""; skal.style.transform = ""; db.style.removeProperty("--bsdb-k"); return; }
      skal.classList.remove("bsdb-skal--vaxt"); skal.style.transform = "none";
      const k = skal.clientWidth / 1294; db.style.setProperty("--bsdb-k", String(k));
      skal.style.height = `${Math.round(db.offsetHeight * k)}px`;
    };
    const ro = new ResizeObserver(fit); ro.observe(skal); off.push(() => ro.disconnect()); on(mq, "change", fit); fit();
  }

  /* word-by-word headlines */
  const play = (group: Element) => {
    const ws = [...group.querySelectorAll<HTMLElement>(".svt-w")];
    if (!ws.length || ws[0].classList.contains("svt-w-go") || ws[0].classList.contains("svt-w-done")) return;
    if (reduced) { ws.forEach((w) => w.classList.add("svt-w-done")); return; }
    ws.forEach((w) => w.classList.add("svt-w-go"));
    const last = parseFloat(ws[ws.length - 1].style.animationDelay) || 0;
    setTimeout(() => ws.forEach((w) => { w.classList.remove("svt-w-go"); w.classList.add("svt-w-done"); }), (last + 0.7) * 1000 + 50);
  };
  const wordIO = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { play(en.target); wordIO.unobserve(en.target); } }), { threshold: 0.35 });
  off.push(() => wordIO.disconnect());
  root.querySelectorAll("span[aria-label]").forEach((g) => { if (g.querySelector(":scope > .svt-w") && !g.closest(".bscb-line")) wordIO.observe(g); });

  /* benefits: each line lights up as it crosses the middle of the screen */
  const lines = [...root.querySelectorAll(".bscb-line")];
  if (lines.length) {
    const upTo = (i: number) => lines.slice(0, i + 1).forEach((l) => l.querySelectorAll("span[aria-label]").forEach(play));
    lines.forEach((l, i) => { const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { upTo(i); io.disconnect(); } }, { rootMargin: "-50% 0px -50% 0px" }); io.observe(l); off.push(() => io.disconnect()); });
    const sec = lines[0].closest(".bscb");
    if (sec && matchMedia("(max-width: 1023px)").matches) { const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { upTo(lines.length - 1); io.disconnect(); } }, { rootMargin: "-15% 0px -15% 0px" }); io.observe(sec); off.push(() => io.disconnect()); }
  }

  /* "Read more" folds */
  root.querySelectorAll<HTMLButtonElement>('button[aria-controls^="svt-points-"]').forEach((b) => on(b, "click", () => {
    const fold = document.getElementById(b.getAttribute("aria-controls")!); if (!fold) return;
    const open = fold.classList.toggle("bsc-feat-fold--open");
    b.setAttribute("aria-expanded", String(open)); b.textContent = open ? "Show less" : "Read more";
  }));

  /* FAQ accordion (one open at a time) */
  root.querySelectorAll<HTMLElement>(".bscq-list").forEach((list) => {
    const btns = [...list.querySelectorAll<HTMLButtonElement>(".bscq-q button")];
    btns.forEach((b) => on(b, "click", () => {
      const was = b.getAttribute("aria-expanded") === "true";
      btns.forEach((x) => { x.setAttribute("aria-expanded", "false"); document.getElementById(x.getAttribute("aria-controls")!)?.classList.remove("bscq-fold--open"); });
      if (!was) { b.setAttribute("aria-expanded", "true"); document.getElementById(b.getAttribute("aria-controls")!)?.classList.add("bscq-fold--open"); }
    }));
  });

  return () => { closeMenu(); closeSheet(); off.forEach((f) => f()); };
}
