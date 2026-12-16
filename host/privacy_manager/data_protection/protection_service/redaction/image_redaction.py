"""Local image OCR followed by the normal free-text PII masking policy."""

from __future__ import annotations

import logging
import math
import re
import shutil
import tempfile
import unicodedata
import warnings
from pathlib import Path

from fastapi import HTTPException

from file_protection.masker import _make_placeholder_factory, _mask_free_text_value
from file_protection.registry import invert_registry
from file_protection.restore import PLACEHOLDER_PATTERN
from file_protection.rewrite import rewrite_query
from llm_pipeline.utils.paths import reject_reparse_components
from protection_service.config import AppConfig
from protection_service.constants import RECOMMENDED_SYSTEM_PROMPT
from protection_service.io.registry_delivery import deliver_redaction_registry
from protection_service.io.workspace_paths import build_workspace_masked_output_path
from protection_service.redaction.column_detection import resolve_document_span_provider
from protection_service.redacts_store import RedactsStore
from protection_service.sanitize_state import SanitizeManager
from protection_service.schemas import MaskedArtifact, RedactRequest, RedactResponse

logger = logging.getLogger(__name__)
MAX_IMAGE_PIXELS = 25_000_000
_IMAGE_FORMATS = {
    ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".bmp": "BMP",
    ".tif": "TIFF", ".tiff": "TIFF", ".webp": "WEBP", ".gif": "GIF",
    ".tga": "TGA", ".pbm": "PPM", ".pgm": "PPM", ".ppm": "PPM",
}
IMAGE_EXTENSIONS = frozenset(_IMAGE_FORMATS)


def _image_stamp(source: Path) -> tuple[int, int, int, int]:
    stat = source.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns


def _validate_box(box: list[list[float]], width: int, height: int) -> None:
    if not isinstance(box, list) or len(box) != 4:
        raise ValueError("OCR text is missing a quadrilateral box.")
    for point in box:
        if (
            not isinstance(point, list) or len(point) != 2
            or any(not isinstance(value, (int, float)) or isinstance(value, bool)
                   or not math.isfinite(value) for value in point)
            or not 0 <= point[0] <= width or not 0 <= point[1] <= height
        ):
            raise ValueError("OCR box is invalid or outside the image.")
    area = sum(
        box[i][0] * box[(i + 1) % 4][1] - box[(i + 1) % 4][0] * box[i][1]
        for i in range(4)
    )
    if area == 0:
        raise ValueError("OCR box has zero area.")


def validate_image_ocr(data: dict) -> tuple[int, int, list[str], list[dict]]:
    """Validate line geometry before treating OCR output as usable."""
    width, height, ocr = data.get("width"), data.get("height"), data.get("ocr")
    if (
        not isinstance(width, int) or isinstance(width, bool) or width <= 0
        or not isinstance(height, int) or isinstance(height, bool) or height <= 0
        or not isinstance(ocr, dict) or "error" in ocr
    ):
        raise ValueError("Invalid image dimensions or OCR result.")
    text, metadata = ocr.get("text"), ocr.get("lines")
    if not isinstance(text, str) or not text.strip() or not isinstance(metadata, list):
        raise ValueError("OCR did not return text and line metadata.")
    lines = text.split("\n")
    if len(lines) != len(metadata):
        raise ValueError("OCR text and line metadata counts differ.")

    def number(value: object) -> bool:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)

    for line in metadata:
        if not isinstance(line, dict):
            raise ValueError("Invalid OCR line metadata.")
        confidence, box = line.get("confidence"), line.get("box")
        if not number(confidence) or not 0 <= confidence <= 1:
            raise ValueError("Invalid OCR confidence.")
        _validate_box(box, width, height)
    return width, height, lines, metadata


