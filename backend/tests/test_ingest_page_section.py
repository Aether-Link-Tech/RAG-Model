"""FR-022 / AL-217: real uploads record page (PDF) and section (DOCX) on every chunk.

Upload tests need PostgreSQL (DATABASE_URL, migrated to head) and, when Docker is used,
a rag-parser-sandbox image built from the current docker/parser/runner.py.
"""
from __future__ import annotations

import io
import os

import docx
import fitz
import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.core.security import create_access_token
from backend.app.models.user import User
from backend.app.services import document_ingest
from backend.app.services.document_parser import DocumentParserError
from backend.app.services.ocr_merge import chunks_from_segments, merge_layout
from backend.tests.conftest import test_engine

PDF_MIME = "application/pdf"
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


# ------------------------------------------------------------ chunk building (no database)

def _text(
    content: str,
    section: str | None = None,
    heading: bool = False,
    parent_heading: str | None = None,
) -> dict:
    block = {"type": "text", "bbox": None, "text": content}
    if section:
        block["section"] = section
    if heading:
        block["heading"] = True
    if parent_heading:
        block["parent_heading"] = parent_heading
    return block


def test_chunks_never_cross_sections_and_headings_stay_with_their_text():
    layout = {"pages": [{"page": None, "blocks": [
        _text("Preface without heading"),
        _text("Leave", "Leave", heading=True),
        _text("Annual leave", "Annual leave", heading=True, parent_heading="Leave"),
        _text("Twenty days per year", "Annual leave", parent_heading="Leave"),
        _text("Travel", "Travel", heading=True),
        _text("Book early", "Travel"),
    ]}]}
    chunks = chunks_from_segments(merge_layout(layout, {}))

    assert [
        (piece, meta.get("section"), meta.get("parent_heading")) for piece, meta in chunks
    ] == [
        ("Preface without heading", None, None),
        ("Leave\nAnnual leave\nTwenty days per year", "Annual leave", "Leave"),
        ("Travel\nBook early", "Travel", None),
    ]
    assert all("page" not in meta for _, meta in chunks)


# ------------------------------------------------------------ real uploads (PostgreSQL)

@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable: {exc}")


@pytest.fixture
def api(require_postgres, monkeypatch, chroma_client, fake_embeddings):
    monkeypatch.setattr(documents_api, "index_document", document_ingest.index_document)
    monkeypatch.setattr(settings, "OCR_ENABLED", False)


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


def _pdf(*pages: str) -> bytes:
    doc = fitz.open()
    for content in pages:
        doc.new_page().insert_text((72, 72), content)
    return doc.tobytes()


def _docx() -> bytes:
    document = docx.Document()
    document.add_heading("Leave", level=1)
    document.add_heading("Annual leave", level=2)
    document.add_paragraph("Employees receive twenty days of paid holiday every year.")
    document.add_heading("Travel", level=1)
    document.add_paragraph("Flights must be booked three weeks before departure.")
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


async def _upload_and_search(client, user: User, content: bytes, name: str, mime: str, query: str):
    response = await client.post(
        "/api/v1/documents", headers=_headers(user), files={"file": (name, io.BytesIO(content), mime)},
        data={"visibility": "private"},
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "indexed", response.json()
    response = await client.post(
        "/api/v1/retrieval/query", headers=_headers(user), json={"query": query, "n_results": 10}
    )
    assert response.status_code == 200, response.text
    return response.json()["results"]


def _find(results: list[dict], words: str) -> dict:
    return next(hit for hit in results if words in hit["document"])


async def test_pdf_upload_records_page_numbers(api, async_client, test_user: User):
    content = _pdf("Glaciers retreat in warm summers", "Volcanoes release ash clouds")
    results = await _upload_and_search(async_client, test_user, content, "earth.pdf", PDF_MIME, "volcanoes ash")

    assert _find(results, "Glaciers")["page"] == 1
    assert _find(results, "Volcanoes")["page"] == 2
    assert "section" not in _find(results, "Volcanoes")["metadata"]


async def test_docx_upload_records_heading_metadata(api, async_client, test_user: User):
    results = await _upload_and_search(async_client, test_user, _docx(), "policy.docx", DOCX_MIME, "holiday flights")

    nested_heading = _find(results, "twenty days")["metadata"]
    assert nested_heading["section"] == "Annual leave"
    assert nested_heading["parent_heading"] == "Leave"
    assert nested_heading["context_summary"] == "Leave > Annual leave"

    top_level_heading = _find(results, "Flights must")["metadata"]
    assert top_level_heading["section"] == "Travel"
    assert top_level_heading["context_summary"] == "Travel"
    assert _find(results, "Flights must")["page"] is None  # DOCX has no fixed pages


async def test_txt_upload_has_neither(api, async_client, test_user: User):
    results = await _upload_and_search(
        async_client, test_user, b"plain notes about tides", "notes.txt", "text/plain", "tides"
    )
    assert results[0]["page"] is None
    assert "section" not in results[0]["metadata"]


async def test_layout_failure_still_indexes_the_text(api, async_client, test_user: User, monkeypatch):
    def broken_layout(*args, **kwargs):
        raise DocumentParserError("layout too large")

    monkeypatch.setattr(document_ingest, "extract_layout", broken_layout)
    results = await _upload_and_search(
        async_client, test_user, _pdf("Coral reefs bleach"), "reef.pdf", PDF_MIME, "coral reefs"
    )
    assert "Coral reefs" in results[0]["document"]
    assert results[0]["page"] is None
