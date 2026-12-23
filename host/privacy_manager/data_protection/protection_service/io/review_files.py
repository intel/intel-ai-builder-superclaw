"""Format-specific preview and string rewriting for masked output files.

Used by the post-masking review: ``render_preview`` produces text the UI can show, and
``transform_strings`` applies a string function to every text value in the file.
Supported: text-like files (.csv .txt .log .md .html .htm), structured documents
(.json .xml .yaml .yml), Excel (.xlsx .xlsm), .parquet, .docx, and .pptx.
"""

from __future__ import annotations

import logging
import os
import shutil
from contextlib import ExitStack
from collections.abc import Callable, Iterable
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException

from file_protection.structured_data import (
    STRUCTURED_DATA_SUFFIXES,
    transform_structured_file,
)
from file_protection.pptx import iter_shapes, open_presentation, slide_text_transcript, transform_pptx
from llm_pipeline.utils.paths import reject_reparse_components
from llm_pipeline.utils.registry_io import write_registry_json
from protection_service.io.source_validation import validate_source_path
from protection_service.io.workspace_paths import resolve_workspace_path_to_host
from protection_service.redaction.pdf_export import write_masked_pdf
from protection_service.redaction.pptx_export import write_masked_pptx

logger = logging.getLogger(__name__)
TEXT_EXTENSIONS = frozenset({".csv", ".txt", ".log", ".md", ".html", ".htm"})
EXCEL_EXTENSIONS = frozenset({".xlsx", ".xlsm"})
SUPPORTED_EXTENSIONS = (
    TEXT_EXTENSIONS | EXCEL_EXTENSIONS
    | {".parquet", ".docx", ".pptx", *STRUCTURED_DATA_SUFFIXES}
)


def replace_review_file(staged: Path, destination: Path) -> None:
    """Publish a staged review update without losing the destination's Windows ACL."""
    if os.name == "nt":
        _copy_windows_dacl(destination, staged)
    staged.replace(destination)


def update_masked_pdf_outputs(
    transcript: Path, pdf: Path, registry: Path, old_text: str,
    text: str, replacements: dict[str, str], *, source_path: str, redact_cfg: object,
) -> None:
    """Stage the transcript, optional PDF, and registry before replacing any of them."""
    source = None
    if pdf.exists() and source_path:
        try:
            reject_reparse_components(Path(resolve_workspace_path_to_host(source_path)))
            source = validate_source_path(source_path, redact_cfg)
        except (HTTPException, OSError, ValueError) as exc:
            logger.info("data_protection step=pdf_layout_source_unavailable exc_type=%s", type(exc).__name__)
    _update_transcript_outputs(
        transcript, pdf, registry, old_text, text, replacements,
        lambda staged: write_masked_pdf(text, staged, registry=replacements, source=source),
    )


def update_masked_pptx_outputs(
    transcript: Path, pptx: Path, registry: Path, old_text: str,
    text: str, replacements: dict[str, str], transform: Callable[[str], str],
    *, require_companion: bool = False,
) -> None:
    """Keep the text-only PowerPoint, transcript, and registry synchronized."""
    def render(staged: Path) -> None:
        presentation = open_presentation(pptx)
        if slide_text_transcript(presentation) != old_text:
            raise ValueError("Masked PowerPoint and transcript do not match.")
        write_masked_pptx(presentation, staged, transform)
        if slide_text_transcript(open_presentation(staged)) != text:
            raise ValueError("The reviewed term cannot be represented safely in the PowerPoint.")

    _update_transcript_outputs(
        transcript, pptx, registry, old_text, text, replacements, render,
        require_companion=require_companion,
    )


