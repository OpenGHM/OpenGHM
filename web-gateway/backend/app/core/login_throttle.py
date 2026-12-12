"""Failed password sign-ins, counted so POST /auth/login can refuse a guesser.

One document per failure in `login_failures`, keyed by the attempted email
(lowercased, whether or not an account has it — an unknown address counts like
a wrong password, so the throttle does not say which addresses exist) and,
separately, by the client IP when a trustworthy one is known. A key is blocked
once it has `*_LIMIT` failures inside `WINDOW`. Counting reads `created_at`
rather than trusting the TTL index on `expires_at`, because Mongo's reaper runs
about once a minute. The counters live in Mongo, not in the pod, so a restart
does not hand an attacker a fresh allowance.

The email key alone would let a stranger lock anyone out, so a sign-in that
carries a valid device token for that email (a browser the owner has signed in
from) skips the email key and is counted under its device id instead. A
missing, forged, expired or other-email token changes nothing.

A blocked attempt records nothing, so a key holds at most its limit in
documents, and a correct password during the window gets no further than a wrong
one: the check runs before the password is looked at. A correct sign-in clears
its email's failures but not the IP's: one success must not erase what the same
address did to other accounts. A correct sign-in *with a device token* clears
only that device's failures and leaves the email key alone: the failures on the
email key are a stranger's (the owner's were counted under the device), and
wiping them on every owner sign-in would hand the stranger ten fresh guesses each
time.

The count-then-insert is not atomic, so a burst of parallel guesses can pass the
limit by about as many as are in flight. bcrypt makes each of those slow, and
the limit is a brake, not a quota.
"""

import ipaddress
import secrets
from datetime import datetime, timedelta, timezone

from jose import JWTError, jwt

from app.core.config import settings

COLLECTION = "login_failures"

WINDOW = timedelta(minutes=15)
EMAIL_LIMIT = 10
IP_LIMIT = 50
DEVICE_LIMIT = 10

# A device token (OWASP "device cookie"): a signed claim that a browser has
# signed in to this email before. A stranger who is locking the address out
# holds none, so it exempts the owner from the email key and gives them a key of
# their own (the device id).
DEVICE_TOKEN_TTL = timedelta(days=180)

_EMAIL = "email"
_IP = "ip"
_DEVICE = "device"


def issue_device_token(email: str, device_id: str | None = None) -> str:
    """A fresh device token for `email`; pass the id of a valid one to renew it
    without changing which device it is."""
    now = datetime.now(timezone.utc)
    claims = {
        "typ": "device",
        "email": email.strip().lower(),
        "did": device_id or secrets.token_hex(16),
        "iat": now,
        "exp": now + DEVICE_TOKEN_TTL,
    }
    return jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def device_id_for(token: str | None, email: str) -> str | None:
    """The device id in `token` when it is valid, unexpired, a device token and
    bound to `email`; otherwise None (the attempt is treated as from no known
    device)."""
    if not token:
        return None
    try:
        claims = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
    except JWTError:
        return None
    did = claims.get("did")
    if claims.get("typ") != "device" or not isinstance(did, str) or not did:
        return None
    if claims.get("email") != email.strip().lower():
        return None
    return did


def client_ip(x_internal_auth: str | None, x_client_ip: str | None) -> str | None:
    """The address a sign-in came from, as the frontend reports it, or None.

    The backend has no Ingress (docs/architecture/gateway.md §2): its only
    caller is the frontend's server, so the socket peer is always the
    frontend's pod and says nothing about the person. The frontend therefore
    passes the address in `X-Client-IP`, and it is believed only when the
    request also carries `INTERNAL_SERVICE_SECRET` in `X-Internal-Auth`, the
    same proof `POST /auth/sso-login` asks for. Without that proof, or with no
    secret configured, there is no IP: counting by the pod's address would put
    every user in one bucket and let fifty wrong guesses lock everyone out.

    Only a public internet address counts. A non-public one (private,
    loopback, link-local, shared CGNAT, documentation ranges) is the cluster's
    or a proxy's, never a person's, so it gets no IP counter: counting it would
    put everyone behind that proxy in one bucket. An IPv4-mapped IPv6 address
    is judged, and keyed, as the IPv4 address it wraps.

    An IPv6 address is keyed by its /64, the smallest block one subscriber
    holds, so rotating through the low bits does not slip the limit.
    """
    secret = settings.INTERNAL_SERVICE_SECRET
    if not secret or not x_internal_auth or not secrets.compare_digest(x_internal_auth, secret):
        return None
    if not x_client_ip:
        return None
    try:
        address = ipaddress.ip_address(x_client_ip.strip())
    except ValueError:
        return None
    if address.version == 6 and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    if not address.is_global:
        return None
    if address.version == 6:
        return str(ipaddress.ip_network(f"{address}/64", strict=False))
    return str(address)


def _keys(email: str, ip: str | None, device_id: str | None = None) -> list[tuple[str, str, int]]:
    if device_id is not None:
        keys = [(_DEVICE, device_id, DEVICE_LIMIT)]
    else:
        keys = [(_EMAIL, email.strip().lower(), EMAIL_LIMIT)]
    if ip is not None:
        keys.append((_IP, ip, IP_LIMIT))
    return keys


async def blocked_by(db, email: str, ip: str | None, device_id: str | None = None) -> str | None:
    """"email", "device" or "ip" when that key has used up its failures, else
    None. With a `device_id` the device key stands in for the email key."""
    since = datetime.now(timezone.utc) - WINDOW
    for kind, key, limit in _keys(email, ip, device_id):
        count = await db[COLLECTION].count_documents(
            {"kind": kind, "key": key, "created_at": {"$gte": since}}
        )
        if count >= limit:
            return kind
    return None


async def record_failure(db, email: str, ip: str | None, device_id: str | None = None) -> None:
    now = datetime.now(timezone.utc)
    for kind, key, _limit in _keys(email, ip, device_id):
        await db[COLLECTION].insert_one(
            {
                "_id": secrets.token_hex(16),
                "kind": kind,
                "key": key,
                "created_at": now,
                "expires_at": now + WINDOW,
            }
        )


async def clear_email(db, email: str) -> None:
    await db[COLLECTION].delete_many({"kind": _EMAIL, "key": email.strip().lower()})


async def clear_device(db, device_id: str) -> None:
    """Forget one device's failures; the email key is left as it is."""
    await db[COLLECTION].delete_many({"kind": _DEVICE, "key": device_id})
