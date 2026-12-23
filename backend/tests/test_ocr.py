"""OCR pipeline tests (FR-058 – FR-063): extraction, storage, OCR service, merge, fallback.

The OCR model is replaced by a fake client (AL-242); the real Florence-2 path is covered
by tests/test_ocr_model.py, which only runs with RUN_OCR_MODEL_TESTS=1.
"""
import asyncio
import base64
import hashlib
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import threading
import uuid
from pathlib import Path
from types import SimpleNamespace

import fitz
import pytest
from docx import Document as WordDocument
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from backend.app.api.v1 import documents as documents_api
from backend.app.api.v1.retrieval import _public_metadata, _source_fields
from backend.app.core.config import settings
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.models.document_image import DocumentImage
from backend.app.services.chunk_context import build_chunk_metadata
from backend.app.services import document_ingest, ocr
from backend.app.services.document_images import ImageOCR, image_folder
from backend.app.services.document_parser import extract_layout
from backend.app.services.ocr import OCRFailure, OCRText
from backend.app.services.ocr_merge import chunks_from_segments, merge_layout
from backend.tests.conftest import TestingSessionLocal, _CleanupSessionLocal, bearer

FIXTURES = Path(__file__).parent / "fixtures" / "ocr"
EXTRACTION = FIXTURES / "extraction"
PDF_MIME = "application/pdf"
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

@pytest.fixture(autouse=True)
def _force_legacy_ocr_pipeline(monkeypatch):
    """These tests verify the legacy Florence-2/RapidOCR factory-injection path."""
    monkeypatch.setenv("OCR_PIPELINE", "legacy")
    monkeypatch.setattr(settings, "OCR_PIPELINE", "legacy")


def _load(name: str, path: Path):
    """Import a module from a file path (registered first: dataclasses need sys.modules)."""
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


generator = _load("ocr_fixture_generator", FIXTURES / "generate.py")
from backend.app.services import ocr_engines as engines  # noqa: E402


def fake_text(data: bytes) -> str:
    return f"ocr text {hashlib.sha256(data).hexdigest()[:8]}"


class FakeOCR:
    """Deterministic text per image; optionally fails or reports errors."""

    def __init__(self, fail_with: str | None = None, raise_exc: bool = False):
        self.calls = 0
        self.fail_with, self.raise_exc = fail_with, raise_exc

    async def recognize(self, images, timeout):
        self.calls += 1
        if self.raise_exc:
            raise RuntimeError("worker crashed")
        if self.fail_with:
            return [OCRFailure(self.fail_with)] * len(images)
        return [OCRText(fake_text(d), 0.93, "fake") for d in images]


@pytest.fixture
def fake_ocr():
    client = FakeOCR()
    ocr.set_ocr_client(client)
    yield client
    ocr.set_ocr_client(None)


@pytest.fixture
def ocr_pipeline(monkeypatch, chroma_client, fake_embeddings, fake_ocr):
    """Real indexing with OCR enabled, in-process parsing and the fake OCR client."""
    monkeypatch.setattr(documents_api, "index_document", document_ingest.index_document)
    monkeypatch.setattr(document_ingest, "AsyncSessionLocal", TestingSessionLocal)
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    monkeypatch.setattr(settings, "OCR_ENABLED", True)
    return fake_ocr


def scanned_pdf(*lines: str) -> bytes:
    """A PDF whose pages contain only images (no text layer), like a scan."""
    doc = fitz.open()
    for line in lines:
        page = doc.new_page(width=595, height=842)
        page.insert_image(fitz.Rect(60, 80, 530, 140), stream=generator.render(line))
    data = doc.tobytes()
    doc.close()
    return data


async def upload(client, user, name, data: bytes, mime, visibility="private"):
    return await client.post("/api/v1/documents", headers=bearer(user), data={"visibility": visibility},
                             files={"file": (name, io.BytesIO(data), mime)})


# --- FR-058 / AL-236, AL-238: image extraction ----------------------------------------


def _layout(name, mime):
    return extract_layout(str(EXTRACTION / name), mime, name)


