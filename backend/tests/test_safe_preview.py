"""FR-091 / AL-376: the parser sandbox builds a safe preview copy of every document.

The preview (never the original) is what the document viewer serves as proof of an answer.
It is stored only after the scan and the sandbox parse passed; when it cannot be built the
document is not kept: status 'failed', a clear "upload again" message, no chunks.
"""
import base64
import json
import os
import struct
import uuid
import warnings
import zlib
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import func, select, text

from backend.app.core.config import settings
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.services import document_ingest, document_parser, document_previews
from backend.app.services.document_parser import (
    ParserTimeoutError,
    PreviewBuildError,
    SafePreview,
    _parse_preview_payload,
)
from backend.app.services.storage_paths import (
    UnsafeStoragePathError,
    build_upload_staging_path,
    is_staged_path,
    user_storage_dir,
)
from backend.tests.conftest import TestingSessionLocal, bearer, test_engine

pytestmark = pytest.mark.safe_preview

with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    import fitz  # PyMuPDF


@pytest.fixture(scope="module")
def runner():
    return document_parser._load_runner_module()


def _payload_bytes(payload: dict) -> bytes:
    return base64.b64decode(payload["data"])


def _hostile_pdf(path: Path) -> Path:
    """A PDF with JavaScript on open, a page action, an attachment, a link and an annotation."""
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Invoice number E-4021 total 900 EUR")
    page.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(72, 60, 200, 80), "uri": "https://evil.example"})
    doc.embfile_add("payload.exe", b"MZ not a real program")
    action = doc.get_new_xref()
    doc.update_object(action, "<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>")
    doc.xref_set_key(doc.pdf_catalog(), "OpenAction", f"{action} 0 R")
    doc.xref_set_key(page.xref, "AA", f"<< /O {action} 0 R >>")
    page.add_text_annot((100, 100), "note")
    doc.save(path)
    doc.close()
    return path


# --- The sandbox runner ------------------------------------------------------------------

def test_pdf_preview_drops_active_content_and_keeps_the_text(runner, tmp_path):
    payload = runner.build_preview(_hostile_pdf(tmp_path / "evil.pdf"), "application/pdf")
    assert (payload["mime_type"], payload["ext"]) == ("application/pdf", "pdf")
    data = _payload_bytes(payload)
    with fitz.open("pdf", data) as clean:
        assert "E-4021" in clean[0].get_text()  # text layer kept for highlighting
        assert clean.embfile_count() == 0
        assert clean[0].get_links() == []
        assert list(clean[0].annots() or []) == []
        for xref in range(1, clean.xref_length()):
            keys = set(clean.xref_get_keys(xref))
            assert not keys & {"JavaScript", "JS", "OpenAction", "AA", "EmbeddedFiles", "URI"}


def test_inert_check_refuses_a_pdf_that_still_runs_javascript(runner):
    doc = fitz.open()
    doc.new_page()
    action = doc.get_new_xref()
    doc.update_object(action, "<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>")
    doc.xref_set_key(doc.pdf_catalog(), "OpenAction", f"{action} 0 R")
    with pytest.raises(runner.PreviewError):
        runner._assert_pdf_is_inert(doc)


def test_password_protected_pdf_gets_no_preview(runner, tmp_path):
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), "secret")
    path = tmp_path / "locked.pdf"
    doc.save(path, encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="pw", owner_pw="owner")
    doc.close()
    with pytest.raises(runner.PreviewError):
        runner.build_preview(path, "application/pdf")


def test_docx_preview_is_a_plain_pdf_with_escaped_text_and_tables(runner, tmp_path):
    import docx

    source = docx.Document()
    source.add_heading("Policy <script>alert(1)</script>", 1)
    source.add_paragraph("Refunds take 14 days & need a receipt.")
    table = source.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Plan"
    table.cell(0, 1).text = "Gold"
    path = tmp_path / "policy.docx"
    source.save(path)

    payload = runner.build_preview(path, "")
    assert payload["mime_type"] == "application/pdf"
    with fitz.open("pdf", _payload_bytes(payload)) as pdf:
        content = " ".join(page.get_text() for page in pdf)
    assert "<script>alert(1)</script>" in content  # shown as text, never as markup
    assert "14 days & need a receipt" in content
    assert "Plan" in content and "Gold" in content


