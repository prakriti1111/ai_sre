
from __future__ import annotations

from typing import Optional

from .db import Database

_COLS = "user_id, email, name, password_hash, google_sub, picture, is_admin"


class EmailTaken(Exception):
    pass


def _row(r) -> dict:
    return {"id": int(r[0]), "email": r[1], "name": r[2], "password_hash": r[3], "google_sub": r[4],
            "picture": r[5], "is_admin": bool(r[6])}


def _one(db: Database, where: str, params: list) -> Optional[dict]:
    rows = db.rows(f"SELECT {_COLS} FROM users WHERE {where} LIMIT 1", params)
    return _row(rows[0]) if rows else None


def get_by_id(db: Database, uid: int) -> Optional[dict]:
    return _one(db, "user_id = ?", [uid])


def get_by_email(db: Database, email: str) -> Optional[dict]:
    return _one(db, "email = ?", [email])


def get_by_google(db: Database, sub: str) -> Optional[dict]:
    return _one(db, "google_sub = ?", [sub])


def create_user(db: Database, email: str, name: str, password_hash: Optional[str] = None,
                google_sub: Optional[str] = None, picture: Optional[str] = None) -> dict:
    """Create a user. The very first user becomes admin and adopts any pre-login (orphan) data."""
    with db.lock:
        if get_by_email(db, email):
            raise EmailTaken(email)
        uid = db.next_id("users", "user_id")
        first = int(db.one("SELECT count(*) FROM users") or 0) == 0
        db.run("""INSERT INTO users (user_id, email, name, password_hash, google_sub, picture, is_admin, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, now()::TIMESTAMP)""",
               [uid, email, name, password_hash, google_sub, picture, first])
        if first:
            db.run("UPDATE incidents SET owner_id = ? WHERE owner_id IS NULL", [uid])
            db.run("UPDATE benchmark_runs SET owner_id = ? WHERE owner_id IS NULL", [uid])
    return get_by_id(db, uid)  # type: ignore[return-value]


def public(u: dict) -> dict:
    """What the browser may see (never the password hash)."""
    return {"id": u["id"], "email": u["email"], "name": u["name"], "picture": u["picture"],
            "is_admin": u["is_admin"], "has_password": bool(u["password_hash"]),
            "has_google": bool(u["google_sub"])}
