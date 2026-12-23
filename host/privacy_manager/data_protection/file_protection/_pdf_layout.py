"""Collect bounded, plain geometry in the PDF extraction worker."""

from __future__ import annotations

from math import isfinite
from typing import TYPE_CHECKING, TypeAlias, TypedDict

if TYPE_CHECKING:
    from pdfminer.layout import LTPage

MAX_LAYOUT_CHARS = 100_000
MAX_PAGE_RULES = 1_000

PdfGlyph: TypeAlias = tuple[int, float, float, float, float, str]
PdfRule: TypeAlias = tuple[float, float, float, float, float]


class PdfPageLayout(TypedDict):
    size: tuple[float, float]
    glyphs: list[PdfGlyph]
    rules: list[PdfRule]


def collect_page_layout(page: LTPage, page_text: str) -> PdfPageLayout | None:
    from pdfminer.layout import LTAnno, LTChar, LTContainer, LTLine, LTRect, LTTextContainer

    glyphs: list[PdfGlyph] = []
    rules: list[PdfRule] = []
    chunks: list[str] = []
    offset = 0

    def collect_text(node: object) -> None:
        nonlocal offset
        if isinstance(node, LTContainer):
            for child in node:
                collect_text(child)
        elif isinstance(node, (LTChar, LTAnno)):
            text = node.get_text()
            if isinstance(node, LTChar) and not text.isspace():
                a, b, c, d, x, y = node.matrix
                if (
                    len(text) != 1 or b != 0 or c != 0 or a <= 0 or d <= 0
                    or not all(isfinite(n) for n in (x, y, node.width, node.size))
                    or not (0 <= x < page.width and 0 <= y < page.height)
                    or not (0 < node.width <= page.width and 0 < node.size <= page.height)
                ):
                    raise ValueError("Unsupported PDF glyph geometry.")
                face = node.fontname.split("+")[-1].lower()
                style = ("b" if "bold" in face else "") + ("i" if "italic" in face or "oblique" in face else "")
                glyphs.append((offset, x, y, node.width, node.size, style))
            chunks.append(text)
            offset += len(text)

    def visit(node: object) -> None:
        if isinstance(node, LTTextContainer):
            collect_text(node)
        elif isinstance(node, LTContainer):
            for child in node:
                visit(child)
        elif isinstance(node, (LTLine, LTRect)) and len(rules) < MAX_PAGE_RULES:
            x0, y0, x1, y1 = node.bbox
            if not (0 <= x0 <= x1 <= page.width and 0 <= y0 <= y1 <= page.height):
                return
            if isinstance(node, LTLine) and node.stroke and (x0 == x1 or y0 == y1):
                rules.append((x0, y0, x1, y1, min(3, max(0.25, node.linewidth))))
            elif isinstance(node, LTRect):
                if node.fill and 0 < min(node.width, node.height) <= 2 < max(node.width, node.height):
                    rules.append((x0, y0, x1, y1, 0))
                elif node.stroke and not node.fill:
                    rules.append((x0, y0, x1, y1, -min(3, max(0.25, node.linewidth))))

    if not (0 < page.width <= 14_400 and 0 < page.height <= 14_400):
        return None
    try:
        visit(page)
    except ValueError:
        return None
    raw = "".join(chunks)
    if raw.strip() != page_text:
        return None
    leading = len(raw) - len(raw.lstrip())
    return {
        "size": (page.width, page.height),
        "glyphs": [(i - leading, x, y, w, size, style) for i, x, y, w, size, style in glyphs],
        "rules": rules,
    }
