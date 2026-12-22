const BASE = import.meta.env.VITE_API_URL || "";


let refreshing = null;

export function refreshSession() {
  if (!refreshing) {
    refreshing = fetch(`${BASE}/api/auth/refresh`, { method: "POST" })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

async function send(path, init) {
  let res;
  try {
    res = await fetch(BASE + path, init);
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    const err = new Error("Cannot reach the backend. Is it running on port 8000?");
    err.offline = true;
    throw err;
  }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    if (await refreshSession()) {
      res = await fetch(BASE + path, init);
    }
    if (res.status === 401) window.dispatchEvent(new Event("auth:expired"));
  }
  return res;
}

async function req(path, opts = {}) {
  const init = {
    ...opts,
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  };
  const res = await send(path, init);
  if (res.status === 204) return null;
  let data = null;
  try {
    data = await res.json();
  } catch {
   
  }
  if (!res.ok) {
    let msg = data?.error;
    if (!msg && Array.isArray(data?.detail)) msg = data.detail.map((d) => `${d.loc?.slice(-1)[0]}: ${d.msg}`).join("; ");
    const err = new Error(msg || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const qs = (o) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, String(v));
  });
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const api = {
  // auth
  providers: () => req("/api/auth/providers"),
  me: () => req("/api/auth/me"),
  login: (email, password) => req("/api/auth/login", { method: "POST", body: { email, password } }),
  register: (email, password, name) => req("/api/auth/register", { method: "POST", body: { email, password, name } }),
  logout: () => req("/api/auth/logout", { method: "POST" }),
  // app
  health: () => req("/api/health"),
  meta: () => req("/api/meta"),
  config: () => req("/api/config"),
  setConfig: (body) => req("/api/config", { method: "POST", body }),
  testLLM: (provider) => req(`/api/config/test${qs({ provider })}`, { method: "POST" }),
  models: (provider) => req(`/api/llm/models${qs({ provider })}`),
  incidents: () => req("/api/incidents"),
  incident: (id) => req(`/api/incidents/${id}`),
  newIncident: (body) => req("/api/incidents", { method: "POST", body }),
  demoIncidents: () => req("/api/incidents/demo", { method: "POST" }),
  deleteIncident: (id) => req(`/api/incidents/${id}`, { method: "DELETE" }),
  timeseries: (id) => req(`/api/incidents/${id}/timeseries`),
  topology: (id) => req(`/api/incidents/${id}/topology`),
  traces: (id, p) => req(`/api/incidents/${id}/traces${qs(p)}`),
  trace: (id, tid) => req(`/api/incidents/${id}/traces/${encodeURIComponent(tid)}`),
  logs: (id, p) => req(`/api/incidents/${id}/logs${qs(p)}`),
  reports: (id) => req(`/api/incidents/${id}/reports`),
  deleteReport: (id, rid) => req(`/api/incidents/${id}/reports/${rid}`, { method: "DELETE" }),
  truth: (id) => req(`/api/incidents/${id}/truth`),
  suite: (body) => req("/api/benchmark/suite", { method: "POST", body }),
  runBench: (body) => req("/api/benchmark/run", { method: "POST", body }),
  cancelBench: () => req("/api/benchmark/cancel", { method: "POST" }),
  benchStatus: () => req("/api/benchmark/status"),
  benchRuns: () => req("/api/benchmark/runs"),
  deleteRun: (id) => req(`/api/benchmark/runs/${id}`, { method: "DELETE" }),
};


export async function streamInvestigate(id, body, onEvent, signal) {
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  };
  let res;
  try {
    res = await send(`/api/incidents/${id}/investigate`, init);
  } catch (e) {
    if (e?.name === "AbortError") return;
    throw e;
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const j = await res.json();
      msg = j.error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (chunk.startsWith("data: ")) {
          try {
            onEvent(JSON.parse(chunk.slice(6)));
          } catch {
            /* ignore malformed chunk */
          }
        }
      }
    }
  } catch (e) {
    if (e?.name !== "AbortError") throw e;
  }
}
