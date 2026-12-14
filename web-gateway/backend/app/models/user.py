from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, EmailStr, Field, StrictBool, field_validator
from pydantic_core import PydanticCustomError
from datetime import datetime
import unicodedata

from app.core.roles import RoleField
from app.models.text import SingleLine

# An address as a request carries it. EmailStr lowercases only the domain, but
# users.email is the account's unique key and looked up by equality, so
# `Ada@Purdue.edu` and `ada@purdue.edu` would be two accounts. Every request
# model that takes an address uses this, so what is stored and what is looked
# up are both lowercase.
LowercaseEmail = Annotated[EmailStr, AfterValidator(str.lower)]

# The one rule for a password someone chooses: registration, a reset link and
# a change all take theirs through `NewPassword`. The frontend checks the same
# length for a quicker answer, but this is the check that holds. It is a
# custom error so the 422 reads "must be at least 8 characters" for the field
# the form names, not pydantic's "Value error, ..." wrapping.
MIN_PASSWORD_LENGTH = 8
# bcrypt reads only the first 72 bytes: with a longer password any ending would
# sign in, and the person would never know. Refuse it instead of truncating.
MAX_PASSWORD_BYTES = 72


def _long_enough(value: str) -> str:
    if len(value) < MIN_PASSWORD_LENGTH:
        raise PydanticCustomError(
            "password_too_short",
            "must be at least {min_length} characters",
            {"min_length": MIN_PASSWORD_LENGTH},
        )
    if not value.strip():
        raise PydanticCustomError("password_blank", "must not be only whitespace")
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError:  # a lone surrogate: bcrypt could not take it
        raise PydanticCustomError("invalid_text", "must be valid text")
    if size > MAX_PASSWORD_BYTES:
        raise PydanticCustomError(
            "password_too_long",
            "must be at most {max_bytes} bytes (about {max_bytes} characters)",
            {"max_bytes": MAX_PASSWORD_BYTES},
        )
    return value


NewPassword = Annotated[str, AfterValidator(_long_enough)]


class TokenPayload(BaseModel):
    """Decoded payload passed between Next.js and FastAPI."""

    sub: str
    email: EmailStr
    role: RoleField
    name: str
    # Session id (app.core.sessions) — lets POST /auth/logout revoke just
    # the calling device. Optional because tokens minted before multi-device
    # sessions existed, and the dev X-Mock-Role path, carry no session.
    sid: str | None = None


class UserDB(BaseModel):
    """Shape of a document stored in the MongoDB users collection."""

    id: str = Field(alias="_id")
    email: EmailStr
    name: str
    role: RoleField
    organization: str | None = None
    password_hash: str | None = None
    # NOTE: refresh tokens moved to their own collection (app.core.sessions)
    # to support one session per device. Legacy docs may still carry
    # refresh_token_hash / refresh_token_expires_at; those fields are
    # migrated by deploy/local/mongo/migrate_sessions.js and ignored here.
    email_verified: bool = False
    verify_token_hash: str | None = None
    verify_token_expires_at: datetime | None = None
    verify_token_sent_at: datetime | None = None
    reset_token_hash: str | None = None
    reset_token_expires_at: datetime | None = None
    is_active: bool = True
    # Whether a `role: user` may run a simulation (ADR 0024). Only an
    # administrator sets it. admin and staff are permitted implicitly, so it
    # matters for role `user` alone. Legacy documents carry no such key: absent
    # means False.
    can_run_simulations: bool = False
    # An administrator's run-storage limits for this one user (ADR 0058), in bytes and in files; absent
    # or null is the default (`RUN_STORAGE_QUOTA_BYTES`, `RUN_STORAGE_QUOTA_FILES`).
    storage_quota_bytes: int | None = None
    storage_quota_files: int | None = None
    sso_provider: str | None = None
    sso_external_id: str | None = None
    # The address CILogon gave on the identity's last sign-in. It may differ
    # from `email` (a work address connected to a personal account), so it is
    # kept apart to show which identity is connected.
    sso_email: str | None = None
    # Set when a self-typed email (register, or ORCID's complete-sso-signup)
    # collides with an *existing* account under a different auth method.
    # Since that email isn't verified at the point of collision, the new
    # credential is staged here instead of applied immediately, and only
    # takes effect once the owner clicks the confirm-link email — see
    # POST /auth/confirm-link. `pending_link` holds either
    # {"type": "password", "password_hash": ...} or
    # {"type": "sso", "sso_provider": ..., "sso_external_id": ...}.
    pending_link: dict | None = None
    link_token_hash: str | None = None
    link_token_expires_at: datetime | None = None
    link_token_sent_at: datetime | None = None
    created_at: datetime
    updated_at: datetime

    model_config = {"populate_by_name": True}


