"""Text and structured document (TXT/LOG/MD/HTML/DOCX/PPTX/JSON/PDF) redaction worker."""

from __future__ import annotations

import logging
import shutil
import tempfile
from pathlib import Path

from fastapi import HTTPException, status

from file_protection.documents import (
    LogEncodingError,
    LogProcessingLimitError,
    is_binary_document,
    mask_document,
)
from file_protection.pdf import PdfProcessingLimitError, PdfTextExtractionError
from file_protection.pptx import (
    PptxDocumentError,
    PptxProcessingLimitError,
    open_presentation,
    slide_text_transcript,
)
from file_protection.registry import invert_registry
from file_protection.rewrite import rewrite_query
from file_protection.structured_data import StructuredDocumentError

from protection_service.config import AppConfig
from protection_service.constants import RECOMMENDED_SYSTEM_PROMPT
from protection_service.io.registry_delivery import deliver_redaction_registry
from protection_service.io.session_utils import new_operation_id
from protection_service.io.workspace_paths import (
    build_workspace_masked_output_path,
    summarize_source_for_logs,
)
from protection_service.redacts_store import RedactsStore
from protection_service.sanitize_state import SanitizeManager
from protection_service.schemas import MaskedArtifact, RedactRequest, RedactResponse
from protection_service.redaction.column_detection import resolve_document_span_provider
from protection_service.redaction.pdf_export import PdfExportError, write_masked_pdf
from protection_service.redaction.pptx_export import PPTX_MEDIA_TYPE, write_masked_pptx

logger = logging.getLogger(__name__)


