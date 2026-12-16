"""Bounded text-layer extraction for PDF documents; images are not OCRed."""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path
from threading import BoundedSemaphore

from file_protection._pdf_layout import MAX_LAYOUT_CHARS, PdfPageLayout, collect_page_layout

MAX_PDF_SOURCE_BYTES = 50 * 1024 * 1024
MAX_PDF_PAGES = 500
MAX_PDF_TEXT_CHARS = 5_000_000
MAX_PDF_PROCESSING_SECONDS = 60.0
MAX_PDF_WORKER_MEMORY_BYTES = 512 * 1024 * 1024
_MAX_LAYOUT_RULES = 10_000
_PDF_WORKER_SLOT = BoundedSemaphore()


class PdfTextExtractionError(ValueError):
    """Raised when a PDF does not provide usable, extractable text."""


class PdfProcessingLimitError(PdfTextExtractionError):
    """Raised when PDF extraction exceeds a configured resource limit."""


def _worker_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--pdf-text-worker"]
    return [sys.executable, "-m", "file_protection._pdf_worker"]


def extract_pdf_text(source: str | Path) -> str:
    """Extract selectable text in a bounded child; keep the plaintext in memory."""
    return _extract(source, with_layout=False)[0]


def extract_pdf_layout(source: str | Path) -> tuple[str, list[PdfPageLayout] | None]:
    """Extract the same text plus optional page geometry in one bounded pass."""
    return _extract(source, with_layout=True)


def _extract(source: str | Path, *, with_layout: bool) -> tuple[str, list[PdfPageLayout] | None]:
    path = Path(source)
    try:
        source_size = path.stat().st_size
    except OSError as exc:
        raise PdfTextExtractionError("The PDF could not be read.") from exc
    if source_size > MAX_PDF_SOURCE_BYTES:
        raise PdfProcessingLimitError(
            f"The PDF exceeds the {MAX_PDF_SOURCE_BYTES:,}-byte size limit."
        )

    request = json.dumps([
        str(path.absolute()),
        MAX_PDF_SOURCE_BYTES,
        MAX_PDF_PAGES,
        MAX_PDF_TEXT_CHARS,
        MAX_PDF_WORKER_MEMORY_BYTES,
        with_layout,
    ]).encode("ascii")
    deadline = time.monotonic() + MAX_PDF_PROCESSING_SECONDS
    if not _PDF_WORKER_SLOT.acquire(timeout=MAX_PDF_PROCESSING_SECONDS):
        raise PdfProcessingLimitError("PDF text extraction exceeded the time limit.")
    try:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise PdfProcessingLimitError("PDF text extraction exceeded the time limit.")
        result = subprocess.run(
            _worker_command(),
            input=request,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=remaining,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        # Do not include any partial worker response in error reports.
        raise PdfProcessingLimitError("PDF text extraction exceeded the time limit.") from None
    except (OSError, subprocess.CalledProcessError):
        raise PdfTextExtractionError("The PDF text extraction worker could not complete.") from None
    finally:
        _PDF_WORKER_SLOT.release()
    try:
        status, message = json.loads(result.stdout)
    except (ValueError, TypeError):
        raise PdfTextExtractionError("The PDF text extraction worker returned an invalid result.") from None
    if status == "ok" and isinstance(message, list) and len(message) == 2:
        text, pages = message
        if isinstance(text, str) and (pages is None or isinstance(pages, list)):
            return text, pages
    if isinstance(message, str):
        if status == "limit":
            raise PdfProcessingLimitError(message)
        if status == "error":
            raise PdfTextExtractionError(message)
    raise PdfTextExtractionError("The PDF text extraction worker returned an invalid result.")


def _extract_in_worker(
    path: Path, max_bytes: int, max_pages: int, max_chars: int, with_layout: bool,
) -> tuple[str, list[PdfPageLayout] | None]:
    from os import fstat

    from pdfminer.converter import PDFPageAggregator
    from pdfminer.layout import LAParams, LTContainer, LTTextContainer
    from pdfminer.pdfexceptions import PDFException
    from pdfminer.pdfinterp import PDFPageInterpreter, PDFResourceManager
    from pdfminer.pdfpage import PDFPage
    from pdfminer.psexceptions import PSEOF

    pages: list[str] = []
    layout_pages: list[PdfPageLayout] | None = [] if with_layout else None
    layout_rules = 0
    extracted_chars = 0
    try:
        with path.open("rb") as stream:
            if fstat(stream.fileno()).st_size > max_bytes:
                raise PdfProcessingLimitError(f"The PDF exceeds the {max_bytes:,}-byte size limit.")
            resource_manager = PDFResourceManager(caching=False)
            device = PDFPageAggregator(resource_manager, laparams=LAParams(all_texts=True))
            try:
                interpreter = PDFPageInterpreter(resource_manager, device)
                page_iterator = PDFPage.get_pages(
                    stream,
                    maxpages=max_pages + 1,
                    password="",
                    caching=False,
                    check_extractable=True,
                )
                for page_number, page in enumerate(page_iterator, start=1):
                    if page_number > max_pages:
                        raise PdfProcessingLimitError(
                            f"The PDF exceeds the {max_pages}-page limit."
                        )

                    interpreter.process_page(page)
                    layout = device.get_result()
                    page_chunks: list[str] = []

                    def collect_text(item: object) -> None:
                        if isinstance(item, LTTextContainer):
                            page_chunks.append(item.get_text())
                        elif isinstance(item, LTContainer):
                            for child in item:
                                collect_text(child)

                    collect_text(layout)
                    page_text = "".join(page_chunks).strip()
                    extracted_chars += len(page_text) + (1 if pages else 0)
                    if extracted_chars > max_chars:
                        raise PdfProcessingLimitError(
                            f"Extracted PDF text exceeds the {max_chars:,}-character limit."
                        )
                    pages.append(page_text)
                    if layout_pages is not None:
                        geometry = (
                            collect_page_layout(layout, page_text)
                            if extracted_chars <= MAX_LAYOUT_CHARS else None
                        )
                        if geometry is not None:
                            layout_rules += len(geometry["rules"])
                        if geometry is None or layout_rules > _MAX_LAYOUT_RULES:
                            layout_pages = None
                        else:
                            layout_pages.append(geometry)
            finally:
                device.close()
    except (PdfProcessingLimitError, PdfTextExtractionError):
        raise
    except (PDFException, PSEOF, OSError) as exc:
        raise PdfTextExtractionError(
            "The PDF could not be read. It may be encrypted, corrupted, or disallow text extraction."
        ) from exc

    text = "\f".join(pages)
    if not text.strip():
        raise PdfTextExtractionError(
            "No extractable text was found. Scanned or image-only PDFs are not supported yet."
        )
    return text, layout_pages
