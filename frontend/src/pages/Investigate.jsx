import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, streamInvestigate } from "../api.js";
import { Badge, Empty, ErrorBox, Icon, ServiceDot, Spinner, useAsync, useToast } from "../components/ui.jsx";
import { copyText, downloadText, fmtMs, fmtPct, reportToMarkdown, timeAgo } from "../utils.js";

const pairKey = (c) => `${c.service}:${c.type}`;

function fmtArgs(a) {
  if (!a) return [];
  return Object.entries(a).map(([k, v]) => `${k}=${Array.isArray(v) ? `[${v.join("–")}]` : v}`);
}

function summarize(tool, r) {
  if (!r) return "";
  if (r.error) return `⚠ ${r.error}`;
  try {
    if (tool === "compare_time_windows") {
      const b = r.before, a = r.after;
      return `${r.service}: p99 ${fmtMs(b.p99_ms)} → ${fmtMs(a.p99_ms)} · own time ${fmtMs(b.self_p50_ms)} → ${fmtMs(a.self_p50_ms)} · errors ${fmtPct(b.error_rate)} → ${fmtPct(a.error_rate)} · cpu ${r.cpu_pct.before ?? "–"}→${r.cpu_pct.after ?? "–"}% · mem ${r.mem_mb.before ?? "–"}→${r.mem_mb.after ?? "–"}MB`;
    }
    if (tool === "query_spans") return r.count ? `${r.service}: ${r.count} spans · p99 ${fmtMs(r.p99_ms)} · own time ${fmtMs(r.self_p50_ms)} · errors ${fmtPct(r.error_rate)}` : `${r.service}: no spans in window`;
    if (tool === "fetch_logs") return r.total ? `${r.total} lines · top: “${r.top[0]?.message}” ×${r.top[0]?.count}` : "no matching log lines";
    if (tool === "get_deploy_events") return r.events?.length ? r.events.map((e) => `${e.service} @${e.t}s`).join(", ") : "no deployments";
    if (tool === "get_service_topology") return "gateway → orders → (inventory → database, payments)";
  } catch {
    /* fall through */
  }
  return "";
}