def extract_image_ocr(source: Path) -> dict:
    """Run the same RapidOCR engine as the image reader, entirely locally."""
    from PIL import Image, ImageOps, UnidentifiedImageError
    import rapidocr
    from rapidocr import EngineType, RapidOCR

    model_dir = Path(rapidocr.__file__).parent / "models"
    model_paths = {
        "Det.model_path": model_dir / "PP-OCRv6_det_small.onnx",
        "Cls.model_path": model_dir / "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
        "Rec.model_path": model_dir / "PP-OCRv6_rec_small.onnx",
    }
    if not all(path.is_file() for path in model_paths.values()):
        raise ValueError("Bundled OCR models are unavailable; the image was not protected.")

    reject_reparse_components(source)
    before = _image_stamp(source)
    with tempfile.TemporaryDirectory(prefix="pii_image_") as temporary:
        snapshot = Path(temporary) / f"source{source.suffix.lower()}"
        shutil.copyfile(source, snapshot)
        if before != _image_stamp(source):
            raise ValueError("Image changed while it was being read.")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(snapshot) as image:
                    image_format = image.format
                    if image_format != _IMAGE_FORMATS.get(source.suffix.lower()):
                        raise ValueError("Image format does not match its extension.")
                    if getattr(image, "n_frames", 1) != 1:
                        raise ValueError("Animated or multi-page images are not supported.")
                    width, height = image.size
                    if width <= 0 or height <= 0 or width * height > MAX_IMAGE_PIXELS:
                        raise ValueError("Image dimensions exceed the supported limit.")
                    orientation = image.getexif().get(274, 1)
                    if not isinstance(orientation, int) or orientation not in range(1, 9):
                        raise ValueError("Image has an invalid EXIF orientation.")
                with Image.open(snapshot) as image:
                    image.verify()
                ocr_source = snapshot
                if orientation != 1 or image_format not in {"PNG", "JPEG"}:
                    ocr_source = Path(temporary) / "normalized.png"
                    # Pillow can memory-map raw grayscale images opened by path,
                    # preventing deletion of the snapshot on Windows.
                    with snapshot.open("rb") as stream, Image.open(stream) as image:
                        if image_format == "TIFF":
                            # Pillow applies TIFF orientation during load. Use those
                            # coordinates for both OCR and drawing the redaction.
                            image.load()
                            width, height = image.size
                            orientation = image.getexif().get(274, 1)
                        with ImageOps.exif_transpose(image) as normalized:
                            mode = "RGBA" if normalized.has_transparency_data else "RGB"
                            with normalized.convert(mode) as pixels:
                                pixels.info.clear()
                                pixels.save(ocr_source, format="PNG")
        except (OSError, UnidentifiedImageError, Image.DecompressionBombWarning, Image.DecompressionBombError) as exc:
            raise ValueError("Image could not be decoded safely.") from exc

        def original_point(x: float, y: float) -> list[float]:
            if orientation == 2:
                return [width - 1 - x, y]
            if orientation == 3:
                return [width - 1 - x, height - 1 - y]
            if orientation == 4:
                return [x, height - 1 - y]
            if orientation == 5:
                return [y, x]
            if orientation == 6:
                return [y, height - 1 - x]
            if orientation == 7:
                return [width - 1 - y, height - 1 - x]
            if orientation == 8:
                return [width - 1 - y, x]
            return [x, y]

        try:
            engine = RapidOCR(params={
                "Global.return_word_box": True,
                "Global.return_single_char_box": True,
                "Det.engine_type": EngineType.ONNXRUNTIME,
                "Cls.engine_type": EngineType.ONNXRUNTIME,
                "Rec.engine_type": EngineType.ONNXRUNTIME,
                **{name: str(path) for name, path in model_paths.items()},
            })
            result = engine(str(ocr_source))
            texts, scores, boxes = result.txts, result.scores, result.boxes
            if texts is None or scores is None or boxes is None:
                raise ValueError("OCR did not return text and boxes.")
            if len(texts) != len(scores) or len(texts) != len(boxes):
                raise ValueError("OCR text and box counts differ.")
            lines = [
                {
                    "confidence": float(score),
                    "box": [original_point(*point) for point in box.tolist()],
                }
                for score, box in zip(scores, boxes)
            ]
            characters = getattr(result, "word_results", ())
            if characters and len(characters) == len(lines):
                for line, items in zip(lines, characters):
                    line["characters"] = [
                        (text, [original_point(*point) for point in box])
                        for text, _, box in items
                    ]
            return {"width": width, "height": height, "ocr": {"text": "\n".join(texts), "lines": lines}}
        except Exception as exc:
            logger.warning("data_protection step=image_ocr_failed exc_type=%s", type(exc).__name__)
            raise ValueError("Image OCR failed; the image was not protected.") from exc