class UserResponse(BaseModel):
    """Shape returned to callers of /users/me and /users (admin list)."""

    id: str
    #: Plain text on the way out: one stored address that fails EmailStr must not fail the whole list.
    email: str
    name: str
    role: RoleField
    organization: str | None = None
    email_verified: bool = False
    is_active: bool = True
    can_run_simulations: bool = False
    #: The user's own run-storage limits (ADR 0058); null is the default one.
    storage_quota_bytes: int | None = None
    storage_quota_files: int | None = None
    created_at: datetime | None = None


class UserProfileResponse(UserResponse):
    """GET /users/me: the account plus how it signs in. Never the provider's
    own id for the identity (`sso_external_id`) or the password hash, only
    whether a password exists."""

    sso_provider: str | None = None
    sso_email: str | None = None
    has_password: bool = False


# --- Auth request/response models ---


class LoginRequest(BaseModel):
    email: LowercaseEmail
    password: str
    # The browser's device token from an earlier sign-in (app.core.login_throttle).
    device_token: str | None = None


class RegisterRequest(BaseModel):
    email: LowercaseEmail
    password: NewPassword
    name: str
    organization: str | None = None
    # Verified server-side against Google's siteverify API before the
    # account is created. See app.services.recaptcha — an empty
    # RECAPTCHA_SECRET_KEY (local dev default) skips verification entirely,
    # so this stays optional rather than required.
    recaptcha_token: str | None = None

    # The same rules as editing the profile (UserUpdateRequest): an account
    # must not be able to start with a name the profile page would refuse to
    # save, or one Mongo cannot store.
    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _clean_name(v)

    @field_validator("organization")
    @classmethod
    def _organization(cls, v: str | None) -> str | None:
        return _clean_organization(v)


class SsoLoginRequest(BaseModel):
    """POST /auth/sso-login — see app.core.config.INTERNAL_SERVICE_SECRET
    for the trust model. `external_id` is the OIDC provider's stable
    subject claim (`sub`), used as the lookup key instead of email since
    email addresses can be reassigned/changed at the identity provider.

    `email` and `name` are optional because not every provider releases
    them — ORCID in particular often withholds email depending on the
    user's own ORCID privacy settings. When email is missing, the endpoint
    can't create an account outright (email is the unique key) and instead
    returns a completion token — see SsoLoginResponse.
    """

    email: LowercaseEmail | None = None
    name: str | None = None
    external_id: str
    provider: str
    # Organization as asserted by the identity provider (e.g. CILogon's
    # idp_name, "Purdue University Main Campus") — trusted at face value
    # since it comes from the IdP, not typed in by the user.
    organization: str | None = None
    # Set when a signed-in user pressed "Connect CILogon" on their profile
    # (POST /auth/sso-connect-intent): the call is then not a sign-in but
    # attaches this identity to that user. The account's own email plays no
    # part, so the two may differ.
    connect_token: str | None = None


class CompleteSsoSignupRequest(BaseModel):
    completion_token: str
    email: LowercaseEmail
    name: str


