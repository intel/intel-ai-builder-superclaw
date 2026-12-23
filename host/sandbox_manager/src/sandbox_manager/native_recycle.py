"""Why the native backend replaces a manager-owned tree, and how that is logged (#4071).

A tree that is unhealthy is a failure and logs a WARNING. A healthy tree replaced because the Runtime
launch context or the committed deployment changed is a planned redeploy and logs at INFO.
"""

from __future__ import annotations

from typing import Literal, Protocol

from loguru import logger

RecycleReason = Literal["launch_context_changed", "unhealthy", "deployment_changed"]


class _OwnedTree(Protocol):
    _runtime_launch_context: dict[str, str] | None

    async def _healthy(self) -> bool: ...

    async def _connector_healthy(self) -> bool: ...

    async def _hdr_healthy(self) -> bool: ...

    def _supervisor_ready(self) -> bool: ...

    def _deployment_still_current(self) -> bool: ...


async def reuse_blocker(tree: _OwnedTree, launch_context: dict[str, str] | None) -> RecycleReason | None:
    """Why the running tree cannot serve this request, or ``None`` when it can be reused.

    An unhealthy tree is reported as such even when a redeploy is also due.
    """
    if not (
        await tree._healthy() and await tree._connector_healthy()
        and await tree._hdr_healthy() and tree._supervisor_ready()
    ):
        return "unhealthy"
    if launch_context is not None and launch_context != tree._runtime_launch_context:
        return "launch_context_changed"
    if not tree._deployment_still_current():
        return "deployment_changed"
    return None


def log_recycle(reason: RecycleReason, deployment: dict[str, object] | None) -> None:
    if reason == "unhealthy":
        logger.warning("native-backend: manager-owned tree is unhealthy; recycling")
        return
    logger.info(
        "native-backend: recycling manager-owned tree for planned runtime redeploy "
        "reason={} profile_revision={}",
        reason,
        deployment.get("profile_revision") if deployment else None,
    )
