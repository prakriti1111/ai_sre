
# NOTE: no `from __future__ import annotations` here on purpose: FastAPI cannot resolve request-body
# models that are defined inside create_app() when annotations are strings.
import json
import logging
import time
from contextlib import asynccontextmanager
from typing import Literal, Optional

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth, benchmark, routes_auth, service
from .config import CORS_ORIGINS, DB_PATH, FRONTEND_DIST, PROVIDERS, LLMNotConfigured, llm_config
from .db import Database
from .simulator import SCENARIOS

log = logging.getLogger("ai-sre")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def create_app(db_path=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.db = Database(db_path or DB_PATH)
        auth.get_secret()   # create the signing secret now, not on the first request
        yield
        app.state.db.close()

    app = FastAPI(title="AI SRE Agent", version="2.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])

    # ---- CSRF defence in depth: browsers always send Origin on cross-site writes -----------
    @app.middleware("http")
    async def origin_check(request: Request, call_next):
        if request.method in UNSAFE and request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            if origin:
                same = f"{request.url.scheme}://{request.headers.get('host', '')}"
                if origin != same and origin not in CORS_ORIGINS:
                    return JSONResponse({"error": "Cross-site request blocked"}, status_code=403)
        return await call_next(request)

    def db(request: Request) -> Database:
        return request.app.state.db

    # ---- errors -----------------------------------------------------------
    @app.exception_handler(service.NotFound)
    async def _nf(_: Request, e: service.NotFound):
        return JSONResponse({"error": str(e)}, status_code=404)

    @app.exception_handler(service.BadRequest)
    async def _br(_: Request, e: service.BadRequest):
        return JSONResponse({"error": str(e)}, status_code=400)

    @app.exception_handler(LLMNotConfigured)
    async def _nc(_: Request, e: LLMNotConfigured):
        return JSONResponse({"error": str(e)}, status_code=400)

    @app.exception_handler(HTTPException)
    async def _http(_: Request, e: HTTPException):
        msg = e.detail.get("error") if isinstance(e.detail, dict) else e.detail
        return JSONResponse({"error": msg}, status_code=e.status_code)

    @app.exception_handler(Exception)
    async def _any(_: Request, e: Exception):
        log.exception("Unhandled error")
        return JSONResponse({"error": f"Internal error: {type(e).__name__}"}, status_code=500)

    app.include_router(routes_auth.router)

    # ---- public --------------------------------------------------------------
    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/meta")
    def meta():
        return {"scenarios": [{"id": k, "difficulty": v["difficulty"]} for k, v in SCENARIOS.items()],
                "min_intensity": 0.3, "max_intensity": 1.0}

    # ---- LLM settings: readable by any signed-in user, changeable by the admin only ---------
    @app.get("/api/config")
    def get_config(user: dict = Depends(auth.current_user)):
        return llm_config.public()

    class ConfigIn(BaseModel):
        provider: Optional[str] = None
        api_key: Optional[str] = Field(default=None, max_length=300)
        model: Optional[str] = Field(default=None, max_length=120)

    @app.post("/api/config")
    def set_config(body: ConfigIn, admin: dict = Depends(auth.require_admin)):
        try:
            llm_config.update(body.provider, body.api_key, body.model)
        except ValueError as e:
            raise HTTPException(400, {"error": str(e)})
        return llm_config.public()

    @app.get("/api/llm/models")
    def list_models(provider: str, admin: dict = Depends(auth.require_admin)):
        if provider not in PROVIDERS:
            raise service.BadRequest("Unknown provider")
        client, _, _ = llm_config.client_for(provider)
        from .agents.llm import friendly_error
        try:
            ids = sorted(m.id.replace("models/", "") for m in client.models.list())
        except Exception as e:
            raise service.BadRequest(friendly_error(e, provider, llm_config.models[provider]))
        return {"models": ids}

    @app.post("/api/config/test")
    def test_llm(provider: Optional[str] = None, admin: dict = Depends(auth.require_admin)):
        from .agents.llm import friendly_error
        client, model, p = llm_config.client_for(provider)
        t = time.time()
        try:
            client.chat.completions.create(model=model, max_tokens=5,
                                           messages=[{"role": "user", "content": "Say OK"}])
        except Exception as e:
            return {"ok": False, "message": friendly_error(e, p, model)}
        return {"ok": True, "message": f"Connected to {p} ({model}) in {time.time() - t:.1f}s"}

    # ---- incidents (collection) -------------------------------------------------------
    class NewIncident(BaseModel):
        scenario: Optional[str] = "random"
        intensity: float = Field(default=1.0, ge=0.3, le=1.0)
        seed: Optional[int] = Field(default=None, ge=0, le=2**31 - 1)

    @app.get("/api/incidents")
    def incidents(request: Request, user: dict = Depends(auth.current_user)):
        return service.list_incidents(db(request), user["id"])

    @app.post("/api/incidents", status_code=201)
    def new_incident(body: NewIncident, request: Request, user: dict = Depends(auth.current_user)):
        return service.create_incident(db(request), body.scenario, body.intensity, body.seed, user["id"])

    @app.post("/api/incidents/demo", status_code=201)
    def demo(request: Request, user: dict = Depends(auth.current_user)):
        ids = service.create_demo(db(request), user["id"])
        return {"created": len(ids), "incident_ids": ids}

    # ---- one incident: EVERY route here first checks the incident belongs to the caller -----
    def require_owner(iid: int, request: Request, user: dict = Depends(auth.current_user)) -> int:
        owner = db(request).one("SELECT owner_id FROM incidents WHERE incident_id = ?", [iid])
        if owner is None or int(owner) != user["id"]:
            raise service.NotFound(f"Incident {iid} not found")   # 404, so existence isn't leaked
        return iid

    inc = APIRouter(prefix="/api/incidents/{iid}", dependencies=[Depends(require_owner)])

    @inc.get("")
    def incident(iid: int, request: Request):
        return service.get_incident(db(request), iid)

    @inc.delete("", status_code=204)
    def del_incident(iid: int, request: Request):
        service.delete_incident(db(request), iid)

    @inc.get("/timeseries")
    def ts(iid: int, request: Request):
        return service.timeseries(db(request), iid)

    @inc.get("/topology")
    def topo(iid: int, request: Request, start: Optional[float] = None, end: Optional[float] = None):
        return service.topology(db(request), iid, start, end)

    @inc.get("/traces")
    def traces(iid: int, request: Request, sort: str = "slowest", status: Optional[str] = None,
               min_ms: float = Query(0, ge=0), start: Optional[float] = None, end: Optional[float] = None,
               limit: int = Query(50, ge=1, le=200)):
        return service.list_traces(db(request), iid, sort, status, min_ms, start, end, limit)

    @inc.get("/traces/{trace_id}")
    def trace(iid: int, trace_id: str, request: Request):
        return service.trace_detail(db(request), iid, trace_id)

    @inc.get("/logs")
    def logs(iid: int, request: Request, service_name: Optional[str] = Query(None, alias="service"),
             level: Optional[str] = None, q: Optional[str] = None, regex: bool = False,
             start: Optional[float] = None, end: Optional[float] = None,
             limit: int = Query(200, ge=1, le=500), offset: int = Query(0, ge=0)):
        return service.search_logs(db(request), iid, service_name, level, q, regex, start, end, limit, offset)

    class InvestigateIn(BaseModel):
        agent: Literal["baseline", "llm"] = "baseline"
        provider: Optional[str] = None

    @inc.post("/investigate")
    def investigate(iid: int, body: InvestigateIn, request: Request):
        d = db(request)
        stream = service.make_agent_stream(d, iid, body.agent, body.provider)

        def gen():
            events, model, report, elapsed = [], body.agent, None, 0.0
            try:
                for ev in stream:
                    if ev["type"] == "start":
                        model = ev.get("model", model)
                    if ev["type"] == "report":
                        report, elapsed = ev["report"], ev.get("elapsed_s", 0.0)
                        if body.agent == "llm":
                            ev["agreement"] = service.agreement(report, service.baseline_report(d, iid))
                        saved = service.save_report(d, iid, body.agent, model, report, elapsed,
                                                    events + [ev])
                        ev["report_id"] = saved["report_id"]
                    events.append(ev)
                    yield f"data: {json.dumps(ev, default=str)}\n\n"
            except Exception as e:     # a bug must reach the UI as an error event, not a dead stream
                log.exception("investigation failed")
                yield f"data: {json.dumps({'type': 'error', 'message': f'{type(e).__name__}: {e}'})}\n\n"
            yield f"data: {json.dumps({'type': 'done'})}\n\n"

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @inc.get("/reports")
    def reports(iid: int, request: Request):
        return service.list_reports(db(request), iid)

    @inc.delete("/reports/{report_id}", status_code=204)
    def del_report(iid: int, report_id: int, request: Request):
        service.delete_report(db(request), iid, report_id)

    @inc.get("/truth")
    def truth(iid: int, request: Request):
        """The hidden answer key. Only the UI's explicit 'Reveal' button calls this."""
        return service.get_truth(db(request), iid)

    app.include_router(inc)

    # ---- benchmark (per user) ------------------------------------------------------------
    class SuiteIn(BaseModel):
        per_scenario: int = Field(default=2, ge=1, le=5)
        intensity: float = Field(default=1.0, ge=0.3, le=1.0)

    class BenchIn(BaseModel):
        agent: Literal["baseline", "llm"] = "baseline"
        provider: Optional[str] = None
        incident_ids: Optional[list[int]] = None
        delay_s: float = Field(default=0.0, ge=0, le=60)

    @app.post("/api/benchmark/suite", status_code=201)
    def suite(body: SuiteIn, request: Request, user: dict = Depends(auth.current_user)):
        if benchmark.status(user["id"])["running"]:
            raise HTTPException(409, {"error": "A benchmark is running; wait until it finishes."})
        ids = benchmark.create_suite(db(request), user["id"], body.per_scenario, body.intensity)
        return {"created": len(ids), "incident_ids": ids}

    @app.post("/api/benchmark/run")
    def run_bench(body: BenchIn, request: Request, user: dict = Depends(auth.current_user)):
        try:
            return benchmark.start(db(request), user["id"], body.agent, body.incident_ids,
                                   body.delay_s, body.provider)
        except RuntimeError as e:
            raise HTTPException(409, {"error": str(e)})

    @app.post("/api/benchmark/cancel")
    def cancel_bench(user: dict = Depends(auth.current_user)):
        return benchmark.cancel(user["id"])

    @app.get("/api/benchmark/status")
    def bench_status(user: dict = Depends(auth.current_user)):
        return benchmark.status(user["id"])

    @app.get("/api/benchmark/runs")
    def bench_runs(request: Request, user: dict = Depends(auth.current_user)):
        return benchmark.list_runs(db(request), user["id"])

    @app.delete("/api/benchmark/runs/{run_id}", status_code=204)
    def del_run(run_id: int, request: Request, user: dict = Depends(auth.current_user)):
        benchmark.delete_run(db(request), run_id, user["id"])

    # ---- built UI (optional): `npm run build` in frontend/, then open http://localhost:8000 ----
    if FRONTEND_DIST.exists():
        app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith("api/"):
                raise HTTPException(404, {"error": "Not found"})
            f = FRONTEND_DIST / path
            return FileResponse(f if path and f.is_file() else FRONTEND_DIST / "index.html")

    return app


app = create_app()