# The explicit bidirectional overrides, embeddings and isolates (U+202A-202E, U+2066-2069). One in a
# name reorders the text around it in every list that shows it (an admin's user list, the audit
# log); nobody types one by accident. The zero-width joiners emoji and Persian need are not in it.
_BIDI_CONTROLS = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")


def _encodable(value: str) -> str:
    """Refuse a string Mongo cannot store (a lone surrogate fails UTF-8)."""
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise PydanticCustomError("invalid_text", "must be valid text")
    if any(ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0 for c in value):
        raise PydanticCustomError("invalid_text", "must not contain control characters")
    if any(c in _BIDI_CONTROLS for c in value):
        raise PydanticCustomError("invalid_text", "must not contain text-direction override characters")
    return value


def display_name(name: object, email: str | None) -> str:
    """A name a token can carry. A legacy account whose name is null or
    missing falls back to the local part of its address."""
    if isinstance(name, str) and name.strip():
        return name
    return (email or "").split("@")[0]


def _clean_name(v: str | None) -> str:
    if v is None:
        raise PydanticCustomError("name_required", "name cannot be null")
    v = _encodable(v).strip()
    if not 1 <= len(v) <= 100:
        raise PydanticCustomError("name_length", "name must be 1 to 100 characters")
    # Zero-width and other invisible characters are not whitespace to str.strip, so a name made of
    # nothing else would pass and show as a blank.
    if all(unicodedata.category(c)[0] in "ZC" for c in v):
        raise PydanticCustomError("name_length", "name must contain a visible character")
    return v


def _clean_organization(v: str | None) -> str | None:
    if v is None:
        return None
    v = _encodable(v).strip()
    if len(v) > 200:
        raise PydanticCustomError(
            "organization_length", "organization must be at most 200 characters"
        )
    return v or None


class UserUpdateRequest(BaseModel):
    """PATCH /users/me — self-service profile edits only. No `role` field:

    role changes must go through admin user-management (USER_MANAGE), never
    through a user editing their own profile.
    """

    name: str | None = None
    organization: str | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str:
        return _clean_name(v)

    @field_validator("organization")
    @classmethod
    def _organization(cls, v: str | None) -> str | None:
        return _clean_organization(v)


class UserListResponse(BaseModel):
    items: list[UserResponse]
    total_count: int
    page: int
    total_pages: int


class UserStorageResponse(BaseModel):
    """What a user's runs hold on Anvil scratch against their limits (ADR 0058)."""

    used_bytes: int
    used_files: int
    #: The limits in force: the user's own, else the defaults.
    quota_bytes: int
    quota_files: int
    runs: int = 0
    #: admin and staff are measured but never refused.
    exempt: bool = False


class UserDetailResponse(UserProfileResponse):
    """GET /users/{user_id} — admin/staff drill-down on one account.

    Extends UserProfileResponse rather than exposing the raw document: the
    stored doc carries password_hash, reset_token_hash, verify_token_hash and
    sso_external_id, none of which may ever reach a response. Built
    field-by-field in the handler, never via UserDetailResponse(**doc).
    """

    updated_at: datetime | None = None
    active_session_count: int = 0
    job_counts: dict[str, int] = Field(default_factory=dict)
    last_login_at: datetime | None = None
    storage: UserStorageResponse | None = None


class SessionRevokeResponse(BaseModel):
    revoked: int


