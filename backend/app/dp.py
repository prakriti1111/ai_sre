"""DuckDB access: one connection, guarded by a lock (DuckDB connections are not thread-safe)."""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import duckdb
import pandas as pd

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS incidents (
        incident_id INTEGER, created_at TIMESTAMP, title VARCHAR, status VARCHAR,
        intensity DOUBLE, detected BOOLEAN, window_start DOUBLE, window_end DOUBLE, owner_id INTEGER)""",
    """CREATE TABLE IF NOT EXISTS spans (
        incident_id INTEGER, trace_id VARCHAR, span_id VARCHAR, parent_span_id VARCHAR,
        service VARCHAR, operation VARCHAR, start_s DOUBLE, duration_ms DOUBLE, status VARCHAR,
        http_status INTEGER, service_version VARCHAR, attempt INTEGER, error_message VARCHAR)""",
    """CREATE TABLE IF NOT EXISTS logs (
        incident_id INTEGER, ts_s DOUBLE, service VARCHAR, level VARCHAR, message VARCHAR,
        trace_id VARCHAR, span_id VARCHAR)""",
    """CREATE TABLE IF NOT EXISTS metrics (
        incident_id INTEGER, ts_s DOUBLE, service VARCHAR, metric VARCHAR, value DOUBLE)""",
    """CREATE TABLE IF NOT EXISTS detections (
        incident_id INTEGER, t DOUBLE, service VARCHAR, signal VARCHAR, value DOUBLE)""",
    # Hidden answer key. Agents and agent-facing tools NEVER read this table.
    """CREATE TABLE IF NOT EXISTS ground_truth (
        incident_id INTEGER, scenario VARCHAR, difficulty VARCHAR, onset_s DOUBLE,
        root_causes VARCHAR, decoys VARCHAR, expected_fix VARCHAR)""",
    """CREATE TABLE IF NOT EXISTS reports (
        report_id INTEGER, incident_id INTEGER, agent VARCHAR, model VARCHAR, created_at TIMESTAMP,
        elapsed_s DOUBLE, report_json VARCHAR, events_json VARCHAR, score_json VARCHAR)""",
    """CREATE TABLE IF NOT EXISTS benchmark_runs (
        run_id INTEGER, created_at TIMESTAMP, agent VARCHAR, model VARCHAR, n INTEGER,
        summary_json VARCHAR, owner_id INTEGER)""",
    """CREATE TABLE IF NOT EXISTS users (
        user_id INTEGER, email VARCHAR, name VARCHAR, password_hash VARCHAR, google_sub VARCHAR,
        picture VARCHAR, is_admin BOOLEAN, created_at TIMESTAMP)""",
]

# Upgrades for databases created by the previous (no-login) version.
MIGRATIONS = [
    "ALTER TABLE incidents ADD COLUMN IF NOT EXISTS owner_id INTEGER",
    "ALTER TABLE benchmark_runs ADD COLUMN IF NOT EXISTS owner_id INTEGER",
]


class Database:
    def __init__(self, path: Path | str):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.con = duckdb.connect(self.path)
        with self.lock:
            for stmt in SCHEMA + MIGRATIONS:
                self.con.execute(stmt)

    def df(self, sql: str, params: list | None = None) -> pd.DataFrame:
        with self.lock:
            return self.con.execute(sql, params or []).df()

    def rows(self, sql: str, params: list | None = None) -> list[tuple]:
        with self.lock:
            return self.con.execute(sql, params or []).fetchall()

    def one(self, sql: str, params: list | None = None) -> Any:
        r = self.rows(sql, params)
        return r[0][0] if r and r[0] else None

    def run(self, sql: str, params: list | None = None) -> None:
        with self.lock:
            self.con.execute(sql, params or [])

    def insert_df(self, table: str, df: pd.DataFrame) -> None:
        if df is None or len(df) == 0:
            return
        cols = ", ".join(df.columns)
        with self.lock:
            self.con.register("_ins_df", df)
            try:
                self.con.execute(f"INSERT INTO {table} ({cols}) SELECT {cols} FROM _ins_df")
            finally:
                self.con.unregister("_ins_df")

    def next_id(self, table: str, col: str) -> int:
        v = self.one(f"SELECT coalesce(max({col}), 0) + 1 FROM {table}")
        return int(v)

    def close(self) -> None:
        with self.lock:
            try:
                self.con.close()
            except Exception:
                pass
