import { useEffect } from "react";
import { usePath, navigate } from "./lib/router";
import { useUser } from "./lib/store";
import { SitePage, PAGES, Login, Register, Forgot, Reset, Verify } from "./site/SitePage";
import AppPage from "./app/AppPage";
import Account from "./app/Account";

const TITLES: Record<string, string> = {
  "/login": "Sign in · ϑbsidian (Obsidian AI)", "/forgot": "Reset password · ϑbsidian", "/reset": "Reset password · ϑbsidian",
  "/verify": "Verify email · ϑbsidian", "/app": "ϑbsidian", "/account": "Settings · ϑbsidian",
};
const PROTECTED = new Set(["/app", "/account"]);

export default function App() {
  const path = usePath().replace(/\/+$/, "") || "/";
  const user = useUser();
  const pageName = path === "/" ? "home" : path.slice(1);
  const isSite = pageName !== "register" && !!PAGES[pageName];

  useEffect(() => { document.title = isSite || pageName === "register" ? PAGES[pageName].title : TITLES[path] || "ϑbsidian"; }, [path, isSite, pageName]);
  useEffect(() => {
    if (PROTECTED.has(path) && !user) navigate("/login");
    if ((path === "/login" || path === "/register") && user) navigate("/app");
  }, [path, user]);

  if (isSite) return <SitePage key={pageName} name={pageName} />;
  switch (path) {
    case "/login": return user ? null : <Login key="login" />;
    case "/register": return user ? null : <Register key="register" />;
    case "/forgot": return <Forgot key="forgot" />;
    case "/reset": return <Reset key="reset" />;
    case "/verify": return <Verify key="verify" />;
    case "/app": return user ? <AppPage key={user.email} user={user} /> : null;
    case "/account": return user ? <Account key={user.email} user={user} /> : null;
    default: return <SitePage key="home" name="home" />;
  }
}