def select_redaction_boxes(
    size: tuple[int, int],
    original_lines: list[str],
    masked_lines: list[str],
    metadata: list[dict],
    registry: dict[str, str],
) -> list[list[list[float]]]:
    """Map registered placeholder occurrences to OCR geometry, without guessing."""
    boxes = []
    for original, masked, line in zip(original_lines, masked_lines, metadata, strict=True):
        pattern = []
        group_count = 0
        offset = 0
        for match in PLACEHOLDER_PATTERN.finditer(masked):
            if match[0] not in registry:
                continue
            pattern.append(re.escape(masked[offset:match.start()]))
            value = re.escape(registry[match[0]])
            if match[0].startswith("<CUSTOM_TERM_"):
                value = f"(?i:{value})"
            pattern.append(f"({value})")
            group_count += 1
            offset = match.end()
        pattern.append(re.escape(masked[offset:]))
        original = unicodedata.normalize("NFC", original)
        aligned = re.fullmatch("".join(pattern), original)
        if aligned is None:
            raise ValueError("Masked transcript and registry do not match the OCR text.")
        spans = [aligned.span(i) for i in range(1, group_count + 1)]
        if not spans:
            continue

        visible = [(i, char) for i, char in enumerate(original) if not char.isspace()]
        selected = [any(start <= i < end for start, end in spans) for i, _ in visible]
        if all(selected):
            boxes.append(line["box"])
            continue
        characters = [
            (unicodedata.normalize("NFC", text), box)
            for text, box in line.get("characters", ())
            if not text.isspace()
        ]
        if [text for text, _ in characters] != [char for _, char in visible]:
            raise ValueError("OCR character boxes do not align with partially masked text.")
        for redact, (_, box) in zip(selected, characters):
            if redact:
                _validate_box(box, *size)
                boxes.append(box)
    return boxes


def save_redacted_image(
    source: Path,
    destination: Path,
    size: tuple[int, int],
    boxes: list[list[list[float]]],
    *,
    expected_stamp: tuple[int, int, int, int] | None = None,
) -> None:
    """Black out the full bounds of each OCR box and write a metadata-free PNG."""
    from PIL import Image, ImageDraw, ImageOps

    reject_reparse_components(source)
    reject_reparse_components(destination)
    before = _image_stamp(source)
    if expected_stamp is not None and before != expected_stamp:
        raise ValueError("Image changed after OCR.")
    with source.open("rb") as stream, Image.open(stream) as image:
        if image.format == "TIFF":
            image.load()
        if image.size != size:
            raise ValueError("Image dimensions changed after OCR.")
        with image.convert("RGBA") as pixels:
            draw = ImageDraw.Draw(pixels)
            for box in boxes:
                xs, ys = zip(*box)
                draw.rectangle(
                    (math.floor(min(xs)), math.floor(min(ys)),
                     math.ceil(max(xs)), math.ceil(max(ys))),
                    fill="black",
                )
            if before != _image_stamp(source):
                raise ValueError("Image changed while it was being read.")
            with ImageOps.exif_transpose(pixels) as oriented:
                oriented.info.clear()
                oriented.save(destination, format="PNG")


