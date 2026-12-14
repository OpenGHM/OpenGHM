import math
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core import sessions
from app.core.audit import log_event
from app.core.authz import require_permission
from app.core.database import get_db
from app.core.roles import Permission, Role
from app.core.security import forget_user, get_current_user
from app.models.job import ACTIVE_STATUSES
from app.services import run_storage
from app.models.user import (
    display_name,
    SessionEntry,
    SessionListResponse,
    SessionRevokeResponse,
    TokenPayload,
    UserAdminUpdateRequest,
    UserDetailResponse,
    UserListResponse,
    UserProfileResponse,
    UserResponse,
    UserStorageResponse,
    UserUpdateRequest,
)

router = APIRouter(prefix="/users", tags=["users"])


async def _storage_of(db, doc: dict) -> UserStorageResponse:
    """The user's runs on scratch against their limits (`run_storage`, ADR 0058)."""
    usage = await run_storage.usage_of(db, str(doc["_id"]))
    quota = run_storage.quota_of(doc)
    return UserStorageResponse(
        used_bytes=usage.bytes,
        used_files=usage.files,
        quota_bytes=quota.bytes,
        quota_files=quota.files,
        runs=usage.runs,
        exempt=run_storage.is_exempt(doc.get("role")),
    )


def _to_user_response(doc: dict) -> UserResponse:
    return UserResponse(
        id=str(doc["_id"]),
        email=doc["email"],
        name=display_name(doc.get("name"), doc.get("email")),
        role=doc["role"],
        organization=doc.get("organization"),
        email_verified=doc.get("email_verified", False),
        is_active=doc.get("is_active", True),
        can_run_simulations=doc.get("can_run_simulations", False),
        storage_quota_bytes=doc.get("storage_quota_bytes"),
        storage_quota_files=doc.get("storage_quota_files"),
        created_at=doc.get("created_at"),
    )


def _to_profile_response(doc: dict) -> UserProfileResponse:
    """The account with how it signs in. `has_password` is a bool so the hash
    itself never leaves, and the provider's own id for the identity
    (`sso_external_id`) is not here."""
    return UserProfileResponse(
        **_to_user_response(doc).model_dump(),
        sso_provider=doc.get("sso_provider"),
        sso_email=doc.get("sso_email"),
        has_password=bool(doc.get("password_hash")),
    )


@router.get("/me", response_model=UserProfileResponse)
async def get_me(
    current_user: TokenPayload = Depends(get_current_user),
):
    """Return the authenticated user's profile from MongoDB."""
    db = get_db()
    doc = await db.users.find_one({"_id": current_user.sub})

    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"User {current_user.sub} not found in database",
        )

    return _to_profile_response(doc)


@router.patch("/me", response_model=UserProfileResponse)
async def update_me(
    body: UserUpdateRequest,
    current_user: TokenPayload = Depends(get_current_user),
):
    """Update the authenticated user's own profile.

    Deliberately narrow: only `name` and `organization` are settable here.
    `UserUpdateRequest` has no `role` field at all, so there is no way for a
    self-edit to escalate privilege — role and is_active changes go through
    PATCH /users/{user_id} below (Permission.USER_MANAGE), which explicitly
    refuses to target the caller's own account.
    """
    db = get_db()
    updates = {k: v for k, v in body.model_dump(exclude_unset=True).items()}

    if updates:
        updates["updated_at"] = datetime.now(timezone.utc)
        result = await db.users.update_one(
            {"_id": current_user.sub}, {"$set": updates}
        )
        if result.matched_count == 0:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"User {current_user.sub} not found in database",
            )

    doc = await db.users.find_one({"_id": current_user.sub})
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"User {current_user.sub} not found in database",
        )

    return _to_profile_response(doc)


@router.delete("/me/sso", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_sso(current_user: TokenPayload = Depends(get_current_user)):
    """Disconnect the CILogon identity from the caller's account.

    Refused while the account has no password: CILogon would be its only way
    in, and removing it would strand the account. The identity is dropped, not
    kept aside, so it can be connected to this or another account afterwards.
    """
    db = get_db()
    doc = await db.users.find_one({"_id": current_user.sub})
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"User {current_user.sub} not found in database",
        )
    if not doc.get("sso_external_id"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No CILogon identity is connected to this account.",
        )
    if not doc.get("password_hash"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This account has no password, so CILogon is its only way to sign in.",
        )

    await db.users.update_one(
        {"_id": current_user.sub},
        {
            "$set": {"updated_at": datetime.now(timezone.utc)},
            "$unset": {"sso_provider": "", "sso_external_id": "", "sso_email": ""},
        },
    )
    await log_event(
        "sso_account_unlinked",
        actor_id=current_user.sub,
        actor_email=doc["email"],
        detail={"provider": doc.get("sso_provider")},
    )


