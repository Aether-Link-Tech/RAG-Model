"""FR-084 / AL-344: PNG/JPG uploads are read with OCR; images without enough text are refused.

The picture is decoded only by the parser (sandbox runner), which checks the pixel count from
the header first and hands the backend a clean, OCR-sized PNG. OCR is the fake client from
test_ocr.py's pattern, so these tests check our pipeline, not the model.
"""
from __future__ import annotations

import io
import uuid
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy import select

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.db.chroma import get_private_collection
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.services import document_ingest, ocr
from backend.app.services.document_parser import _load_runner_module, extract_layout
from backend.app.services.ocr import OCRFailure, OCRText
from backend.app.services.storage_paths import resolve_document_file_path
from backend.tests.conftest import TestingSessionLocal, bearer

PNG = "image/png"
JPEG = "image/jpeg"
READABLE = "Invoice 4471 total due 250 euros by Friday"

runner = _load_runner_module()


class TextOCR:
    """Fake OCR that 'reads' a fixed text, or fails."""

    def __init__(self, text: str = READABLE, fail: str | None = None):
        self.text, self.fail, self.calls, self.seen = text, fail, 0, []

    async def recognize(self, images, timeout):
        self.calls += 1
        self.seen.extend(images)
        if self.fail:
            return [OCRFailure(self.fail)] * len(images)
        return [OCRText(self.text, 0.91, "fake") for _ in images]


@pytest.fixture
def image_pipeline(monkeypatch, chroma_client, fake_embeddings):
    """Real indexing with OCR on, in-process parsing and a fake OCR client."""
    client = TextOCR()
    ocr.set_ocr_client(client)
    monkeypatch.setattr(documents_api, "index_document", document_ingest.index_document)
    monkeypatch.setattr(document_ingest, "AsyncSessionLocal", TestingSessionLocal)
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    monkeypatch.setattr(settings, "OCR_ENABLED", True)
    yield client
    ocr.set_ocr_client(None)


def picture(fmt: str = "PNG", size=(400, 120), mode: str = "RGB", seed: int = 0) -> bytes:
    """A small picture; `seed` changes the pixels so uploads are never duplicates."""
    image = Image.new(mode, size, "white" if mode != "RGBA" else (255, 255, 255, 0))
    image.putpixel((seed % size[0], 0), (seed % 255, 0, 0) if mode != "L" else seed % 255)
    buf = io.BytesIO()
    image.save(buf, fmt)
    return buf.getvalue()


def bomb_png(width: int, height: int) -> bytes:
    """Only a PNG header claiming huge dimensions: must be refused without decoding."""
    import struct
    import zlib

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    chunk = struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr))
    return b"\x89PNG\r\n\x1a\n" + chunk + b"\x00" * 64


async def upload(client, user, name, data, mime):
    return await client.post("/api/v1/documents", headers=bearer(user), data={"visibility": "private"},
                             files={"file": (name, io.BytesIO(data), mime)})


async def chunks_of(user, doc_id):
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, user.id, "user")
        rows = await db.execute(select(DocumentChunk).where(DocumentChunk.document_id == uuid.UUID(doc_id)))
        return rows.scalars().all()


# --- Sandbox runner: header check, decode and clean re-encode ------------------------------


def test_header_size_is_read_without_decoding():
    assert runner.image_header_size(picture("PNG", (321, 77))) == (321, 77)
    assert runner.image_header_size(picture("JPEG", (640, 200))) == (640, 200)
    assert runner.image_header_size(b"not an image at all") is None


@pytest.mark.parametrize("fmt,mode", [("PNG", "RGB"), ("PNG", "RGBA"), ("PNG", "L"), ("JPEG", "RGB"), ("JPEG", "CMYK")])
def test_image_layout_returns_one_clean_png(tmp_path, fmt, mode):
    path = tmp_path / ("in.png" if fmt == "PNG" else "in.jpg")
    path.write_bytes(picture(fmt, (500, 150), mode))
    layout = runner.extract_layout(path, PNG if fmt == "PNG" else JPEG)

    assert layout["version"] == 1 and len(layout["images"]) == 1
    image = layout["images"][0]
    assert (image["page"], image["ext"], image["width"], image["height"]) == (1, "png", 500, 150)
    assert layout["pages"] == [{"page": 1, "blocks": [{"type": "image", "bbox": None, "image": 0}]}]
    import base64

    clean = Image.open(io.BytesIO(base64.b64decode(image["data"])))
    assert clean.format == "PNG" and clean.mode == "RGB"  # transparency and CMYK are gone


def test_large_images_are_shrunk_to_ocr_size(tmp_path):
    path = tmp_path / "big.png"
    path.write_bytes(picture("PNG", (5000, 1200)))
    image = runner.extract_layout(path, PNG)["images"][0]
    assert max(image["width"], image["height"]) <= runner.OCR_MAX_SIDE


