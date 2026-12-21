
from __future__ import annotations

import base64
import hashlib
import secrets
from urllib.parse import urlencode

import httpx

from . import config

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"


class GoogleAuthError(Exception):
    """Message is safe to show to the user."""


def configured() -> bool:
    return bool(config.GOOGLE_CLIENT_ID and config.GOOGLE_CLIENT_SECRET)


def new_pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def build_auth_url(state: str, challenge: str) -> str:
    q = {
        "client_id": config.GOOGLE_CLIENT_ID,
        "redirect_uri": config.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return f"{AUTH_URL}?{urlencode(q)}"


def fetch_profile(code: str, verifier: str) -> dict:
    """Exchange the code and return {sub, email, email_verified, name, picture}."""
    try:
        with httpx.Client(timeout=15.0) as c:
            tr = c.post(TOKEN_URL, data={
                "code": code,
                "client_id": config.GOOGLE_CLIENT_ID,
                "client_secret": config.GOOGLE_CLIENT_SECRET,
                "redirect_uri": config.GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
                "code_verifier": verifier,
            })
            if tr.status_code != 200:
                raise GoogleAuthError("Google rejected the sign-in (check the client ID, secret and redirect URI).")
            access = tr.json().get("access_token")
            if not access:
                raise GoogleAuthError("Google did not return an access token.")
            ur = c.get(USERINFO_URL, headers={"Authorization": f"Bearer {access}"})
            if ur.status_code != 200:
                raise GoogleAuthError("Could not read your Google profile.")
            info = ur.json()
    except httpx.HTTPError:
        raise GoogleAuthError("Could not reach Google. Check your internet connection.")
    except ValueError:
        raise GoogleAuthError("Google sent an unreadable response.")
    return {
        "sub": str(info.get("sub") or ""),
        "email": str(info.get("email") or "").strip().lower(),
        "email_verified": info.get("email_verified") in (True, "true"),
        "name": str(info.get("name") or "").strip(),
        "picture": info.get("picture"),
    }
