"""How much CPU the Windows Defender engine spent while a startup stage ran.

Writing the ~23,000 payload files is several times slower where Defender scans them
synchronously than where another product owns real-time protection (#4065: 17 to 19 s against
50 to 133 s for the same payload). A stage's own timings cannot show that, because the time is
spent in a filter driver below the process. The engine's CPU time can: it is about the stage's
wall time when Defender ignores the writes and many times larger when it scans them.

This records one number, `defender_cpu_ms`, next to the stage's other counts. The engine is a
protected process, so a standard user cannot open it (`OpenProcess` fails with access denied even
for limited query rights). The reading therefore comes from `NtQuerySystemInformation` with the
process list, which carries every process's PID, start time and CPU time and needs no handle; it
is what Task Manager reads. It starts no process and changes no setting. The number is the whole
engine's CPU in the window, so other activity on the machine is included; read it as "Defender
was busy", not as a share of this stage.

Like `startup_diagnostics` this measures and never decides. When there is no honest number the
field is left out and `defender_cpu_skipped` says why, so a missing number can be told apart from a
build that never measured.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
import sys
from typing import Any, NamedTuple

_ENGINE_IMAGE = "msmpeng.exe"
_FILETIME_UNITS_PER_MS = 10_000

# Why there is no number; the value of `defender_cpu_skipped`.
NOT_RUNNING = "engine_not_running"
UNREADABLE = "unreadable"
RESTARTED = "engine_restarted"


class _EngineReading(NamedTuple):
    """One look at the engine: which process it was and how much CPU it had used."""

    pid: int
    created_100ns: int
    cpu_100ns: int


def _engine_reading() -> _EngineReading | str | None:
    """The engine's identity and CPU, a reason string if there is none, None off Windows."""
    if sys.platform != "win32":
        return None
    try:
        return _read_engine_cpu() or NOT_RUNNING
    except Exception:  # noqa: BLE001 - a diagnostic must never fail its caller.
        return UNREADABLE


def _read_engine_cpu() -> _EngineReading | None:
    """Find MsMpEng.exe in the system process list; None if it is not running."""
    import ctypes

    if ctypes.sizeof(ctypes.c_void_p) != 8:
        raise OSError("the process list layout below is the 64-bit one")

    system_process_information = 5
    status_info_length_mismatch = 0xC0000004
    ntdll = ctypes.WinDLL("ntdll")
    ntdll.NtQuerySystemInformation.argtypes = [
        ctypes.c_ulong,
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
    ]
    ntdll.NtQuerySystemInformation.restype = ctypes.c_ulong

    size = 1 << 20
    for _ in range(8):
        buffer = ctypes.create_string_buffer(size)
        needed = ctypes.c_ulong(0)
        status = ntdll.NtQuerySystemInformation(
            system_process_information, buffer, size, ctypes.byref(needed)
        )
        if status == 0:
            break
        if status != status_info_length_mismatch:
            raise OSError(f"NtQuerySystemInformation failed: 0x{status:08x}")
        # The list grows between calls; ask for more than it said it needed.
        size = max(size * 2, needed.value + (1 << 16))
    else:
        raise OSError("the process list kept growing")

    return _find_engine(ctypes.addressof(buffer))


def _find_engine(base: int) -> _EngineReading | None:
    """Walk the SYSTEM_PROCESS_INFORMATION chain at `base` (64-bit layout)."""
    import ctypes

    # Offsets in SYSTEM_PROCESS_INFORMATION: NextEntryOffset 0, CreateTime 32, UserTime 40,
    # KernelTime 48, ImageName (USHORT length in bytes, USHORT max, pointer at +8) 56,
    # UniqueProcessId 80.
    offset = 0
    while True:
        entry = base + offset
        name_bytes = ctypes.c_ushort.from_address(entry + 56).value
        name_pointer = ctypes.c_void_p.from_address(entry + 64).value
        if name_pointer and name_bytes:
            name = ctypes.wstring_at(name_pointer, name_bytes // 2)
            if name.casefold() == _ENGINE_IMAGE:
                created = ctypes.c_longlong.from_address(entry + 32).value
                user = ctypes.c_longlong.from_address(entry + 40).value
                kernel = ctypes.c_longlong.from_address(entry + 48).value
                return _EngineReading(
                    pid=ctypes.c_size_t.from_address(entry + 80).value,
                    created_100ns=created,
                    cpu_100ns=user + kernel,
                )
        step = ctypes.c_ulong.from_address(entry).value
        if step == 0:
            return None
        offset += step


@contextmanager
def measure_defender_cpu(counts: dict[str, Any]) -> Iterator[None]:
    """Record `defender_cpu_ms` into `counts` for the body, or `defender_cpu_skipped` and why."""
    before = _engine_reading()
    try:
        yield
    finally:
        after = _engine_reading()
        _record(counts, before, after)


def _record(
    counts: dict[str, Any],
    before: _EngineReading | str | None,
    after: _EngineReading | str | None,
) -> None:
    if before is None or after is None:
        return  # Not Windows: there is no engine to ask about.
    for reading in (before, after):
        if isinstance(reading, str):
            counts["defender_cpu_skipped"] = reading
            return
    assert isinstance(before, _EngineReading) and isinstance(after, _EngineReading)
    # A different pid or start time means the engine restarted inside the window, and its counter
    # began again from zero (which may already exceed the old one); there is no honest delta.
    same_process = (before.pid, before.created_100ns) == (after.pid, after.created_100ns)
    if not same_process or after.cpu_100ns < before.cpu_100ns:
        counts["defender_cpu_skipped"] = RESTARTED
        return
    counts["defender_cpu_ms"] = (after.cpu_100ns - before.cpu_100ns) // _FILETIME_UNITS_PER_MS