def test_image_bomb_is_refused_before_decoding(tmp_path, monkeypatch):
    path = tmp_path / "bomb.png"
    path.write_bytes(bomb_png(100_000, 100_000))
    import fitz

    def no_decoding(*args, **kwargs):
        raise AssertionError("the bomb must be refused before it is decoded")

    monkeypatch.setattr(fitz, "Pixmap", no_decoding)
    with pytest.raises(runner.ImageRejectedError, match="over the limit"):
        runner.extract_layout(path, PNG)


def test_text_mode_returns_no_text_for_images(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    from backend.app.services.document_parser import extract_text

    path = tmp_path / "scan.png"
    path.write_bytes(picture())
    assert extract_text(str(path), PNG, "scan.png") == ""


def test_backend_layout_wraps_rejections_as_parser_errors(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    path = tmp_path / "bomb.png"
    path.write_bytes(bomb_png(100_000, 100_000))
    with pytest.raises(document_ingest.DocumentParserError):
        extract_layout(str(path), PNG, "bomb.png")


# --- Upload: readable images are indexed ----------------------------------------------------


@pytest.mark.parametrize("name,fmt,mime", [("note.png", "PNG", PNG), ("photo.jpg", "JPEG", JPEG), ("photo.jpeg", "JPEG", JPEG)])
async def test_image_with_text_is_indexed_and_searchable(async_client, test_user, image_pipeline, name, fmt, mime):
    res = await upload(async_client, test_user, name, picture(fmt, seed=len(name)), mime)
    body = res.json()
    assert res.status_code == 201 and body["status"] == "indexed", res.text
    assert body["mime_type"] == mime and image_pipeline.calls == 1
    assert Image.open(io.BytesIO(image_pipeline.seen[0])).format == "PNG"  # OCR got the clean copy

    rows = await chunks_of(test_user, body["id"])
    assert rows and all(row.source_type == "ocr" for row in rows)
    assert READABLE in " ".join(row.content for row in rows)

    stored = get_private_collection(test_user.id).get(where={"document_id": body["id"]}, include=["metadatas"])
    assert stored["ids"] and all(m["source_type"] == "ocr" for m in stored["metadatas"])

    hits = (await async_client.post("/api/v1/retrieval/query", headers=bearer(test_user),
                                    json={"query": READABLE, "n_results": 5})).json()["results"]
    assert any(hit["source_type"] == "ocr" for hit in hits)


# --- Upload: images without enough text are refused with a clear message -------------------


@pytest.mark.parametrize("ocr_text", ["", "   ", "|| -- . ,", "Hi 42"], ids=["blank", "spaces", "noise", "too-short"])
async def test_image_without_enough_text_fails_with_a_clear_message(
    async_client, test_user, image_pipeline, ocr_text
):
    image_pipeline.text = ocr_text
    res = await upload(async_client, test_user, "blank.png", picture(seed=len(ocr_text) + 7), PNG)
    assert res.status_code == 422, res.text
    assert res.json()["detail"] == document_ingest.IMAGE_NOT_ENOUGH_TEXT_MESSAGE
    listed = (await async_client.get("/api/v1/documents", headers=bearer(test_user))).json()
    docs = listed.get("documents", listed) if isinstance(listed, dict) else listed
    assert docs == []
    collection = get_private_collection(test_user.id)  # None: nothing was ever indexed for this user
    assert collection is None or collection.count() == 0


async def test_minimum_text_is_a_setting(async_client, test_user, image_pipeline, monkeypatch):
    monkeypatch.setattr(settings, "IMAGE_MIN_TEXT_CHARS", 4)
    image_pipeline.text = "Hi 42"  # 4 letters/digits
    res = await upload(async_client, test_user, "short.png", picture(seed=91), PNG)
    assert res.json()["status"] == "indexed", res.text


async def test_tiny_image_is_refused_as_not_enough_text(async_client, test_user, image_pipeline):
    res = await upload(async_client, test_user, "icon.png", picture(size=(16, 16), seed=3), PNG)
    assert res.status_code == 422
    assert res.json()["detail"] == document_ingest.IMAGE_NOT_ENOUGH_TEXT_MESSAGE
    assert image_pipeline.calls == 0  # too small to carry text, never sent to OCR


async def test_ocr_engine_failure_asks_the_user_to_retry(async_client, test_user, image_pipeline):
    image_pipeline.fail = "OCR model unavailable"
    res = await upload(async_client, test_user, "scan.png", picture(seed=5), PNG)
    assert res.json()["status"] == "failed"
    assert res.json()["error_message"] == document_ingest.IMAGE_OCR_FAILED_MESSAGE


def files_of_document(doc_id: str) -> list[Path]:
    """Every file on disk that belongs to a document: original, OCR images, preview copies."""
    return [path for path in Path(settings.UPLOAD_DIR).rglob("*") if path.is_file() and doc_id in str(path)]


async def test_refused_image_upload_leaves_no_files(async_client, test_user, image_pipeline):
    """AL-433: indexing moves the file out of staging and writes a preview copy before the text
    check, so a refused image must not leave its original or its preview on disk."""
    image_pipeline.text = ""
    res = await upload(async_client, test_user, "blank.png", picture(seed=9), PNG)
    assert res.status_code == 422, res.text
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, test_user.id, "user")
        left = (await db.execute(select(Document).where(Document.user_id == test_user.id))).scalars().all()
    assert left == []
    assert [path for path in Path(settings.UPLOAD_DIR).rglob("*")
            if path.is_file() and str(test_user.id) in str(path)] == []


async def test_retry_of_image_still_without_text_is_refused_and_removed(async_client, test_user, image_pipeline):
    """AL-433: retrying a failed image that still has too little text returns 422 (no NameError)
    and removes the document and every file of it (original, OCR images, preview copy)."""
    image_pipeline.fail = "OCR model unavailable"
    failed = (await upload(async_client, test_user, "scan.png", picture(seed=8), PNG)).json()
    assert failed["status"] == "failed"
    async with TestingSessionLocal() as db:
        await configure_rls_context(db, test_user.id, "user")
        stored = (await db.execute(select(Document).where(Document.id == uuid.UUID(failed["id"])))).scalar_one()
        stored_path = resolve_document_file_path(test_user.id, stored.file_path, visibility="private")
    assert stored_path.exists() and files_of_document(failed["id"])

    image_pipeline.fail = None
    image_pipeline.text = ""
    res = await async_client.post(f"/api/v1/documents/{failed['id']}/retry", headers=bearer(test_user))
    assert res.status_code == 422, res.text
    assert res.json()["detail"] == document_ingest.IMAGE_NOT_ENOUGH_TEXT_MESSAGE
    assert (await async_client.get(f"/api/v1/documents/{failed['id']}", headers=bearer(test_user))).status_code == 404
    assert files_of_document(failed["id"]) == []


async def test_images_fail_clearly_when_ocr_is_turned_off(async_client, test_user, image_pipeline, monkeypatch):
    monkeypatch.setattr(settings, "OCR_ENABLED", False)
    res = await upload(async_client, test_user, "scan.png", picture(seed=6), PNG)
    assert res.json()["status"] == "failed"
    assert res.json()["error_message"] == document_ingest.IMAGE_OCR_OFF_MESSAGE
    assert image_pipeline.calls == 0


async def test_image_bomb_upload_fails_without_ocr(async_client, test_user, image_pipeline):
    res = await upload(async_client, test_user, "bomb.png", bomb_png(100_000, 100_000), PNG)
    assert res.status_code == 201 and res.json()["status"] == "failed"
    assert res.json()["error_message"] == "The file could not be read."
    assert image_pipeline.calls == 0


# --- Upload checks: spoofed images are rejected before storage ----------------------------


@pytest.mark.parametrize("name,data", [
    ("fake.png", b"just some text pretending to be a picture"),
    ("fake.jpg", b"%PDF-1.7 a pdf wearing a jpg extension"),
    ("swapped.png", picture("JPEG", seed=1)),
    ("swapped.jpg", picture("PNG", seed=2)),
], ids=["text-as-png", "pdf-as-jpg", "jpeg-as-png", "png-as-jpg"])
async def test_spoofed_images_are_rejected(async_client, test_user, image_pipeline, name, data):
    res = await upload(async_client, test_user, name, data, PNG if name.endswith(".png") else JPEG)
    assert res.status_code == 400
    assert "does not match" in res.json()["detail"]
    assert image_pipeline.calls == 0


async def test_unsupported_image_types_are_still_rejected(async_client, test_user, image_pipeline):
    res = await upload(async_client, test_user, "anim.gif", b"GIF89a....", "image/gif")
    assert res.status_code == 400
    assert res.json()["detail"] == "Invalid file type. Only PDF, DOCX, TXT, PNG and JPG files are allowed."


# --- Isolation ----------------------------------------------------------------------------


async def test_other_users_cannot_see_an_uploaded_image(async_client, test_user, test_user_2, image_pipeline):
    doc_id = (await upload(async_client, test_user, "private.png", picture(seed=11), PNG)).json()["id"]

    assert (await async_client.get(f"/api/v1/documents/{doc_id}", headers=bearer(test_user_2))).status_code == 404
    hits = (await async_client.post("/api/v1/retrieval/query", headers=bearer(test_user_2),
                                    json={"query": READABLE, "n_results": 10})).json()["results"]
    assert all(hit.get("document_id") != doc_id for hit in hits)