def test_txt_preview_removes_control_and_direction_characters(runner, tmp_path):
    path = tmp_path / "notes.txt"
    path.write_bytes(b"line one\x00\x1b[31m red\r\nline two \xe2\x80\xaereversed\r")
    payload = runner.build_preview(path, "text/plain")
    assert payload["mime_type"] == "text/plain; charset=utf-8"
    assert _payload_bytes(payload).decode("utf-8") == "line one[31m red\nline two reversed\n"


def _png(width: int, height: int) -> bytes:
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, width, height), False)
    pix.clear_with(180)
    return pix.tobytes("png")


def test_image_preview_is_re_encoded_without_hidden_payloads(runner, tmp_path):
    path = tmp_path / "photo.png"
    path.write_bytes(_png(60, 40) + b"PK\x03\x04hidden-zip-payload")
    payload = runner.build_preview(path, "image/png")
    data = _payload_bytes(payload)
    assert payload["ext"] == "png" and data.startswith(b"\x89PNG\r\n\x1a\n")
    assert b"hidden-zip-payload" not in data


def test_jpeg_metadata_is_not_kept(runner, tmp_path):
    jpeg = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 40, 30), False).tobytes("jpg")
    exif = b"Exif\x00\x00GPS-secret-location"
    with_exif = jpeg[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + jpeg[2:]
    path = tmp_path / "photo.jpg"
    path.write_bytes(with_exif)
    data = _payload_bytes(runner.build_preview(path, "image/jpeg"))
    assert b"GPS-secret-location" not in data


def test_image_bomb_is_refused_before_decoding(runner, tmp_path):
    header = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 100_000, 100_000)
    ihdr = header[12:] + b"\x08\x02\x00\x00\x00"
    path = tmp_path / "bomb.png"
    path.write_bytes(header + b"\x08\x02\x00\x00\x00" + struct.pack(">I", zlib.crc32(ihdr)))
    with pytest.raises(ValueError):
        runner.build_preview(path, "image/png")


# --- The backend side of the sandbox -----------------------------------------------------

def _stored_file(name: str, content: bytes) -> tuple[uuid.UUID, Path]:
    owner = uuid.uuid4()
    folder = user_storage_dir(owner, create=True)
    path = folder / name
    path.write_bytes(content)
    return owner, path


def test_build_preview_returns_a_checked_copy(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)
    owner, path = _stored_file(f"{uuid.uuid4()}.txt", b"hello\x00 world")
    preview = document_parser.build_preview(str(path), "text/plain", "notes.txt", owner_id=owner)
    assert (preview.mime_type, preview.ext, preview.data) == ("text/plain; charset=utf-8", "txt", b"hello world")


