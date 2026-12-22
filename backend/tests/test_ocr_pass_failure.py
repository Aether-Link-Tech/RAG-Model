"""A PDF whose pictures are too slow or too big to OCR in the sandbox keeps its text.

The image OCR pass used to fail the whole document (AL-419): a 1920x1080 diagram took
67 s against the sandbox's 60 s limit, so a 6-page PDF with a text layer was lost.
"""
import io
import uuid

import fitz
import pytest
from sqlalchemy import select

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.services import document_ingest
from backend.app.services.document_parser import (
    ParserCancelledError,
    ParserResourceLimitError,
    ParserSandboxError,
    ParserTimeoutError,
)
from backend.tests.conftest import TestingSessionLocal, bearer


def _pdf(text: str) -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


async def _upload_and_index(async_client, user) -> tuple[Document, list[DocumentChunk]]:
    response = await async_client.post(
        "/api/v1/documents",
        headers=bearer(user),
        data={"visibility": "private"},
        files={"file": ("architecture.pdf", io.BytesIO(_pdf("Architecture")), "application/pdf")},
    )
    assert response.status_code in (200, 201, 202), response.text
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, user.id, "user")
        document = await db.get(Document, uuid.UUID(response.json()["id"]))
        if document.status not in ("indexed", "failed"):
            try:
                await document_ingest.index_document(db, document)
            except Exception:
                pass
            await db.refresh(document)
        chunks = (
            await db.execute(select(DocumentChunk).where(DocumentChunk.document_id == document.id))
        ).scalars().all()
    return document, chunks


@pytest.fixture
def ingest_without_sandbox(monkeypatch):
    monkeypatch.setattr(documents_api, "index_document", document_ingest.index_document)
    monkeypatch.setattr(document_ingest, "AsyncSessionLocal", TestingSessionLocal)
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    monkeypatch.setattr(settings, "OCR_ENABLED", True)
    monkeypatch.setattr(
        document_ingest, "extract_text",
        lambda *args, **kwargs: "Every part runs in Docker on our own machine.",
    )


@pytest.mark.asyncio
async def test_pdf_is_indexed_from_its_text_when_the_image_ocr_pass_times_out(
    monkeypatch, ingest_without_sandbox, async_client, test_user, chroma_client, fake_embeddings
):
    calls: list[tuple[bool, bool]] = []

    def layout(*args, include_images=True, ocr_fallback=True, **kwargs):
        calls.append((include_images, ocr_fallback))
        if include_images:
            raise ParserTimeoutError("Parsing exceeded timeout of 60 seconds")
        return {"pages": [{"page": 1, "blocks": [{"text": "Every part runs in Docker on our own machine."}]}], "images": []}

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, chunks = await _upload_and_index(async_client, test_user)

    assert document.status == "indexed", document.error_message
    # Tesseract-only retry first, then the text-only pass skips the pictures.
    assert calls == [(True, True), (True, False), (False, True)]
    assert "runs in Docker" in " ".join(chunk.content for chunk in chunks)


@pytest.mark.asyncio
async def test_cancelled_ocr_pass_is_not_turned_into_a_text_only_index(
    monkeypatch, ingest_without_sandbox, async_client, test_user, chroma_client, fake_embeddings
):
    calls: list[bool] = []

    def layout(*args, include_images=True, **kwargs):
        calls.append(include_images)
        raise ParserCancelledError("cancelled")

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, chunks = await _upload_and_index(async_client, test_user)

    assert calls == [True]
    assert document.status != "indexed"
    assert chunks == []


PICTURE_TEXT = "Sections of a CT report: Clinical History, Reason for Scan, Findings"


def _layout_with_ocr_text() -> dict:
    """What the sandbox returns when Tesseract read the page's picture."""
    return {
        "pages": [{"page": 1, "blocks": [{"type": "image", "image": 0}]}],
        "images": [{
            "index": 0, "page": 1, "ext": "png", "data": "",
            "ocr": {"text": PICTURE_TEXT, "confidence": 0.62, "engine": "tesseract", "error": None},
        }],
    }


@pytest.mark.asyncio
async def test_out_of_memory_ocr_pass_is_retried_with_tesseract_only(
    monkeypatch, ingest_without_sandbox, async_client, test_user, chroma_client, fake_embeddings
):
    """A 356x547 screenshot PDF used 667 MB with the RapidOCR fallback and was killed at 512 MB."""
    monkeypatch.setattr(document_ingest, "extract_text", lambda *args, **kwargs: "")  # no text layer
    calls: list[tuple[bool, bool]] = []

    def layout(*args, include_images=True, ocr_fallback=True, **kwargs):
        calls.append((include_images, ocr_fallback))
        if ocr_fallback:
            raise ParserResourceLimitError("Parser container terminated due to resource limit (OOM)")
        return _layout_with_ocr_text()

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, chunks = await _upload_and_index(async_client, test_user)

    assert document.status == "indexed", document.error_message
    assert calls == [(True, True), (True, False)]
    assert [chunk.source_type for chunk in chunks] == ["ocr"]
    assert "Clinical History" in chunks[0].content


@pytest.mark.asyncio
async def test_failed_tesseract_retry_still_indexes_the_text_layer(
    monkeypatch, ingest_without_sandbox, async_client, test_user, chroma_client, fake_embeddings
):
    calls: list[tuple[bool, bool]] = []

    def layout(*args, include_images=True, ocr_fallback=True, **kwargs):
        calls.append((include_images, ocr_fallback))
        if include_images:
            raise ParserResourceLimitError("Parser container terminated due to resource limit (OOM)")
        return {"pages": [{"page": 1, "blocks": [{"text": "Every part runs in Docker on our own machine."}]}], "images": []}

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, chunks = await _upload_and_index(async_client, test_user)

    assert document.status == "indexed", document.error_message
    assert calls == [(True, True), (True, False), (False, True)]
    assert "runs in Docker" in " ".join(chunk.content for chunk in chunks)


@pytest.mark.asyncio
async def test_other_sandbox_errors_skip_the_tesseract_retry(
    monkeypatch, ingest_without_sandbox, async_client, test_user, chroma_client, fake_embeddings
):
    """Only memory and time limits are worth a lighter OCR pass; a broken file is not."""
    calls: list[tuple[bool, bool]] = []

    def layout(*args, include_images=True, ocr_fallback=True, **kwargs):
        calls.append((include_images, ocr_fallback))
        if include_images:
            raise ParserSandboxError("Failed to parse document inside sandbox: bad xref")
        return {"pages": [{"page": 1, "blocks": [{"text": "Every part runs in Docker on our own machine."}]}], "images": []}

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, _ = await _upload_and_index(async_client, test_user)

    assert document.status == "indexed", document.error_message
    assert calls == [(True, True), (False, True)]
