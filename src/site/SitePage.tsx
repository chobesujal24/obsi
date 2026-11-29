import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import pagesJson from "./pages.json";
import { hydrate, syncAuth } from "./hydrate";
import { navigate } from "../lib/router";
import { login, register, userExists, updateUser, useUser } from "../lib/store";

export const PAGES = pagesJson as Record<string, { title: string; html: string }>;
const WRAP = { display: "contents" } as const;

/* A public page: the original prerendered markup, brought to life by hydrate(). */
export function SitePage({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const authed = !!useUser();
  // React re-applies innerHTML whenever this object's identity changes, so keep it stable.
  const inner = useMemo(() => ({ __html: PAGES[name].html }), [name]);
  // Mount WebGL Universe / smooth scroll once per page key; sync authed state separately to avoid destroying WebGL.
  useLayoutEffect(() => hydrate(ref.current!, { home: name === "home", authed }), [name]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => syncAuth(ref.current!, authed), [authed]);
  return <div ref={ref} style={WRAP} dangerouslySetInnerHTML={inner} />;
}

/* Auth pages share the original shell (nav + legal footer); the form is rendered into its <main>. */
function AuthShell({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  const inner = useMemo(() => ({ __html: PAGES.register.html.replace(/(<main[^>]*class="bsc bsci-gate"[^>]*>)[\s\S]*?(<\/main>)/, "$1$2") }), []);
  useLayoutEffect(() => { const off = hydrate(ref.current!, { home: false, authed: false }); setSlot(ref.current!.querySelector(".bsci-gate")); return off; }, []);
  return (<><div ref={ref} style={WRAP} dangerouslySetInnerHTML={inner} />{slot && createPortal(children, slot)}</>);
}
function Field({
  id, type, label, value, onChange, error, autoComplete, required = true, inputMode, spellCheck, autoCapitalize, autoCorrect, enterKeyHint, minLength,
}: {
  id: string;
  type: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | null;
  autoComplete?: string;
  required?: boolean;
  inputMode?: "text" | "email";
  spellCheck?: boolean;
  autoCapitalize?: "none" | "off";
  autoCorrect?: "off";
  enterKeyHint?: "next" | "done";
  minLength?: number;
}) {
  const errId = error ? `${id}-error` : undefined;
  return (
    <div className="bsc-field">
      <input
        id={id}
        name={id}
        type={type}
        autoComplete={autoComplete}
        inputMode={inputMode}
        spellCheck={spellCheck}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        enterKeyHint={enterKeyHint}
        minLength={minLength}
        required={required}
        className={"bsc-field-in" + (error ? " bsc-field-bad" : "")}
        placeholder=" "
        aria-invalid={error ? "true" : "false"}
        aria-describedby={errId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <label className="bsc-field-lbl" htmlFor={id}>{label}</label>
      {error && <span id={errId} className="bsc-field-err">{error}</span>}
    </div>
  );
}
function focusFirstInvalid(form: HTMLFormElement | null) {
  if (!form) return;
  requestAnimationFrame(() => {
    const bad = form.querySelector<HTMLElement>('[aria-invalid="true"]');
    bad?.focus();
  });
}
function Card({ title, sub, onSubmit, children }: { title: string; sub?: string; onSubmit?: (e: FormEvent<HTMLFormElement>) => void; children: ReactNode }) {
  const head = <div className="bsci-auth-head"><h1>{title}</h1>{sub && <p className="bsc-body-16 bsci-auth-sub">{sub}</p>}</div>;
  return onSubmit
    ? <form className="bsci-auth bsc-dialog-glass" noValidate onSubmit={onSubmit}>{head}{children}</form>
    : <div className="bsci-auth bsc-dialog-glass">{head}{children}</div>;
}
const go = (to: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(to); };

export function Login() {
  const [id, setId] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [touched, setTouched] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setTouched(true);
    if (!id.trim() || !pw) { focusFirstInvalid(e.currentTarget); return; }
    setBusy(true); setErr(""); const r = await login(id, pw); setBusy(false); if (r) setErr(r); else navigate("/app");
  };
  return (
    <AuthShell>
      <Card title="Welcome back" sub="Sign in to continue to ϑbsidian." onSubmit={submit}>
        {err && <div className="bsci-msg" role="alert">{err}</div>}
        <Field id="identifier" type="text" label="Email or username" autoComplete="username" spellCheck={false} autoCapitalize="none" autoCorrect="off" enterKeyHint="next" value={id} onChange={setId} error={touched && !id.trim() ? "Enter your email or username." : null} />
        <Field id="password" type="password" label="Password" autoComplete="current-password" enterKeyHint="done" value={pw} onChange={setPw} error={touched && !pw ? "Enter your password." : null} />
        <button className="bsc-btn bsc-btn--light bsci-submit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <div className="bsci-links"><a href="#/register" onClick={go("/register")}>Create an account</a> <a href="#/forgot" onClick={go("/forgot")}>Forgot password?</a></div>
      </Card>
    </AuthShell>
  );
}
export function Register() {
  const [email, setEmail] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [touched, setTouched] = useState(false);
  const emailErr = touched && !/^\S+@\S+\.\S+$/.test(email.trim()) ? "Enter a valid email address." : null;
  const pwErr = touched && pw.length < 8 ? "Use at least 8 characters." : null;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setTouched(true);
    if (!/^\S+@\S+\.\S+$/.test(email.trim()) || pw.length < 8) { focusFirstInvalid(e.currentTarget); return; }
    setBusy(true); setErr(""); const r = await register(email, pw); setBusy(false); if (r) setErr(r); else navigate("/app");
  };
  return (
    <AuthShell>
      <Card title="Create your account" sub="Start building with ϑbsidian in seconds." onSubmit={submit}>
        {err && <div className="bsci-msg" role="alert">{err}</div>}
        <Field id="email" type="email" label="Email" inputMode="email" autoComplete="email" spellCheck={false} autoCapitalize="none" autoCorrect="off" enterKeyHint="next" value={email} onChange={setEmail} error={emailErr} />
        <Field id="password" type="password" label="Password" autoComplete="new-password" minLength={8} enterKeyHint="done" value={pw} onChange={setPw} error={pwErr} />
        <button className="bsc-btn bsc-btn--light bsci-submit" type="submit" disabled={busy}>{busy ? "Creating account…" : "Create account"}</button>
        <div className="bsci-links"><a href="#/login" onClick={go("/login")}>I already have an account</a></div>
      </Card>
    </AuthShell>
  );
}
export function Forgot() {
  const [email, setEmail] = useState(""); const [sent, setSent] = useState(false); const [touched, setTouched] = useState(false);
  if (sent) return (
    <AuthShell><Card title="Check your inbox" sub={`If an account exists for ${email}, a password reset link is on its way.`}>
      {userExists(email) && <div className="bsci-msg bsci-msg--ok" role="status">This clone has no mail server: <a href={"#/reset?email=" + encodeURIComponent(email)} onClick={go("/reset?email=" + encodeURIComponent(email))} style={{ textDecoration: "underline" }}>open the reset link here</a>.</div>}
      <a className="bsc-btn bsc-btn--light bsci-submit" href="#/login" onClick={go("/login")}>Back to sign in</a>
    </Card></AuthShell>
  );
  return (
    <AuthShell>
      <Card title="Forgot your password?" sub="Enter your email and we'll send you a reset link." onSubmit={(e) => { e.preventDefault(); setTouched(true); if (/^\S+@\S+\.\S+$/.test(email.trim())) setSent(true); else focusFirstInvalid(e.currentTarget); }}>
        <Field id="email" type="email" label="Email" inputMode="email" autoComplete="email" spellCheck={false} autoCapitalize="none" autoCorrect="off" enterKeyHint="done" value={email} onChange={setEmail} error={touched && !/^\S+@\S+\.\S+$/.test(email.trim()) ? "Enter a valid email address." : null} />
        <button className="bsc-btn bsc-btn--light bsci-submit" type="submit">Send reset link</button>
        <div className="bsci-links"><a href="#/login" onClick={go("/login")}>Back to sign in</a></div>
      </Card>
    </AuthShell>
  );
}
export function Reset() {
  const email = new URLSearchParams(window.location.hash.split("?")[1] || "").get("email") || "";
  const [pw, setPw] = useState(""); const [pw2, setPw2] = useState(""); const [err, setErr] = useState(""); const [done, setDone] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr("");
    if (pw.length < 8) return setErr("Use at least 8 characters.");
    if (pw !== pw2) return setErr("Passwords do not match.");
    if (!userExists(email)) return setErr("This reset link is invalid or has expired.");
    const { resetPassword } = await import("../lib/store"); await resetPassword(email, pw); setDone(true);
  };
  if (done) return <AuthShell><Card title="Password updated" sub="You can now sign in with your new password."><a className="bsc-btn bsc-btn--light bsci-submit" href="#/login" onClick={go("/login")}>Go to sign in</a></Card></AuthShell>;
  return (
    <AuthShell>
      <Card title="Choose a new password" sub={email ? `For ${email}.` : undefined} onSubmit={submit}>
        {err && <div className="bsci-msg" role="alert">{err}</div>}
        <Field id="password" type="password" label="New password" autoComplete="new-password" minLength={8} enterKeyHint="next" value={pw} onChange={setPw} />
        <Field id="confirm" type="password" label="Confirm password" autoComplete="new-password" minLength={8} enterKeyHint="done" value={pw2} onChange={setPw2} />
        <button className="bsc-btn bsc-btn--light bsci-submit" type="submit">Update password</button>
        <div className="bsci-links"><a href="#/login" onClick={go("/login")}>Back to sign in</a></div>
      </Card>
    </AuthShell>
  );
}
export function Verify() {
  const user = useUser();
  const [state, setState] = useState<"ok" | "fail">(() => (user ? "ok" : "fail"));
  useLayoutEffect(() => {
    if (user && !user.verified) updateUser({ verified: true });
    setState(user ? "ok" : "fail");
  }, [user]);
  return (
    <AuthShell>
      <Card title={state === "ok" ? "Email verified" : "Verification failed"} sub={state === "ok" ? "Your account is ready and your monthly allowance is unlocked." : "This link is invalid or has expired. Sign in and request a new one."}>
        <a className="bsc-btn bsc-btn--light bsci-submit" href="#/app" onClick={go("/app")}>Go to ϑbsidian</a>
        <div className="bsci-links"><a href="#/login" onClick={go("/login")}>Back to sign in</a></div>
      </Card>
    </AuthShell>
  );
}
