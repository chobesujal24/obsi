import { useEffect, useState, type ReactNode, type MouseEvent } from "react";

export function getPath(): string {
  const h = window.location.hash.replace(/^#/, "");
  if (!h.startsWith("/")) return "/";
  return h.split("?")[0] || "/";
}

export function usePath(): string {
  const [path, setPath] = useState(getPath());
  useEffect(() => {
    const on = () => {
      setPath(getPath());
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return path;
}

export function navigate(to: string) {
  window.location.hash = "#" + to;
}

export function Link({ to, children, className, onClick, style, title }: { to: string; children: ReactNode; className?: string; onClick?: (e: MouseEvent) => void; style?: React.CSSProperties; title?: string }) {
  return (
    <a href={"#" + to} className={className} onClick={onClick} style={style} title={title}>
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
