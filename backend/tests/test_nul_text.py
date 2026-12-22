"""Some PDFs carry NUL characters in their text layer; PostgreSQL text columns reject them
("invalid byte sequence for encoding UTF8: 0x00"), which used to fail the whole document."""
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
from backend.tests.conftest import TestingSessionLocal, bearer


def _pdf(text: str) -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


@pytest.mark.asyncio
async def test_text_with_nul_characters_is_indexed_without_them(
    monkeypatch, async_client, test_user, chroma_client, fake_embeddings
):
    monkeypatch.setattr(documents_api, "index_document", document_ingest.index_document)
    monkeypatch.setattr(document_ingest, "AsyncSessionLocal", TestingSessionLocal)
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    monkeypatch.setattr(settings, "OCR_ENABLED", False)
    monkeypatch.setattr(
        document_ingest, "extract_text",
        lambda *args, **kwargs: "Project guide\x00 for Aether Link.\x00 Every file explained.",
    )

    def layout_unavailable(*args, **kwargs):
        raise document_ingest.DocumentParserError("layout extraction unavailable")

    monkeypatch.setattr(document_ingest, "extract_layout", layout_unavailable)

    response = await async_client.post(
        "/api/v1/documents",
        headers=bearer(test_user),
        data={"visibility": "private"},
        files={"file": ("guide.pdf", io.BytesIO(_pdf("Project guide")), "application/pdf")},
    )
    assert response.status_code in (200, 201, 202), response.text
    doc_id = response.json()["id"]

    async with TestingSessionLocal() as db:
        await configure_rls_context(db, test_user.id, "user")
        document = await db.get(Document, uuid.UUID(doc_id))
        if document.status != "indexed":  # queued by the staged pipeline: index it here
            await document_ingest.index_document(db, document)
            await db.refresh(document)
        chunks = (
            await db.execute(select(DocumentChunk).where(DocumentChunk.document_id == document.id))
        ).scalars().all()

    assert document.status == "indexed", document.error_message
    assert chunks and all("\x00" not in chunk.content for chunk in chunks)
    assert "Project guide for Aether Link." in " ".join(chunk.content for chunk in chunks)