export default function Investigate({ id, incident, config, onOpenSettings, onChanged }) {
  const toast = useToast();
  const [agent, setAgent] = useState("baseline");
  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState([]);
  const [report, setReport] = useState(null);
  const [meta, setMeta] = useState({ label: "", agreement: null, report_id: null });
  const [error, setError] = useState(null);
  const [truth, setTruth] = useState(null);
  const [truthErr, setTruthErr] = useState(null);
  const abortRef = useRef(null);
  const history = useAsync(() => api.reports(id), [id]);

 
  useEffect(() => {
    abortRef.current?.abort();
    setEvents([]); setReport(null); setError(null); setTruth(null); setTruthErr(null); setRunning(false);
    setMeta({ label: "", agreement: null, report_id: null });
  }, [id]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const llmReady = !!config?.llm_ready && config.active !== "none";
  const prov = config?.providers?.[config?.active];
  const llmLabel = llmReady ? `${config.active} · ${prov?.model}` : "not configured";

  const run = async () => {
    setEvents([]); setReport(null); setError(null); setTruth(null); setTruthErr(null);
    setMeta({ label: agent === "llm" ? llmLabel : "rules", agreement: null, report_id: null });
    setRunning(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await streamInvestigate(id, { agent, provider: agent === "llm" ? config?.active : undefined }, (ev) => {
        if (ev.type === "start") setMeta((m) => ({ ...m, label: ev.model === "rules" ? "rules" : ev.model }));
        else if (ev.type === "step") setEvents((x) => [...x, ev]);
        else if (ev.type === "report") {
          setReport(ev.report);
          setMeta((m) => ({ ...m, agreement: ev.agreement || null, report_id: ev.report_id }));
        } else if (ev.type === "error") setError(ev.message);
      }, ctrl.signal);
      if (ctrl.signal.aborted) toast("Investigation stopped");
    } catch (e) {
      setError(e.message);
    } finally {
      setRunning(false);
      history.reload();
      onChanged?.();
    }
  };

  const stop = () => abortRef.current?.abort();

  const load = (h) => {
    abortRef.current?.abort();
    setRunning(false); setError(null); setTruth(null); setTruthErr(null);
    setEvents((h.events || []).filter((e) => e.type === "step"));
    setReport(h.report);
    const rep = (h.events || []).find((e) => e.type === "report");
    setMeta({ label: h.agent === "baseline" ? "rules" : h.model, agreement: rep?.agreement || null, report_id: h.report_id });
  };

  const remove = async (h) => {
    if (!window.confirm("Delete this saved report?")) return;
    try { await api.deleteReport(id, h.report_id); history.reload(); onChanged?.(); } catch (e) { toast(e.message, "bad"); }
  };

  const reveal = async () => {
    setTruthErr(null);
    try { setTruth(await api.truth(id)); } catch (e) { setTruthErr(e.message); }
  };

  const md = report ? reportToMarkdown(incident, report, meta.label) : "";

  return (
    <div className="grid" style={{ gap: 16 }}>
      <div className="card">
        <div className="row">
          <div className="seg" role="tablist" aria-label="Investigator">
            <button className={agent === "baseline" ? "on" : ""} onClick={() => setAgent("baseline")} disabled={running}>Rule-based (offline)</button>
            <button className={agent === "llm" ? "on" : ""} onClick={() => setAgent("llm")} disabled={running}>LLM agent</button>
          </div>
          {agent === "llm" && (
            <span className="small muted row">
              <Icon name="spark" size={14} /> {llmLabel}
              <button className="btn sm ghost" onClick={onOpenSettings}>{llmReady ? "Change" : "Set up"}</button>
            </span>
          )}
          <span className="spacer" />
          {running ? (
            <button className="btn danger" onClick={stop}><Icon name="stop" /> Stop</button>
          ) : (
            <button className="btn primary" onClick={run} disabled={agent === "llm" && !llmReady}><Icon name="play" /> Investigate</button>
          )}
        </div>
        {agent === "llm" && !llmReady && (
          <div className="info-box" style={{ marginTop: 12 }}>
            To use the LLM agent, add a free Gemini or Groq key (or run Ollama locally) in <button className="btn sm" onClick={onOpenSettings}>Settings</button>. The rule-based agent works with no setup.
          </div>
        )}
        <p className="small muted" style={{ margin: "12px 0 0" }}>
          The agent only receives a time window and five read-only tools. It never sees the hidden answer. Window: t+{Math.round(incident.window_start)}s → end, baseline 0–{incident.baseline_end}s.
        </p>
      </div>

      {error && <ErrorBox error={error} />}

      {(events.length > 0 || running) && (
        <div className="card">
          <h3>Investigation steps {running && <Spinner />}<span className="right muted small">{events.length} tool call{events.length === 1 ? "" : "s"}</span></h3>
          <div className="steps">
            {events.map((e) => (
              <div className="step" key={e.n}>
                <div className="n">{e.n}</div>
                <div className="body">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tool mono">{e.tool}</span>
                    {fmtArgs(e.args).map((a) => <span key={a} className="arg mono">{a}</span>)}
                  </div>
                  {e.thought && <div className="thought">“{e.thought}”</div>}
                  <div className="quick">{summarize(e.tool, e.result)}</div>
                  <details>
                    <summary>raw result</summary>
                    <pre className="code">{JSON.stringify(e.result, null, 2)}</pre>
                  </details>
                </div>
              </div>
            ))}
            {running && !events.length && <div className="muted small">Starting…</div>}
          </div>
        </div>
      )}

      {report && (
        <div className="card report">
          <h3><Icon name="spark" /> Root-cause report <span className="right"><Badge tone={report.confidence === "high" ? "good" : report.confidence === "medium" ? "warn" : "bad"}>confidence: {report.confidence}</Badge></span></h3>
          {report.root_causes.length ? (
            <div className="row" style={{ marginBottom: 10 }}>
              {report.root_causes.map((c) => (
                <span key={pairKey(c)} className="cause"><ServiceDot s={c.service} /> {c.service} <small className="mono">{c.type}</small></span>
              ))}
            </div>
          ) : (
            <div className="warn-box" style={{ marginBottom: 10 }}>{report.summary || "No root cause identified."}</div>
          )}
          {meta.agreement && (
            <div style={{ marginBottom: 10 }}>
              {meta.agreement.agree ? (
                <Badge tone="good"><Icon name="check" size={12} /> matches the rule-based cross-check</Badge>
              ) : (
                <Badge tone="warn" title={JSON.stringify(meta.agreement.baseline)}><Icon name="alert" size={12} /> differs from the rule-based cross-check ({meta.agreement.baseline.map((b) => `${b.service}:${b.type}`).join(", ") || "none"})</Badge>
              )}
            </div>
          )}
          <div className="grid g2">
            <div>
              <div className="small muted" style={{ fontWeight: 650 }}>EVIDENCE</div>
              <ul className="clean small">{(report.evidence || []).map((e, i) => <li key={i}>{e}</li>)}</ul>
              {!report.evidence?.length && <div className="muted small">none given</div>}
            </div>
            <div>
              <div className="small muted" style={{ fontWeight: 650 }}>SUGGESTED FIX</div>
              <p className="small" style={{ margin: "6px 0 0" }}>{report.suggested_fix || "–"}</p>
            </div>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn sm" onClick={async () => toast((await copyText(md)) ? "Copied as Markdown" : "Copy failed", "good")}><Icon name="copy" size={14} /> Copy</button>
            <button className="btn sm" onClick={() => downloadText(`incident-${id}-report.md`, md)}><Icon name="download" size={14} /> Download .md</button>
            <span className="spacer" />
            {!truth && <button className="btn sm" onClick={reveal}><Icon name="eye" size={14} /> Reveal answer &amp; score</button>}
          </div>
          {truthErr && <div style={{ marginTop: 10 }}><ErrorBox error={truthErr} /></div>}
          {truth && <Reveal truth={truth} report={report} />}
        </div>
      )}

      <div className="card">
        <h3>Saved reports <span className="right muted small">{history.data?.length || 0}</span></h3>
        {history.loading && !history.data ? <Spinner /> : !history.data?.length ? (
          <Empty icon="file" title="Nothing saved yet">Run an investigation and it will appear here.</Empty>
        ) : (
          <div className="scroll-x">
            <table>
              <thead><tr><th>#</th><th>Investigator</th><th>Found</th><th>When</th><th className="num">Time</th><th /></tr></thead>
              <tbody>
                {history.data.map((h) => (
                  <tr key={h.report_id} className={`click ${meta.report_id === h.report_id ? "sel" : ""}`} onClick={() => load(h)}>
                    <td>{h.report_id}</td>
                    <td><Badge tone={h.agent === "llm" ? "accent" : ""}>{h.agent === "llm" ? h.model : "rules"}</Badge></td>
                    <td className="small">{h.report.root_causes.map((c) => `${c.service}:${c.type}`).join(", ") || <span className="muted">none</span>}</td>
                    <td className="small muted">{timeAgo(h.created_at)}</td>
                    <td className="num small">{h.elapsed_s ?? "–"}s</td>
                    <td><button className="btn sm ghost icon" onClick={(e) => { e.stopPropagation(); remove(h); }} aria-label="Delete report"><Icon name="trash" size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Reveal({ truth, report }) {
  const want = new Set(truth.root_causes.map(pairKey));
  const got = new Set(report.root_causes.map(pairKey));
  const exact = want.size === got.size && [...want].every((x) => got.has(x));
  const svcWant = new Set(truth.root_causes.map((c) => c.service));
  const svcGot = new Set(report.root_causes.map((c) => c.service));
  const svcOk = svcWant.size === svcGot.size && [...svcWant].every((x) => svcGot.has(x));
  return (
    <div className="card" style={{ marginTop: 14, boxShadow: "none", background: "var(--panel-2)" }}>
      <h3>Ground truth <span className="right"><Badge tone={exact ? "good" : svcOk ? "warn" : "bad"}>{exact ? "exact match" : svcOk ? "right service, wrong type" : "missed"}</Badge></span></h3>
      <div className="grid g2 small">
        <div>
          <div className="muted">Actual root cause{truth.root_causes.length > 1 ? "s" : ""}</div>
          <div className="row" style={{ marginTop: 6 }}>
            {truth.root_causes.map((c) => (
              <span key={pairKey(c)} className="chip"><ServiceDot s={c.service} /> {c.service} <span className="mono muted">{c.type}</span> {got.has(pairKey(c)) ? <Icon name="check" size={13} /> : <Icon name="x" size={13} />}</span>
            ))}
          </div>
          {truth.decoys.length > 0 && <div className="muted" style={{ marginTop: 8 }}>Decoy (harmless): {truth.decoys.map((d) => d.service).join(", ")}</div>}
        </div>
        <div>
          <div className="muted">Scenario</div>
          <div style={{ marginTop: 6 }}><b>{truth.scenario}</b> <Badge>{truth.difficulty}</Badge></div>
          <div className="muted" style={{ marginTop: 8 }}>Expected fix: {truth.expected_fix}</div>
        </div>
      </div>
    </div>
  );
}
