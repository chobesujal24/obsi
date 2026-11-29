import Lenis from "lenis";
import { navigate } from "../lib/router";
import { setPendingPrompt } from "../lib/store";
import { mountUniverse } from "./Universe";
import { LOGO_MARK_SVG } from "../lib/brand";

/* Client behaviour for marketing pages: nav disclosures/sheet, smooth scroll,
   hero prompt dock, workspace tabs, scroll reveals, folds, and FAQ until-found. */

export const USE_CASE_NAV: [string, string][] = [
  ["Presentations", "/ai-presentation-maker"],
  ["Spreadsheets", "/ai-spreadsheet-generator"],
  ["Documents", "/ai-document-writer"],
  ["Websites & apps", "/ai-website-builder"],
  ["Data analysis", "/ai-data-analysis"],
  ["Images", "/ai-image-generator"],
  ["Coding agent", "/ai-coding-agent"],
];

const ARROW_DARK =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="12" fill="#000"/><path d="M9 15l6-6M10 9h5v5" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  );

function navCta(authed: boolean) {
  return authed
    ? { label: "Open app", href: "#/app" }
    : { label: "Log in / Sign up", href: "#/login" };
}

/** Updates auth-dependent navigation CTAs and dataset flag without remounting WebGL. */
export function syncAuth(root: HTMLElement | null, authed: boolean): void {
  if (!root) return;
  root.dataset.authed = authed ? "1" : "0";
  const cta = navCta(authed);
  const ctaA = root.querySelector<HTMLAnchorElement>(".bscnav-cta-pad a");
  if (ctaA) {
    if (ctaA.firstChild && ctaA.firstChild.nodeType === Node.TEXT_NODE) {
      ctaA.firstChild.textContent = cta.label;
    }
    ctaA.setAttribute("href", cta.href);
  }
  const mcta = root.querySelector<HTMLAnchorElement>(".bscnav-mcta");
  if (mcta) {
    if (mcta.firstChild && mcta.firstChild.nodeType === Node.TEXT_NODE) {
      mcta.firstChild.textContent = cta.label;
    }
    mcta.setAttribute("href", cta.href);
  }
}