def _update_transcript_outputs(
    transcript: Path, companion: Path, registry: Path, old_text: str,
    text: str, replacements: dict[str, str], render: Callable[[Path], None],
    *, require_companion: bool = False,
) -> None:
    paths = (companion, registry, transcript)
    if companion.parent != transcript.parent or len(set(paths)) != len(paths):
        raise ValueError("Invalid masked output locations.")
    for path in paths:
        reject_reparse_components(path)
    has_companion = companion.exists()
    if require_companion and not has_companion:
        raise ValueError("The masked companion is missing.")
    destinations = paths if has_companion else (registry, transcript)

    def stamps() -> list[tuple[int, int, int]]:
        return [(st.st_ino, st.st_size, st.st_mtime_ns) for st in (p.stat() for p in destinations)]

    before = stamps()
    if transcript.read_text(encoding="utf-8") != old_text:
        raise ValueError("Masked transcript changed before the update.")
    with ExitStack() as stack:
        folders = [
            Path(stack.enter_context(TemporaryDirectory(prefix=".pii-review-", dir=path.parent)))
            for path in destinations
        ]
        staged = [folder / path.name for folder, path in zip(folders, destinations, strict=True)]
        backups = [folder / "backup" for folder in folders]
        if has_companion:
            render(staged[0])
        write_registry_json(replacements, staged[-2], indent=2)
        staged[-1].write_text(text, encoding="utf-8")
        for path, backup in zip(destinations, backups, strict=True):
            shutil.copyfile(path, backup)
        if stamps() != before:
            raise ValueError("Masked outputs changed during the update.")

        published = 0
        try:
            for path, stage in zip(destinations, staged, strict=True):
                replace_review_file(stage, path)
                published += 1
        except OSError:
            for index in reversed(range(published)):
                replace_review_file(backups[index], destinations[index])
            raise


def _copy_windows_dacl(source: Path, target: Path) -> None:
    import ctypes
    from ctypes import wintypes

    security = ctypes.WinDLL("advapi32", use_last_error=True)
    get_security = security.GetFileSecurityW
    get_security.argtypes = (
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )
    get_security.restype = wintypes.BOOL
    set_security = security.SetFileSecurityW
    set_security.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.LPVOID)
    set_security.restype = wintypes.BOOL

    dacl_information = 0x00000004  # DACL_SECURITY_INFORMATION
    insufficient_buffer = 122  # ERROR_INSUFFICIENT_BUFFER
    size = wintypes.DWORD()
    if not get_security(str(source), dacl_information, None, 0, ctypes.byref(size)):
        if (error := ctypes.get_last_error()) != insufficient_buffer:
            raise ctypes.WinError(error)
    descriptor = ctypes.create_string_buffer(size.value)
    if not get_security(str(source), dacl_information, descriptor, size.value, ctypes.byref(size)):
        raise ctypes.WinError(ctypes.get_last_error())
    # ReplaceFileW merges explicit rules but can keep inherited rules from private
    # staging. SetFileSecurityW copies the DACL without recomputing inheritance there.
    if not set_security(str(target), dacl_information, descriptor):
        raise ctypes.WinError(ctypes.get_last_error())


def _cell(value: object) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", " ").strip()


def _markdown_table(rows: Iterable[list[str]], budget: int) -> tuple[str, bool]:
    """Render rows (first row = header) as a markdown table within ``budget`` characters."""
    collected: list[list[str]] = []
    used = 0
    truncated = False
    for row in rows:
        cells = [_cell(v) for v in row]
        while cells and not cells[-1]:
            cells.pop()
        if not cells and not collected:
            continue
        used += sum(len(c) + 3 for c in cells) + 2
        if used > budget:
            truncated = True
            break
        collected.append(cells)
    if not collected:
        return "", truncated
    width = max(len(r) for r in collected)
    padded = [r + [""] * (width - len(r)) for r in collected]
    lines = ["| " + " | ".join(padded[0]) + " |", "|" + " --- |" * width]
    lines += ["| " + " | ".join(r) + " |" for r in padded[1:]]
    return "\n".join(lines), truncated


def _preview_excel(path: Path, budget: int) -> tuple[str, bool]:
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    parts: list[str] = []
    truncated = False
    try:
        for sheet in workbook.worksheets:
            table, cut = _markdown_table(sheet.iter_rows(values_only=True), budget)
            parts.append(f"## {sheet.title}\n\n{table}" if table else f"## {sheet.title}")
            budget -= len(table)
            if cut or budget <= 0:
                truncated = True
                break
    finally:
        workbook.close()
    return "\n\n".join(parts), truncated


