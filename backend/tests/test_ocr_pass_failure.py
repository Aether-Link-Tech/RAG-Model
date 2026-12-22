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
from backend.app.services.document_parser import ParserCancelledError, ParserTimeoutError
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
    calls: list[bool] = []

    def layout(*args, include_images=True, **kwargs):
        calls.append(include_images)
        if include_images:
            raise ParserTimeoutError("Parsing exceeded timeout of 60 seconds")
        return {"pages": [{"page": 1, "blocks": [{"text": "Every part runs in Docker on our own machine."}]}], "images": []}

    monkeypatch.setattr(document_ingest, "extract_layout", layout)

    document, chunks = await _upload_and_index(async_client, test_user)

    assert document.status == "indexed", document.error_message
    assert calls == [True, False]  # the second pass skips the pictures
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
