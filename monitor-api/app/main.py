"""FastAPI REST API & Web Dashboard for TagPulse Playwright Monitoring SaaS."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import db
from .assertions import evaluate_assertions
from .runner import run_playwright_audit
from .schemas import InstantAuditRequest, MonitorCreate, MonitorUpdate
from .service import execute_monitor_run

STATIC_DIR = Path(__file__).resolve().parent / "static"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    yield


app = FastAPI(
    title="TagPulse Monitor API",
    version="1.0.0",
    description="Automated Playwright GA4, Google Consent Mode v2 (gcs/gcd), GTM, and Meta Pixel monitoring API.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_dashboard():
    return FileResponse(str(STATIC_DIR / "dashboard.html"))


@app.get("/api/health")
def api_health() -> dict[str, Any]:
    db.init_db()
    monitors = db.list_monitors()
    return {
        "status": "ok",
        "service": "tagpulse-monitor-api",
        "version": "1.0.0",
        "monitors_count": len(monitors),
    }


@app.get("/api/monitors")
def api_list_monitors() -> list[dict[str, Any]]:
    return db.list_monitors()


@app.post("/api/monitors", status_code=201)
def api_create_monitor(payload: MonitorCreate) -> dict[str, Any]:
    return db.create_monitor(payload.model_dump())


@app.get("/api/monitors/{monitor_id}")
def api_get_monitor(monitor_id: int) -> dict[str, Any]:
    monitor = db.get_monitor(monitor_id)
    if not monitor:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return monitor


@app.put("/api/monitors/{monitor_id}")
def api_update_monitor(monitor_id: int, payload: MonitorUpdate) -> dict[str, Any]:
    updates = payload.model_dump(exclude_none=True)
    updated = db.update_monitor(monitor_id, updates)
    if not updated:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return updated


@app.delete("/api/monitors/{monitor_id}")
def api_delete_monitor(monitor_id: int) -> dict[str, Any]:
    deleted = db.delete_monitor(monitor_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return {"deleted": True, "id": monitor_id}


@app.post("/api/monitors/{monitor_id}/run")
async def api_trigger_run(monitor_id: int) -> dict[str, Any]:
    if not db.get_monitor(monitor_id):
        raise HTTPException(status_code=404, detail="Monitor not found")
    return await asyncio.to_thread(execute_monitor_run, monitor_id)


@app.get("/api/monitors/{monitor_id}/runs")
def api_list_runs(monitor_id: int, limit: int = Query(default=30, ge=1, le=200)) -> list[dict[str, Any]]:
    if not db.get_monitor(monitor_id):
        raise HTTPException(status_code=404, detail="Monitor not found")
    return db.list_runs(monitor_id, limit=limit)


@app.get("/api/monitors/{monitor_id}/alerts")
def api_list_alerts(monitor_id: int, limit: int = Query(default=20, ge=1, le=100)) -> list[dict[str, Any]]:
    if not db.get_monitor(monitor_id):
        raise HTTPException(status_code=404, detail="Monitor not found")
    return db.list_alerts(monitor_id, limit=limit)


@app.get("/api/runs/{run_id}")
def api_get_run(run_id: int) -> dict[str, Any]:
    run = db.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")
    return run


@app.post("/api/audit/instant")
async def api_instant_audit(payload: InstantAuditRequest) -> dict[str, Any]:
    runner_res = await asyncio.to_thread(
        run_playwright_audit,
        payload.url,
        payload.consent_click_selector or None,
    )
    assertions = evaluate_assertions(
        runner_res["audit"],
        payload.assertions.model_dump() if payload.assertions else None,
    )
    return {
        "audit": runner_res["audit"],
        "assertions": assertions,
        "duration_ms": runner_res["duration_ms"],
        "captured_request_count": runner_res["captured_request_count"],
    }
