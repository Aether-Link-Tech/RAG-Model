from backend.app.services.chunk_context import (
    build_chunk_metadata,
    build_context_summary,
    build_embedding_text,
)


def test_context_summary_includes_parent_heading() -> None:
    assert build_context_summary("Background", "Chapter 1") == (
        "Chapter 1 > Background"
    )


def test_context_summary_without_parent_heading() -> None:
    assert build_context_summary("Background") == "Background"


def test_context_summary_handles_missing_section() -> None:
    assert build_context_summary(None) == ""
    assert build_context_summary("") == ""
    assert build_context_summary(None, "Chapter 1") == ""


def test_chunk_metadata_uses_filename_and_page_when_section_is_missing() -> None:
    metadata = build_chunk_metadata(
        {"text": "content", "position": 3},
        document_id="doc-1",
        document_name="report.pdf",
    )

    assert metadata == {
        "document_id": "doc-1",
        "document_name": "report.pdf",
        "section": None,
        "page": 0,
        "position": 3,
        "context_summary": "report.pdf — page 0",
    }


def test_missing_heading_summary_uses_the_parser_page() -> None:
    metadata = build_chunk_metadata(
        {"section": "", "page": 2, "position": 0},
        document_id="doc-3",
        document_name="guide.pdf",
    )

    assert metadata["section"] is None
    assert metadata["page"] == 2
    assert metadata["context_summary"] == "guide.pdf — page 2"


def test_chunk_metadata_keeps_heading_and_parser_page() -> None:
    metadata = build_chunk_metadata(
        {"section": "  Results  ", "page": 2, "position": 4},
        document_id="doc-2",
        document_name="guide.pdf",
        parent_heading="Chapter 1",
    )

    assert metadata == {
        "document_id": "doc-2",
        "document_name": "guide.pdf",
        "section": "Results",
        "page": 2,
        "position": 4,
        "context_summary": "Chapter 1 > Results",
    }


def test_chunk_metadata_uses_filename_and_parser_page_without_heading() -> None:
    metadata = build_chunk_metadata(
        {"text": "content", "section": None, "page": None, "position": None},
        document_id="doc-2",
        document_name="guide.pdf",
        parent_heading=None,
    )

    assert metadata["section"] is None
    assert metadata["page"] == 0
    assert metadata["position"] == 0
    assert metadata["context_summary"] == "guide.pdf — page 0"


def test_embedding_text_starts_with_document_and_section() -> None:
    result = build_embedding_text(
        "Important body text.",
        document_name="report.pdf",
        section="Results",
    )

    assert result.startswith("Document: report.pdf | Section: Results\n")


def test_embedding_text_leaves_out_missing_section() -> None:
    for section in (None, "", "   "):
        assert build_embedding_text("Body.", "notes.txt", section) == "Document: notes.txt\nBody."


def test_embedding_text_keeps_original_chunk_text_unchanged() -> None:
    original = " First  line.\nSecond line! "
    result = build_embedding_text(original, "report.pdf", "Summary")

    assert result.endswith(original)