def _preview_parquet(path: Path, budget: int) -> tuple[str, bool]:
    import pandas as pd

    df = pd.read_parquet(path)
    rows = [list(map(str, df.columns))] + df.astype(object).values.tolist()
    return _markdown_table(rows, budget)


def _preview_docx(path: Path, budget: int) -> tuple[str, bool]:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    parts: list[str] = []
    used = 0
    for block in docx.Document(str(path)).iter_inner_content():
        if isinstance(block, Paragraph):
            text = block.text.strip()
            if not text:
                continue
            style = block.style.name if block.style is not None else ""
            level = style.removeprefix("Heading ").strip()
            piece = f"{'#' * int(level)} {text}" if style.startswith("Heading ") and level.isdigit() else text
            parts.append(piece)
            used += len(piece)
        elif isinstance(block, Table):
            table, cut = _markdown_table(
                ([_cell_text(c) for c in row.cells] for row in block.rows), max(budget - used, 0)
            )
            if table:
                parts.append(table)
                used += len(table)
            if cut:
                return "\n\n".join(parts), True
        if used > budget:
            return "\n\n".join(parts)[:budget], True
    return "\n\n".join(parts), False


def _preview_pptx(path: Path, budget: int) -> tuple[str, bool]:
    presentation = open_presentation(path)
    parts: list[str] = []
    used = 0

    for slide_number, slide in enumerate(presentation.slides, 1):
        heading = f"## Slide {slide_number}"
        if used + len(heading) > budget:
            return "\n\n".join(parts), True
        parts.append(heading)
        used += len(heading)

        for shape in iter_shapes(slide.shapes):
            if shape.has_text_frame:
                text = shape.text_frame.text.strip()
                if text:
                    if used + len(text) > budget:
                        remaining = max(budget - used, 0)
                        if remaining:
                            parts.append(text[:remaining])
                        return "\n\n".join(parts), True
                    parts.append(text)
                    used += len(text)

            if shape.has_table:
                table, truncated = _markdown_table(
                    ([cell.text for cell in row.cells] for row in shape.table.rows),
                    max(budget - used, 0),
                )
                if table:
                    parts.append(table)
                    used += len(table)
                if truncated:
                    return "\n\n".join(parts), True

    return "\n\n".join(parts), False


def _cell_text(cell: object) -> str:
    """Cell text including any nested tables, so the preview shows what masking can reach."""
    texts = [cell.text]  # type: ignore[attr-defined]
    for table in cell.tables:  # type: ignore[attr-defined]
        for row in table.rows:
            texts.extend(_cell_text(c) for c in row.cells)
    return " ".join(t for t in texts if t)


def render_preview(path: Path, budget: int) -> tuple[str, str, bool]:
    """Return ``(text, format, truncated)``; ``format`` is ``"markdown"`` or ``"text"``."""
    ext = path.suffix.lower()
    if ext in TEXT_EXTENSIONS or ext in STRUCTURED_DATA_SUFFIXES:
        raw = path.read_text(encoding="utf-8")
        return raw[:budget], "markdown" if ext == ".md" else "text", len(raw) > budget
    if ext in EXCEL_EXTENSIONS:
        text, truncated = _preview_excel(path, budget)
    elif ext == ".parquet":
        text, truncated = _preview_parquet(path, budget)
    elif ext == ".docx":
        text, truncated = _preview_docx(path, budget)
    elif ext == ".pptx":
        text, truncated = _preview_pptx(path, budget)
    else:
        raise ValueError(f"unsupported extension {ext}")
    return text, "markdown", truncated


def _tmp_sibling(path: Path) -> Path:
    return path.with_name(f"{path.stem}.review-tmp{path.suffix}")


def _transform_excel(path: Path, fn: Callable[[str], str], write: bool) -> None:
    from openpyxl import load_workbook

    workbook = load_workbook(path, keep_vba=path.suffix.lower() == ".xlsm")
    for sheet in workbook.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                value = cell.value
                # Formulas are left alone: rewriting text inside them could break the workbook.
                if isinstance(value, str) and value and not value.startswith("="):
                    new = fn(value)
                    if write and new != value:
                        cell.value = new
    if write:
        tmp = _tmp_sibling(path)
        workbook.save(tmp)
        os.replace(tmp, path)