def test_pdf_images_with_pages_and_bboxes(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    layout = _layout("images_3_on_2_pages.pdf", PDF_MIME)
    assert [img["page"] for img in layout["images"]] == [1, 1, 2]
    assert all(len(img["bbox"]) == 4 and img["width"] > 0 for img in layout["images"])
    order = [(p["page"], b["type"]) for p in layout["pages"] for b in p["blocks"]]
    assert order == [(1, "text"), (1, "image"), (1, "text"), (1, "image"), (2, "text"), (2, "image")]


def test_structure_layout_omits_images_but_keeps_pdf_text(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    layout = extract_layout(
        str(EXTRACTION / "images_3_on_2_pages.pdf"),
        PDF_MIME,
        "images_3_on_2_pages.pdf",
        include_images=False,
    )

    assert layout["images"] == []
    assert all(block["type"] == "text" for page in layout["pages"] for block in page["blocks"])
    assert any(block["text"] for page in layout["pages"] for block in page["blocks"])


def test_docx_images_in_paragraph_order(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    layout = _layout("images_2.docx", DOCX_MIME)
    assert len(layout["images"]) == 2
    kinds = [b["type"] for b in layout["pages"][0]["blocks"]]
    assert kinds == ["text", "image", "text", "image", "text"]


def test_docx_heading_hierarchy_propagates_through_chunks(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    document = WordDocument()
    document.add_heading("Chapter 1", level=1)
    document.add_paragraph("Introduction text.")
    document.add_heading("Scope", level=2)
    document.add_paragraph("Scope text.")
    document.add_heading("Details", level=3)
    document.add_paragraph("Detailed text.")
    path = tmp_path / "headings.docx"
    document.save(path)

    layout = extract_layout(str(path), DOCX_MIME, path.name, include_images=False)
    blocks = layout["pages"][0]["blocks"]
    assert blocks[1]["section"] == "Chapter 1"
    assert blocks[3]["section"] == "Scope"
    assert blocks[3]["parent_heading"] == "Chapter 1"
    assert blocks[5]["section"] == "Details"
    assert blocks[5]["parent_heading"] == "Chapter 1 > Scope"

    chunks = chunks_from_segments(merge_layout(layout, {}))
    metadata = [
        build_chunk_metadata(
            {**extra, "position": index},
            document_id="doc-1",
            document_name=path.name,
            parent_heading=extra.get("parent_heading"),
        )
        for index, (_, extra) in enumerate(chunks)
    ]
    assert {item["context_summary"] for item in metadata} >= {
        "Chapter 1",
        "Chapter 1 > Scope",
        "Chapter 1 > Scope > Details",
    }


def test_pdf_outline_headings_propagate_through_chunks(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    document = fitz.open()
    page = document.new_page()
    page.insert_text((60, 80), "Chapter title")
    page.insert_text((60, 110), "Chapter body")
    page.insert_text((60, 180), "Scope title")
    page.insert_text((60, 210), "Scope body")
    page.insert_text((60, 300), "Details title")
    document.set_toc([
        [1, "Chapter 1", 1, 60],
        [2, "Scope", 1, 150],
        [2, "Details", 1, 270],
    ])
    path = tmp_path / "outline.pdf"
    document.save(path)
    document.close()

    layout = extract_layout(str(path), PDF_MIME, path.name, include_images=False)
    blocks = layout["pages"][0]["blocks"]
    assert [(block["section"], block.get("parent_heading")) for block in blocks] == [
        ("Chapter 1", None),
        ("Chapter 1", None),
        ("Scope", "Chapter 1"),
        ("Scope", "Chapter 1"),
        ("Details", "Chapter 1"),
    ]

    chunks = chunks_from_segments(merge_layout(layout, {}))
    metadata = [
        build_chunk_metadata(
            {**extra, "position": index},
            document_id="doc-2",
            document_name=path.name,
            parent_heading=extra.get("parent_heading"),
        )
        for index, (_, extra) in enumerate(chunks)
    ]
    assert "Chapter 1 > Scope" in {item["context_summary"] for item in metadata}


def test_untagged_pdf_and_plain_text_keep_empty_heading_context(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    pdf = fitz.open()
    pdf.new_page().insert_text((60, 80), "Unstructured text")
    pdf_path = tmp_path / "untagged.pdf"
    pdf.save(pdf_path)
    pdf.close()
    text_path = tmp_path / "plain.txt"
    text_path.write_text("Plain text without structural headings.", encoding="utf-8")

    pdf_layout = extract_layout(str(pdf_path), PDF_MIME, pdf_path.name, include_images=False)
    text_layout = extract_layout(str(text_path), "text/plain", text_path.name, include_images=False)
    for layout in (pdf_layout, text_layout):
        segments = merge_layout(layout, {})
        assert segments
        assert all(segment.section is None and segment.parent_heading is None for segment in segments)


@pytest.mark.parametrize("name,mime", [("no_images.pdf", PDF_MIME), ("no_images.docx", DOCX_MIME)])
def test_documents_without_images_are_fine(monkeypatch, name, mime):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    layout = _layout(name, mime)
    assert layout["images"] == [] and layout["pages"][0]["blocks"][0]["type"] == "text"


def test_layout_images_come_out_of_the_real_sandbox(monkeypatch, tmp_path):
    if shutil.which("docker") is None or subprocess.run(["docker", "image", "inspect", settings.PARSER_DOCKER_IMAGE],
                                                       capture_output=True).returncode != 0:
        pytest.skip("Docker parser sandbox image not available")
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", True)
    monkeypatch.setattr(settings, "PARSER_INPUT_MODE", "stdin")
    target = tmp_path / "doc.pdf"
    shutil.copy(EXTRACTION / "images_3_on_2_pages.pdf", target)
    layout = extract_layout(str(target), PDF_MIME, "doc.pdf")
    assert [img["page"] for img in layout["images"]] == [1, 1, 2]


# --- FR-060 / AL-243, AL-244: merge ---------------------------------------------------


def _ocr(index, page, text_, status="done"):
    return ImageOCR(index, uuid.uuid4(), page, [1, 2, 3, 4], status, text_, 0.9, "fake")


def test_merge_inserts_ocr_text_at_image_positions():
    layout = {"pages": [
        {"page": 1, "blocks": [{"type": "text", "text": "Intro"}, {"type": "image", "image": 0, "bbox": [1, 2, 3, 4]},
                               {"type": "text", "text": "Middle"}, {"type": "image", "image": 1, "bbox": [5, 6, 7, 8]}]},
        {"page": 2, "blocks": [{"type": "text", "text": "Second page"}, {"type": "image", "image": 2, "bbox": None}]},
    ]}
    ocr_results = {0: _ocr(0, 1, "IMG A"), 1: _ocr(1, 1, "", "skipped"), 2: _ocr(2, 2, "IMG C")}
    segments = merge_layout(layout, ocr_results)
    assert [(s.source_type, s.text, s.page) for s in segments] == [
        ("text", "Intro", 1), ("ocr", "IMG A", 1), ("text", "Middle", 1),
        ("text", "Second page", 2), ("ocr", "IMG C", 2),
    ]


def test_chunks_are_marked_with_source_type_and_ocr_metadata():
    layout = {"pages": [{"page": 3, "blocks": [{"type": "text", "text": "Body"},
                                               {"type": "image", "image": 0, "bbox": [10.0, 20.0, 30.0, 40.0]}]}]}
    chunks = chunks_from_segments(merge_layout(layout, {0: _ocr(0, 3, "Chart: sales up")}))
    (t_text, t_meta), (o_text, o_meta) = chunks
    assert t_meta == {"source_type": "text", "page": 3}
    assert o_meta["source_type"] == "ocr" and o_meta["page"] == 3 and o_meta["ocr_confidence"] == 0.9
    assert json.loads(o_meta["bbox"]) == [10.0, 20.0, 30.0, 40.0] and o_meta["image_id"]


def test_merge_preserves_parser_supplied_section_and_parent_heading():
    layout = {
        "pages": [
            {
                "page": 2,
                "blocks": [
                    {
                        "type": "text",
                        "text": "Section text",
                        "section": "Results",
                        "parent_heading": "Chapter 1",
                    },
                    {
                        "type": "image",
                        "image": 0,
                        "section": "Results",
                        "parent_heading": "Chapter 1",
                    },
                ],
            }
        ]
    }

    segments = merge_layout(layout, {0: _ocr(0, 2, "Chart text")})
    chunks = chunks_from_segments(segments)

    assert [(meta["section"], meta["parent_heading"]) for _, meta in chunks] == [
        ("Results", "Chapter 1"),
        ("Results", "Chapter 1"),
    ]


def test_retrieval_source_fields():
    assert _source_fields({"source_type": "ocr", "page": 2, "bbox": "[1, 2, 3, 4]", "image_id": "x",
                           "ocr_confidence": 0.8}) == {
        "source_type": "ocr", "page": 2, "bbox": [1.0, 2.0, 3.0, 4.0], "image_id": "x", "ocr_confidence": 0.8}
    assert _source_fields({})["source_type"] == "text"
    assert _source_fields({"page": 0})["page"] is None
    assert _public_metadata(
        {"user_id": "internal", "section": "", "page": 0, "context_summary": "notes.txt — page 0"}
    ) == {"page": 0, "context_summary": "notes.txt — page 0"}


# --- FR-059 / AL-242: OCR engine logic (fake engines) -----------------------------------


class _Engine:
    """Fake model. fail=True always crashes; bad_width crashes on any batch containing it."""

    def __init__(self, name, fail=False, bad_width=None):
        self.name, self.fail, self.bad_width = name, fail, bad_width
        self.calls = 0

    def recognize(self, images):
        self.calls += 1
        if self.fail or any(img.size[0] == self.bad_width for img in images):
            raise RuntimeError("model crashed")
        return [(f"{self.name}:{img.size[0]}", 0.9) for img in images]


def _png(width=120):
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (width, 40), "white").save(buf, "PNG")
    return buf.getvalue()


def test_engine_processes_images_in_one_batch():
    model = _Engine("florence")
    service = engines.OCRService(lambda: model)
    results = service.recognize([_png(100), _png(140)], timeout_seconds=10)
    assert [r.text for r in results] == ["florence:100", "florence:140"]
    assert all(r.engine == "florence" and r.error is None for r in results) and model.calls == 1


def test_failed_batch_is_retried_image_by_image():
    """One image that crashes the model must not lose the others."""
    service = engines.OCRService(lambda: _Engine("florence", bad_width=140))
    results = service.recognize([_png(100), _png(140), _png(180)], timeout_seconds=10)
    assert [r.text for r in results] == ["florence:100", "", "florence:180"]
    assert results[1].error == "OCR failed: RuntimeError"


def test_model_that_cannot_load_reports_every_image():
    def broken():
        raise OSError("model files missing")

    service = engines.OCRService(broken)
    results = service.recognize([_png(), _png()], timeout_seconds=10)
    assert {r.error for r in results} == {"OCR model unavailable"}
    assert "model files missing" in service.status()["load_error"]


def test_engine_reports_corrupt_images_and_timeouts_per_image():
    service = engines.OCRService(lambda: _Engine("florence"))
    results = service.recognize([b"not an image", _png()], timeout_seconds=10)
    assert results[0].error == "Corrupt or unsupported image" and results[1].engine == "florence"
    timed_out = engines.OCRService(lambda: _Engine("florence", fail=True)).recognize([_png()], timeout_seconds=0)
    assert timed_out[0].error == "OCR timed out"  # deadline already passed


# --- End to end: upload -> OCR -> chunks, storage, isolation, fallback ----------------


async def _images_for(user, doc_id):
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, user.id, "user")
        rows = await db.execute(select(DocumentImage).where(DocumentImage.document_id == uuid.UUID(doc_id))
                                .order_by(DocumentImage.image_index))
        return rows.scalars().all()


async def _chunks_for(user, doc_id):
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, user.id, "user")
        rows = await db.execute(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == uuid.UUID(doc_id))
            .order_by(DocumentChunk.chunk_index)
        )
        return rows.scalars().all()


async def test_upload_ocrs_images_and_indexes_ocr_chunks(
    async_client, test_user, ocr_pipeline, monkeypatch
):
    data = (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes()
    res = await upload(async_client, test_user, "report.pdf", data, PDF_MIME)
    assert res.status_code == 201 and res.json()["status"] == "indexed", res.text
    doc_id = res.json()["id"]

    images = await _images_for(test_user, doc_id)
    assert [(i.page, i.ocr_status, i.ocr_engine) for i in images] == [(1, "done", "fake")] * 2 + [(2, "done", "fake")]
    folder = image_folder(test_user.id, uuid.UUID(doc_id))
    assert sorted(p.name for p in folder.iterdir()) == ["0.png", "1.png", "2.png"]
    assert all(Path(i.file_path).parent == folder for i in images)  # inside the owner's folder

    from backend.app.db.chroma import get_private_collection

    stored = get_private_collection(test_user.id).get(include=["metadatas", "documents"])
    ocr_chunks = [(d, m) for d, m in zip(stored["documents"], stored["metadatas"]) if m["source_type"] == "ocr"]
    assert len(ocr_chunks) == 3 and [m["page"] for _, m in ocr_chunks] == [1, 1, 2]
    assert ocr_chunks[0][0] == fake_text(folder.joinpath("0.png").read_bytes())
    database_chunks = await _chunks_for(test_user, doc_id)
    assert len(database_chunks) == len(stored["ids"])
    chroma_metadata = dict(zip(stored["ids"], stored["metadatas"]))
    for row in database_chunks:
        metadata = chroma_metadata[row.chroma_id]
        assert row.document_id == uuid.UUID(metadata["document_id"])
        assert row.chunk_index == metadata["position"]
        assert row.page == metadata["page"]
        assert row.section is None and metadata["section"] == ""
        assert row.context_summary == metadata["context_summary"] == (
            f"report.pdf — page {row.page}"
        )
    ocr_rows = [row for row in database_chunks if row.image_id is not None]
    assert len(ocr_rows) == 3 and all(row.source_type == "ocr" for row in ocr_rows)

    # Search results say where the text came from
    hits = (await async_client.post("/api/v1/retrieval/query", headers=bearer(test_user),
                                    json={"query": ocr_chunks[0][0], "n_results": 10})).json()["results"]
    ocr_hits = [h for h in hits if h["source_type"] == "ocr"]
    assert ocr_hits and ocr_hits[0]["page"] in (1, 2) and len(ocr_hits[0]["bbox"]) == 4

    # Re-index as ordinary text and verify PostgreSQL replacement and stale Chroma cleanup.
    monkeypatch.setattr(settings, "OCR_ENABLED", False)
    monkeypatch.setattr(document_ingest, "extract_text", lambda *args, **kwargs: "replacement content")

    def layout_unavailable(*args, **kwargs):
        raise document_ingest.DocumentParserError("layout extraction unavailable")

    monkeypatch.setattr(document_ingest, "extract_layout", layout_unavailable)
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, test_user.id, "user")
        document = await db.get(Document, uuid.UUID(doc_id))
        await document_ingest.index_document(db, document)
        replacement_rows = await db.execute(
            select(DocumentChunk).where(DocumentChunk.document_id == uuid.UUID(doc_id))
        )
        replacement_chunks = replacement_rows.scalars().all()
    assert len(replacement_chunks) == 1
    assert replacement_chunks[0].content == "replacement content"
    assert replacement_chunks[0].chunk_index == 0
    assert replacement_chunks[0].page == 0
    assert replacement_chunks[0].section is None
    assert replacement_chunks[0].context_summary == "report.pdf — page 0"
    stored_after_reindex = get_private_collection(test_user.id).get(
        where={"document_id": doc_id}, include=["metadatas", "documents"]
    )
    assert stored_after_reindex["ids"] == [f"{doc_id}:0"]
    assert stored_after_reindex["documents"] == ["replacement content"]

    # Deleting the document removes images (files and rows)
    assert (await async_client.delete(f"/api/v1/documents/{doc_id}", headers=bearer(test_user))).status_code == 204
    assert not folder.exists()
    async with _CleanupSessionLocal() as s:
        left = (await s.execute(text("SELECT count(*) FROM document_images WHERE document_id = :d"),
                                {"d": uuid.UUID(doc_id)})).scalar_one()
    assert left == 0


async def test_scanned_pdf_is_indexed_from_ocr_text(async_client, test_user, ocr_pipeline):
    res = await upload(async_client, test_user, "scan.pdf", scanned_pdf("Annual safety training starts in March"), PDF_MIME)
    assert res.status_code == 201 and res.json()["status"] == "indexed", res.text


async def test_different_scans_are_not_near_duplicates_of_each_other(async_client, test_user, monkeypatch, ocr_pipeline):
    """Regression: scans without a text layer must not all share one 'empty' fingerprint."""
    ocr.set_ocr_client(FakeOCR(fail_with="OCR service unavailable"))
    first = await upload(async_client, test_user, "scan1.pdf", scanned_pdf("First scan text"), PDF_MIME)
    second = await upload(async_client, test_user, "scan2.pdf", scanned_pdf("Completely different scan"), PDF_MIME)
    assert first.status_code == 201 and second.status_code == 201, second.text
    assert first.json()["status"] == second.json()["status"] == "failed"  # nothing readable, but no false duplicate
    await _purge_audit(test_user)


async def test_other_users_cannot_see_document_images(async_client, test_user, test_user_2, ocr_pipeline):
    data = (EXTRACTION / "images_2.docx").read_bytes()
    doc_id = (await upload(async_client, test_user, "a.docx", data, DOCX_MIME)).json()["id"]
    assert len(await _images_for(test_user, doc_id)) == 2
    assert await _images_for(test_user_2, doc_id) == []


async def _audit_reasons(user):
    async with _CleanupSessionLocal() as s:
        rows = await s.execute(text("SELECT event_type, reason FROM security_audit_log WHERE user_id = :u"),
                               {"u": user.id})
        return rows.all()


async def _purge_audit(user):
    async with _CleanupSessionLocal() as s:
        await s.execute(text("DELETE FROM security_audit_log WHERE user_id = :u"), {"u": user.id})
        await s.commit()


# --- FR-063 / AL-250 – AL-252: failures skip the image, never the document -------------


@pytest.mark.parametrize("client,expected", [
    (FakeOCR(fail_with="OCR timed out"), "OCR timed out"),
    (FakeOCR(raise_exc=True), "OCR failed: RuntimeError"),
    (FakeOCR(fail_with="OCR service unavailable"), "OCR service unavailable"),
], ids=["timeout", "worker-crash", "model-unavailable"])
async def test_ocr_failures_skip_images_but_document_is_indexed(async_client, test_user, ocr_pipeline, client, expected):
    ocr.set_ocr_client(client)
    data = (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes()
    res = await upload(async_client, test_user, "report.pdf", data, PDF_MIME)
    try:
        assert res.status_code == 201 and res.json()["status"] == "indexed", res.text  # text still indexed
        images = await _images_for(test_user, res.json()["id"])
        assert {i.ocr_status for i in images} == {"skipped"} and all(i.ocr_error == expected for i in images)
        audit = await _audit_reasons(test_user)
        assert sum(1 for e, _ in audit if e == "ocr_image_skipped") == 3
        assert all(expected in r and "image" in r for e, r in audit if e == "ocr_image_skipped")
    finally:
        await _purge_audit(test_user)


async def test_corrupt_image_is_skipped_and_others_are_processed(async_client, test_user, ocr_pipeline, monkeypatch):
    real = extract_layout

    def with_corrupt_image(*args, **kwargs):
        layout = real(*args, **kwargs)
        layout["images"][1]["data"] = "!!!not base64!!!"
        return layout

    monkeypatch.setattr(document_ingest, "extract_layout", with_corrupt_image)
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    try:
        assert res.json()["status"] == "indexed"
        statuses = [i.ocr_status for i in await _images_for(test_user, res.json()["id"])]
        assert statuses == ["done", "skipped", "done"]
    finally:
        await _purge_audit(test_user)


async def test_time_budget_skips_remaining_images(async_client, test_user, ocr_pipeline, monkeypatch):
    monkeypatch.setattr(settings, "OCR_BATCH_SIZE", 1)
    monkeypatch.setattr(settings, "OCR_DOCUMENT_BUDGET_SECONDS", 0.0)
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    try:
        assert res.json()["status"] == "indexed"
        images = await _images_for(test_user, res.json()["id"])
        assert all(i.ocr_error == "OCR time budget for the document was used up" for i in images)
    finally:
        await _purge_audit(test_user)


class SlowOCR(FakeOCR):
    """Each call outlasts the whole document budget."""

    async def recognize(self, images, timeout):
        await asyncio.sleep(0.2)
        return await super().recognize(images, timeout)


async def test_budget_is_checked_before_every_image_by_default(async_client, test_user, ocr_pipeline, monkeypatch):
    """AL-421: a running batch cannot be stopped, so the default batch is one image."""
    slow = SlowOCR()
    ocr.set_ocr_client(slow)
    monkeypatch.setattr(settings, "OCR_DOCUMENT_BUDGET_SECONDS", 0.1)
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    try:
        assert res.json()["status"] == "indexed", res.text
        assert slow.calls == 1
        images = await _images_for(test_user, res.json()["id"])
        assert [i.ocr_status for i in images] == ["done", "skipped", "skipped"]
        assert images[1].ocr_error == "OCR time budget for the document was used up"
    finally:
        await _purge_audit(test_user)


class DeletingOCR(FakeOCR):
    """Deletes the document (as its owner would) during the first image."""

    def __init__(self, document_id: str):
        super().__init__()
        self.document_id = uuid.UUID(document_id)

    async def recognize(self, images, timeout):
        engine = create_async_engine(settings.migration_database_url, poolclass=NullPool)
        try:
            async with engine.begin() as conn:
                await conn.execute(text("DELETE FROM documents WHERE id = :d"), {"d": self.document_id})
        finally:
            await engine.dispose()
        return await super().recognize(images, timeout)


async def test_deleting_a_document_stops_its_indexing_job(async_client, test_user, ocr_pipeline, monkeypatch):
    """AL-422: the job stops before the next image and writes nothing for the deleted document."""
    from backend.app.db.chroma import get_private_collection
    from backend.app.tasks import document_tasks

    run_task = document_tasks.process_document.delay  # the inline runner from conftest
    queued = []
    monkeypatch.setattr(document_tasks.process_document, "delay", lambda *args: queued.append(args))
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    assert res.status_code == 201, res.text
    doc_id = res.json()["id"]
    deleting = DeletingOCR(doc_id)
    ocr.set_ocr_client(deleting)

    await asyncio.to_thread(run_task, *queued[0])

    assert deleting.calls == 1
    assert await _chunks_for(test_user, doc_id) == []
    collection = get_private_collection(test_user.id)  # None: nothing was ever written
    assert collection is None or collection.get(where={"document_id": doc_id})["ids"] == []
    folder = image_folder(test_user.id, uuid.UUID(doc_id), visibility="private")
    assert not folder.exists() or not any(folder.iterdir())


async def test_skipped_images_appear_in_admin_audit_log(async_client, test_user, admin_user, ocr_pipeline):
    ocr.set_ocr_client(FakeOCR(fail_with="OCR service unavailable"))
    await upload(async_client, test_user, "report.docx", (EXTRACTION / "images_2.docx").read_bytes(), DOCX_MIME)
    try:
        page = (await async_client.get("/api/v1/admin/audit-log", headers=bearer(admin_user),
                                       params={"event_type": "ocr_image_skipped", "user_id": str(test_user.id)})).json()
        assert page["total"] == 2 and "OCR service unavailable" in page["items"][0]["reason"]
    finally:
        await _purge_audit(test_user)


async def test_ocr_disabled_keeps_the_old_behaviour(async_client, test_user, ocr_pipeline, monkeypatch):
    monkeypatch.setattr(settings, "OCR_ENABLED", False)
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    assert res.json()["status"] == "indexed" and ocr_pipeline.calls == 0
    assert await _images_for(test_user, res.json()["id"]) == []


@pytest.mark.parametrize("filename,mime", [("report.pdf", PDF_MIME), ("report.docx", DOCX_MIME)])
async def test_structure_is_extracted_when_ocr_is_disabled(monkeypatch, filename, mime):
    monkeypatch.setattr(settings, "OCR_ENABLED", False)
    monkeypatch.setattr(
        document_ingest,
        "resolve_document_file_path",
        lambda *args, **kwargs: Path("safe-document"),
    )
    monkeypatch.setattr(document_ingest, "extract_text", lambda *args, **kwargs: "plain text")
    layout = {
        "pages": [{
            "page": 1,
            "blocks": [{
                "type": "text",
                "text": "Section text",
                "section": "Section",
                "parent_heading": "Chapter",
            }],
        }],
        "images": [],
    }

    def extract_structure(*args, include_images, **kwargs):
        assert include_images is False
        return layout

    monkeypatch.setattr(document_ingest, "extract_layout", extract_structure)
    document = SimpleNamespace(
        user_id=uuid.uuid4(),
        file_path=filename,
        filename=filename,
        mime_type=mime,
        visibility="private",
    )

    _, segments = await document_ingest._extract_document_content(
        object(), document, threading.Event()
    )
    assert segments and segments[0].section == "Section"
    assert segments[0].parent_heading == "Chapter"


# --- In-process client ---------------------------------------------------------------


async def test_local_client_maps_results():
    client = ocr.LocalOCRClient.__new__(ocr.LocalOCRClient)
    client.service = engines.OCRService(lambda: _Engine("primary"))
    out = await client.recognize([_png(90), b"broken"], timeout=10)
    assert out == [OCRText("primary:90", 0.9, "primary"), OCRFailure("Corrupt or unsupported image")]


def test_client_is_loaded_once_per_process():
    ocr.set_ocr_client(None)
    assert ocr.get_ocr_client() is ocr.get_ocr_client()


async def test_unavailable_models_skip_images_but_index(async_client, test_user, ocr_pipeline, monkeypatch):
    def broken():
        raise RuntimeError("model files missing")

    monkeypatch.setattr(ocr, "get_ocr_client", broken)
    monkeypatch.setattr("backend.app.services.document_images.get_ocr_client", broken)
    res = await upload(async_client, test_user, "report.pdf", (EXTRACTION / "images_3_on_2_pages.pdf").read_bytes(), PDF_MIME)
    try:
        assert res.json()["status"] == "indexed"
        images = await _images_for(test_user, res.json()["id"])
        assert {i.ocr_error for i in images} == {"OCR is not configured correctly"}
    finally:
        await _purge_audit(test_user)


async def test_publishing_moves_extracted_images_to_the_public_copy(async_client, test_user, ocr_pipeline):
    """AL-185 x FR-058: the private row (and its image rows) is replaced by a public copy."""
    data = (EXTRACTION / "images_2.docx").read_bytes()
    private_id = (await upload(async_client, test_user, "brochure.docx", data, DOCX_MIME)).json()["id"]
    published = await async_client.post(f"/api/v1/documents/{private_id}/publish", headers=bearer(test_user))
    assert published.status_code in (200, 201), published.text
    public_id = published.json()["id"]

    images = await _images_for(test_user, public_id)
    assert [i.ocr_status for i in images] == ["done", "done"]
    new_folder = image_folder(test_user.id, uuid.UUID(public_id), visibility="public")
    assert all(Path(i.file_path).parent == new_folder and Path(i.file_path).exists() for i in images)
    assert not image_folder(test_user.id, uuid.UUID(private_id), visibility="private").exists()  # nothing left behind


# --- AL-241: offline-first model loading -------------------------------------------------
class _FakeModel:
    def eval(self):
        return self


def _fake_loader(calls, cached):
    class Loader:
        @staticmethod
        def from_pretrained(repo, **kwargs):
            calls.append(kwargs.get("local_files_only", False))
            if kwargs.get("local_files_only") and not cached:
                raise OSError("not in local cache")
            return _FakeModel()

    return Loader


def test_cached_florence_loads_without_network():
    from types import SimpleNamespace
    from backend.app.services.ocr_engines import load_florence

    calls: list[bool] = []
    load_florence(_fake_loader(calls, True), _fake_loader(calls, True), SimpleNamespace(float32="f32"))
    assert calls == [True, True]  # cache only, never the hub


def test_missing_florence_is_downloaded_once():
    from types import SimpleNamespace
    from backend.app.services.ocr_engines import load_florence

    calls: list[bool] = []
    load_florence(_fake_loader(calls, False), _fake_loader(calls, False), SimpleNamespace(float32="f32"))
    assert calls == [True, False, False]  # cache miss, then one online load of each part


# --- AL-283: fallback OCR engine ------------------------------------------------------------
class _ScoredEngine:
    """Fake model returning a fixed confidence (and optionally empty text)."""

    def __init__(self, name, confidence=0.9, text=None, fail=False):
        self.name, self.confidence, self.text, self.fail = name, confidence, text, fail
        self.calls = 0

    def recognize(self, images):
        self.calls += 1
        if self.fail:
            raise RuntimeError("model crashed")
        return [(self.text if self.text is not None else f"{self.name}:{img.size[0]}", self.confidence)
                for img in images]


def test_fallback_reads_every_image_when_the_primary_cannot_load():
    def broken():
        raise OSError("model files missing")

    fallback = _ScoredEngine("rapidocr")
    service = engines.OCRService(broken, fallback_factory=lambda: fallback)
    results = service.recognize([_png(100), _png(140)], timeout_seconds=10)
    assert [(r.text, r.engine, r.error) for r in results] == [("rapidocr:100", "rapidocr", None),
                                                              ("rapidocr:140", "rapidocr", None)]
    status = service.status()
    assert "model files missing" in status["load_error"] and status["fallback_engine"] == "rapidocr"


def test_forced_primary_failure_uses_the_fallback():
    """'Done when' of AL-283: the fallback path, tested with a forced failure."""
    primary, fallback = _ScoredEngine("florence", fail=True), _ScoredEngine("rapidocr")
    results = engines.OCRService(lambda: primary, fallback_factory=lambda: fallback).recognize(
        [_png(100), _png(140)], timeout_seconds=10)
    assert [r.engine for r in results] == ["rapidocr", "rapidocr"] and all(r.error is None for r in results)
    assert primary.calls == 3  # batch, then each image alone, before falling back


def test_only_the_failed_image_goes_to_the_fallback():
    fallback = _ScoredEngine("rapidocr")
    service = engines.OCRService(lambda: _Engine("florence", bad_width=140), fallback_factory=lambda: fallback)
    results = service.recognize([_png(100), _png(140), _png(180)], timeout_seconds=10)
    assert [r.engine for r in results] == ["florence", "rapidocr", "florence"]
    assert fallback.calls == 1


@pytest.mark.parametrize("primary,fallback,winner", [
    (_ScoredEngine("florence", confidence=0.2), _ScoredEngine("rapidocr", confidence=0.95), "rapidocr"),
    (_ScoredEngine("florence", confidence=0.2), _ScoredEngine("rapidocr", confidence=0.1), "florence"),
    (_ScoredEngine("florence", text=""), _ScoredEngine("rapidocr", confidence=0.3), "rapidocr"),
    (_ScoredEngine("florence", confidence=0.9), _ScoredEngine("rapidocr", confidence=0.99), "florence"),
])
def test_low_confidence_or_empty_reads_keep_the_better_result(primary, fallback, winner):
    service = engines.OCRService(lambda: primary, fallback_factory=lambda: fallback)
    assert service.recognize([_png()], timeout_seconds=10)[0].engine == winner
    assert fallback.calls == (0 if winner == "florence" and primary.confidence >= 0.5 else 1)


def test_both_engines_failing_reports_the_error():
    service = engines.OCRService(lambda: _ScoredEngine("florence", fail=True),
                                 fallback_factory=lambda: _ScoredEngine("rapidocr", fail=True))
    result = service.recognize([_png()], timeout_seconds=10)[0]
    assert result.error == "OCR failed: RuntimeError" and result.text == ""


def test_no_fallback_after_the_document_deadline():
    fallback = _ScoredEngine("rapidocr")
    service = engines.OCRService(lambda: _ScoredEngine("florence", fail=True), fallback_factory=lambda: fallback)
    assert service.recognize([_png()], timeout_seconds=0)[0].error == "OCR timed out"
    assert fallback.calls == 0


def test_rapidocr_boxes_are_put_in_reading_order():
    def box(x, y, text):
        return [[[x, y], [x + 50, y], [x + 50, y + 20], [x, y + 20]], text, 0.9]

    shuffled = [box(120, 2, "grew"), box(0, 0, "Quarterly"), box(60, 1, "revenue"), box(0, 40, "twelve"),
                box(70, 41, "percent")]
    ordered = engines.RapidOCREngine.reading_order(shuffled)
    assert [b[1] for b in ordered] == ["Quarterly", "revenue", "grew", "twelve", "percent"]


def test_default_service_uses_florence_with_rapidocr_fallback():
    service = engines.OCRService()
    assert service._primary.factory is engines.Florence2Engine
    assert service._fallback.factory is engines.RapidOCREngine