@router.get("", response_model=UserListResponse)
async def list_users(
    user: TokenPayload = Depends(require_permission(Permission.USER_VIEW_ANY)),
    # Bounded: Mongo's skip is a 64-bit count, and a page past it was a 500.
    page: int = Query(1, ge=1, le=10**6),
    page_size: int = Query(20, ge=1, le=100),
    role: Role | None = Query(None),
    q: str | None = Query(
        None, min_length=1, max_length=100, pattern=r"^[^\x00]+$",
        description="Case-insensitive substring match on email or name",
    ),
    is_active: bool | None = Query(None),
    awaiting_approval: bool = Query(
        False,
        description="Only role `user` accounts an administrator has not yet permitted to "
        "run simulations (ADR 0024: `can_run_simulations` is not true)",
    ),
):
    """Admin/staff user directory. Read-only for staff — only USER_MANAGE
    (admin) can reach the PATCH endpoint below."""
    db = get_db()
    query: dict = {}
    if role is not None:
        query["role"] = role.value
    if awaiting_approval:
        # Only a `user` depends on the flag: admin and staff are always
        # permitted and a guest never is, so asking for another role as well
        # matches no one. A missing flag (legacy document) counts as not
        # permitted, as `require_submitter` reads it.
        if role not in (None, Role.USER):
            return UserListResponse(items=[], total_count=0, page=page, total_pages=1)
        query["role"] = Role.USER.value
        query["can_run_simulations"] = {"$ne": True}
        # A deactivated account cannot sign in, so it awaits nobody's decision.
        query["is_active"] = {"$ne": False}
    if q:
        # re.escape is mandatory — an unescaped regex metacharacter turns a
        # search term into either a wrong-result query or, with something
        # like ".*.*.*.*x", a ReDoS against the Mongo server.
        term = re.escape(q.strip())
        query["$or"] = [
            {"email": {"$regex": term, "$options": "i"}},
            {"name": {"$regex": term, "$options": "i"}},
        ]
    if is_active is not None:
        # Legacy docs may have no is_active key at all (defaults True) — use
        # the same {"$ne": False} convention as the last-admin count below
        # so "active users" doesn't silently exclude every such document.
        # A deactivated account is never "awaiting approval" (set above), so
        # asking for one as well matches no one.
        if awaiting_approval and not is_active:
            return UserListResponse(items=[], total_count=0, page=page, total_pages=1)
        query["is_active"] = {"$ne": False} if is_active else False

    total_count = await db.users.count_documents(query)
    total_pages = max(1, math.ceil(total_count / page_size))
    skip = (page - 1) * page_size

    cursor = db.users.find(query).sort("created_at", -1).skip(skip).limit(page_size)
    items = [_to_user_response(doc) async for doc in cursor]

    return UserListResponse(
        items=items, total_count=total_count, page=page, total_pages=total_pages
    )


@router.get("/{user_id}", response_model=UserDetailResponse)
async def get_user_detail(
    user_id: str,
    _user: TokenPayload = Depends(require_permission(Permission.USER_VIEW_ANY)),
):
    """Admin/staff drill-down on one account. Same gate as the list above —
    staff already see every user's email and role there, so this adds no
    new class of data, just more of it about one person."""
    db = get_db()
    doc = await db.users.find_one({"_id": user_id})
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    active_session_count = await db[sessions.COLLECTION].count_documents({"user_id": user_id})

    job_counts: dict[str, int] = {}
    async for row in db.jobs.aggregate(
        [
            {"$match": {"user_id": user_id}},
            {"$group": {"_id": "$status", "count": {"$sum": 1}}},
        ]
    ):
        job_counts[row["_id"]] = row["count"]

    last_login = await db.audit_events.find_one(
        {"actor_id": user_id, "action": "login_succeeded"},
        sort=[("created_at", -1)],
    )

    return UserDetailResponse(
        id=str(doc["_id"]),
        email=doc["email"],
        name=display_name(doc.get("name"), doc.get("email")),
        role=doc["role"],
        organization=doc.get("organization"),
        email_verified=doc.get("email_verified", False),
        is_active=doc.get("is_active", True),
        can_run_simulations=doc.get("can_run_simulations", False),
        storage_quota_bytes=doc.get("storage_quota_bytes"),
        storage_quota_files=doc.get("storage_quota_files"),
        created_at=doc.get("created_at"),
        updated_at=doc.get("updated_at"),
        sso_provider=doc.get("sso_provider"),
        sso_email=doc.get("sso_email"),
        has_password=bool(doc.get("password_hash")),
        active_session_count=active_session_count,
        job_counts=job_counts,
        last_login_at=last_login["created_at"] if last_login else None,
        storage=await _storage_of(db, doc),
    )


