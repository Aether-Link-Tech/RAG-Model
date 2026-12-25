"""Build contextual embedding text and metadata for document chunks."""
from __future__ import annotations

from typing import Any, TypedDict


class ChunkMetadata(TypedDict):
    document_id: str
    document_name: str
    section: str | None
    page: int
    position: int
    context_summary: str


def build_context_summary(
    section: str | None,
    parent_heading: str | None = None,
) -> str:
    """Return a readable heading path, omitting missing titles safely."""
    section_title = (section or "").strip()
    parent_title = (parent_heading or "").strip()
    if not section_title:
        return ""
    return f"{parent_title} > {section_title}" if parent_title else section_title


OCR_SOURCE_LABEL = "Source: image (picture, screenshot or diagram)"
OCR_TEXT_LABEL = "Text read from the image by OCR:"


def build_embedding_text(
    chunk_text: str,
    document_name: str,
    section: str | None,
    source_type: str = "text",
) -> str:
    """Prefix the original chunk text with its document and section context.

    The section label is left out when there is no section: an empty "Section:" adds the
    same words to every heading-less chunk, which raises similarity between unrelated
    chunks and lets weak matches pass the relevance threshold (FR-027).

    Text read from an image says so: OCR text holds only the words in the picture, so a
    question about "the image" or "the diagram" found nothing in it. Measured with
    nomic-embed-text on a screenshot and a diagram, the label brought 7 of 8 such questions
    within the answer threshold (4 of 8 without it), and unrelated questions did not move closer.
    Only the embedding gets the label; the stored chunk text stays as read.
    """
    title = (section or "").strip()
    header = f"Document: {document_name} | Section: {title}" if title else f"Document: {document_name}"
    if source_type == "ocr":
        return f"{header} | {OCR_SOURCE_LABEL}\n{OCR_TEXT_LABEL}\n{chunk_text}"
    return f"{header}\n{chunk_text}"


def build_chunk_metadata(
    chunk: dict[str, Any],
    document_id: str,
    document_name: str,
    parent_heading: str | None = None,
) -> ChunkMetadata:
    """Build normalized metadata for PostgreSQL and ChromaDB chunk records."""
    section_value = chunk.get("section")
    section = section_value.strip() if isinstance(section_value, str) else ""
    section = section or None
    page_value = chunk.get("page")
    position_value = chunk.get("position")
    page = page_value if isinstance(page_value, int) and not isinstance(page_value, bool) else 0
    position = (
        position_value
        if isinstance(position_value, int) and not isinstance(position_value, bool)
        else 0
    )
    context_summary = (
        build_context_summary(section, parent_heading)
        if section
        else f"{document_name} — page {page}"
    )
    return {
        "document_id": document_id,
        "document_name": document_name,
        "section": section,
        "page": page,
        "position": position,
        "context_summary": context_summary,
    }