class UserAdminUpdateRequest(BaseModel):
    """PATCH /users/{user_id} — admin-only (Permission.USER_MANAGE).

    Deliberately separate from UserUpdateRequest: this is the one place
    role, is_active and can_run_simulations can be changed, and it's never
    reachable from a user editing their own profile (see app/api/v1/users.py's self-role and
    last-admin guards for why that matters).

    `email_verified` only goes one way: an admin can vouch for an address
    (the user never got the mail, or it was lost to a filter), not take a
    verification away.
    """

    role: RoleField | None = None
    is_active: StrictBool | None = None
    can_run_simulations: StrictBool | None = None
    # Run-storage limits for this user (ADR 0058): a number sets one, null goes back to the default.
    storage_quota_bytes: int | None = Field(default=None, ge=0, le=10**15)
    storage_quota_files: int | None = Field(default=None, ge=0, le=10**9)
    email_verified: Literal[True] | None = None
    # Profile fixes (a misspelt name, a changed institution, a new address).
    # A new address is stored unverified: see admin_update_user.
    email: LowercaseEmail | None = None
    name: SingleLine | None = Field(default=None, min_length=1, max_length=100)
    organization: SingleLine | None = Field(default=None, max_length=200)

    @field_validator("role", "is_active", "can_run_simulations")
    @classmethod
    def _not_cleared(cls, value):
        # These three have no "unset": a null stored on the account is not a
        # state the rest of the code (the response models, the permission
        # check) can read, and it made every later read of that user a 500.
        if value is None:
            raise ValueError("cannot be null; omit the field to leave it as it is")
        return value

    @field_validator("email_verified", mode="before")
    @classmethod
    def _only_a_json_true(cls, v):
        # Literal[True] would also take 1 and "true"; only the JSON value counts.
        if v is not None and v is not True:
            raise PydanticCustomError("not_true", "must be true or left out")
        return v


class AuditLogEntry(BaseModel):
    id: str
    action: str
    # Defaulted, not required: events written before the category field
    # existed (see app.core.audit) have no `category` key at all.
    category: str = "auth"
    actor_id: str
    actor_email: str | None = None
    target_id: str | None = None
    detail: dict | None = None
    created_at: datetime


class AuditLogListResponse(BaseModel):
    items: list[AuditLogEntry]
    total_count: int
    page: int
    total_pages: int


class RefreshRequest(BaseModel):
    refresh_token: str


class SessionEntry(BaseModel):
    """One signed-in device (app.core.sessions)."""

    id: str
    created_at: datetime
    last_used_at: datetime
    user_agent: str | None = None
    # True for the session making the request, so a UI can label it
    # "this device" and avoid offering to sign itself out by surprise.
    current: bool = False


class SessionListResponse(BaseModel):
    items: list[SessionEntry]


class ForgotPasswordRequest(BaseModel):
    email: LowercaseEmail


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: NewPassword


class VerifyEmailRequest(BaseModel):
    token: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: NewPassword


class ConfirmLinkRequest(BaseModel):
    token: str


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    refresh_token: str
    expires_in: int
    user: UserResponse
    # Set on a password sign-in: the frontend keeps it in an httpOnly cookie
    # and sends it back with the next one.
    device_token: str | None = None


class RegisteredResponse(BaseModel):
    """What POST /auth/register answers for a new account. It carries no
    tokens: the form sends the user to sign in, and that sign-in starts the
    device's session. Tokens minted here were never used, and each left a
    session row labelled with the Next.js server's user agent ("node")."""

    status: str = "registered"
    email: EmailStr


class LinkPendingResponse(BaseModel):
    """Returned instead of AuthResponse when a self-typed email (register,
    or ORCID's complete-sso-signup) matches an existing account under a
    different auth method. Deliberately carries no tokens — see
    app.api.v1.auth's pending-link mechanism for why."""

    status: str = "link_pending"
    email: EmailStr


class SsoLoginResponse(BaseModel):
    """Discriminated on `status`: "ok" carries the usual login tokens,
    "needs_completion" means the caller must collect the missing fields
    (see POST /auth/complete-sso-signup) before an account can exist, and
    "connected" answers a `connect_token`: the identity is now attached to the
    signed-in user, who needs no tokens (they already have a session)."""

    status: str
    auth: AuthResponse | None = None
    completion_token: str | None = None


class SsoConnectIntentResponse(BaseModel):
    connect_token: str