@router.get("/{user_id}/sessions", response_model=SessionListResponse)
async def get_user_sessions(
    user_id: str,
    _current_user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    """Admin-only (not staff): a session row's user_agent is device
    fingerprinting data about a specific person, and the only reason to look
    at it is to decide whether to revoke it — so viewing and revoking share
    the same gate rather than splitting read (staff) from write (admin)."""
    db = get_db()
    if await db.users.find_one({"_id": user_id}) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    docs = await sessions.list_sessions(user_id)
    return SessionListResponse(
        items=[
            SessionEntry(
                id=str(d["_id"]),
                created_at=d["created_at"],
                last_used_at=d["last_used_at"],
                user_agent=d.get("user_agent"),
                # Never true here — this is always someone else's session
                # list, viewed by an admin, not the caller's own devices.
                current=False,
            )
            for d in docs
        ]
    )


@router.delete("/{user_id}/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_user_session(
    user_id: str,
    session_id: str,
    current_user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    if user_id == current_user.sub:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Sign yourself out from the account menu instead.",
        )
    db = get_db()
    doc = await db[sessions.COLLECTION].find_one({"_id": session_id})
    if doc is None or doc["user_id"] != user_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    await sessions.revoke_session(session_id)
    await log_event(
        "user_session_revoked",
        actor_id=current_user.sub,
        actor_email=current_user.email,
        target_id=user_id,
        detail={"session_id": session_id},
    )


@router.delete("/{user_id}/sessions", response_model=SessionRevokeResponse)
async def revoke_all_user_sessions(
    user_id: str,
    current_user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    if user_id == current_user.sub:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Sign yourself out from the account menu instead.",
        )
    db = get_db()
    if await db.users.find_one({"_id": user_id}) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    revoked = await sessions.revoke_all_sessions(user_id)
    await log_event(
        "user_sessions_revoked_all",
        actor_id=current_user.sub,
        actor_email=current_user.email,
        target_id=user_id,
        detail={"revoked_count": revoked},
    )
    return SessionRevokeResponse(revoked=revoked)


@router.patch("/{user_id}", response_model=UserResponse)
async def admin_update_user(
    user_id: str,
    body: UserAdminUpdateRequest,
    current_user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    """Admin-only: change a user's role, active status or run permission, or
    mark their email address verified.

    `can_run_simulations` (ADR 0024) is granted and revoked here and nowhere
    else; the change lands in the `user_admin_updated` audit event with the
    other fields. Two guards that exist independently of each other:

    1. Never targets the caller's own account, for any field. Role
       self-changes are an obvious self-escalation/self-demotion risk;
       self-deactivation is a subtler lockout risk (an admin disabling their
       own account with no other admin around to undo it) that isn't
       covered by "can't change my own role" alone, so it's blocked here
       too rather than only checking `role`.
    2. Refuses to remove the last active admin — whether by changing their
       role away from admin or setting is_active=False — so the system
       can never end up with zero admins able to fix that.
    """
    if user_id == current_user.sub:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot change your own role, active status, run permission or email verification.",
        )

    db = get_db()
    target = await db.users.find_one({"_id": user_id})
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    updates = body.model_dump(exclude_unset=True)
    if "name" in updates:
        name = (updates["name"] or "").strip()
        if not name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="The name cannot be empty.",
            )
        updates["name"] = name
    if "organization" in updates:
        # Empty clears it, the way the account page treats it.
        updates["organization"] = (updates["organization"] or "").strip() or None
    email_changed = False
    if "email" in updates:
        if updates["email"] is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="The email address cannot be empty.",
            )
        if updates["email"] == target["email"]:
            del updates["email"]
        else:
            if await db.users.find_one({"email": updates["email"]}) is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Another account already uses this email address.",
                )
            email_changed = True
            # Nobody has shown the owner reads the new address, so it starts
            # unverified; "Mark verified" or a resent link settles it. The old
            # address's link no longer applies.
            updates["email_verified"] = False
    # ADR 0024: a guest is never permitted to run. Granting it to one would let
    # a later promotion to user run at once, with no decision; and a role
    # change to guest drops a grant the account held.
    new_role = updates.get("role", target["role"])
    new_role = new_role.value if isinstance(new_role, Role) else new_role
    if new_role == Role.GUEST.value:
        if updates.get("can_run_simulations") is True:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A guest cannot be permitted to run simulations; change the role first.",
            )
        if "role" in updates and target.get("can_run_simulations"):
            updates["can_run_simulations"] = False
    if not updates:
        return _to_user_response(target)

    target_is_admin = target["role"] == Role.ADMIN.value
    losing_admin_status = ("role" in updates and updates["role"] != Role.ADMIN) or (
        updates.get("is_active") is False
    )
    if target_is_admin and losing_admin_status:
        active_admin_count = await db.users.count_documents(
            {"role": Role.ADMIN.value, "is_active": {"$ne": False}}
        )
        if active_admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot remove the last active admin.",
            )

    updates["updated_at"] = datetime.now(timezone.utc)
    change: dict = {"$set": updates}
    if email_changed:
        change["$unset"] = {"verify_token_hash": "", "verify_token_expires_at": ""}
    elif updates.get("email_verified"):
        # The emailed link is spent the same way POST /auth/verify-email
        # spends it, so it cannot be used afterwards.
        change["$unset"] = {"verify_token_hash": "", "verify_token_expires_at": ""}
    await db.users.update_one({"_id": user_id}, change)

    audit_detail = {k: str(v) for k, v in updates.items() if k != "updated_at"}
    if email_changed:
        audit_detail["previous_email"] = target["email"]

    # A role or active-flag change reaches the target's existing access tokens
    # through get_current_user's account check: at once on this pod, within
    # ACCOUNT_CACHE_TTL (10 s) on another. Deactivation also revokes every
    # session, so the token fails the session check and cannot be refreshed.
    forget_user(user_id)
    if updates.get("is_active") is False:
        audit_detail["sessions_revoked"] = str(
            await sessions.revoke_all_sessions(user_id)
        )

    await log_event(
        "user_admin_updated",
        actor_id=current_user.sub,
        actor_email=current_user.email,
        target_id=user_id,
        detail=audit_detail,
    )

    doc = await db.users.find_one({"_id": user_id})
    return _to_user_response(doc)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def admin_delete_user(
    user_id: str,
    current_user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    """Admin-only: permanently delete an account.

    Removes the account and signs it out everywhere. What the person made is
    left alone: their snapshot drafts and the audit trail keep the user id, and
    published snapshots are artifacts of their own (rule 1). Refused for the
    caller's own account, for the last active admin, and while the user has a
    simulation in flight, since deleting under a running job would orphan it.
    Deactivating (PATCH is_active) is the reversible alternative.
    """
    if user_id == current_user.sub:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own account.",
        )
    db = get_db()
    target = await db.users.find_one({"_id": user_id})
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    if target["role"] == Role.ADMIN.value and target.get("is_active", True) is not False:
        active_admin_count = await db.users.count_documents(
            {"role": Role.ADMIN.value, "is_active": {"$ne": False}}
        )
        if active_admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot delete the last active admin.",
            )

    running = await db.jobs.count_documents(
        {"user_id": user_id, "status": {"$in": ACTIVE_STATUSES}}
    )
    if running:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"This user has {running} simulation(s) in progress. "
            "Cancel them first, or deactivate the account instead.",
        )

    revoked = await sessions.revoke_all_sessions(user_id)
    await db.users.delete_one({"_id": user_id})
    await log_event(
        "user_deleted",
        actor_id=current_user.sub,
        actor_email=current_user.email,
        target_id=user_id,
        detail={
            "email": target["email"],
            "name": target["name"],
            "role": target["role"],
            "sessions_revoked": str(revoked),
        },
    )
