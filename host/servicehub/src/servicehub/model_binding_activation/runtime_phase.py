"""Display-only Runtime start phase for an activation waiting on the Runtime."""

from __future__ import annotations

from loguru import logger

from servicehub.model_binding_activation.receipt import (
    ModelBindingActivationReceipt,
    is_aligning_runtime,
)


async def runtime_phase(capability: object, record: ModelBindingActivationReceipt) -> str | None:
    """Never a readiness signal; any failure only hides the phase."""
    if not is_aligning_runtime(record):
        return None
    sandbox = getattr(capability, "restricted_sandbox_lifecycle_client", None)
    if sandbox is None:
        return None
    try:
        progress = await sandbox.get_runtime_startup_progress()
    except Exception as exc:  # noqa: BLE001 - the poll must not fail over a display hint
        logger.debug("runtime startup phase unavailable error_type={}", type(exc).__name__)
        return None
    return progress.phase.value if progress.phase is not None else None
