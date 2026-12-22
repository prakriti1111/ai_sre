import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { Icon, Spinner } from "../components/ui.jsx";
import { useTheme } from "../theme.js";



function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.92l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.94H1.28v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 0 1 4.9 12c0-.8.14-1.57.39-2.29v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4.01-3.1z" />
      <path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.43-3.43C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4.01 3.1C6.23 6.86 8.88 4.75 12 4.75z" />
    </svg>
  );
}

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const input =
  "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder-slate-400 outline-none transition focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:border-indigo-400";
const label = "block text-xs font-semibold text-slate-600 dark:text-slate-400";

export default function Login({ onAuth }) {
  const [theme, toggleTheme] = useTheme();
  const [mode, setMode] = useState("login");
  const [providers, setProviders] = useState({ google: false, registration: true });
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.providers().then(setProviders, () => {});
    const q = new URLSearchParams(window.location.search);
    if (q.get("auth_error")) {
      setError(q.get("auth_error"));
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    }
  }, []);

  const register = mode === "register";

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    if (!EMAIL_OK.test(email.trim())) return setError("Enter a valid email address.");
    if (!password) return setError("Enter your password.");
    if (register && password.length < 8) return setError("Password must be at least 8 characters.");
    setBusy(true);
    try {
      const user = register ? await api.register(email.trim(), password, name.trim()) : await api.login(email.trim(), password);
      onAuth(user);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="auth-root grid min-h-screen grid-cols-1 bg-slate-50 font-sans text-slate-900 dark:bg-[#0a0e16] dark:text-slate-100 lg:grid-cols-2">
      {/* brand panel */}
      <aside className="relative hidden flex-col justify-center gap-6 overflow-hidden border-r border-slate-200 bg-gradient-to-br from-indigo-600 via-indigo-700 to-slate-900 p-14 text-white dark:border-slate-800 dark:from-[#171e3a] dark:via-[#10162b] dark:to-[#0a0e16] lg:flex">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-indigo-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-white/15 ring-1 ring-white/25"><Icon name="logo" size={20} stroke={2.4} /></div>
          <div>
            <div className="text-lg font-bold leading-tight">AI SRE Agent</div>
            <div className="text-xs text-indigo-200">root-cause investigation</div>
          </div>
        </div>
        <h2 className="relative text-4xl font-extrabold leading-tight tracking-tight">Find the cause,<br />not just the symptom.</h2>
        <ul className="relative grid gap-3 text-sm text-indigo-100">
          {["Watch an agent investigate an incident, tool call by tool call", "Explore traces, logs and service maps", "Score the agent against a hidden answer key"].map((t) => (
            <li key={t} className="flex items-center gap-2.5"><span className="text-emerald-300"><Icon name="check" size={16} /></span>{t}</li>
          ))}
        </ul>
      </aside>

      {/* form panel */}
      <main className="relative grid place-items-center px-4 py-10">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="Toggle light/dark theme"
          title="Toggle theme"
          className="absolute right-4 top-4 grid h-9 w-9 cursor-pointer place-items-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} />
        </button>

        <form onSubmit={submit} noValidate className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-xl shadow-slate-900/5 dark:border-slate-800 dark:bg-[#121826] dark:shadow-black/40 sm:p-8">
          <div className="mb-5 flex items-center gap-2.5 lg:hidden">
            <div className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-white"><Icon name="logo" size={16} stroke={2.4} /></div>
            <span className="font-bold">AI SRE Agent</span>
          </div>
          <h2 className="m-0 text-2xl font-bold tracking-tight">{register ? "Create your account" : "Welcome back"}</h2>
          <p className="mb-5 mt-1 text-sm text-slate-500 dark:text-slate-400">
            {register ? "The first account on a new install becomes the admin." : "Sign in to your workspace."}
          </p>

          {providers.google && (
            <>
              <a href="/api/auth/google/login" className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 no-underline transition hover:bg-slate-50 dark:border-slate-600 dark:hover:bg-slate-100">
                <GoogleG /> Continue with Google
              </a>
              <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
                <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />or<span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
              </div>
            </>
          )}

          <div className="grid gap-4">
            {register && (
              <label className={label}>
                <span className="mb-1.5 block">Name <span className="font-normal text-slate-400">(optional)</span></span>
                <input className={input} type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </label>
            )}
            <label className={label}>
              <span className="mb-1.5 block">Email</span>
              <input className={input} type="email" autoComplete="email" inputMode="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            </label>
            <label className={label}>
              <span className="mb-1.5 block">Password</span>
              <div className="relative">
                <input className={`${input} pr-11`} type={show ? "text" : "password"} autoComplete={register ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={register ? "at least 8 characters" : "your password"} maxLength={128} />
                <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                  <Icon name="eye" size={16} />
                </button>
              </div>
            </label>
          </div>

          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </div>
          )}

          <button type="submit" disabled={busy} className="mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-0 bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60">
            {busy && <Spinner />} {register ? "Create account" : "Sign in"}
          </button>

          {(providers.registration || register) ? (
            <p className="mb-0 mt-5 text-center text-sm text-slate-500 dark:text-slate-400">
              {register ? "Already have an account?" : "New here?"}{" "}
              <button type="button" onClick={() => { setMode(register ? "login" : "register"); setError(null); }} className="cursor-pointer border-0 bg-transparent p-0 font-semibold text-indigo-600 hover:underline dark:text-indigo-400">
                {register ? "Sign in" : "Create an account"}
              </button>
            </p>
          ) : (
            <p className="mb-0 mt-5 text-center text-sm text-slate-500 dark:text-slate-400">Registration is closed on this server.</p>
          )}
        </form>
      </main>
    </div>
  );
}