def stage_reviewed_image(
    source: Path,
    image: Path,
    directory: Path,
    old_text: str,
    new_text: str,
    old_registry: dict[str, str],
    new_registry: dict[str, str],
) -> tuple[Path, tuple[int, int, int, int]]:
    """Stage an updated image, preserving any already-black pixels."""
    from PIL import Image, ImageChops

    reject_reparse_components(source)
    reject_reparse_components(image)
    source_stamp = _image_stamp(source)
    image_stamp = _image_stamp(image)
    width, height, lines, metadata = validate_image_ocr(extract_image_ocr(source))
    size = (width, height)
    old_boxes = select_redaction_boxes(size, lines, old_text.split("\n"), metadata, old_registry)
    new_boxes = select_redaction_boxes(size, lines, new_text.split("\n"), metadata, new_registry)
    expected = directory / "previous.png"
    staged = directory / "updated.png"
    save_redacted_image(source, expected, size, old_boxes, expected_stamp=source_stamp)
    save_redacted_image(source, staged, size, new_boxes, expected_stamp=source_stamp)

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(image) as current_file, Image.open(expected) as expected_file:
                if current_file.format != "PNG" or current_file.size != expected_file.size:
                    raise ValueError("Masked image format or dimensions changed after masking.")
                with current_file.convert("RGBA") as current, expected_file.convert("RGBA") as previous:
                    red, green, blue, alpha = current.split()
                    nonblack = ImageChops.lighter(
                        ImageChops.lighter(ImageChops.lighter(red, green), blue),
                        ImageChops.invert(alpha),
                    ).point(lambda value: 255 if value else 0)
                    difference = ImageChops.difference(current, previous)
                    if any(ImageChops.multiply(channel, nonblack).getbbox() for channel in difference.split()):
                        raise ValueError("The source image or masked image changed after masking.")
                    with Image.open(staged) as staged_file, staged_file.convert("RGBA") as updated:
                        updated.paste((0, 0, 0, 255), mask=ImageChops.invert(nonblack))
                        updated.info.clear()
                        updated.save(staged, format="PNG")
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as exc:
        raise ValueError("Masked image exceeds the supported size.") from exc
    if source_stamp != _image_stamp(source) or image_stamp != _image_stamp(image):
        raise ValueError("Image changed while updating the redaction.")
    return staged, image_stamp


def redact_image_file_sync(
    source: Path,
    req: RedactRequest,
    config: AppConfig,
    redacts_store: RedactsStore,
    sanitize_mgr: SanitizeManager,
    *,
    operation_id: str | None = None,
) -> RedactResponse:
    """Produce a masked OCR transcript and, in path mode, a blacked-out PNG."""
    source_stamp = _image_stamp(source)
    width, height, lines, metadata = validate_image_ocr(extract_image_ocr(source))
    span_provider = resolve_document_span_provider(req.free_text_use_ner, config, sanitize_mgr)
    placeholder, registry, _, _ = _make_placeholder_factory()
    masked_lines = [
        _mask_free_text_value(
            line, placeholder, span_provider,
            phone_anchor_boost=config.sanitize.redact_phone_anchor_boost,
        )
        for line in lines
    ]
    masked_text = "\n".join(masked_lines)
    rows_masked = sum(original != masked for original, masked in zip(lines, masked_lines))

    rewritten = None
    substitutions = 0
    if req.query:
        rewrite = rewrite_query(req.query, registry, inverted=invert_registry(registry))
        rewritten, substitutions = rewrite.rewritten, rewrite.substitutions
    registry_inline, registry_path, registry_expires = deliver_redaction_registry(
        registry, req, config, redacts_store
    )
    masked_path = None
    artifacts: list[MaskedArtifact] = []
    if req.return_mode == "inline":
        if len(masked_text.encode("utf-8")) > config.redact.max_inline_bytes:
            raise HTTPException(status_code=413, detail={
                "error": "masked_too_large",
                "message": "Masked OCR transcript exceeds the inline output limit.",
            })
    else:
        boxes = select_redaction_boxes((width, height), lines, masked_lines, metadata, registry)
        dest, masked_path = build_workspace_masked_output_path(source, ".txt")
        image_dest = dest.with_suffix(".png")
        try:
            save_redacted_image(source, image_dest, (width, height), boxes, expected_stamp=source_stamp)
            dest.write_text(masked_text, encoding="utf-8")
        except OSError:
            dest.unlink(missing_ok=True)
            image_dest.unlink(missing_ok=True)
            raise
        artifacts = [
            MaskedArtifact(path=masked_path, role="transcript", media_type="text/plain"),
            MaskedArtifact(path=str(image_dest), role="redacted_copy", media_type="image/png"),
        ]
    return RedactResponse(
        masked_csv=masked_text if req.return_mode == "inline" else None,
        masked_file_path=masked_path,
        artifacts=artifacts,
        registry=registry_inline,
        registry_file_path=registry_path,
        registry_expires_at=registry_expires,
        rewritten_query=rewritten,
        substitutions=substitutions,
        columns_masked=[],
        rows_extracted=len(lines),
        rows_masked=rows_masked,
        recommended_system_prompt=RECOMMENDED_SYSTEM_PROMPT,
    )