def redact_document_file_sync(
    source: Path,
    req: RedactRequest,
    config: AppConfig,
    redacts_store: RedactsStore,
    sanitize_mgr: SanitizeManager,
    *,
    operation_id: str | None = None,
) -> RedactResponse:
    """Redact PII from a text or structured document.

    Uses the sub-cell free-text engine (regex spans + optional NER span
    provider) and emits the same flat ``{placeholder: original}`` registry as
    the tabular pipeline so ``/v1/restore`` works identically for documents.

    Column-oriented request fields (``sensitive_columns``, ``auto_pii``,
    ``columns``, ``filter_*``, ``sheet``, ``bucketize_financial``,
    ``scan_free_text``) do not apply to prose and are ignored.

    ``.docx`` and ``.pptx`` require ``return_mode="path"``. PPTX returns a
    masked text transcript and a text-only PowerPoint copy; PDFs return a
    transcript and, in path mode, a newly generated PDF.

    Args:
        source: Validated document source file path.
        req: Redaction options (only free-text span options apply).
        config: Service configuration.
        redacts_store: Store for file-backed registry files.
        sanitize_mgr: Sanitizer state and model provider.
        operation_id: Existing operation id, or None to create one.

    Returns:
        RedactResponse: Masked document output and registry details.

    Raises:
        HTTPException: 400 for binary inline requests, 413 for resource limits
            or oversized inline output, 422 for invalid PPTX input or PDFs
            without extractable text, 500 for unexpected masking errors.
    """
    operation_id = operation_id or new_operation_id()
    binary = is_binary_document(source)
    source_ext, source_size, workspace_path = summarize_source_for_logs(source)
    logger.info(
        "data_protection operation_id=%s endpoint=file.redact step=document_started "
        "source_ext=%s source_size_bytes=%s workspace_path=%s binary=%s return_mode=%s",
        operation_id, source_ext, source_size, workspace_path, binary, req.return_mode,
    )

    if req.return_mode == "inline" and binary:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "binary_document_requires_path",
                "message": (
                    f"{source.suffix} is a binary document and cannot be returned "
                    "inline. Set 'return_mode': 'path'."
                ),
            },
        )

    span_provider = resolve_document_span_provider(req.free_text_use_ner, config, sanitize_mgr)

    with tempfile.TemporaryDirectory(prefix="pii_doc_") as workspace:
        is_pdf = source.suffix.lower() == ".pdf"
        is_pptx = source.suffix.lower() == ".pptx"
        output_suffix = ".txt" if is_pdf else source.suffix.lower()
        dest = Path(workspace) / f"masked{output_suffix}"
        masked_pptx = None
        try:
            result = mask_document(
                source, dest,
                span_provider=span_provider,
                phone_anchor_boost=config.sanitize.redact_phone_anchor_boost,
                with_pdf_layout=is_pdf and req.return_mode == "path",
            )
            if is_pptx:
                presentation = open_presentation(result.masked_file)
                text = slide_text_transcript(presentation)
                transcript = dest.with_suffix(".txt")
                transcript.write_text(text, encoding="utf-8")
                masked_pptx = Path(workspace) / "reviewable.pptx"
                write_masked_pptx(presentation, masked_pptx)
                if slide_text_transcript(open_presentation(masked_pptx)) != text:
                    raise PptxDocumentError("The masked PowerPoint could not faithfully represent the slide text.")
                result.masked_file = transcript
                result.is_binary = False
        except (PdfProcessingLimitError, LogProcessingLimitError, PptxProcessingLimitError) as exc:
            file_type = (
                "pdf" if isinstance(exc, PdfProcessingLimitError)
                else "pptx" if isinstance(exc, PptxProcessingLimitError)
                else "log"
            )
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=%s_resource_limit exc_type=%s",
                operation_id, file_type, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail={"error": f"{file_type}_limit_exceeded", "message": str(exc)},
            ) from exc
        except LogEncodingError as exc:
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=log_invalid_encoding exc_type=%s",
                operation_id, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"error": "log_invalid_encoding", "message": str(exc)},
            ) from exc
        except StructuredDocumentError as exc:
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=structured_document_invalid exc_type=%s",
                operation_id, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"error": "structured_document_invalid", "message": str(exc)},
            ) from exc
        except PptxDocumentError as exc:
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=pptx_document_invalid exc_type=%s",
                operation_id, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"error": "pptx_document_invalid", "message": str(exc)},
            ) from exc
        except PdfTextExtractionError as exc:
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=pdf_text_extraction_failed exc_type=%s",
                operation_id, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"error": "pdf_text_extraction_failed", "message": str(exc)},
            ) from exc
        except Exception as exc:
            logger.warning(
                "data_protection operation_id=%s endpoint=file.redact "
                "step=document_mask_failed exc_type=%s",
                operation_id, exc.__class__.__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail={"error": "mask_failed", "message": str(exc)},
            ) from exc

        masked_pdf = None
        if is_pdf and req.return_mode == "path":
            masked_pdf = dest.with_suffix(".pdf")
            try:
                write_masked_pdf(
                    result.masked_file.read_text(encoding="utf-8"), masked_pdf,
                    layout=result.pdf_layout, registry=result.registry,
                )
            except PdfExportError as exc:
                logger.warning(
                    "data_protection operation_id=%s endpoint=file.redact "
                    "step=pdf_companion_unavailable reason=%s",
                    operation_id, str(exc),
                )
                masked_pdf = None

        registry = result.registry

        rewritten: str | None = None
        substitutions = 0
        if req.query:
            inverted = invert_registry(registry)
            rewrite = rewrite_query(req.query, registry, inverted=inverted)
            rewritten = rewrite.rewritten
            substitutions = rewrite.substitutions

        registry_inline, registry_path, registry_expires_at = deliver_redaction_registry(
            registry, req, config, redacts_store
        )
        logger.info(
            "data_protection operation_id=%s endpoint=file.redact step=document_mask_completed "
            "segments_masked=%s registry_entries=%s registry_delivery=%s expires_at=%s",
            operation_id, result.segments_masked, len(registry),
            "path" if registry_path else "inline", registry_expires_at,
        )

        masked_size = result.masked_file.stat().st_size

        if req.return_mode == "inline":
            if masked_size > config.redact.max_inline_bytes:
                raise HTTPException(
                    status_code=413,
                    detail={
                        "error": "masked_too_large",
                        "message": (
                            f"Masked document is {masked_size:,} bytes, above the inline "
                            f"cap of {config.redact.max_inline_bytes:,}. "
                            "Set 'return_mode': 'path'."
                        ),
                        "size_bytes": masked_size,
                        "cap_bytes": config.redact.max_inline_bytes,
                    },
                )
            return RedactResponse(
                masked_csv=result.masked_file.read_text(encoding="utf-8"),
                masked_file_path=None,
                expires_at=None, ttl_seconds=None,
                registry=registry_inline,
                registry_file_path=registry_path,
                registry_expires_at=registry_expires_at,
                rewritten_query=rewritten,
                substitutions=substitutions,
                columns_masked=[], extra_pii_found=[],
                safety_net_columns={}, free_text_columns=[],
                rows_extracted=result.segments_masked,
                rows_masked=result.segments_masked,
                recommended_system_prompt=RECOMMENDED_SYSTEM_PROMPT,
            )

        dest, container_path = build_workspace_masked_output_path(
            source, result.masked_file.suffix
        )
        artifacts: list[MaskedArtifact] = []
        if is_pdf or is_pptx:
            artifacts.append(MaskedArtifact(path=container_path, role="transcript", media_type="text/plain"))
        companion = masked_pdf or masked_pptx
        if companion is None:
            shutil.copyfile(result.masked_file, dest)
        else:
            companion_dest = dest.with_suffix(companion.suffix)
            try:
                shutil.copyfile(companion, companion_dest)
                shutil.copyfile(result.masked_file, dest)
            except OSError:
                dest.unlink(missing_ok=True)
                companion_dest.unlink(missing_ok=True)
                raise
            media_type = "application/pdf" if masked_pdf is not None else PPTX_MEDIA_TYPE
            artifacts.append(MaskedArtifact(path=str(companion_dest), role="redacted_copy", media_type=media_type))
        logger.info(
            "data_protection operation_id=%s endpoint=file.redact step=completed "
            "masked_delivery=path masked_size_bytes=%s rows_masked=%s",
            operation_id, masked_size, result.segments_masked,
        )
        return RedactResponse(
            masked_csv=None,
            masked_file_path=container_path,
            artifacts=artifacts,
            expires_at=None, ttl_seconds=None,
            registry=registry_inline,
            registry_file_path=registry_path,
            registry_expires_at=registry_expires_at,
            rewritten_query=rewritten,
            substitutions=substitutions,
            columns_masked=[], extra_pii_found=[],
            safety_net_columns={}, free_text_columns=[],
            rows_extracted=result.segments_masked,
            rows_masked=result.segments_masked,
            recommended_system_prompt=RECOMMENDED_SYSTEM_PROMPT,
        )
