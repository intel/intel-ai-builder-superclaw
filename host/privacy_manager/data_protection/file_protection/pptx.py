"""Shared text traversal for PowerPoint masking and review."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any


class PptxDocumentError(ValueError):
    """Raised when a PowerPoint package is invalid or unreadable."""


class PptxProcessingLimitError(ValueError):
    """Raised when slide text exceeds the entity-detection limit."""


PPTX_TRANSCRIPT_HEADER = (
    "[Slide text only; notes, images, charts, and metadata are not included.]\n\n"
)


def open_presentation(source: Path) -> Any:
    """Open a safety-checked PPTX, translating parser errors to a document error."""
    from lxml.etree import XMLSyntaxError
    from pptx import Presentation
    from pptx.exc import PackageNotFoundError

    from file_protection.documents import UnsafeArchiveError, check_zip_safety

    try:
        check_zip_safety(source)
    except UnsafeArchiveError as exc:
        raise PptxDocumentError(
            "The PPTX archive is invalid or exceeds document safety limits."
        ) from exc

    try:
        return Presentation(str(source))
    except (PackageNotFoundError, XMLSyntaxError, ValueError, KeyError, OSError) as exc:
        raise PptxDocumentError(
            "The PPTX could not be opened; it may be invalid or encrypted."
        ) from exc


def iter_shapes(shapes: Iterable[Any]) -> Iterator[Any]:
    """Walk slide shapes, including shapes nested in groups."""
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    for shape in shapes:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from iter_shapes(shape.shapes)
        else:
            yield shape


def _split_rewritten_text(
    original: str,
    rewritten: str,
    runs: list[Any],
) -> list[str] | None:
    boundaries: list[tuple[int, int]] = []
    offset = 0
    for run in runs:
        end = offset + len(run.text)
        boundaries.append((offset, end))
        offset = end
    if offset != len(original) or "".join(run.text for run in runs) != original:
        return None

    run_texts = ["" for _ in runs]
    matcher = SequenceMatcher(None, original, rewritten)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            position = i1
            while position < i2:
                run_index = next(
                    (
                        index
                        for index, (start, end) in enumerate(boundaries)
                        if start <= position < end
                    ),
                    None,
                )
                if run_index is None:
                    return None
                end = min(i2, boundaries[run_index][1])
                run_texts[run_index] += original[position:end]
                position = end
            continue

        if tag == "insert":
            return None
        affected_runs = [
            index
            for index, (start, end) in enumerate(boundaries)
            if start < i2 and end > i1
        ]
        if len(affected_runs) != 1:
            return None
        run_texts[affected_runs[0]] += rewritten[j1:j2]

    return run_texts if "".join(run_texts) == rewritten else None


def _transform_paragraph(
    paragraph: Any,
    transform: Callable[[str], str],
    *,
    write: bool,
) -> None:
    original = paragraph.text
    if not original:
        return

    rewritten = transform(original)
    if not write or rewritten == original:
        return

    runs = paragraph.runs
    if not runs:
        paragraph.text = rewritten
        return

    run_texts = _split_rewritten_text(original, rewritten, runs)
    if run_texts is not None:
        for run, text in zip(runs, run_texts, strict=True):
            run.text = text
        return

    runs[0].text = rewritten
    for run in runs[1:]:
        run.text = ""
    if paragraph.text != rewritten:
        paragraph.text = rewritten


def iter_slide_paragraphs(presentation: Any) -> Iterator[tuple[int, Any]]:
    """Yield slide numbers and text paragraphs from supported shapes."""
    for slide_number, slide in enumerate(presentation.slides, start=1):
        for shape in iter_shapes(slide.shapes):
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    yield slide_number, paragraph
            if shape.has_table:
                for row in shape.table.rows:
                    for cell in row.cells:
                        for paragraph in cell.text_frame.paragraphs:
                            yield slide_number, paragraph


def slide_text_transcript(presentation: Any) -> str:
    """Return the slide text shared by the transcript and reviewable copy."""
    segments: list[str] = []
    previous_slide = 0
    for slide_number, paragraph in iter_slide_paragraphs(presentation):
        if not paragraph.text.strip():
            continue
        if slide_number != previous_slide:
            segments.append(f"\nSlide {slide_number}")
            previous_slide = slide_number
        segments.append(paragraph.text)
    if not segments:
        raise PptxDocumentError("The PPTX contains no extractable slide text.")
    return PPTX_TRANSCRIPT_HEADER + "\n".join(segments)


def transform_pptx(
    source: Path,
    transform: Callable[[str], str],
    *,
    destination: Path | None = None,
) -> None:
    """Transform text frames and table cells, saving only when a destination is given."""
    presentation = open_presentation(source)
    write = destination is not None

    for _, paragraph in iter_slide_paragraphs(presentation):
        _transform_paragraph(paragraph, transform, write=write)

    if destination is not None:
        presentation.save(str(destination))
