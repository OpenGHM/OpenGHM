import hashlib
import logging
import secrets
import time
from datetime import datetime, timedelta, timezone

import bcrypt
from fastapi import Header, HTTPException, status
from jose import JWTError, jwt
from pydantic import ValidationError

from app.core.config import settings
from app.core.database import get_db
from app.core.roles import Role, parse_role
from app.models.user import MAX_PASSWORD_BYTES, TokenPayload, display_name

logger = logging.getLogger(__name__)

MOCK_USERS: dict[Role, dict] = {
    Role.ADMIN: {
        "sub": "mock-admin-001",
        "email": "admin@openghm.dev",
        "role": Role.ADMIN,
        "name": "James Carter",
    },
    Role.STAFF: {
        "sub": "mock-staff-001",
        "email": "staff@openghm.dev",
        "role": Role.STAFF,
        "name": "Priya Raman",
    },
    Role.USER: {
        "sub": "mock-user-001",
        "email": "user@openghm.dev",
        "role": Role.USER,
        "name": "Mia Johnson",
    },
    Role.GUEST: {
        "sub": "mock-guest-001",
        "email": "guest@openghm.dev",
        "role": Role.GUEST,
        "name": "Guest Visitor",
    },
}

# Every `sub` a mock identity can carry. A mock caller has no user document,
# and must never reach SLURM whatever ENVIRONMENT says — app.core.authz
# refuses by these ids, not by the environment.
MOCK_USER_IDS: frozenset[str] = frozenset(u["sub"] for u in MOCK_USERS.values())


def is_mock_identity(sub: str) -> bool:
    return sub in MOCK_USER_IDS


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    try:
        raw = plain.encode()
        # bcrypt reads only the first 72 bytes, so any longer text would match the
        # stored password of its first 72 bytes whatever it ends in. A password is
        # refused above that length when chosen (NewPassword); typing one is wrong.
        if len(raw) > MAX_PASSWORD_BYTES:
            return False
        return bcrypt.checkpw(raw, hashed.encode())
    except UnicodeEncodeError:
        # A lone surrogate in what was typed: no stored password is that text.
        return False


def create_access_token(data: dict) -> str:
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
    to_encode["exp"] = expire
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def hash_token(raw: str) -> str:
    """SHA-256 of an opaque high-entropy token (refresh/reset/verify tokens).

    Unlike passwords these are already random 256+ bit values, not
    low-entropy secrets a human chose — a fast hash is fine here (no need
    for bcrypt's deliberate slowness) and lets lookup use an indexed
    equality match (`db.users.find_one({"...hash": hash_token(raw)})`)
    instead of a per-document bcrypt check.
    """
    return hashlib.sha256(raw.encode()).hexdigest()


def generate_refresh_token() -> tuple[str, str, datetime]:
    """Returns (raw_token, token_hash, expires_at).

    The raw token is returned to the client once and never stored; only its
    hash lives in Mongo, so a DB read alone can't be used to impersonate a
    session.
    """
    raw = secrets.token_urlsafe(48)
    expires_at = datetime.now(timezone.utc) + timedelta(
        days=settings.REFRESH_TOKEN_EXPIRE_DAYS
    )
    return raw, hash_token(raw), expires_at


# --- the per-request account check --------------------------------------------
#
# A JWT is stateless, so on its own it outlives a logout, a deactivation and a
# demotion until it expires (JWT_EXPIRE_MINUTES). `get_current_user` therefore
# also asks Mongo, at most once per ACCOUNT_CACHE_TTL seconds per (session, user)
# in this process, whether the session still exists and the account is still
# active, and takes the role and name from the user document, not the token.
# The effect of a revoke or a role change is thus "within ACCOUNT_CACHE_TTL
# seconds" on another pod and at once on the pod that handled the change
# (`forget_session` / `forget_user`). Only successes are cached.
ACCOUNT_CACHE_TTL = 10.0
_SESSIONS = "refresh_tokens"

