"""Seed OpenCode's config dependencies (XDG and workspace) before starting the file_tool role."""

import asyncio
from collections.abc import Callable, Iterable
import contextlib
import os
from pathlib import Path
import shutil
import stat
import threading
import time

from loguru import logger


def _require_plain_destination(root: Path, destination: Path) -> None:
    current = root
    for component in ("", *destination.relative_to(root).parts):
        if component:
            current /= component
        try:
            metadata = current.lstat()
        except FileNotFoundError:
            return
        except OSError:
            logger.error(
                "native-backend: global config dependencies phase=seed event=refused "
                "reason=path_inspection_failed path={}",
                current,
            )
            raise
        if stat.S_ISLNK(metadata.st_mode) or (
            getattr(metadata, "st_file_attributes", 0)
            & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        ):
            logger.error(
                "native-backend: global config dependencies phase=seed event=refused "
                "reason=reparse_point path={}",
                current,
            )
            raise RuntimeError(f"Global config dependency destination is a reparse point: {current}")


def seed_runtime_global_config(*, config_source: Path, data_dir: Path) -> None:
    source_modules = config_source / "node_modules"
    source_package = config_source / "package.json"
    source_lock = config_source / "package-lock.json"
    plugin_manifest = Path("@opencode-ai") / "plugin" / "package.json"
    # Read the verified build inputs before modifying an existing installation.
    package_bytes = source_package.read_bytes()
    lock_bytes = source_lock.read_bytes()
    plugin_bytes = (source_modules / plugin_manifest).read_bytes()

    target = data_dir / "file_tool" / "config" / "opencode"
    modules = target / "node_modules"
    package = target / "package.json"
    lock = target / "package-lock.json"
    installed_plugin = modules / plugin_manifest
    # Inspect root-to-leaf before even the reuse reads can follow a redirected path.
    for destination in (installed_plugin, package, lock):
        _require_plain_destination(data_dir, destination)
    if (
        package.is_file()
        and lock.is_file()
        and installed_plugin.is_file()
        and package.read_bytes() == package_bytes
        and lock.read_bytes() == lock_bytes
        and installed_plugin.read_bytes() == plugin_bytes
    ):
        logger.info("native-backend: global config dependencies phase=seed event=reused")
        return

    target.mkdir(parents=True, exist_ok=True)
    # The lock is the completion marker: an interrupted copy must be retried.
    lock.unlink(missing_ok=True)
    if modules.exists():
        shutil.rmtree(modules)
    # copytree/copy2 preserve file contents and metadata, not build-account ACLs.
    # New files inherit the provisioned file_tool subtree's access rights.
    shutil.copytree(source_modules, modules)
    shutil.copy2(source_package, package)
    shutil.copy2(source_lock, lock)
    logger.info("native-backend: global config dependencies phase=seed event=copied")


