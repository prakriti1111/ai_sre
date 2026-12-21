
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from typing import Optional

import jwt
from fastapi import Depends, HTTPException, Request

from . import config, users

ACCESS_COOKIE = "access_token"
REFRESH_COOKIE = "refresh_token"
ALGO = "HS256"

# ---------------------------------------------------------------------------- passwords
_N, _R, _P = 2 ** 14, 8, 1
MIN_PASSWORD, MAX_PASSWORD = 8, 128


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${_b64(salt)}${_b64(dk)}"


def verify_password(password: str, stored: Optional[str]) -> bool:
    try:
        if not stored:
            return False
        scheme, n, r, p, salt, want = stored.split("$")
        if scheme != "scrypt":
            return False
        dk = hashlib.scrypt(password.encode("utf-8"), salt=base64.b64decode(salt),
                            n=int(n), r=int(r), p=int(p), dklen=32)
        return hmac.compare_digest(dk, base64.b64decode(want))
    except Exception:
        return False


# Verified against when the e-mail is unknown, so "no such user" and "wrong password" take equally long.
DUMMY_HASH = hash_password("not-a-real-password")


# ---------------------------------------------------------------------------- tokens
_secret_cache: Optional[str] = None
_secret_lock = threading.Lock()


def get_secret() -> str:
    """JWT_SECRET from the environment, else a random one created once and kept in data/.jwt_secret."""
    global _secret_cache
    with _secret_lock:
        if _secret_cache:
            return _secret_cache
        if config.JWT_SECRET:
            _secret_cache = config.JWT_SECRET
            return _secret_cache
        path = config.DATA_DIR / ".jwt_secret"
        try:
            if path.exists():
                _secret_cache = path.read_text().strip()
            if not _secret_cache:
                config.DATA_DIR.mkdir(parents=True, exist_ok=True)
                _secret_cache = secrets.token_urlsafe(48)
                path.write_text(_secret_cache)
                try:
                    os.chmod(path, 0o600)
                except OSError:
                    pass
        except OSError:
            _secret_cache = secrets.token_urlsafe(48)   # read-only disk: tokens last until restart
        return _secret_cache


def make_token(subject: int, kind: str, ttl_seconds: int, **extra) -> str:
    now = int(time.time())
    payload = {"sub": str(subject), "typ": kind, "iat": now, "exp": now + ttl_seconds,
               "jti": secrets.token_hex(8), **extra}
    return jwt.encode(payload, get_secret(), algorithm=ALGO)


def decode_payload(token: Optional[str], kind: str) -> Optional[dict]:
    """Return the verified payload, or None if the token is missing, forged, expired or the wrong kind."""
    if not token:
        return None
    try:
        p = jwt.decode(token, get_secret(), algorithms=[ALGO], options={"require": ["exp", "sub", "typ"]})
    except jwt.PyJWTError:
        return None
    return p if p.get("typ") == kind else None


def decode_user_id(token: Optional[str], kind: str) -> Optional[int]:
    p = decode_payload(token, kind)
    try:
        return int(p["sub"]) if p else None
    except (KeyError, TypeError, ValueError):
        return None


def set_auth_cookies(response, user_id: int) -> None:
    a, r = config.ACCESS_MINUTES * 60, config.REFRESH_DAYS * 86400
    common = dict(httponly=True, samesite="lax", secure=config.COOKIE_SECURE)
    response.set_cookie(ACCESS_COOKIE, make_token(user_id, "access", a), max_age=a, path="/", **common)
    response.set_cookie(REFRESH_COOKIE, make_token(user_id, "refresh", r), max_age=r, path="/api/auth", **common)


def clear_auth_cookies(response) -> None:
    response.delete_cookie(ACCESS_COOKIE, path="/")
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth")


# ---------------------------------------------------------------------------- dependencies
def _bearer(request: Request) -> Optional[str]:
    h = request.headers.get("authorization", "")
    return h[7:].strip() if h.lower().startswith("bearer ") else None


def current_user(request: Request) -> dict:
    token = _bearer(request) or request.cookies.get(ACCESS_COOKIE)
    uid = decode_user_id(token, "access")
    user = users.get_by_id(request.app.state.db, uid) if uid is not None else None
    if not user:
        raise HTTPException(401, {"error": "Please sign in"})
    return user


def require_admin(user: dict = Depends(current_user)) -> dict:
    if not user["is_admin"]:
        raise HTTPException(403, {"error": "Only the admin (the first account created) can change this"})
    return user


# ---------------------------------------------------------------------------- rate limiting
class RateLimiter:
    """Sliding window, in memory (per process). Good enough for a single-machine app."""

    def __init__(self, max_events: int, window_s: int):
        self.max, self.window = max_events, window_s
        self._ev: dict = defaultdict(deque)
        self._lock = threading.Lock()

    def _prune(self, q: deque, now: float) -> None:
        while q and now - q[0] > self.window:
            q.popleft()

    def blocked_for(self, key: str) -> int:
        """Seconds until the key may try again (0 = allowed)."""
        now = time.time()
        with self._lock:
            q = self._ev[key]
            self._prune(q, now)
            if len(q) >= self.max:
                return max(1, int(self.window - (now - q[0])))
            return 0

    def hit(self, key: str) -> None:
        with self._lock:
            self._ev[key].append(time.time())

    def clear(self, key: str) -> None:
        with self._lock:
            self._ev.pop(key, None)

    def reset(self) -> None:
        with self._lock:
            self._ev.clear()


login_limiter = RateLimiter(5, 600)        # 5 failed sign-ins per 10 minutes per (ip, email)
register_limiter = RateLimiter(10, 3600)   # 10 sign-ups per hour per ip