# (sid or None, user id) -> (expires at on the monotonic clock, role, name)
_account_cache: dict[tuple[str | None, str], tuple[float, str, str]] = {}


def _monotonic() -> float:
    return time.monotonic()


def reset_account_cache() -> None:
    _account_cache.clear()


def forget_session(session_id: str) -> None:
    """Drop this pod's cached answers for one session (logout)."""
    for key in [k for k in _account_cache if k[0] == session_id]:
        _account_cache.pop(key, None)


def forget_user(user_id: str) -> None:
    """Drop this pod's cached answers for every session of a user (deactivation,
    role change, sign out everywhere, deletion)."""
    for key in [k for k in _account_cache if k[1] == user_id]:
        _account_cache.pop(key, None)


def _unauthorized(detail: str = "Could not validate credentials") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def _current_account(claims: TokenPayload) -> tuple[str, str]:
    """(role, name) the account has now; 401 when the session is gone or the
    account is missing or deactivated."""
    key = (claims.sid, claims.sub)
    now = _monotonic()
    cached = _account_cache.get(key)
    if cached is not None and cached[0] > now:
        return cached[1], cached[2]

    db = get_db()
    if claims.sid:
        session = await db[_SESSIONS].find_one({"_id": claims.sid, "user_id": claims.sub})
        expires_at = session.get("expires_at") if session else None
        if expires_at is not None and expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if session is None or (expires_at is not None and expires_at < datetime.now(timezone.utc)):
            _account_cache.pop(key, None)
            raise _unauthorized()
    user = await db.users.find_one({"_id": claims.sub})
    if user is None or not user.get("is_active", True):
        _account_cache.pop(key, None)
        raise _unauthorized()
    role = user["role"]
    role = getattr(role, "value", role)
    name = display_name(user.get("name"), user.get("email"))
    _account_cache[key] = (now + ACCOUNT_CACHE_TTL, role, name)
    return role, name


async def get_current_user(
    authorization: str | None = Header(default=None),
    x_mock_role: str | None = Header(default=None, alias="X-Mock-Role"),
) -> TokenPayload:
    """
    Auth dependency — three-tier resolution:

    1. Bearer JWT present → validate, then check the session and account
       (`_current_account`) and use the account's current role (dev + prod)
    2. Dev mode + mock auth enabled + X-Mock-Role header → mock user (local testing)
    3. Else → 401
    """
    # JWT takes priority in both environments
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split(" ", 1)[1]
        try:
            payload = jwt.decode(
                token,
                settings.SECRET_KEY,
                algorithms=[settings.JWT_ALGORITHM],
            )
            claims = TokenPayload(**payload)
            role, name = await _current_account(claims)
            return claims.model_copy(update={"role": parse_role(role), "name": name})
        except (JWTError, ValidationError, ValueError) as exc:
            # ValidationError covers an unparseable/unknown role claim
            # (e.g. a token minted before a role rename) — the token is
            # untrusted input either way, so this is a 401, not a 500.
            logger.warning("Token rejected: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Could not validate credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )

    # Dev-only fallback: mock role header. Gated on ENVIRONMENT AND its own
    # flag so mock auth can be disabled independently — e.g. a dev/staging
    # deployment that's reachable from the internet but must not expose a
    # password-free login. See ALLOW_MOCK_AUTH in app.core.config.
    if settings.ENVIRONMENT == "development" and settings.ALLOW_MOCK_AUTH:
        if x_mock_role is None:
            return TokenPayload(**MOCK_USERS[Role.USER])
        try:
            role = parse_role(x_mock_role)
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Unknown X-Mock-Role {x_mock_role!r}; expected one of "
                    f"{', '.join(r.value for r in Role)}"
                ),
            )
        return TokenPayload(**MOCK_USERS[role])

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Missing or invalid Authorization header",
        headers={"WWW-Authenticate": "Bearer"},
    )
