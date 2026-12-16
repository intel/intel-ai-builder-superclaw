"""Create a searchable PDF from masked text and optional source page geometry."""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from threading import Lock
from textwrap import TextWrapper
from typing import TYPE_CHECKING

from file_protection._pdf_layout import PdfGlyph, PdfPageLayout
from file_protection.pdf import PdfTextExtractionError, extract_pdf_layout

if TYPE_CHECKING:
    from reportlab.pdfgen.canvas import Canvas

logger = logging.getLogger(__name__)
_export_lock = Lock()  # ReportLab's globally registered TrueType fonts are shared.
_PLACEHOLDER = re.compile(r"<[A-Za-z][A-Za-z0-9_]*_\d+>")
_VERA_FILES = {"": "Vera.ttf", "b": "VeraBd.ttf", "i": "VeraIt.ttf", "bi": "VeraBI.ttf"}


class PdfExportError(ValueError):
    """The masked text cannot be exported faithfully within the supported limits."""


@lru_cache(maxsize=1)
def _export_fonts() -> tuple[str, ...]:
    import reportlab
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont, TTFError

    fonts = [Path(reportlab.__file__).parent / "fonts" / "Vera.ttf"]
    if windows_dir := os.environ.get("WINDIR"):
        fonts.extend(Path(windows_dir) / "Fonts" / name for name in (
            "arial.ttf", "msyh.ttc", "meiryo.ttc", "malgun.ttf",
        ))
    registered = []
    for index, font_path in enumerate(fonts):
        if not font_path.is_file():
            continue
        font_name = f"MaskedPdf{index}"
        try:
            pdfmetrics.registerFont(TTFont(font_name, str(font_path)))
        except TTFError:
            continue
        registered.append(font_name)
    return tuple(registered)


def write_masked_pdf(
    text: str,
    destination: Path,
    *,
    layout: tuple[str, list[PdfPageLayout]] | None = None,
    registry: Mapping[str, str] | None = None,
    source: Path | None = None,
) -> None:
    """Write only masked text; when available, use source geometry for placement."""
    if source is not None:
        try:
            original, pages = extract_pdf_layout(source)
            if pages is not None:
                layout = original, pages
        except PdfTextExtractionError as exc:
            logger.info("data_protection step=pdf_layout_unavailable exc_type=%s", type(exc).__name__)
    with _export_lock:
        if layout is not None and _write_positioned_pdf(text, destination, layout, registry or {}):
            return
        logger.info("data_protection step=pdf_export_text_only")
        _write_masked_pdf(text, destination)


def _placeholder_edits(
    original: str, masked: str, registry: Mapping[str, str],
) -> list[tuple[int, int, str]] | None:
    """Use positions only if the registry explains the entire masked transcript."""
    edits: list[tuple[int, int, str]] = []
    cursor = masked_cursor = 0
    for token in _PLACEHOLDER.finditer(masked):
        private_value = registry.get(token[0])
        if not private_value:
            continue
        plain = masked[masked_cursor:token.start()]
        if not original.startswith(plain, cursor):
            return None
        start = cursor + len(plain)
        end = start + len(private_value)
        actual = original[start:end]
        if actual != private_value and (
            not token[0].startswith("<CUSTOM_TERM_")
            or re.fullmatch(re.escape(private_value), actual, re.IGNORECASE) is None
        ):
            return None
        edits.append((start, end, token[0]))
        cursor, masked_cursor = end, token.end()
    return edits if original[cursor:] == masked[masked_cursor:] else None


@lru_cache(maxsize=4)
def _layout_font(style: str) -> str:
    import reportlab
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    if not style:
        return _export_fonts()[0]
    name = f"MaskedPdfLayout{style}"
    path = Path(reportlab.__file__).parent / "fonts" / _VERA_FILES[style]
    if not path.is_file():
        return _export_fonts()[0]
    pdfmetrics.registerFont(TTFont(name, str(path)))
    return name


