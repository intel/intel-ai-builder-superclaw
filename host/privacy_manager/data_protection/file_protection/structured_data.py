"""Value transformations for structured document formats."""

from __future__ import annotations

import json
from io import BytesIO
from itertools import chain
from pathlib import Path
from typing import Callable

STRUCTURED_DATA_SUFFIXES = (".json", ".xml", ".yaml", ".yml")


class StructuredDocumentError(ValueError):
    """Raised when a structured document cannot be parsed safely."""


def transform_structured_file(
    source: Path,
    dest: Path,
    transform: Callable[[str], str],
    *,
    write: bool = True,
    xml_input_transform: Callable[[str], str] | None = None,
) -> None:
    """Transform string values while preserving the document's data structure."""
    suffix = source.suffix.lower()
    if suffix not in STRUCTURED_DATA_SUFFIXES:
        raise ValueError(f"Unsupported structured document format: {suffix}")

    if suffix == ".json":
        try:
            document: object = json.loads(source.read_text(encoding="utf-8"))
        except UnicodeDecodeError as exc:
            raise StructuredDocumentError("JSON documents must be UTF-8 encoded.") from exc
        except json.JSONDecodeError as exc:
            raise StructuredDocumentError(
                f"Invalid JSON at line {exc.lineno}, column {exc.colno}."
            ) from exc
        transformed = _transform_values(document, transform)
        if write:
            dest.write_text(
                json.dumps(transformed, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
    elif suffix in {".yaml", ".yml"}:
        import yaml

        try:
            documents: list[object] = list(
                yaml.safe_load_all(source.read_text(encoding="utf-8"))
            )
        except UnicodeDecodeError as exc:
            raise StructuredDocumentError("YAML documents must be UTF-8 encoded.") from exc
        except yaml.YAMLError as exc:
            raise StructuredDocumentError("Invalid YAML document.") from exc
        transformed = [_transform_values(document, transform) for document in documents]
        if write:
            dest.write_text(
                yaml.safe_dump_all(transformed, allow_unicode=True, sort_keys=False),
                encoding="utf-8",
            )
    else:
        from lxml import etree

        parser = etree.XMLParser(
            resolve_entities=False,
            no_network=True,
            load_dtd=False,
            dtd_validation=False,
            attribute_defaults=False,
            huge_tree=False,
            remove_comments=False,
        )
        try:
            if xml_input_transform is None:
                tree = etree.parse(str(source), parser)
            else:
                text = xml_input_transform(source.read_text(encoding="utf-8"))
                tree = etree.parse(BytesIO(text.encode("utf-8")), parser)
        except etree.XMLSyntaxError as exc:
            line, column = exc.position
            raise StructuredDocumentError(
                f"Invalid XML at line {line}, column {column}."
            ) from exc
        if tree.docinfo.doctype:
            raise StructuredDocumentError(
                "XML documents with DTD declarations are not supported."
            )
        root = tree.getroot()
        nodes = chain(
            reversed(list(root.itersiblings(preceding=True))),
            tree.iter(),
            root.itersiblings(),
        )
        for node in nodes:
            if isinstance(node.tag, str):
                for name, value in tuple(node.attrib.items()):
                    node.attrib[name] = transform(value)
            if node.text:
                node.text = transform(node.text)
            if node.tail:
                node.tail = transform(node.tail)
        if write:
            dest.write_text(etree.tostring(tree, encoding="unicode"), encoding="utf-8")


def _transform_values(
    value: object,
    transform: Callable[[str], str],
    seen: set[int] | None = None,
) -> object:
    if isinstance(value, str):
        return transform(value)
    if seen is None:
        seen = set()
    if isinstance(value, list):
        identity = id(value)
        if identity in seen:
            return value
        seen.add(identity)
        for index, item in enumerate(value):
            value[index] = _transform_values(item, transform, seen)
        return value
    if isinstance(value, dict):
        identity = id(value)
        if identity in seen:
            return value
        seen.add(identity)
        for key, item in tuple(value.items()):
            value[key] = _transform_values(item, transform, seen)
        return value
    return value