export function hydrate(root: HTMLElement, opts: { home: boolean; authed: boolean }): () => void {
  const off: (() => void)[] = [];
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  };
  const on = <T extends EventTarget>(
    el: T,
    ev: string,
    fn: (e: Event) => void,
    o?: AddEventListenerOptions
  ) => {
    el.addEventListener(ev, fn, o);
    off.push(() => el.removeEventListener(ev, fn, o));
  };

  root.dataset.authed = opts.authed ? "1" : "0";
  const isAuthed = () => root.dataset.authed === "1";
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
        off.push(() => {
          unmount();
          bg.remove();
        });
      } else {
        bg.className = "svt-still";
        page.insertBefore(bg, page.firstChild);
        off.push(() => bg.remove());
      }
    }
  }

  /* smooth scrolling (Lenis) */
  let lenis: Lenis | null = null;
  if (!reduced) {
    lenis = new Lenis({ lerp: 0.05, smoothWheel: true, syncTouch: false });
    let raf = 0;
    const loop = (t: number) => {
      lenis!.raf(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    off.push(() => {
      cancelAnimationFrame(raf);
      lenis!.destroy();
    });
  }
  const ease = (e: number) => (e === 1 ? 1 : 1 - 2 ** (-10 * e));
  const scrollToHash = (h: string) => {
    if (!h.startsWith("#")) return false;
    const t = h === "#top" ? null : document.getElementById(h.slice(1));
    if (h !== "#top" && !t) return false;
    const offset = h === "#main-content" ? 0 : -112;
    if (lenis) lenis.scrollTo(t ?? 0, { offset: t ? offset : 0, duration: 1.1, easing: ease, force: true });
    else scrollTo({ top: t ? Math.max(0, t.getBoundingClientRect().top + scrollY + offset) : 0, behavior: reduced ? "auto" : "smooth" });
    if (h === "#main-content" && t) {
      t.focus({ preventScroll: true });
    }
    return true;
  };

  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  window.scrollTo(0, 0);
  const pendingAnchor = sessionStorage.getItem("obsidian_anchor");
  if (pendingAnchor && opts.home) {
    sessionStorage.removeItem("obsidian_anchor");
    later(() => scrollToHash(pendingAnchor), 220);
  }

  /* nav */
  const nav = root.querySelector<HTMLElement>(".bscnav");
  const contentEl = root.querySelector<HTMLElement>(".svt-content");
  const anchor = (h: string) => (opts.home ? h : "/" + h);
  let menu: HTMLElement | null = null;
  let sheet: HTMLElement | null = null;
  const menuBtn = nav?.querySelector<HTMLButtonElement>(
    'button[aria-controls="bscnav-usecases"], button[aria-haspopup]'
  );
  const burger = nav?.querySelector<HTMLButtonElement>(".bscnav-burger");

  const closeMenu = (restoreFocus = false) => {
    if (!menu) return;
    menu.remove();
    menu = null;
    menuBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus) menuBtn?.focus();
  };

  const closeSheet = (restoreFocus = false) => {
    if (!sheet) return;
    sheet.remove();
    sheet = null;
    if (contentEl) contentEl.inert = false;
    burger?.setAttribute("aria-expanded", "false");
    lenis?.start();
    if (restoreFocus) burger?.focus();
  };

  if (nav) {
    const mark = nav.querySelector<SVGElement>(".bscnav-mark");
    if (mark && !mark.querySelector("ellipse")) {
      mark.outerHTML = LOGO_MARK_SVG.replace("<svg ", '<svg class="bscnav-mark" ');
    }
    syncAuth(root, opts.authed);

    if (menuBtn) {
      menuBtn.removeAttribute("aria-haspopup");
      menuBtn.setAttribute("aria-controls", "bscnav-usecases");
      const menuWrap = menuBtn.parentElement;
      on(menuBtn, "click", () => {
        if (menu) return closeMenu();
        menu = document.createElement("div");
        menu.id = "bscnav-usecases";
        menu.className = "bscnav-menu";
        for (const [t, h] of USE_CASE_NAV) {
          const a = document.createElement("a");
          a.setAttribute("href", "#" + h);
          a.textContent = t;
          menu.appendChild(a);
        }
        menuWrap!.appendChild(menu);
        menuBtn.setAttribute("aria-expanded", "true");
      });
      if (menuWrap) {
        on(menuWrap, "focusout", (e) => {
          const next = (e as FocusEvent).relatedTarget as Node | null;
          if (menu && next && !menuWrap.contains(next)) closeMenu(false);
        });
      }
    }

    on(document, "pointerdown", (e) => {
      if (menu && !menuBtn?.parentElement?.contains(e.target as Node)) closeMenu(false);
    });
    on(document, "keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        if (menu) closeMenu(true);
        if (sheet) closeSheet(true);
      }
    });

    if (burger) {
      on(burger, "click", () => {
        if (sheet) return closeSheet(true);
        const cta = navCta(isAuthed());
        sheet = document.createElement("div");
        sheet.className = "bscnav-sheet";
        sheet.setAttribute("role", "dialog");
        sheet.setAttribute("aria-modal", "true");
        sheet.setAttribute("aria-label", "Site navigation");

        const link = (label: string, href: string, sub = false) => {
          const a = document.createElement("a");
          a.className = "bscnav-mlink" + (sub ? " bscnav-mlink--sub" : "");
          a.setAttribute("href", href);
          a.textContent = label;
          return a;
        };

        sheet.appendChild(link("Platform", anchor("#platform")));
        sheet.appendChild(link("AI agents", anchor("#ai-agents")));

        const wrap = document.createElement("div");
        const tg = document.createElement("button");
        tg.type = "button";
        tg.className = "bscnav-mtoggle";
        tg.setAttribute("aria-expanded", "false");
        tg.setAttribute("aria-controls", "bscnav-mobile-usecases");
        tg.innerHTML =
          'Use cases <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
        const subBox = document.createElement("div");
        subBox.id = "bscnav-mobile-usecases";
        subBox.hidden = true;
        for (const [t, h] of USE_CASE_NAV) subBox.appendChild(link(t, "#" + h, true));
        wrap.appendChild(tg);
        wrap.appendChild(subBox);
        tg.addEventListener("click", () => {
          const open = tg.getAttribute("aria-expanded") === "true";
          tg.setAttribute("aria-expanded", String(!open));
          subBox.hidden = open;
        });
        sheet.appendChild(wrap);
        sheet.appendChild(link("Pricing", "#/pricing"));

        const c = document.createElement("a");
        c.className = "bsc-pill bsc-pill--light bscnav-mcta";
        c.setAttribute("href", cta.href);
        c.textContent = cta.label;
        const im = document.createElement("img");
        im.src = ARROW_DARK;
        im.alt = "";
        const real = nav.querySelector<HTMLImageElement>(".bscnav-cta-pad img");
        if (real) im.src = real.src;
        c.appendChild(im);
        sheet.appendChild(c);

        nav.appendChild(sheet);
        if (contentEl) contentEl.inert = true;
        burger.setAttribute("aria-expanded", "true");
        lenis?.stop();
        requestAnimationFrame(() => sheet?.querySelector<HTMLElement>("a, button")?.focus());
      });
    }
  }

  /* prompt handoff helper */
  const sendPromptToApp = (promptText: string) => {
    const clean = promptText.trim();
    if (!clean) return;
    setPendingPrompt(clean);
    navigate(isAuthed() ? "/app" : "/register");
  };

  /* hero prompt bar + cycling animated placeholder */
  const heroForm = root.querySelector<HTMLFormElement>("#bsho-hero-form");
  const heroInput = root.querySelector<HTMLInputElement>("#bsho-hero-input");
  if (heroForm && heroInput) {
    on(heroForm, "submit", (e) => {
      e.preventDefault();
      const val = heroInput.value.trim();
      if (!val) {
        heroInput.focus();
        return;
      }
      sendPromptToApp(val);
    });

    if (!reduced) {
      const heroPrompts = [
        "Build a 10-slide board deck with notes…",
        "Analyze retention.csv in Python…",
        "Build a 2027 budget with live formulas…",
        "Create a dark-mode mortgage calculator…",
        "Research 2026 AI trends with sources…",
      ];
      let pIdx = 0;
      let charIdx = heroPrompts[0].length;
      let phase: "hold" | "erase" | "type" = "hold";
      let cycleTimer = 0;

      const clearCycle = () => {
        if (cycleTimer) {
          clearTimeout(cycleTimer);
          timers.delete(cycleTimer);
          cycleTimer = 0;
        }
      };
      const canAnimatePh = () =>
        !document.hidden &&
        document.activeElement !== heroInput &&
        heroInput.value.trim().length === 0;

      const stepPh = () => {
        cycleTimer = 0;
        if (!canAnimatePh()) return;
        const target = heroPrompts[pIdx];
        if (phase === "hold") {
          phase = "erase";
          cycleTimer = later(stepPh, 2300);
        } else if (phase === "erase") {
          if (charIdx > 0) {
            charIdx = Math.max(0, charIdx - 2);
            heroInput.placeholder = target.slice(0, charIdx);
            cycleTimer = later(stepPh, 16);
          } else {
            pIdx = (pIdx + 1) % heroPrompts.length;
            phase = "type";
            cycleTimer = later(stepPh, 260);
          }
        } else {
          if (charIdx < target.length) {
            charIdx++;
            heroInput.placeholder = target.slice(0, charIdx);
            cycleTimer = later(stepPh, 30);
          } else {
            phase = "hold";
            cycleTimer = later(stepPh, 120);
          }
        }
      };

      const startCycle = () => {
        clearCycle();
        if (!canAnimatePh()) return;
        cycleTimer = later(stepPh, 1800);
      };

      on(heroInput, "focus", () => {
        clearCycle();
        heroInput.placeholder = heroPrompts[pIdx];
      });
      on(heroInput, "blur", () => {
        if (!heroInput.value.trim()) {
          charIdx = heroPrompts[pIdx].length;
          heroInput.placeholder = heroPrompts[pIdx];
          phase = "hold";
          startCycle();
        }
      });
      on(document, "visibilitychange", () => {
        if (document.hidden) clearCycle();
        else startCycle();
      });
      startCycle();
    }
  }

  /* cursor spotlight for architectural grid cells & prompt ledger rows */
  if (!reduced && matchMedia("(hover: hover)").matches) {
    let activeSpot: HTMLElement | null = null;
    let spotRaf = 0;
    let lastClientX = 0;
    let lastClientY = 0;

    const flushSpot = () => {
      spotRaf = 0;
      if (!activeSpot) return;
      const r = activeSpot.getBoundingClientRect();
      activeSpot.style.setProperty("--mx", `${(lastClientX - r.left).toFixed(1)}px`);
      activeSpot.style.setProperty("--my", `${(lastClientY - r.top).toFixed(1)}px`);
    };

    on(
      root,
      "pointermove",
      (e) => {
        const pe = e as PointerEvent;
        if (pe.pointerType !== "mouse" && pe.pointerType !== "pen") return;
        const card = (pe.target as HTMLElement | null)?.closest<HTMLElement>(".bsho-arch-cell, .bsho-ledger-row");
        if (!card) {
          activeSpot = null;
          return;
        }
        activeSpot = card;
        lastClientX = pe.clientX;
        lastClientY = pe.clientY;
        if (!spotRaf) spotRaf = requestAnimationFrame(flushSpot);
      },
      { passive: true }
    );

    on(root, "pointerleave", () => {
      activeSpot = null;
      if (spotRaf) {
        cancelAnimationFrame(spotRaf);
        spotRaf = 0;
      }
    });

    off.push(() => {
      if (spotRaf) cancelAnimationFrame(spotRaf);
    });
  }

  /* links + prompt buttons: client-side navigation */
  on(root, "click", (e) => {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement;

    const promptBtn = target.closest<HTMLButtonElement>("button[data-prompt]");
    if (promptBtn) {
      const p = promptBtn.dataset.prompt || "";
      if (p.trim()) {
        e.preventDefault();
        sendPromptToApp(p);
      }
      return;
    }

    const a = target.closest("a");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!href || href.startsWith("mailto:") || /^https?:/.test(href)) return;
    e.preventDefault();
    closeMenu();
    closeSheet();
    if (a.classList.contains("bscu-prompt")) {
      sendPromptToApp((a.querySelector("span")?.textContent || "").replace(/^“|”$/g, ""));
      return;
    }
    if (href.startsWith("#/")) {
      const route = href.slice(1);
      if (route.startsWith("/#")) {
        sessionStorage.setItem("obsidian_anchor", route.slice(1));
        navigate("/");
        return;
      }
      navigate(route);
      return;
    }
    if (href.startsWith("#")) {
      scrollToHash(href);
      return;
    }
    if (href.startsWith("/#")) {
      sessionStorage.setItem("obsidian_anchor", href.slice(1));
      navigate("/");
      return;
    }
    if (href.startsWith("/api/")) return;
    navigate(href);
  });

  /* home workspace tabs + staged replay + interactive disclosures/previews */
  const tablist = root.querySelector<HTMLElement>(".bsho-tablist");
  const panelsWrap = root.querySelector<HTMLElement>(".bsho-stage-panels");
  if (tablist && panelsWrap) {
    const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const panels = [...panelsWrap.querySelectorAll<HTMLElement>('[role="tabpanel"]')];

    const replayWrap = (panel: HTMLElement) => {
      if (reduced) return;
      const wrap = panel.querySelector<HTMLElement>(".bsho-pane-wrap");
      if (!wrap) return;
      wrap.classList.remove("bsho-play");
      void wrap.offsetWidth;
      wrap.classList.add("bsho-play");
    };

    const activateTab = (tab: HTMLButtonElement, moveFocus = false, scrollTab = true) => {
      const wasActive = tab.getAttribute("aria-selected") === "true";
      for (const t of tabs) {
        const active = t === tab;
        t.setAttribute("aria-selected", String(active));
        t.tabIndex = active ? 0 : -1;
      }
      let activePanel: HTMLElement | null = null;
      for (const p of panels) {
        const match = p.getAttribute("aria-labelledby") === tab.id;
        if (match) {
          p.removeAttribute("hidden");
          activePanel = p;
        } else {
          p.setAttribute("hidden", "until-found");
        }
      }
      if (!wasActive && activePanel) {
        panelsWrap.classList.add("bsho-stage-in");
        replayWrap(activePanel);
      }
      if (moveFocus) tab.focus();
      if (scrollTab) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    };

    tabs.forEach((tab) => on(tab, "click", () => activateTab(tab, false, true)));

    on(tablist, "keydown", (e) => {
      const ke = e as KeyboardEvent;
      const cur = tabs.indexOf(document.activeElement as HTMLButtonElement);
      if (cur < 0) return;
      const rtl = getComputedStyle(tablist).direction === "rtl";
      const prevKey = rtl ? "ArrowRight" : "ArrowLeft";
      const nextKey = rtl ? "ArrowLeft" : "ArrowRight";
      let nextIdx = -1;
      if (ke.key === nextKey) nextIdx = (cur + 1) % tabs.length;
      else if (ke.key === prevKey) nextIdx = (cur - 1 + tabs.length) % tabs.length;
      else if (ke.key === "Home") nextIdx = 0;
      else if (ke.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx >= 0) {
        ke.preventDefault();
        activateTab(tabs[nextIdx], true, true);
      }
    });

    on(panelsWrap, "beforematch", (e) => {
      const panel = (e.target as HTMLElement).closest<HTMLElement>('[role="tabpanel"]');
      const tabId = panel?.getAttribute("aria-labelledby");
      const tab = tabs.find((t) => t.id === tabId);
      if (tab) activateTab(tab, false, true);
    });

    /* Interactive Thought / Tool disclosures, FileCard pulse, and Spreadsheet tabs */
    on(panelsWrap, "click", (e) => {
      const target = e.target as HTMLElement;

      const disc = target.closest<HTMLButtonElement>(".bsho-think-head, .bsho-tool-row");
      if (disc) {
        const open = disc.getAttribute("aria-expanded") !== "true";
        disc.setAttribute("aria-expanded", String(open));
        disc.closest(".bsho-think-blk, .bsho-tool")?.classList.toggle("open", open);
        const fold = document.getElementById(disc.getAttribute("aria-controls") || "");
        fold?.classList.toggle("shown", open);
        return;
      }

      const fileCard = target.closest<HTMLButtonElement>(".bsho-file-card");
      if (fileCard) {
        const preview = fileCard.closest(".bsho-pane-grid")?.querySelector<HTMLElement>(".bsho-fp");
        if (preview) {
          preview.classList.remove("bsho-fp--pulse");
          void preview.offsetWidth;
          preview.classList.add("bsho-fp--pulse");
          later(() => preview.classList.remove("bsho-fp--pulse"), 900);
          if (innerWidth < 860) preview.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
        }
        return;
      }

      const sheetBtn = target.closest<HTMLButtonElement>("[data-sheet-tab]");
      if (sheetBtn) {
        const key = sheetBtn.dataset.sheetTab;
        const fpView = sheetBtn.closest(".bsho-fp-view");
        if (!key || !fpView) return;
        fpView.querySelectorAll<HTMLButtonElement>("[data-sheet-tab]").forEach((b) => {
          const onSheet = b === sheetBtn;
          b.classList.toggle("active", onSheet);
          b.setAttribute("aria-pressed", String(onSheet));
        });
        fpView.querySelectorAll<HTMLElement>("[data-sheet-pane]").forEach((pane) => {
          const show = pane.dataset.sheetPane === key;
          pane.hidden = !show;
          if (show && !reduced) {
            const bars = pane.querySelector(".bsho-col-bars");
            if (bars) {
              bars.classList.remove("bsho-bars-play");
              void (bars as HTMLElement).offsetWidth;
              bars.classList.add("bsho-bars-play");
            }
          }
        });
      }
    });

    /* Interactive live rate-calculator.html preview inside Web Apps tab */
    const loanIn = panelsWrap.querySelector<HTMLInputElement>("#bsho-calc-loan");
    const rateIn = panelsWrap.querySelector<HTMLInputElement>("#bsho-calc-rate");
    const loanOut = panelsWrap.querySelector<HTMLElement>("#bsho-calc-loan-val");
    const rateOut = panelsWrap.querySelector<HTMLElement>("#bsho-calc-rate-val");
    const piOut = panelsWrap.querySelector<HTMLElement>("#bsho-calc-pi");
    const noteOut = panelsWrap.querySelector<HTMLElement>("#bsho-calc-note");
    const termBtns = [...panelsWrap.querySelectorAll<HTMLButtonElement>(".bsho-calc-term")];
    if (loanIn && rateIn && loanOut && rateOut && piOut && noteOut && termBtns.length) {
      let termYears = 30;
      const updateCalc = () => {
        const principal = Number(loanIn.value) || 362500;
        const apr = Number(rateIn.value) || 6.18;
        const r = apr / 100 / 12;
        const n = termYears * 12;
        const factor = Math.pow(1 + r, n);
        const monthly = r > 0 ? (principal * r * factor) / (factor - 1) : principal / n;
        loanOut.textContent = `$${(principal / 1000).toFixed(principal % 1000 === 0 ? 0 : 1)}k`;
        rateOut.textContent = `${apr.toFixed(2)}%`;
        piOut.textContent = `$${Math.round(monthly).toLocaleString("en-US")} / mo`;
        noteOut.textContent = `${apr.toFixed(2)}% · ${termYears}y fixed`;
      };
      on(loanIn, "input", updateCalc);
      on(rateIn, "input", updateCalc);
      termBtns.forEach((btn) =>
        on(btn, "click", () => {
          termYears = Number(btn.dataset.term) === 15 ? 15 : 30;
          termBtns.forEach((b) => {
            const onTerm = b === btn;
            b.classList.toggle("active", onTerm);
            b.setAttribute("aria-pressed", String(onTerm));
          });
          updateCalc();
        })
      );
      updateCalc();
    }
  }

  /* reveal on scroll (forgiving threshold + scroll sweep so jump-scrolls never leave content hidden) */
  const revealTargets: { el: Element; cls: string }[] = [];
  const markVisible = (el: Element, cls: string) => {
    el.classList.add(cls);
    if (cls === "bsho-stage-in" && !reduced) {
      el.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) .bsho-pane-wrap')?.classList.add("bsho-play");
    }
  };
  const seenIO = (cls: string, threshold: number, selector: string) => {
    const els = [...root.querySelectorAll(selector)];
    els.forEach((el) => revealTargets.push({ el, cls }));
    if (reduced) {
      els.forEach((el) => markVisible(el, cls));
      return null;
    }
    const io = new IntersectionObserver(
      (es) => {
        for (const en of es) {
          if (en.isIntersecting || en.boundingClientRect.top < innerHeight * 0.96) {
            markVisible(en.target, cls);
            io.unobserve(en.target);
          }
        }
      },
      { threshold, rootMargin: "0px 0px 80px 0px" }
    );
    els.forEach((el) => io.observe(el));
    off.push(() => io.disconnect());
    return io;
  };
  seenIO("svt-in", 0.02, ".svt-reveal");
  seenIO("bsho-in", 0.02, ".bsho-reveal");
  seenIO("bsho-stage-in", 0.06, ".bsho-stage-panels");
  seenIO("svt-seen", 0.15, ".svt-rise");

  if (!reduced && revealTargets.length) {
    let sweepRaf = 0;
    const sweep = () => {
      sweepRaf = 0;
      let remaining = 0;
      for (const item of revealTargets) {
        if (item.el.classList.contains(item.cls)) continue;
        if (item.el.getBoundingClientRect().top <= innerHeight * 0.96) {
          markVisible(item.el, item.cls);
        } else {
          remaining++;
        }
      }
      if (remaining === 0) window.removeEventListener("scroll", onScrollSweep);
    };
    const onScrollSweep = () => {
      if (!sweepRaf) sweepRaf = requestAnimationFrame(sweep);
    };
    window.addEventListener("scroll", onScrollSweep, { passive: true });
    sweep();
    off.push(() => {
      if (sweepRaf) cancelAnimationFrame(sweepRaf);
      window.removeEventListener("scroll", onScrollSweep);
    });
  }

  /* word-by-word headlines (subpages) */
  const play = (group: Element) => {
    const ws = [...group.querySelectorAll<HTMLElement>(".svt-w")];
    if (!ws.length || ws[0].classList.contains("svt-w-go") || ws[0].classList.contains("svt-w-done")) return;
    if (reduced) {
      ws.forEach((w) => {
        w.classList.remove("svt-w-go");
        w.classList.add("svt-w-done");
      });
      return;
    }
    ws.forEach((w) => w.classList.add("svt-w-go"));
    const last = parseFloat(ws[ws.length - 1].style.animationDelay) || 0;
    later(() => {
      ws.forEach((w) => {
        w.classList.remove("svt-w-go");
        w.classList.add("svt-w-done");
      });
    }, (last + 0.7) * 1000 + 50);
  };
  const wordGroups = [...root.querySelectorAll(".svt-words, span[aria-label]")].filter((g) =>
    g.querySelector(":scope > .svt-w")
  );
  if (wordGroups.length) {
    if (reduced) {
      wordGroups.forEach(play);
    } else {
      const wordIO = new IntersectionObserver(
        (es) =>
          es.forEach((en) => {
            if (en.isIntersecting || en.boundingClientRect.top < innerHeight * 0.96) {
              play(en.target);
              wordIO.unobserve(en.target);
            }
          }),
        { threshold: 0.1 }
      );
      off.push(() => wordIO.disconnect());
      wordGroups.forEach((g) => {
        if (!g.closest(".bscb-line")) wordIO.observe(g);
      });
    }
  }

  /* "Read more" folds (if present on any page) */
  root.querySelectorAll<HTMLButtonElement>('button[aria-controls^="svt-points-"]').forEach((b) =>
    on(b, "click", () => {
      const fold = document.getElementById(b.getAttribute("aria-controls")!);
      if (!fold) return;
      const open = fold.classList.toggle("bsc-feat-fold--open");
      if (open) fold.removeAttribute("hidden");
      else fold.setAttribute("hidden", "until-found");
      b.setAttribute("aria-expanded", String(open));
      b.textContent = open ? "Show less" : "Read more";
    })
  );

  /* FAQ accordion (one open at a time, with hidden="until-found" + beforematch) */
  root.querySelectorAll<HTMLElement>(".bscq-list").forEach((list) => {
    const btns = [...list.querySelectorAll<HTMLButtonElement>(".bscq-q button")];
    const closeFold = (btn: HTMLButtonElement) => {
      btn.setAttribute("aria-expanded", "false");
      const fold = document.getElementById(btn.getAttribute("aria-controls") || "");
      if (!fold) return;
      fold.classList.remove("bscq-fold--open");
      if (reduced) {
        fold.setAttribute("hidden", "until-found");
      } else {
        const done = () => {
          if (!fold.classList.contains("bscq-fold--open")) fold.setAttribute("hidden", "until-found");
        };
        fold.addEventListener("transitionend", done, { once: true });
        later(done, 380);
      }
    };
    const openFold = (btn: HTMLButtonElement) => {
      btn.setAttribute("aria-expanded", "true");
      const fold = document.getElementById(btn.getAttribute("aria-controls") || "");
      if (!fold) return;
      fold.removeAttribute("hidden");
      if (reduced) {
        fold.classList.add("bscq-fold--open");
      } else {
        requestAnimationFrame(() => fold.classList.add("bscq-fold--open"));
      }
    };

    btns.forEach((b) =>
      on(b, "click", () => {
        const was = b.getAttribute("aria-expanded") === "true";
        btns.forEach((x) => {
          if (x !== b && x.getAttribute("aria-expanded") === "true") closeFold(x);
        });
        if (was) closeFold(b);
        else openFold(b);
      })
    );

    on(list, "beforematch", (e) => {
      const fold = (e.target as HTMLElement).closest<HTMLElement>(".bscq-fold");
      if (!fold) return;
      const targetBtn = btns.find((x) => x.getAttribute("aria-controls") === fold.id);
      if (!targetBtn) return;
      btns.forEach((x) => {
        if (x !== targetBtn && x.getAttribute("aria-expanded") === "true") closeFold(x);
      });
      targetBtn.setAttribute("aria-expanded", "true");
      fold.removeAttribute("hidden");
      fold.classList.add("bscq-fold--open");
    });
  });

  return () => {
    timers.forEach((id) => clearTimeout(id));
    timers.clear();
    closeMenu(false);
    closeSheet(false);
    off.forEach((f) => f());
  };
}