def test_sandbox_runs_in_preview_mode_with_its_own_output_cap(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", True)
    seen = {}

    def fake_sandbox(*args, **kwargs):
        seen.update(kwargs)
        return json.dumps({"version": 1, "mime_type": "text/plain; charset=utf-8", "ext": "txt",
                           "data": base64.b64encode(b"clean").decode()})

    monkeypatch.setattr(document_parser, "extract_text_sandboxed", fake_sandbox)
    owner, path = _stored_file(f"{uuid.uuid4()}.txt", b"x")
    preview = document_parser.build_preview(str(path), "text/plain", "notes.txt", owner_id=owner)
    assert preview.data == b"clean"
    assert seen["parser_mode"] == "preview"
    assert seen["max_output_bytes"] == settings.PARSER_PREVIEW_MAX_OUTPUT_BYTES


@pytest.mark.parametrize("input_mode", ["mount", "stdin"])
def test_docker_command_runs_the_hardened_sandbox_in_preview_mode(input_mode):
    cmd = document_parser.build_docker_run_command(
        container_name="parser-test",
        host_file_path="/uploads/a.pdf",
        container_input_path="/input/a.pdf",
        mime_type="application/pdf",
        input_mode=input_mode,
        parser_mode="preview",
    )
    assert "PARSER_MODE=preview" in cmd
    for flag in ("--read-only", "--cap-drop", "no-new-privileges:true"):
        assert flag in cmd
    assert cmd[cmd.index("--network") + 1] == "none"


def test_sandbox_failure_is_a_preview_failure(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", True)

    def timed_out(*args, **kwargs):
        raise ParserTimeoutError("Parsing exceeded timeout of 60 seconds")

    monkeypatch.setattr(document_parser, "extract_text_sandboxed", timed_out)
    owner, path = _stored_file(f"{uuid.uuid4()}.pdf", b"%PDF-1.4")
    with pytest.raises(PreviewBuildError):
        document_parser.build_preview(str(path), "application/pdf", "a.pdf", owner_id=owner)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


@pytest.mark.parametrize(
    "payload",
    [
        {"version": 2, "mime_type": "application/pdf", "ext": "pdf", "data": _b64(b"%PDF-1.7")},
        {"version": 1, "mime_type": "text/html", "ext": "html", "data": _b64(b"<script>")},
        {"version": 1, "mime_type": "application/pdf", "ext": "pdf", "data": _b64(b"<html>")},
        {"version": 1, "mime_type": "image/png", "ext": "png", "data": _b64(b"GIF89a")},
        {"version": 1, "mime_type": "application/pdf", "ext": "pdf", "data": "not base64!"},
        {"version": 1, "mime_type": "text/plain; charset=utf-8", "ext": "txt", "data": _b64(b"\xff\xfe")},
        {"version": 1, "mime_type": "application/pdf", "ext": "pdf", "data": ""},
        ["not", "a", "dict"],
    ],
    ids=["version", "html", "pdf-magic", "png-magic", "base64", "utf8", "empty", "shape"],
)
def test_untrusted_sandbox_output_is_refused(payload):
    with pytest.raises(PreviewBuildError):
        _parse_preview_payload(payload)


# --- Storage -----------------------------------------------------------------------------

def test_one_preview_per_document_in_the_previews_folder():
    owner, document_id = uuid.uuid4(), uuid.uuid4()
    first = document_previews.write_preview(
        owner, document_id, SafePreview(b"old text", "text/plain; charset=utf-8", "txt")
    )
    second = document_previews.write_preview(
        owner, document_id, SafePreview(b"%PDF-1.7 new", "application/pdf", "pdf")
    )
    assert not Path(first).exists()  # a replaced document keeps only its new preview
    assert Path(second).read_bytes() == b"%PDF-1.7 new"
    assert Path(second).parent == document_previews.preview_folder(owner)
    assert [p.name for p in Path(second).parent.iterdir()] == [f"{document_id}.pdf"]
    assert document_previews.remove_preview_files(owner, document_id) == 1
    assert not Path(second).exists()


def test_a_stored_path_outside_the_previews_folder_is_refused():
    owner, original = _stored_file(f"{uuid.uuid4()}.pdf", b"%PDF-1.4 original")
    with pytest.raises(UnsafeStoragePathError):
        document_previews.resolve_preview_path(owner, str(original))
    with pytest.raises(UnsafeStoragePathError):
        document_previews.preview_file_path(owner, uuid.uuid4(), "html")


# --- Indexing (needs PostgreSQL) ---------------------------------------------------------

@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable: {exc}")


@pytest.fixture
def in_process_parser(monkeypatch):
    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)


async def _staged_txt(user, content: str = "Refunds are paid within 14 days of the request.") -> Document:
    document_id = uuid.uuid4()
    file_path = build_upload_staging_path(user.id, document_id, "refunds.txt")
    Path(file_path).write_text(content, encoding="utf-8")
    document = Document(
        id=document_id,
        user_id=user.id,
        filename="refunds.txt",
        file_path=file_path,
        mime_type="text/plain",
        file_size=len(content),
        file_hash=uuid.uuid4().hex * 2,
        status="processing",
        visibility="private",
    )
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        session.add(document)
        await session.commit()
    return document


async def _index(user, document_id) -> Document:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        document = await session.get(Document, document_id)
        try:
            await document_ingest.index_document(session, document)
        except Exception:
            pass
    return await _load(user, document_id)


async def _load(user, document_id) -> Document:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        return await session.get(Document, document_id)


async def _chunk_count(user, document_id) -> int:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        return (await session.execute(
            select(func.count()).select_from(DocumentChunk).where(DocumentChunk.document_id == document_id)
        )).scalar_one()


@pytest.mark.asyncio
async def test_indexing_stores_the_preview_after_promotion(
    require_postgres, in_process_parser, chroma_client, fake_embeddings, test_user
):
    document = await _staged_txt(test_user)
    stored = await _index(test_user, document.id)

    assert stored.status == "indexed", stored.error_message
    assert not is_staged_path(stored.file_path)
    preview = Path(stored.preview_path)
    assert preview.parent == document_previews.preview_folder(test_user.id)
    assert preview.read_text(encoding="utf-8") == "Refunds are paid within 14 days of the request."
    assert stored.preview_mime_type == "text/plain; charset=utf-8"
    assert stored.has_preview


@pytest.mark.asyncio
async def test_no_preview_means_the_document_is_not_kept(
    require_postgres, in_process_parser, chroma_client, fake_embeddings, test_user, monkeypatch
):
    def broken(*args, **kwargs):
        raise PreviewBuildError("Preview still contains JavaScript")

    monkeypatch.setattr(document_ingest, "build_preview", broken)
    document = await _staged_txt(test_user)
    stored = await _index(test_user, document.id)

    assert stored.status == "failed"
    assert stored.error_message == document_ingest.PREVIEW_FAILED_MESSAGE
    assert is_staged_path(stored.file_path)  # never reached permanent storage
    assert stored.preview_path is None and not stored.has_preview
    assert await _chunk_count(test_user, document.id) == 0


@pytest.mark.asyncio
async def test_a_preview_that_cannot_be_written_fails_the_document(
    require_postgres, in_process_parser, chroma_client, fake_embeddings, test_user, monkeypatch
):
    def disk_full(*args, **kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(document_ingest, "write_preview", disk_full)
    document = await _staged_txt(test_user)
    stored = await _index(test_user, document.id)

    assert stored.status == "failed"
    assert stored.error_message == document_ingest.PREVIEW_FAILED_MESSAGE
    assert await _chunk_count(test_user, document.id) == 0


@pytest.mark.asyncio
async def test_api_reports_the_preview_and_delete_removes_it(
    require_postgres, in_process_parser, chroma_client, fake_embeddings, test_user, test_user_2,
    async_client,
):
    document = await _staged_txt(test_user)
    stored = await _index(test_user, document.id)
    preview = Path(stored.preview_path)

    shown = await async_client.get(f"/api/v1/documents/{document.id}", headers=bearer(test_user))
    assert shown.status_code == 200 and shown.json()["has_preview"] is True
    assert "preview_path" not in shown.json()  # storage paths are never exposed

    other = await async_client.get(f"/api/v1/documents/{document.id}", headers=bearer(test_user_2))
    assert other.status_code == 404

    deleted = await async_client.delete(f"/api/v1/documents/{document.id}", headers=bearer(test_user))
    assert deleted.status_code == 204
    assert not preview.exists()


@pytest.mark.asyncio
async def test_publishing_moves_the_preview_to_the_public_copy(
    require_postgres, in_process_parser, chroma_client, fake_embeddings, test_user, async_client
):
    document = await _staged_txt(test_user, f"Public refund policy {uuid.uuid4()}")
    stored = await _index(test_user, document.id)
    private_preview = Path(stored.preview_path)

    response = await async_client.post(
        f"/api/v1/documents/{document.id}/publish", headers=bearer(test_user)
    )
    assert response.status_code == 201, response.text
    published = response.json()
    assert published["has_preview"] is True

    public = await _load(test_user, uuid.UUID(published["id"]))
    public_preview = Path(public.preview_path)
    assert public_preview.parent == document_previews.preview_folder(test_user.id, visibility="public")
    assert public_preview.read_text(encoding="utf-8").startswith("Public refund policy")
    assert not private_preview.exists()
