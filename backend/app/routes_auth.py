
import hmac
import re
import secrets
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from . import auth, auth_google, config, users

router = APIRouter(prefix="/api/auth", tags=["auth"])
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TX_COOKIE = "oauth_tx"


def _ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _clean_email(raw: str) -> str:
    e = (raw or "").strip().lower()
    if len(e) > 254 or not EMAIL_RE.match(e):
        raise HTTPException(400, {"error": "Enter a valid email address"})
    return e


def _check_password(pw: str, email: str) -> None:
    if not isinstance(pw, str) or len(pw) < auth.MIN_PASSWORD:
        raise HTTPException(400, {"error": f"Password must be at least {auth.MIN_PASSWORD} characters"})
    if len(pw) > auth.MAX_PASSWORD:
        raise HTTPException(400, {"error": f"Password must be at most {auth.MAX_PASSWORD} characters"})
    if not pw.strip():
        raise HTTPException(400, {"error": "Password cannot be only spaces"})
    if pw.lower() == email:
        raise HTTPException(400, {"error": "Password cannot be your email address"})


class RegisterIn(BaseModel):
    email: str = Field(max_length=300)
    password: str = Field(max_length=1000)
    name: Optional[str] = Field(default=None, max_length=200)


class LoginIn(BaseModel):
    email: str = Field(max_length=300)
    password: str = Field(max_length=1000)


@router.get("/providers")
def providers():
    return {"google": auth_google.configured(), "registration": config.ALLOW_REGISTRATION}


@router.post("/register")
def register(body: RegisterIn, request: Request, response: Response):
    if not config.ALLOW_REGISTRATION:
        raise HTTPException(403, {"error": "Registration is disabled on this server"})
    wait = auth.register_limiter.blocked_for(_ip(request))
    if wait:
        raise HTTPException(429, {"error": f"Too many sign-ups from this address. Try again in {wait // 60 + 1} min."})
    email = _clean_email(body.email)
    _check_password(body.password, email)
    name = (body.name or "").strip()[:80] or email.split("@")[0]
    try:
        user = users.create_user(request.app.state.db, email, name, password_hash=auth.hash_password(body.password))
    except users.EmailTaken:
        raise HTTPException(409, {"error": "An account with this email already exists. Try signing in."})
    auth.register_limiter.hit(_ip(request))
    auth.set_auth_cookies(response, user["id"])
    return users.public(user)


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response):
    email = (body.email or "").strip().lower()
    key = f"{_ip(request)}|{email}"
    wait = auth.login_limiter.blocked_for(key)
    if wait:
        raise HTTPException(429, {"error": f"Too many failed attempts. Try again in {wait // 60 + 1} min."})
    user = users.get_by_email(request.app.state.db, email) if EMAIL_RE.match(email) else None
    # always run one scrypt verification so response time doesn't reveal whether the email exists
    ok = auth.verify_password(body.password, user["password_hash"] if user else auth.DUMMY_HASH)
    if not (user and user["password_hash"] and ok):
        auth.login_limiter.hit(key)
        raise HTTPException(401, {"error": "Invalid email or password"})
    auth.login_limiter.clear(key)
    auth.set_auth_cookies(response, user["id"])
    return users.public(user)


@router.post("/refresh")
def refresh(request: Request, response: Response):
    uid = auth.decode_user_id(request.cookies.get(auth.REFRESH_COOKIE), "refresh")
    user = users.get_by_id(request.app.state.db, uid) if uid is not None else None
    if not user:
        auth.clear_auth_cookies(response)
        raise HTTPException(401, {"error": "Session expired. Please sign in again."})
    auth.set_auth_cookies(response, user["id"])
    return users.public(user)


@router.post("/logout")
def logout(response: Response):
    auth.clear_auth_cookies(response)
    return {"ok": True}


@router.get("/me")
def me(user: dict = Depends(auth.current_user)):
    return users.public(user)


# ------------------------------------------------------------------------- Google
def _front(path: str = "/") -> str:
    return f"{config.FRONTEND_URL}{path}"


def _fail(message: str) -> RedirectResponse:
    r = RedirectResponse(_front(f"/?auth_error={quote(message)}"), status_code=302)
    r.delete_cookie(TX_COOKIE, path="/api/auth")
    return r


@router.get("/google/login")
def google_login():
    if not auth_google.configured():
        raise HTTPException(400, {"error": "Google sign-in is not configured on this server"})
    verifier, challenge = auth_google.new_pkce()
    state = secrets.token_urlsafe(24)
    tx = auth.make_token(0, "oauth", 600, state=state, verifier=verifier)
    r = RedirectResponse(auth_google.build_auth_url(state, challenge), status_code=302)
    r.set_cookie(TX_COOKIE, tx, max_age=600, httponly=True, samesite="lax",
                 secure=config.COOKIE_SECURE, path="/api/auth")
    return r


@router.get("/google/callback")
def google_callback(request: Request, code: Optional[str] = None, state: Optional[str] = None,
                    error: Optional[str] = None):
    if error:
        return _fail("Google sign-in was cancelled." if error == "access_denied" else "Google sign-in failed.")
    tx = auth.decode_payload(request.cookies.get(TX_COOKIE), "oauth")
    if not (code and state and tx) or not hmac.compare_digest(str(tx.get("state", "")), state):
        return _fail("Sign-in session expired or invalid. Please try again.")
    try:
        prof = auth_google.fetch_profile(code, str(tx.get("verifier", "")))
    except auth_google.GoogleAuthError as e:
        return _fail(str(e))
    if not prof["sub"] or not prof["email"] or not prof["email_verified"]:
        return _fail("Your Google account has no verified email address.")

    db = request.app.state.db
    user = users.get_by_google(db, prof["sub"])
    if not user:
        if users.get_by_email(db, prof["email"]):
            # Not linked automatically: someone could have pre-registered this email with their own password.
            return _fail("An account with this email already exists. Sign in with your email and password.")
        try:
            user = users.create_user(db, prof["email"], prof["name"][:80] or prof["email"].split("@")[0],
                                     google_sub=prof["sub"], picture=prof["picture"])
        except users.EmailTaken:
            return _fail("An account with this email already exists. Sign in with your email and password.")
    r = RedirectResponse(_front("/"), status_code=302)
    auth.set_auth_cookies(r, user["id"])
    r.delete_cookie(TX_COOKIE, path="/api/auth")
    return r
