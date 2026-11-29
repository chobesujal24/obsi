import { useEffect, useRef, useState, type ReactNode, type MouseEvent } from "react";

export function getPath(): string {
  const h = window.location.hash.replace(/^#/, "");
  if (h.startsWith("/")) return h.split("?")[0] || "/";
  return window.location.pathname || "/";
}

export function getSearch(): string {
  const h = window.location.hash.replace(/^#/, "");
  if (h.startsWith("/")) {
    const qIdx = h.indexOf("?");
    return qIdx >= 0 ? h.slice(qIdx) : "";
  }
  return window.location.search || "";
}

export function usePath(): string {
  const [path, setPath] = useState(getPath());
  const prev = useRef(path);
  useEffect(() => {
    const on = () => {
      const next = getPath();
      setPath(next);
      if (next !== prev.current) {
        prev.current = next;
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
    };
    window.addEventListener("hashchange", on);
    window.addEventListener("popstate", on);
    return () => {
      window.removeEventListener("hashchange", on);
      window.removeEventListener("popstate", on);
    };
  }, []);
  return path;
}

export function navigate(to: string) {
  const dest = to.startsWith("/") ? to : "/" + to;
  window.location.hash = "#" + dest;
}

export function Link({ to, children, className, onClick, style, title }: { to: string; children: ReactNode; className?: string; onClick?: (e: MouseEvent) => void; style?: React.CSSProperties; title?: string }) {
  const dest = to.startsWith("/") ? to : "/" + to;
  return (
    <a href={"#" + dest} className={className} onClick={onClick} style={style} title={title}>
      {children}
    </a>
  );
}

export function scrollToId(id: string) {
  // when on home, scroll; otherwise go home then scroll
  const go = () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (getPath() !== "/") {
    navigate("/");
    setTimeout(go, 120);
  } else go();
}