def _dedupe_names(names: list[object]) -> list[object]:
    """Keep column names unique after masking, e.g. two headers that both became a placeholder."""
    seen: dict[object, int] = {}
    unique: list[object] = []
    for name in names:
        seen[name] = seen.get(name, 0) + 1
        unique.append(name if seen[name] == 1 else f"{name}_{seen[name]}")
    return unique


def _transform_parquet(path: Path, fn: Callable[[str], str], write: bool) -> None:
    import pandas as pd

    df = pd.read_parquet(path)
    # Headers are shown in the preview, so they are scanned and rewritten like cell values.
    renamed = [fn(c) if isinstance(c, str) and c else c for c in df.columns]
    for col in df.columns:
        if pd.api.types.is_string_dtype(df[col]) or pd.api.types.is_object_dtype(df[col]):
            df[col] = df[col].map(lambda v: fn(v) if isinstance(v, str) and v else v)
    if write:
        df.columns = _dedupe_names(renamed)
        tmp = _tmp_sibling(path)
        df.to_parquet(tmp, index=False)
        os.replace(tmp, path)


def _transform_paragraph(paragraph: object, fn: Callable[[str], str], write: bool) -> None:
    original = paragraph.text  # type: ignore[attr-defined]
    if not original:
        return
    new = fn(original)
    runs = paragraph.runs  # type: ignore[attr-defined]
    if not write or new == original or not runs:
        return
    run_texts = [fn(r.text) if r.text else r.text for r in runs]
    if "".join(run_texts) == new:
        for run, text in zip(runs, run_texts):
            run.text = text
        return
    # The match spans runs, so formatting inside this one paragraph is flattened.
    runs[0].text = new
    for run in runs[1:]:
        run.text = ""


def _transform_tables(tables: Iterable[object], fn: Callable[[str], str], write: bool) -> None:
    for table in tables:
        for row in table.rows:  # type: ignore[attr-defined]
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    _transform_paragraph(paragraph, fn, write)
                _transform_tables(cell.tables, fn, write)


def _transform_docx(path: Path, fn: Callable[[str], str], write: bool) -> None:
    import docx

    document = docx.Document(str(path))
    containers: list[object] = [document]
    for section in document.sections:
        containers += [section.header, section.footer]
    for container in containers:
        for paragraph in container.paragraphs:  # type: ignore[attr-defined]
            _transform_paragraph(paragraph, fn, write)
        _transform_tables(container.tables, fn, write)  # type: ignore[attr-defined]
    if write:
        tmp = _tmp_sibling(path)
        document.save(str(tmp))
        os.replace(tmp, path)


def _transform_pptx(path: Path, fn: Callable[[str], str], write: bool) -> None:
    if not write:
        transform_pptx(path, fn)
        return

    tmp = _tmp_sibling(path)
    transform_pptx(path, fn, destination=tmp)
    os.replace(tmp, path)


def transform_strings(path: Path, fn: Callable[[str], str], *, write: bool) -> None:
    """Apply ``fn`` to every text value in ``path``; persist the results only if ``write``.

    With ``write=False`` this is a read-only scan, so ``fn`` can be used to detect matches.
    """
    ext = path.suffix.lower()
    if ext in TEXT_EXTENSIONS:
        text = path.read_text(encoding="utf-8")
        new = fn(text)
        if write and new != text:
            path.write_text(new, encoding="utf-8")
    elif ext in STRUCTURED_DATA_SUFFIXES:
        transform_structured_file(path, path, fn, write=write)
    elif ext in EXCEL_EXTENSIONS:
        _transform_excel(path, fn, write)
    elif ext == ".parquet":
        _transform_parquet(path, fn, write)
    elif ext == ".docx":
        _transform_docx(path, fn, write)
    elif ext == ".pptx":
        _transform_pptx(path, fn, write)
    else:
        raise ValueError(f"unsupported extension {ext}")
