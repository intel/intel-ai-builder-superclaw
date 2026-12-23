"""Control-plane read of the context window the committed chat model is serving.

``GET /llm-router/v1/context-window`` → ``{window, source, backend, model_id}``

This is the backend-agnostic counterpart of ``GET /local/ctx-size``. That route
only knows the local llama-server launch value (``active-llm-tuning.json``), so
for an Edge bundle it reports ``applied: null`` and an engine reading it has no
window at all (#4068). Edge is a user-supplied OpenAI-compatible server (any
``base_url``, any model name), so there is no fixed value or fixed endpoint to
ask; the only honest source is the same live probe the data plane already uses
to derive its context cap (``routing.proxy._probe_local_n_ctx_cached``:
``/props``, vLLM ``max_model_len``, llama.cpp ``meta.n_ctx``).

Reusing that probe is deliberate: it keeps what the engine compacts against and
what the router clamps to in agreement, and it honours the same operator
override (``LATENTFACTOR_MAX_CONTEXT`` / ``routing.max_context``) which can only
shrink a probed window, never exceed it.

``window`` is ``null`` when nothing reports one. The caller must treat that as
"unknown" and say so; this route never invents a number.
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from .local_ctx_api import _read_applied
from .policy.config import RoutingPolicyConfig
from .policy.context_cap import resolve_effective_n_ctx
from .primary_bundle import resolve_primary

context_window_router = APIRouter(prefix="/llm-router/v1", tags=["routing.context-window"])

# Smallest value treated as a real window. Mirrors the sandbox plugin's floor:
# below this a probe is almost certainly not reporting a window.
MIN_PLAUSIBLE_WINDOW = 8192


def _resolve_window(app_state: Any) -> dict[str, Any]:
    # Imported here: ``proxy`` imports a lot and owns the probe cache that
    # ``invalidate_local_n_ctx_cache`` clears after a ctx-size change.
    from .proxy import LLMConfig, _probe_local_n_ctx_cached

    unavailable: dict[str, Any] = {
        "window": None,
        "source": "unavailable",
        "backend": None,
        "model_id": None,
    }
    primary = resolve_primary(app_state, role="chat")
    if primary is None:
        return unavailable

    result = {**unavailable, "backend": primary.backend, "model_id": primary.model_id}

    window: Optional[int] = None
    source = "unavailable"
    if primary.backend == "llama":
        # What llama-server was actually launched with is authoritative.
        window = _read_applied(app_state)
        if window is not None:
            source = "llama_applied"
    if window is None:
        window = _probe_local_n_ctx_cached(
            LLMConfig(
                name="local-model",
                provider=primary.backend,
                model_id=primary.model_id,
                upstream_model_id=primary.upstream_model_id,
                base_url=primary.base_url,
                api_key=primary.api_key,
            )
        )
        if window is not None:
            source = "upstream_probe"

    policy = RoutingPolicyConfig.resolve()
    effective = resolve_effective_n_ctx(
        {"max_context": policy.max_context} if policy.max_context else {},
        window,
    )
    if effective is not None and effective != window:
        window, source = effective, "operator_override"

    if window is None or window < MIN_PLAUSIBLE_WINDOW:
        return result
    return {**result, "window": window, "source": source}


@context_window_router.get("/context-window")
async def get_context_window(request: Request) -> JSONResponse:
    # The probe is a blocking httpx call (up to a few seconds against a slow
    # Edge server); keep it off the event loop.
    return JSONResponse(await run_in_threadpool(_resolve_window, request.app.state))
