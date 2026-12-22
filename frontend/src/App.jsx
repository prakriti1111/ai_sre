import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import { Badge, Empty, ErrorBox, Icon, Skeleton, Spinner, ToastProvider, useAsync, useToast } from "./components/ui.jsx";
import { NewIncidentModal, SettingsModal } from "./components/Modals.jsx";
import Overview from "./pages/Overview.jsx";
import Traces from "./pages/Traces.jsx";
import Logs from "./pages/Logs.jsx";
import Investigate from "./pages/Investigate.jsx";
import Benchmark from "./pages/Benchmark.jsx";
import { fmtT, timeAgo } from "./utils.js";
import { useTheme } from "./theme.js";
import Login from "./pages/Login.jsx";


function parseHash() {
  const m = location.hash.match(/^#\/i\/(\d+)(?:\/(\w+))?/);
  if (m) return { page: "incident", id: Number(m[1]), tab: m[2] || "overview" };
  if (location.hash.startsWith("#/benchmark")) return { page: "benchmark" };
  return { page: "home" };
}
const go = (h) => {
  if (location.hash !== h) location.hash = h;
};

function useRoute() {
  const [r, setR] = useState(parseHash());
  useEffect(() => {
    const h = () => setR(parseHash());
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  return r;
}

const TABS = [
  ["overview", "Overview", "activity"],
  ["traces", "Traces", "list"],
  ["logs", "Logs", "file"],
  ["investigate", "Investigate", "spark"],
];

function Shell({ user, onLogout }) {
  const route = useRoute();
  const toast = useToast();
  const [theme, toggleTheme] = useTheme();
  const [navOpen, setNavOpen] = useState(false);
  const [modal, setModal] = useState(null); // 'settings' | 'new'
  const [config, setConfig] = useState(null);
  const [focusTrace, setFocusTrace] = useState(null);
  const list = useAsync(() => api.incidents(), []);
  const cfgLoad = useCallback(() => api.config().then(setConfig, () => {}), []);
  useEffect(() => { cfgLoad(); }, [cfgLoad]);

  const [seeding, setSeeding] = useState(false);
  const seedDemo = async () => {
    setSeeding(true);
    try {
      await api.demoIncidents();
      list.reload();
    } catch (e) { toast(e.message, "bad"); }
    setSeeding(false);
  };

  const incidents = list.data || [];
  const selId = route.page === "incident" ? route.id : null;

  // land on the newest incident by default
  useEffect(() => {
    if (route.page === "home" && incidents.length) go(`#/i/${incidents[0].id}/overview`);
  }, [route.page, incidents]);

  // a deleted/unknown incident id in the URL falls back to the list
  const known = selId == null || list.loading || incidents.some((i) => i.id === selId);
  useEffect(() => {
    if (!known && incidents.length) go(`#/i/${incidents[0].id}/overview`);
  }, [known, incidents]);

  const detail = useAsync(() => (selId != null && known ? api.incident(selId) : Promise.resolve(null)), [selId, known, list.data]);

  const created = (inc) => {
    setModal(null);
    list.reload();
    go(`#/i/${inc.id}/overview`);
  };

  const remove = async () => {
    if (!window.confirm(`Delete incident #${selId} and all its data?`)) return;
    try {
      await api.deleteIncident(selId);
      toast("Incident deleted");
      location.hash = "#/";
      list.reload();
    } catch (e) { toast(e.message, "bad"); }
  };

  const openTrace = (tid) => {
    setFocusTrace(tid);
    go(`#/i/${selId}/traces`);
  };

  if (list.error?.offline) {
    return (
      <div className="card offline">
        <Icon name="alert" size={34} />
        <h2>Can't reach the backend</h2>
        <p className="muted">The UI is running, but the Python server isn't answering on port 8000. Start it in another terminal:</p>
        <pre className="code">{`cd backend
# Windows:  .venv\\Scripts\\activate     Mac/Linux:  source .venv/bin/activate
uvicorn app.main:app --port 8000`}</pre>
        <button className="btn primary" style={{ marginTop: 14 }} onClick={() => { list.reload(); cfgLoad(); }}><Icon name="refresh" /> Retry</button>
      </div>
    );
  }

  const llmReady = config?.llm_ready && config.active !== "none";
  const prov = config?.providers?.[config?.active];

  return (
    <div className="app">
      <div className={`backdrop ${navOpen ? "open" : ""}`} onClick={() => setNavOpen(false)} />
      <aside className={`sidebar ${navOpen ? "open" : ""}`}>
        <div className="brand">
          <div className="logo"><Icon name="logo" size={20} stroke={2.4} /></div>
          <div><h1>AI SRE Agent</h1><small>root-cause investigation</small></div>
        </div>
        <div className="side-actions">
          <button className="btn primary block" onClick={() => { setModal("new"); setNavOpen(false); }}><Icon name="plus" /> New incident</button>
          <button className={`btn block ${route.page === "benchmark" ? "primary" : ""}`} onClick={() => { go("#/benchmark"); setNavOpen(false); }}><Icon name="bars" /> Benchmark</button>
        </div>
        <div className="side-label">Incidents {list.loading && <Spinner />}</div>
        <div className="incident-list">
          {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
          {!list.loading && !incidents.length && !list.error && <div className="muted small" style={{ padding: 10 }}>No incidents yet. Create one above.</div>}
          {incidents.map((i) => (
            <button key={i.id} className={`inc ${selId === i.id ? "active" : ""}`} onClick={() => { go(`#/i/${i.id}/overview`); setNavOpen(false); }}>
              <div className="row1">
                <span className="id">#{i.id}</span>
                <span className="title">{i.title}</span>
              </div>
              <div className="sub">
                <Badge tone={i.status === "open" ? "bad" : ""}>{i.status}</Badge>
                {i.intensity < 1 && <span>int {i.intensity.toFixed(2)}</span>}
                {i.n_reports > 0 && <span>{i.n_reports} report{i.n_reports > 1 ? "s" : ""}</span>}
                <span>{timeAgo(i.created_at)}</span>
              </div>
            </button>
          ))}
        </div>
        <div className="user-row">
          <div className="avatar">
            {user.picture ? <img src={user.picture} alt="" referrerPolicy="no-referrer" /> : (user.name || user.email)[0].toUpperCase()}
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="uname">{user.name || user.email.split("@")[0]} {user.is_admin && <Badge tone="accent">admin</Badge>}</div>
            <div className="uemail">{user.email}</div>
          </div>
          <button className="btn icon ghost" onClick={onLogout} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
        </div>
        <div className="side-foot">
          <div className="grow">
            <div className="llm-pill" title="LLM provider used by the LLM agent">
              <span className="dot" style={{ background: llmReady ? "var(--good)" : "var(--faint)", marginRight: 6 }} />
              {llmReady ? `${config.active} · ${prov?.model}` : "LLM off (rule-based only)"}
            </div>
          </div>
          <button className="btn icon ghost" onClick={() => setModal("settings")} aria-label="AI provider settings" title="AI provider settings"><Icon name="settings" /></button>
          <button className="btn icon ghost" onClick={toggleTheme} aria-label="Toggle light/dark theme" title="Toggle theme"><Icon name={theme === "dark" ? "sun" : "moon"} /></button>
        </div>
      </aside>

      <main className="main">
        {route.page === "benchmark" ? (
          <>
            <div className="topbar">
              <button className="btn icon ghost menu-btn" onClick={() => setNavOpen(true)} aria-label="Open menu"><Icon name="menu" /></button>
              <h2>Benchmark</h2><span className="meta">score agents against hidden ground truth</span>
            </div>
            <div className="content">
              <Benchmark config={config} incidentCount={incidents.length} onChanged={list.reload} onOpenSettings={() => setModal("settings")} />
            </div>
          </>
        ) : selId != null && known ? (
          <>
            <div className="topbar">
              <button className="btn icon ghost menu-btn" onClick={() => setNavOpen(true)} aria-label="Open menu"><Icon name="menu" /></button>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  Incident #{selId}{detail.data ? ` · ${detail.data.title}` : ""}
                </h2>
                {detail.data && (
                  <div className="meta">
                    {detail.data.detections.length ? `flagged at t+${fmtT(detail.data.window_start)}` : "no anomaly flagged"} · {timeAgo(detail.data.created_at)}
                  </div>
                )}
              </div>
              <span className="spacer" />
              <button className="btn sm danger ghost" onClick={remove}><Icon name="trash" size={14} /> Delete</button>
            </div>
            <div className="tabs" role="tablist">
              {TABS.map(([k, label, icon]) => (
                <button key={k} role="tab" aria-selected={route.tab === k} className={`tab ${route.tab === k ? "active" : ""}`} onClick={() => go(`#/i/${selId}/${k}`)}>
                  <Icon name={icon} size={15} /> {label}
                </button>
              ))}
            </div>
            <div className="content">
              {detail.error ? (
                <ErrorBox error={detail.error} onRetry={detail.reload} />
              ) : !detail.data ? (
                <div className="grid" style={{ gap: 16 }}><Skeleton h={90} /><Skeleton h={260} /></div>
              ) : route.tab === "traces" ? (
                <Traces id={selId} incident={detail.data} focusTrace={focusTrace} clearFocus={() => setFocusTrace(null)} />
              ) : route.tab === "logs" ? (
                <Logs id={selId} incident={detail.data} onOpenTrace={openTrace} />
              ) : route.tab === "investigate" ? (
                <Investigate id={selId} incident={detail.data} config={config} onOpenSettings={() => setModal("settings")} onChanged={list.reload} />
              ) : (
                <Overview id={selId} incident={detail.data} />
              )}
            </div>
          </>
        ) : (
          <div className="content">
            <button className="btn icon ghost menu-btn" onClick={() => setNavOpen(true)} aria-label="Open menu"><Icon name="menu" /></button>
            {list.loading ? <Skeleton h={200} /> : (
              <Empty icon="activity" title="No incidents yet">
                <p>Create a simulated incident, or load a ready-made set covering every fault type.</p>
                <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                  <button className="btn primary" onClick={seedDemo} disabled={seeding}>{seeding ? <Spinner /> : <Icon name="spark" />} Create 9 demo incidents</button>
                  <button className="btn" onClick={() => setModal("new")}><Icon name="plus" /> New incident</button>
                </div>
              </Empty>
            )}
          </div>
        )}
      </main>

      {modal === "settings" && config && <SettingsModal config={config} isAdmin={user.is_admin} onClose={() => setModal(null)} onSaved={setConfig} />}
      {modal === "new" && <NewIncidentModal onClose={() => setModal(null)} onCreated={created} />}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = checking, null = signed out
  const [offline, setOffline] = useState(false);

  const check = useCallback(() => {
    setOffline(false);
    api.me().then(setUser, (e) => {
      if (e.offline) setOffline(true);
      setUser(null);
    });
  }, []);
  useEffect(() => { check(); }, [check]);
  useEffect(() => {
    const h = () => setUser(null);
    window.addEventListener("auth:expired", h);
    return () => window.removeEventListener("auth:expired", h);
  }, []);

  const logout = async () => {
    try { await api.logout(); } catch { /* cookies may already be gone */ }
    location.hash = "#/";
    setUser(null);
  };

  let body;
  if (user === undefined) body = <div className="splash"><Spinner /></div>;
  else if (!user && offline) {
    body = (
      <div className="card offline">
        <Icon name="alert" size={34} />
        <h2>Can't reach the backend</h2>
        <p className="muted">Start the Python server on port 8000, then retry.</p>
        <button className="btn primary" style={{ marginTop: 14 }} onClick={check}><Icon name="refresh" /> Retry</button>
      </div>
    );
  } else if (!user) body = <Login onAuth={setUser} />;
  else body = <Shell key={user.id} user={user} onLogout={logout} />;

  return <ToastProvider>{body}</ToastProvider>;
}

