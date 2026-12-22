"""Merge OCR text into the document's reading order (FR-060 / AL-243) and build chunks (FR-061).

The layout from the parser lists text blocks and images per page in reading order. OCR
text replaces each image at its exact position, inside the surrounding section. Text
chunks are marked source_type "text", OCR chunks source_type "ocr" with page, bbox, image
id and confidence, so search results can show "source: image on page X".
"""
from __future__ import annotations

import json
from dataclasses import dataclass, replace
from typing import Any, Optional

from backend.app.core.config import settings
from backend.app.services.chunking import split_text
from backend.app.services.document_images import ImageOCR
from backend.app.services.text_cleaning import clean_text


@dataclass(frozen=True)
class Segment:
    source_type: str  # "text" | "ocr"
    text: str
    page: Optional[int] = None
    image_id: Optional[str] = None
    bbox: Optional[list] = None
    confidence: Optional[float] = None
    section: Optional[str] = None
    parent_heading: Optional[str] = None


def merge_layout(layout: dict, ocr: dict[int, ImageOCR]) -> list[Segment]:
    segments: list[Segment] = []
    for page in layout.get("pages", []):
        number = page.get("page")
        buffer: list[str] = []
        section: Optional[str] = None
        parent_heading: Optional[str] = None
        has_body = False  # headings alone stay with the text that follows them

        def flush() -> None:
            nonlocal has_body
            if buffer:
                segments.append(
                    Segment(
                        "text",
                        "\n".join(buffer),
                        number,
                        section=section,
                        parent_heading=parent_heading,
                    )
                )
                buffer.clear()
            has_body = False

        for block in page.get("blocks", []):
            if block.get("type") == "text":
                if block.get("text"):
                    block_section = block.get("section")
                    block_parent = block.get("parent_heading")
                    if (block_section, block_parent) != (section, parent_heading):
                        if has_body:
                            flush()
                        section = block_section if isinstance(block_section, str) else None
                        parent_heading = block_parent if isinstance(block_parent, str) else None
                    buffer.append(block["text"])
                    has_body = has_body or not block.get("heading")
                continue
            result = ocr.get(block.get("image"))
            if result is None or result.status != "done" or not result.text:
                continue  # skipped images leave no gap in the text (FR-063)
            flush()
            block_section = block.get("section")
            block_parent = block.get("parent_heading")
            segments.append(
                Segment(
                    "ocr",
                    result.text,
                    number,
                    str(result.image_id),
                    block.get("bbox"),
                    result.confidence,
                    block_section if isinstance(block_section, str) else section,
                    block_parent if isinstance(block_parent, str) else parent_heading,
                )
            )
        flush()
    return segments


def clean_segments(segments: list[Segment]) -> list[Segment]:
    """Clean every segment's text (FR-015); segments left without text are dropped."""
    cleaned: list[Segment] = []
    for segment in segments:
        text = clean_text(segment.text)
        if text:
            cleaned.append(replace(segment, text=text))
    return cleaned


def merged_text(segments: list[Segment]) -> str:
    return "\n\n".join(s.text for s in segments)


def chunks_from_segments(segments: list[Segment]) -> list[tuple[str, dict[str, Any]]]:
    """(chunk text, extra metadata) in document order; text never spans an OCR block."""
    chunks: list[tuple[str, dict[str, Any]]] = []
    for segment in segments:
        meta: dict[str, Any] = {"source_type": segment.source_type}
        if segment.page is not None:
            meta["page"] = int(segment.page)
        if segment.section is not None:
            meta["section"] = segment.section
        if segment.parent_heading is not None:
            meta["parent_heading"] = segment.parent_heading
        if segment.source_type == "ocr":
            if segment.image_id is not None:  # Chroma metadata values cannot be None
                meta["image_id"] = segment.image_id
            if segment.bbox is not None:
                meta["bbox"] = json.dumps(segment.bbox)  # Chroma metadata values must be scalars
            if segment.confidence is not None:
                meta["ocr_confidence"] = float(segment.confidence)
        for piece in split_text(segment.text):
            chunks.append((piece, dict(meta)))
    return merge_short_chunks(chunks)


def _same_place(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Text chunks of the same page and section; OCR chunks are never joined (their image
    id, box and confidence describe one image)."""
    keys = ("page", "section", "parent_heading")
    return (
        a.get("source_type") == "text"
        and b.get("source_type") == "text"
        and all(a.get(key) == b.get(key) for key in keys)
    )


def merge_short_chunks(
    chunks: list[tuple[str, dict[str, Any]]],
    max_size: int | None = None,
    min_size: int | None = None,
) -> list[tuple[str, dict[str, Any]]]:
    """Join a chunk shorter than CHUNK_MIN_SIZE with its neighbour from the same page and
    section, while the result stays within CHUNK_SIZE. A short chunk with no such neighbour
    is kept: joining across a page or section would give it the wrong citation."""
    limit = max_size or settings.CHUNK_SIZE
    minimum = settings.CHUNK_MIN_SIZE if min_size is None else min_size
    merged: list[tuple[str, dict[str, Any]]] = []
    for text, meta in chunks:
        if merged:
            previous_text, previous_meta = merged[-1]
            short = len(text) < minimum or len(previous_text) < minimum
            joined = f"{previous_text} {text}"
            if short and len(joined) <= limit and _same_place(previous_meta, meta):
                merged[-1] = (joined, previous_meta)
                continue
        merged.append((text, meta))
    return merged
