# ADR 0059 — A lockout a stranger cannot use, and an account check on every token

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-12 |
| **Affects** | `web-gateway/backend/app/core/login_throttle.py`, `security.py`, `sessions.py`, `app/api/v1/auth.py`, `users.py`, `app/models/user.py`; `web-gateway/frontend/lib/auth.ts`, `lib/device-cookie.ts`, `app/auth/signin/signin-form.tsx`; [`../architecture/authentication.md`](../architecture/authentication.md); builds on [ADR 0024](0024-who-may-run-a-simulation.md) |

## Context

Two weaknesses in sign-in and session handling.

1. `POST /auth/login` refused an email after 10 wrong passwords in 15 minutes, before looking at the password.
   Anyone could therefore lock any account out by guessing at it. The IP counter that would limit the damage does not
   help here: the ingress hands the backend a cluster address (`10.42.14.0`), which is not counted, so the email key is
   the only brake in practice and cannot simply be removed.
2. A JWT access token is stateless. Admin deactivation, a demotion and a logout all left it valid for up to
   `JWT_EXPIRE_MINUTES` (60), though the code claimed a deactivated user's next request "fails immediately". Only the
   refresh was cut off.

## Decision

1. **A device token exempts the owner from the email lockout.** A successful password sign-in returns `device_token`,
   a JWT signed with `SECRET_KEY` (`typ: device`, lowercased email, random device id, 180 days). The frontend keeps it in
   an httpOnly cookie of its own per account (`openghm_device_<first 16 hex of sha256(lowercased email)>`, at most 5 per
   browser; the old shared `openghm_device` is still read and retired once renewed) and sends the one for the email
   being tried with the next sign-in. When it is valid and for that email, the attempt skips the email key and is counted
   under the device id (10 per 15 minutes); the IP key still applies. A successful sign-in with a device token clears only
   that device's failures and leaves the email key alone: its failures are a stranger's, and clearing them at every owner
   sign-in would give the stranger ten fresh guesses each time. A sign-in without a device token still clears the email
   key, as the owner there has shown the password is right and no device key exists to hold the failures. Anything else is treated as today. A blocked email's message says to sign in from a known device, reset the
   password, or wait 15 minutes. A completed password reset clears the email's failures. SSO sign-in issues no token.
2. **Every access token is checked against Mongo.** `get_current_user` requires the token's `sid` session to exist
   and be unexpired, the user document to exist and be active, and it takes `role` and `name` from the document. A miss
   is a 401. Tokens without `sid` get the document check only. To keep it cheap, each positive answer is cached in the
   pod for 10 seconds per (session, user); sign-out, revocation, deactivation, deletion and role changes drop the
   local entry. The effect is at once on the pod that made the change and within about 10 seconds on the others.
   Mock identities (development only) are untouched.
3. **A refresh token is spent atomically.** `POST /auth/refresh` matches the session on the current token hash and
   unexpired `expires_at` and rotates it in one `find_one_and_update`, so parallel refreshes with one token give one 200
   and the rest 401, and a refresh racing a logout is 401.

## Alternatives considered

| Option | Why it lost |
|---|---|
| IP-only lockout | The IP is not a person's address on this deployment; it would be one bucket for everybody, or none. |
| Email-only lockout as it was | Lets a stranger lock any account out. |
| Exponential delay or CAPTCHA per email | Still hands a stranger a lever on the owner; CAPTCHA adds a vendor to every sign-in. |
| Short access tokens (a minute or two) | Multiplies refresh traffic and still leaves a window; the lookup is one indexed read per user per 10 s. |
| A revocation list checked per request | The same lookup, a second collection to keep consistent. |
| No cache | The frontend polls some GETs every few seconds; every poll would cost two reads. |

## Consequences

- A person on a new browser, with a locked email, must reset the password or wait; a device that signed in once is not
  affected by strangers.
- Every authenticated request costs at most two indexed Mongo reads per user per pod per 10 seconds.
- Revocation is not instant across pods: up to 10 seconds. Shortening `ACCOUNT_CACHE_TTL` trades reads for latency.
- A deactivated user's API calls are now 401, not 403 `account_inactive`; the frontend already treats 401 as a signed-out
  session.
- The test suite mints tokens without user documents in many places; `tests/route_helpers.py` registers each minted
  subject and `AccountDB` supplies a default document when a test has none, so the check itself is not bypassed.
