# Authentication and authorization — architecture

**Status: built.** Every mechanism below exists in the code today. CILogon has
run against the real provider locally, for connect and sign-in; `dev` is
configured with a client of its own and `prod` with none (§3). Registration values and setup steps are in
`ops/docs/reference/external-services.md` (private); this
page is the shape.

The gateway around it: [gateway.md](gateway.md).

---

## 1. Two questions, two modules

`web-gateway/backend/app/core/security.py` answers **who is this** — it decodes
the JWT and returns a `TokenPayload`.
`web-gateway/backend/app/core/authz.py` answers **is that identity allowed to
do this** — `require_permission(...)` as a route dependency, `can(...)` for
owner-or-privileged branches inside a handler.

They are separate because the second must never be answered by comparing role
strings. Roles are a closed set of four (`admin`, `staff`, `user`, `guest`) and
permissions are their own enum in `web-gateway/backend/app/core/roles.py`:

```
guest  repository:view
user   + job:submit, job:view:own, job:cancel:own, job:edit:own, job:delete:own
staff  + job:view:any, job:cancel:any, user:view:any, repository:manage, content:manage, email:manage
admin  + user:manage, job:publish:any, system:view, system:manage
```

`ROLE_PERMISSIONS` is the whole policy, in one file, as frozensets. "Who can
view any job" and "who can manage users" stay independent axes instead of an
org-chart rank baked into every call site. Staff can see and cancel any job but
not edit or delete one: a snapshot draft is private work, and `job:view:any` does
not imply a right to change it. `repository:manage` gates the two routes that
register a catalogue document by hand (`POST /repository/datasets` and
`/model-inputs`). `job:publish:any` lets an admin, and not staff, publish another
person's draft
([gateway.md](gateway.md#publishing-a-second-job-under-an-id-minted-first)): that makes
private work public.
`system:view` gates the System page and the Anvil scratch read, `system:manage`
clearing the spool cache. `content:manage` gates every write to the Community
page and the home page's feed (`/admin/community`, `/admin/home`). `email:manage`
gates the Email page, all of it: the quota, the senders, sending, the sent
messages and the files attached to a message (`/admin/email`). It is separate
from `system:*` so that staff can mail people without seeing the system page.

**Running a simulation needs more than a role**
([ADR 0024](../decisions/0024-who-may-run-a-simulation.md)). Every simulation spends
the one shared SLURM allocation, so the routes that create or submit a job do
not trust the token. They read the user's document at call time, through
`require_active_user` (a snapshot draft: derive and duplicate) and `require_submitter`
(a submit) in `authz.py`.

- **A submit needs:**
  - `is_active` and `email_verified`. The emailed link sets `email_verified`.
    An admin can also set it, but only to true, with "Mark verified" on the
    user's page, which calls `PATCH /users/{id}`. That spends the link and is
    audited as `user_admin_updated`;
  - role `admin` or `staff`, or role `user` with `can_run_simulations: true` (the "Can run simulations" switch
    on the user's page; the stored field keeps its name).
    Only an admin sets that flag, on `PATCH /users/{id}`, and the change is
    audited as `user_admin_updated`.
  - no more than `JOB_MAX_ACTIVE_PER_USER` (2) active jobs. Admin and staff are
    exempt.
  - a run that fits the user's run storage limit (1 TB and 10,000 files unless an admin set
    another on the user's page, [ADR 0058](../decisions/0058-a-user-has-a-run-storage-quota-and-a-run-has-a-retention-period.md)):
    `409 storage_quota_exceeded`, decided in the submit route, not here. Admin and staff are exempt.
- **A guest never holds the grant.** `PATCH /users/{id}` refuses `can_run_simulations: true` for a guest
  (400) and clears the flag when the role becomes guest, so a later promotion to user needs a new decision.
- **A new account tells the administrators.** Each registration (password, CILogon,
  or a completed CILogon sign-up) mails `ADMIN_NOTIFY_EMAIL` (default
  `admin@openghm.org`; a comma-separated list mails each address; empty turns it off) a link to the user's admin page, where the
  "Can run simulations" switch is. It is best-effort: a mail failure never fails the
  registration. `ACCOUNT_EMAIL_ENABLED=false` (the local compose file sets it) turns off every
  account mail, this one included: each is logged with its link instead.
- **A mock identity** (`security.py`'s `MOCK_USERS`) never submits, in any
  environment, even if a user document carries its id. It has no document
  unless someone creates one, so it cannot create snapshot drafts either
  (`account_not_found`).
- **Refusals** carry `detail = {code, message}`:
  - 403: `mock_identity`, `account_not_found`, `account_inactive`,
    `email_not_verified`, `not_permitted_to_run`, `permission_required`;
  - 429: `active_job_limit`.
- **A job the caller may not see is a 404** on every by-id job route, the same
  as a missing one. Staff and admin see and cancel through `job:view:any` and
  `job:cancel:any`.

The frontend's `web-gateway/frontend/proxy.ts` also gates `/dashboard` and `/admin`, but that is a
redirect for the user's benefit. Nothing is authorized there. It keeps the query
in `callbackUrl`, and treats a session whose refresh failed (`session.error`) as
signed out. A signed-in user without the role who opens `/admin/*` gets a real 403
(`forbidden()` in `app/admin/layout.tsx`, enabled by `experimental.authInterrupts`, rendered
by `app/forbidden.tsx` with a generic title). The one exception is a server action from a page that is already
open, which is let through so it can return "session expired" as data. A job
page then shows a sign-in banner instead of an error.

`/workspace` is not redirected. A signed-out visitor, or one whose session
ended, gets the Workspace page with a "Sign in to use the Workspace" (or "Your
session has ended") card in place of its content, whose Sign in button returns
to the same page and query. Each Workspace page decides this itself
(`workspaceSession()` in `web-gateway/frontend/lib/auth-guard.ts`). A job or
draft page shows the same card when the backend answers 401 to its first read.

## 2. Three ways to become a request identity

`get_current_user()` resolves in this order:

1. **`Authorization: Bearer <JWT>`** — HS256, signed with `SECRET_KEY`, decoded
   locally, then checked against Mongo (below). Works in every environment. A
   payload that no longer parses (a role renamed since the token was minted,
   say) is a 401, not a 500.
2. **`X-Mock-Role: admin|staff|user|guest`** — password-free login, honoured
   **only** when `ENVIRONMENT=development` **and** `ALLOW_MOCK_AUTH=true`. The
   frontend (`getBackendAuth()` in `web-gateway/frontend/lib/api-client.ts`) sends it
   only under `next dev`, for a session that carries no backend token.
3. Otherwise 401.

**A refresh token is spent atomically.** `POST /auth/refresh` rotates with one
`find_one_and_update` (`sessions.rotate_by_token`) that matches the session on the
current `token_hash` and an unexpired `expires_at` and writes the new hash in the same
step. Of N parallel refreshes with one token exactly one gets 200 and the rest 401, and a
refresh that races a logout (the session document is gone) is a 401 too.

**The token is not the whole answer**
([ADR 0059](../decisions/0059-a-lockout-a-stranger-cannot-use-and-an-account-check-on-every-token.md)).
A JWT is stateless, so on its own it would outlive a logout, a deactivation and a
demotion for up to `JWT_EXPIRE_MINUTES` (60). After decoding, `get_current_user`
therefore asks Mongo: the token's `sid` session must still exist in
`refresh_tokens` (and be unexpired), the user document must exist and be active,
and the request carries the document's current `role` and `name`, not the
token's. Any miss is a 401 (`Could not validate credentials`), so the frontend
treats it as an expired token and its refresh then fails. A token with no `sid`
(minted before sessions existed; the application mints none now) skips the
session check and gets the user-document check. A pod keeps each positive answer
for 10 seconds per (session, user) (`ACCOUNT_CACHE_TTL`, in-process), because the
frontend polls some GETs every few seconds; only successes are cached. So a
logout, deactivation, session revocation, deletion or role change takes effect
**at once on the pod that handled it** (`forget_session` / `forget_user` drop
that pod's entries) and **within about 10 seconds on any other pod**. Mock
identities (below) skip the check.

The two flags are separate on purpose. `ENVIRONMENT=development` also selects
logging and debug behaviour, so a dev-flavoured deployment that is reachable
from the internet keeps it and sets `ALLOW_MOCK_AUTH=false`. That is exactly
what `ops/k8s/overlays/dev/` does. Production ignores `X-Mock-Role` regardless of any
flag.

**With mock auth on, a request carrying no header at all is authenticated as
`user`** — not rejected. That is what makes local development frictionless and
what makes `ALLOW_MOCK_AUTH=true` on a public host a full authentication
bypass, not a weakening of one. `ENVIRONMENT` defaults to `production` and
`ALLOW_MOCK_AUTH` to `false`, so a deployment that forgets both lands in the
strict mode.

## 3. Sign-in paths

### Email and password

bcrypt hashes; `POST /auth/register` behind reCAPTCHA when a key is configured;
verification email and password reset by emailed token.

**A chosen password is 8 characters to 72 bytes, and the API enforces it.** (bcrypt reads
only the first 72 bytes, so a longer one is refused rather than silently cut: with it, any
ending would sign in. Typing one at sign-in or as the current password is a wrong password for the
same reason, `verify_password` in `security.py`.) A registration's name and organization follow the profile's rules (name
1 to 100 characters, organization at most 200, no control characters). Register,
reset-password and change-password all take theirs as `NewPassword`
(`web-gateway/backend/app/models/user.py`), so a short one is a 422 whose error
reads "must be at least 8 characters" for the `password` or `new_password` field.
The forms check the same length first, for a quicker answer.

**Failed password sign-ins are throttled in Mongo.** `POST /auth/login` records
each wrong password, and each attempt for an address with no password account, in
`login_failures` (`web-gateway/backend/app/core/login_throttle.py`; a TTL index on `expires_at` reaps
them). Within 15 minutes, 10 failures for one email, or 50 for one client IP, make
the next attempt a 429 before the password is looked at, so a correct one does not
get through; blocked attempts are not counted and are audited as `login_throttled`
with the reason. A correct sign-in without a device token, and a completed password
reset, clear the email's failures, not the IP's; a correct sign-in *with* a valid
device token clears only that device's failures and leaves the email key alone
(below).
An unknown address counts like a wrong password, so the throttle does not reveal
which accounts exist. CILogon sign-in neither counts nor is counted. The IP is the
browser's, not the frontend pod's: the backend has no Ingress, so the frontend's
sign-in call passes it in `X-Client-IP` (the last `X-Forwarded-For` entry) together
with `INTERNAL_SERVICE_SECRET`, and the backend believes it only with that proof.
Without it there is no IP counter, only the email one, because counting the pod's
address would let fifty bad guesses lock out everyone. An IPv6 client is keyed by
its /64, and only a public address counts. On Anvil Cloud (checked 2026-10-18 on
dev) the ingress gives every request `X-Forwarded-For: 10.42.14.0`, a cluster
address, so there only the per-email limit applies.

**The email limit cannot be allowed to lock the owner out.** Anyone can type 10
wrong passwords for an address they do not own, and on our deployment the email
key is the only brake, so on its own it would let a stranger block any account.
It uses the OWASP device-cookie design: every successful password sign-in
returns a `device_token`, a JWT signed with `SECRET_KEY` (`typ: device`, the
lowercased email, a random device id, 180 days). The frontend keeps it in an
httpOnly cookie **per account**, `openghm_device_<first 16 hex of sha256(lowercased email)>`
(Secure when `AUTH_URL` is https, SameSite=Lax, path `/`, 180 days; set in `authorize()` in
`web-gateway/frontend/lib/auth.ts`, which runs inside the `/api/auth` route handler, and
renewed on each success; names in `lib/device-cookie.ts`). One cookie per account because
a token is bound to one email, so a single shared cookie would exempt only the last
account signed in to in that browser. A browser keeps at most 5 of them. The pre-existing
shared cookie `openghm_device` is still read as a fallback, and removed once it is renewed
for the account it belongs to. The cookie for the email being tried is sent back as
`device_token` in `POST /auth/login`. If it is valid, unexpired and for the email being
tried, that attempt skips the email key: its failures are counted under the device
id (`kind: device`, 10 per 15 minutes) and the IP key as before. On success
with a device token only that device's failures are cleared: the email key's failures
are a stranger's, and wiping them at each owner sign-in would hand the stranger ten
fresh guesses every time. A missing, tampered, expired or other-email token changes
nothing. A blocked email is told it
can sign in from a device it has used before, reset the password, or wait 15
minutes. CILogon sign-in issues no device token; an SSO-only account has no
password to guess.

**An email address is lowercased wherever it is taken or stored.** Every request
model that carries one uses `LowercaseEmail`
(`web-gateway/backend/app/models/user.py`), because `users.email` is the unique
key and is looked up by equality: `Ada@Purdue.edu` and `ada@purdue.edu` would
otherwise be two accounts. `main.py` lowercases the addresses stored before that
at every startup (`web-gateway/backend/app/core/account_startup.py`). Two accounts that would collide
once lowercased are left exactly as they are, and a warning names both ids.

Sign-in goes through NextAuth's credentials provider, server-side. A refusal
reaches the sign-in page as one line for a wrong email or password alike; only
two reasons are named, as the `code` of the refusal: `deactivated` (the backend
says so only after the password was right) and `rate_limited` (a 429). The other
five — register, verify-email, forgot-password, reset-password, confirm-link —
run before a session exists and post to the frontend's own
`/api/public-auth/<action>` Route Handler, which forwards them
([gateway.md §2](gateway.md#2-the-request-path)).

An emailed link spends its token only when the person on the page presses
its button — the verify-email and confirm-link pages send nothing on load.
Mail providers open the links in a message before delivering it, and Purdue's
does: on `dev` a verification was spent 25 seconds after sending, minutes
before the mail reached the inbox. Spending on load would let that scanner
verify an address, or confirm a password someone else staged on the account
through `register`. Every email is built from one layout,
`web-gateway/backend/app/services/email_templates.py`, with an HTML and a
plain-text part.

**Link lifetimes.** A password-reset link lasts 1 hour; a verification link and a
confirm-link link last 24. `POST /auth/resend-verification` (the profile's
verification notice) mails a new verification link at most once a minute (429
with the seconds to wait) and answers 400 for an address already verified. A
signed-in user changes their password with `POST /auth/change-password`, which
needs the current one (401 when wrong, 400 for an account with no password) and
signs out every *other* device while the calling one gets fresh tokens; a reset
signs out all of them.

### CILogon

CILogon, an OIDC broker in front of many identity providers (Purdue, ORCID,
Google), works the way "Sign in with Google" does on an ordinary site
([ADR 0035](../decisions/0035-cilogon-is-ordinary-sso.md)): an identity is
connected to one account, and a connected identity signs in to it. It has run
against the real provider locally, for sign-in and for connecting from the
profile. `dev` sets a client id and `prod` leaves it empty, so CILogon is
offered on `dev` only.

Two halves, both in the gateway:

- `web-gateway/frontend/lib/auth.ts`'s `cilogonProvider()` returns an OIDC
  provider, or `undefined` when `CILOGON_CLIENT_ID` or `CILOGON_CLIENT_SECRET` is
  empty, in which case NextAuth never lists it. `cilogonConfigured` exports that
  decision, made on the server, so the profile page offers "Connect CILogon" only
  where it can work. The sign-in page's button is gated on `getProviders()` at
  runtime, not on a build-time flag, so it appears by itself once the variables
  are set and the pod restarts. `CILOGON_CLIENT_ID` is `""` in
  `ops/k8s/base/frontend.yml`; registering a client is
  `ops/docs/reference/external-services.md` (private).
- `POST /auth/sso-login` accepts an identity NextAuth has already verified.

The trust model is the part worth understanding before touching it. **The
backend never talks to CILogon.** NextAuth performs the OIDC handshake and
verifies the `id_token` against CILogon's JWKS server-side; `POST /auth/sso-login`
then trusts NextAuth's assertion, authenticated by `INTERNAL_SERVICE_SECRET` —
one random string that must be byte-identical on frontend and backend. Without
it that endpoint would let anyone mint a session for any email by naming it,
which is why it is empty by default rather than having a guessable placeholder.

**An account holds at most one identity.** `sso_provider`, `sso_external_id`
(CILogon's `sub`, never sent to a browser) and `sso_email` are fields of the
`users` document, and a unique index on `sso_external_id`, partial over strings
(`web-gateway/backend/app/core/account_startup.py`; `deploy/local/mongo/init-mongo.js` seeds the same
one), keeps an identity on one account. `sso_email` is the address CILogon gave
on the identity's last sign-in. It may differ from the account's `email`, and the
profile shows it so the owner can tell which identity is connected.

#### Signing in

`POST /auth/sso-login` decides in this order:

1. **The identity is connected to an account**: sign in to that account. The
   session's id, name and email are the account's, taken from the backend's
   answer in the `signIn` callback of `web-gateway/frontend/lib/auth.ts`; the CILogon profile never
   supplies them. `sso_email` is refreshed to what CILogon gave this time.
2. **The identity is unknown and CILogon gave an email that an account holds**
   (compared lowercase): connect the identity to that account and sign in,
   setting `email_verified`. CILogon's assertion of the address is trusted, as an
   ordinary site trusts Google's. Two accounts are refused: a deactivated one
   (401), and one already connected to a *different* identity (409; the person
   signs in with that one).
   If the account's address was **not verified**, connecting it also removes its
   password and revokes every one of its sessions before the new one is issued:
   someone else may have registered the owner's address and know that password.
   The owner can set one again through forgot-password. A verified account keeps
   its password and its other sessions. The audit event `sso_account_linked`
   records `via: "email"` and whether the password was removed.
3. **The identity is unknown and no account holds the address**: create an
   account (`role: user`, `email_verified: true`) with `sso_email` set.
4. **CILogon gave no email**: the flow below.

Whichever account results, CILogon's `idp_name` (e.g. "Purdue University Main
Campus", with the `org.cilogon.userinfo` scope) fills its **`organization`** only
while that is empty; it never overwrites one the user set through
`PATCH /users/me`.

A refused sign-in does not end on NextAuth's error page, which cannot say why.
`signIn` returns a redirect to `/auth/signin?sso=` `conflict` (409),
`deactivated` (401 whose detail says so) or `failed` (anything else, including
an unreachable backend), and the sign-in page words each. NextAuth's own
`?error=` reads as `failed`.

#### Connecting from the profile

Connecting is for an identity whose address differs from the account's (a work
address against a personal one), so the account is named by the request rather
than matched by email:

1. **Connect CILogon** on the profile calls `POST /auth/sso-connect-intent`
   (signed in; 409 if the account already has an identity). The backend stores a
   10-minute document of kind `connect` in `pending_sso_signups` and returns its
   token. The server action `connectCilogon` keeps it in the httpOnly,
   `SameSite=Lax` cookie `openghm_sso_connect`, as `${userId}:${token}`; Lax is
   what lets the cookie come back on CILogon's cross-site redirect.
2. The browser goes to CILogon with `prompt=login`, so a CILogon session someone
   else left open in this browser is not what gets connected.
3. The `signIn` callback reads the cookie and deletes it, whatever happens. It
   passes the token as `connect_token` only while `auth()` says the user the
   cookie names is still the one signed in; for anyone else, or nobody, the
   cookie is ignored and this is an ordinary sign-in.
4. With a `connect_token`, `POST /auth/sso-login` is not a sign-in. The intent is
   spent whatever follows. The identity is attached to the intent's account;
   the account's email never changes, `email_verified` is set only when CILogon's
   address equals the account's, and `organization` is filled only if empty. It
   answers `connected` with no tokens, and the callback returns to
   `/dashboard/profile?sso=connected`, leaving the existing session untouched.
   An identity another account holds is a 409, an account that meanwhile got an
   identity is a 409, a bad or expired token is a 400, a deactivated account is a
   401; the callback sends a 409 to `?sso=conflict` and any other failure to
   `?sso=failed`. The profile toasts the result once. `sso_account_linked` is
   audited with `via: "profile"`.

Nothing is merged: an identity already held by another account stays there, and
a person with two accounts is sorted out by an administrator.

#### Disconnecting, and a password for a CILogon-only account

`DELETE /users/me/sso` removes the three fields. It is refused (400) when no
identity is connected, and when the account has no password, since CILogon would
be its only way in. `sso_account_unlinked` is audited.

An account CILogon created has no password, so `POST /auth/forgot-password` mails
a link to any **active** account that has a password *or a verified email*. The
link carries `&set=1` when there is no password, and the email and
`/auth/reset-password` then say "Set a password" rather than "Reset". It still
answers 200 for every address. Setting a password revokes the account's sessions,
as a reset does.

`GET /users/me` and the admin's user detail expose `sso_provider`, `sso_email`
and `has_password`, never `sso_external_id` or the hash. The profile's "Sign-in
methods" lists the password and, where CILogon is configured, its state; the
admin card's "Sign-in method" row names CILogon and `sso_email`.

### CILogon when the provider withholds an email

Not every identity provider behind CILogon releases one; ORCID in particular
often does not, depending on the user's own privacy settings. `email` is the
unique key, so the account cannot be created:

1. `POST /auth/sso-login` stashes what it does have — external id, provider,
   name and organization if present — in `pending_sso_signups` (kind `signup`, a
   30-minute TTL) and returns `{status: "needs_completion", completion_token}`.
2. `signIn()` in `web-gateway/frontend/lib/auth.ts` sees that status and
   returns a redirect to `/auth/complete-profile?token=…` instead of finishing
   sign-in. Returning a URL from that callback is what NextAuth treats as a
   redirect.
3. That page collects the missing email and name and hands them to a second
   NextAuth provider, `sso-complete`, which calls
   `POST /auth/complete-sso-signup` server-side and signs the user in with the
   result. The account is created with `email_verified: false`, because this
   address was typed by the user rather than asserted by the identity provider,
   so it goes through the normal verification flow. If an account already holds
   that address, nothing is attached: the identity is staged on it and a
   confirmation email goes to the address (`POST /auth/confirm-link`), because a
   typed address proves nothing. `POST /auth/register` does the same for a
   password when the address belongs to an account with none.

No reCAPTCHA on that page: reaching it already required a successful sign-in
with a real identity provider, a higher bar than a captcha adds.

## 4. Sessions and tokens

| | |
|---|---|
| Access token | JWT, `JWT_EXPIRE_MINUTES` (60), carries `sub`, `email`, `name`, `role`, `sid` |
| Refresh token | opaque random string, `REFRESH_TOKEN_EXPIRE_DAYS` (30) |
| Stored | only the refresh token's SHA-256, in `refresh_tokens` |

**One document per sign-in.** Signing in on a second device does not
disturb the first — that is the whole reason the collection exists rather than
a field on the user. A row goes when its device signs out, when it is revoked,
or 30 days after its last refresh; a browser that drops its cookie without
signing out leaves its row until then, so one person's list can hold several
rows for the same machine. Registering starts no session: the form sends the
new user to sign in. The session id also rides in the access token's `sid`
claim, which is how `POST /auth/logout` revokes just the calling device without
the client ever sending its refresh token back.

**Refreshing rotates in place.** The presented token stops working immediately,
so a stolen refresh token is detectable: whoever refreshes second gets a 401.

Everything is revoked, on every device, when the account's control may have
changed hands — password reset, admin deactivation. A user has no page for
their own devices; only an admin can list and revoke them (below). Revoking a
session ends its access token too, within the 10 seconds above.

The same view over *another* user, `/users/{id}/sessions`, is gated on
`user:manage` — **admin only, not staff**, unlike the rest of the staff
read-surface. A session row's `user_agent` is device-fingerprinting data about
a named person, and the only reason to look at one is to decide whether to
revoke it, so reading and revoking share a gate instead of splitting read from
write.

A Mongo TTL index on `expires_at` reaps expired sessions. Every read path still
checks expiry itself rather than trusting it, because Mongo's reaper runs about
once a minute.

**Deploying this into an environment that predates it needs
`just migrate-sessions` (against a cluster, the `k8s-migrate-sessions` recipe
in the private ops repository)**, which carries
existing single-field refresh tokens into the collection. Skip it and everyone
signed in at deploy time is silently signed out. A fresh environment does not
need it — there is nothing to carry.

## 5. Accounts and who manages them

A `users` document holds the account: `email` (unique, lowercase), `name`,
`organization`, `role`, `is_active`, `email_verified`, `can_run_simulations`, the
password hash and the CILogon fields (§3).

- **Self-service.** `GET /users/me` returns the profile with how the account
  signs in; `PATCH /users/me` changes only `name` and `organization`, because its
  model has no `role`. The profile page (`/dashboard/profile`) adds the sign-in
  methods card, the verification notice with its
  resend button, and Connect and Disconnect CILogon (§3).
- **Directory.** `GET /users` (`role`, `is_active`, and `q`, a case-insensitive
  substring of email or name; at most 100 a page) and `GET /users/{id}` (adding
  the live session count, the account's jobs by status and its last sign-in) need
  `user:view:any`: staff and admin.
- **Changes.** `PATCH /users/{id}` needs `user:manage`: `role`, `is_active`,
  `can_run_simulations`, or `email_verified: true` (never false). It never
  targets the caller's own account, for any field (400), and it refuses to take
  the last active admin out of the role or deactivate them (400). Deactivating
  revokes every session at once; each change is audited as `user_admin_updated`.
  A deactivated account cannot sign in or refresh (401), and its existing
  access tokens are refused on every route (401) because the session is gone and
  the document is inactive (§2): at once on the pod that took the change, within
  about 10 seconds elsewhere. A role change applies to existing tokens the same
  way. `account_inactive` remains the gate's answer for any caller that reaches
  it with an inactive document.
- **The admin console.** `/admin` opens for staff and admin; any other role sees
  a page that says so. Staff get Overview, Users, Simulations and the Audit log,
  read-only (a user's role and status controls and their device list are the
  admin's), Home and Community (`content:manage`) and Email (`email:manage`). Admin also gets System
  (`system:view`). The frontend hides what a role cannot use, and the backend
  decides again on every call ([gateway.md §7](gateway.md#7-audit-log)).
