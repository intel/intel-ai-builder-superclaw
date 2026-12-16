"""Rebuild a reviewable PowerPoint from masked slide text only."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from file_protection.pptx import PptxDocumentError, iter_shapes

PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def write_masked_pptx(
    source: Any, destination: Path, transform: Callable[[str], str] | None = None,
) -> None:
    """Copy only paragraph text and table values into a new presentation."""
    from pptx import Presentation
    from pptx.enum.text import MSO_AUTO_SIZE

    rewrite = transform if transform is not None else lambda text: text
    result = Presentation()
    result.slide_width = source.slide_width
    result.slide_height = source.slide_height

    def copy_paragraphs(source_frame: Any, target_frame: Any) -> None:
        target_frame.clear()
        for index, paragraph in enumerate(source_frame.paragraphs):
            target = target_frame.paragraphs[0] if index == 0 else target_frame.add_paragraph()
            target.text = rewrite(paragraph.text)
        target_frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE

    for source_slide in source.slides:
        slide = result.slides.add_slide(result.slide_layouts[6])
        for shape in iter_shapes(source_slide.shapes):
            if not shape.has_text_frame and not shape.has_table:
                continue
            geometry = (shape.left, shape.top, shape.width, shape.height)
            if any(value is None for value in geometry):
                raise PptxDocumentError("A PPTX text shape has no usable position or size.")
            if shape.has_text_frame:
                text_box = slide.shapes.add_textbox(*geometry)
                copy_paragraphs(shape.text_frame, text_box.text_frame)
            if shape.has_table:
                source_table = shape.table
                table = slide.shapes.add_table(
                    len(source_table.rows), len(source_table.columns), *geometry,
                ).table
                for row_index, row in enumerate(source_table.rows):
                    for column_index, cell in enumerate(row.cells):
                        copy_paragraphs(cell.text_frame, table.cell(row_index, column_index).text_frame)

    result.save(str(destination))
