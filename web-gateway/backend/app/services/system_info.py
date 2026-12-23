"""Read-only system status for GET /admin/system.

Every dependency check is wrapped in a timeout and never lets its exception
text reach the response — pymongo error strings routinely embed endpoint
URLs and credential-chain details. Full exceptions go to the server log;
the response gets a short, hand-written phrase instead.
"""

import asyncio
import logging
import time
from datetime import datetime, timezone

from app.core.config import settings
from app.core.database import get_client
from app.models.admin import DependencyHealth, FeatureStatus, RuntimeSettingsSummary
from app.services import slurm

logger = logging.getLogger(__name__)

_CHECK_TIMEOUT = 2.0


async def _check_mongo() -> DependencyHealth:
    start = time.perf_counter()
    try:
        await asyncio.wait_for(get_client().admin.command("ping"), _CHECK_TIMEOUT)
        return DependencyHealth(
            name="mongodb", status="ok", latency_ms=round((time.perf_counter() - start) * 1000, 1)
        )
    except Exception as exc:
        logger.error("system_info: mongo check failed: %s", exc)
        return DependencyHealth(name="mongodb", status="error", detail="Could not reach MongoDB.")


async def _check_slurm() -> DependencyHealth:
    # Deliberately does not connect — see slurm.last_contact()'s docstring.
    if not slurm.ssh_configured():
        return DependencyHealth(name="slurm", status="unconfigured", detail="Anvil SSH credentials not set.")
    contact = slurm.last_contact()
    if contact is None:
        return DependencyHealth(
            name="slurm", status="degraded", detail="Anvil has not been contacted since the gateway started."
        )
    at = f"{contact.at:%Y-%m-%d %H:%M} UTC"
    if not contact.reached:
        return DependencyHealth(
            name="slurm", status="error", detail=f"Could not connect to Anvil at the last try, {at}."
        )
    return DependencyHealth(name="slurm", status="ok", detail=f"Anvil last answered {at}.")


def _features() -> list[FeatureStatus]:
    return [
        FeatureStatus(
            name="cilogon",
            configured=bool(settings.INTERNAL_SERVICE_SECRET),
            note="Reports only that the SSO handoff secret is set — the CILogon "
            "client id/secret live in the frontend's NextAuth config, which this "
            "backend can't see.",
        ),
        FeatureStatus(name="resend", configured=bool(settings.RESEND_API_KEY)),
        FeatureStatus(name="recaptcha", configured=bool(settings.RECAPTCHA_SECRET_KEY)),
        FeatureStatus(
            name="mock_auth",
            configured=settings.ENVIRONMENT == "development" and settings.ALLOW_MOCK_AUTH,
            note="Password-free X-Mock-Role login bypass. Should read false in production.",
        ),
    ]


def _settings_summary() -> RuntimeSettingsSummary:
    return RuntimeSettingsSummary(
        jwt_expire_minutes=settings.JWT_EXPIRE_MINUTES,
        refresh_token_expire_days=settings.REFRESH_TOKEN_EXPIRE_DAYS,
        job_status_sweep=(
            f"every {settings.JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL} s while a job is active, "
            f"every {settings.JOB_BACKGROUND_SYNC_INTERVAL} s otherwise"
        ),
        job_live_ttl_seconds=settings.JOB_LIVE_TTL_SECONDS,
        anvil_host=settings.ANVIL_SSH_HOST,
        anvil_partition=settings.ANVIL_PARTITION,
        anvil_execution_profile=settings.ANVIL_EXECUTION_PROFILE,
        anvil_openghm_home=settings.ANVIL_OPENGHM_HOME,
        s3_bucket=settings.S3_BUCKET,
        cors_origins=settings.CORS_ORIGINS,
    )


async def get_system_info(started_at: datetime) -> dict:
    dependencies = await asyncio.gather(
        _check_mongo(), _check_slurm(), return_exceptions=True
    )
    # gather(return_exceptions=True) still catches anything that slipped past
    # the per-check try/except above (e.g. a bug in the check itself) so one
    # broken check can't 500 the whole page.
    resolved = [
        d if isinstance(d, DependencyHealth) else DependencyHealth(name="unknown", status="error")
        for d in dependencies
    ]

    now = datetime.now(timezone.utc)
    return {
        "environment": settings.ENVIRONMENT,
        "project_name": settings.PROJECT_NAME,
        "version": settings.APP_VERSION,
        "server_time": now,
        "uptime_seconds": (now - started_at).total_seconds(),
        "dependencies": resolved,
        "features": _features(),
        "settings": _settings_summary(),
    }