def _draw_at_anchor(
    pdf: Canvas, glyph: PdfGlyph, value: str, width: float, *, placeholder: bool = False,
) -> bool:
    from reportlab.pdfbase import pdfmetrics

    _, x, y, _, size, style = glyph
    font = _layout_font("" if placeholder else style)
    if not all(ord(char) in pdfmetrics.getFont(font).face.charToGlyph for char in value):
        font = next((
            name for name in _export_fonts()
            if all(ord(char) in pdfmetrics.getFont(name).face.charToGlyph for char in value)
        ), "")
    if not font:
        return False
    natural_width = pdfmetrics.stringWidth(value, font, size)
    if natural_width <= 0 or width <= 0:
        return False
    scale = width / natural_width
    if placeholder:
        if scale < 1:
            size *= max(0.65, scale)
            scale = min(1.0, width / pdfmetrics.stringWidth(value, font, size))
        if scale < 0.4:
            return False
        scale = min(1.0, scale)
    text = pdf.beginText(x, y)
    text.setFont(font, size)
    text.setHorizScale(scale * 100)
    text.textOut(value)
    pdf.drawText(text)
    return True


def _write_positioned_pdf(
    masked: str, destination: Path, layout: tuple[str, list[PdfPageLayout]], registry: Mapping[str, str],
) -> bool:
    from reportlab.pdfgen.canvas import Canvas

    original, pages = layout
    edits = _placeholder_edits(original, masked, registry)
    page_texts = original.split("\f")
    if edits is None or len(pages) != len(page_texts) or not _export_fonts():
        return False
    pdf = Canvas(str(destination), pageCompression=1, invariant=True)
    pdf.setTitle("Masked document")
    base = shift = edit_index = 0
    for page, page_text in zip(pages, page_texts, strict=True):
        pdf.setPageSize(page["size"])
        for x0, y0, x1, y1, stroke in page["rules"]:
            if stroke > 0:
                pdf.setLineWidth(stroke)
                pdf.line(x0, y0, x1, y1)
            else:
                pdf.setLineWidth(abs(stroke))
                pdf.rect(x0, y0, x1 - x0, y1 - y0, stroke=int(stroke < 0), fill=int(stroke == 0))
        glyphs = page["glyphs"]
        i = 0
        while i < len(glyphs):
            glyph = glyphs[i]
            offset = base + glyph[0]
            if edit_index < len(edits) and offset >= edits[edit_index][0]:
                start, end, token = edits[edit_index]
                if offset >= end or end > base + len(page_text):
                    return False
                # All glyphs in the span are skipped, not copied and covered up.
                right = glyph[1] + glyph[3]
                while i < len(glyphs) and base + glyphs[i][0] < end:
                    _, x, y, width, _, _ = glyphs[i]
                    if abs(y - glyph[2]) > 0.5 or x < glyph[1]:
                        return False
                    right = max(right, x + width)
                    i += 1
                if not _draw_at_anchor(pdf, glyph, token, right - glyph[1], placeholder=True):
                    return False
                shift += len(token) - (end - start)
                edit_index += 1
            else:
                if not _draw_at_anchor(pdf, glyph, masked[offset + shift], glyph[3]):
                    return False
                i += 1
        pdf.showPage()
        base += len(page_text) + 1
    if edit_index != len(edits):
        return False
    pdf.save()
    return True


def _write_masked_pdf(text: str, destination: Path) -> None:
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfgen.canvas import Canvas

    chars = {ord(char) for char in text if char not in "\r\n\t\f"} | {ord(" ")}
    for font_name in _export_fonts():
        font = pdfmetrics.getFont(font_name)
        if chars <= font.face.charToGlyph.keys():
            break
    else:
        raise PdfExportError("A local PDF export font does not cover all characters in this document.")

    width, height = A4
    margin, font_size, line_height = 42, 10, 14
    char_width = max(font.face.charWidths[char] for char in chars) * font_size / 1000
    wrapper = TextWrapper(width=max(1, int((width - 2 * margin) / char_width)), break_on_hyphens=False)
    pdf = Canvas(str(destination), pagesize=A4, pageCompression=1, invariant=True)
    pdf.setTitle("Masked document (text only)")
    page_count = 0

    def finish_page() -> None:
        nonlocal page_count
        page_count += 1
        if page_count > 1000:
            raise PdfExportError("The masked PDF would exceed the 1,000-page export limit.")
        pdf.showPage()

    for page in text.split("\f"):
        pdf.setFont(font_name, font_size)
        y = height - margin
        for line in page.split("\n"):
            for wrapped in wrapper.wrap(line) or [""]:
                if y < margin:
                    finish_page()
                    pdf.setFont(font_name, font_size)
                    y = height - margin
                pdf.drawString(margin, y, wrapped)
                y -= line_height
        finish_page()
    pdf.save()