def _is_link(metadata: os.stat_result) -> bool:
    return stat.S_ISLNK(metadata.st_mode) or bool(
        getattr(metadata, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


_MANIFESTS = ("package.json", "package-lock.json")
_SEED_WAIT_S = 120.0
_SEED_POLL_S = 0.25
_fresh_seed: threading.Thread | None = None


def _seed_fresh_workspace(config_source: Path, target: Path) -> None:
    staging = target.with_name(".opencode.seeding")
    started = time.monotonic()
    try:
        if staging.exists():
            shutil.rmtree(staging)
        target.parent.mkdir(parents=True, exist_ok=True)
        staging.mkdir()
        shutil.copytree(config_source / "node_modules", staging / "node_modules")
        for name in _MANIFESTS:
            shutil.copyfile(config_source / name, staging / name)
        # One rename publishes the whole folder, so OpenCode never loads a partial `.opencode`.
        # It fails if `.opencode` appeared meanwhile, which leaves that folder to OpenCode.
        staging.rename(target)
    except OSError as exc:
        logger.warning(
            "native-backend: workspace config dependencies phase=seed event=failed "
            "mode=background exception_type={}",
            type(exc).__name__,
        )
        shutil.rmtree(staging, ignore_errors=True)
        return
    logger.info(
        "native-backend: workspace config dependencies phase=seed event=copied "
        "mode=background elapsed_ms={}",
        round((time.monotonic() - started) * 1000),
    )


def _schedule_fresh_seed(config_source: Path, target: Path) -> threading.Thread:
    global _fresh_seed
    if _fresh_seed is None or not _fresh_seed.is_alive():
        _fresh_seed = threading.Thread(
            target=_seed_fresh_workspace,
            args=(config_source, target),
            name="workspace-config-seed",
            daemon=True,
        )
        _fresh_seed.start()
    return _fresh_seed


async def wait_for_workspace_seed(checks: Iterable[Callable[[], None]] = ()) -> None:
    """Wait until a background workspace seed is published, for at most ``_SEED_WAIT_S``.

    Called before the runtime is reported ready. Adding a skill or agent creates ``.opencode`` and
    reloads OpenCode at once, so after that point an unpublished seed would lose the race. Each
    check runs between polls and once more at the end, and may raise to abandon the wait: Stop and
    shutdown are not held up by the copy, which carries on by itself, and a role that exits during
    the wait fails start-up instead of being reported ready.
    """
    seed = _fresh_seed
    if seed is None or not seed.is_alive():
        return
    started = time.monotonic()
    while seed.is_alive() and time.monotonic() - started < _SEED_WAIT_S:
        for check in checks:
            check()
        await asyncio.sleep(_SEED_POLL_S)
    for check in checks:
        check()
    logger.info(
        "native-backend: workspace config dependencies phase=seed event=waited "
        "elapsed_ms={} done={}",
        round((time.monotonic() - started) * 1000),
        str(not seed.is_alive()).lower(),
    )


def seed_workspace_config(*, config_source: Path, workspace: Path) -> threading.Thread | None:
    """Pre-install the same dependencies into the workspace's ``.opencode``.

    OpenCode installs ``@opencode-ai/plugin`` into any ``.opencode`` it loads without a
    ``node_modules``, inside the runtime process, and on Windows that install spins until the
    runtime stops answering. A fresh workspace has no ``.opencode`` until the first agent or skill
    is added, mid-session, so it is built beside the workspace in the background, alongside
    start-up, and renamed into place whole; the thread is returned, and
    ``wait_for_workspace_seed`` holds readiness until it is published. An existing ``.opencode``
    without ``node_modules`` may be loaded as soon as the runtime starts, so it is seeded before.
    An existing ``node_modules`` is never replaced. A workspace with manifests of its own is left
    to OpenCode: once ``node_modules`` exists, OpenCode installs only what its lock does not list,
    so a seeded tree would hide every dependency those manifests add. Best effort: a failure
    leaves OpenCode to install as before.
    """
    target = workspace / ".opencode"
    modules = target / "node_modules"
    staging = target / "node_modules.seeding"
    try:
        for path in (workspace, target, modules):
            try:
                metadata = path.lstat()
            except FileNotFoundError:
                if path is not modules:
                    return _schedule_fresh_seed(config_source, target)
                break
            if _is_link(metadata):
                logger.warning(
                    "native-backend: workspace config dependencies phase=seed event=skipped "
                    "reason=reparse_point path={}",
                    path,
                )
                return
        else:
            logger.info("native-backend: workspace config dependencies phase=seed event=reused")
            return
        for name in _MANIFESTS:
            try:
                metadata = (target / name).lstat()
            except FileNotFoundError:
                continue
            if (
                _is_link(metadata)
                or not stat.S_ISREG(metadata.st_mode)
                or (target / name).read_bytes() != (config_source / name).read_bytes()
            ):
                logger.info(
                    "native-backend: workspace config dependencies phase=seed event=skipped "
                    "reason=workspace_manifest name={}",
                    name,
                )
                return
        target.mkdir(parents=True, exist_ok=True)
        if staging.exists():
            shutil.rmtree(staging)
        shutil.copytree(config_source / "node_modules", staging)
        # The manifests go first so that the rename, the last step, is what marks the seed complete.
        # Each is written whole beside its name and renamed in, so a torn write never takes the name.
        for name in _MANIFESTS:
            partial = target / f"{name}.seeding"
            # Removing a leftover removes a link itself; "x" refuses anything that reappears.
            partial.unlink(missing_ok=True)
            with partial.open("xb") as stream:
                stream.write((config_source / name).read_bytes())
            try:
                (target / name).lstat()
            except FileNotFoundError:
                partial.rename(target / name)
            else:
                partial.unlink()
        staging.rename(modules)
    except OSError as exc:
        logger.warning(
            "native-backend: workspace config dependencies phase=seed event=failed "
            "exception_type={}",
            type(exc).__name__,
        )
        shutil.rmtree(staging, ignore_errors=True)
        for name in _MANIFESTS:
            with contextlib.suppress(OSError):
                (target / f"{name}.seeding").unlink()
        return
    logger.info("native-backend: workspace config dependencies phase=seed event=copied")
