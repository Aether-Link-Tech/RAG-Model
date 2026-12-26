"""Unit tests for the adaptive OCR pipeline, PDF helper, and whisper OCR service."""
from __future__ import annotations

import importlib.util
import io
import sys
import types
from pathlib import Path

import fitz
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

_WHISPER_DIR = Path(__file__).resolve().parents[2] / "docker" / "whisper"
if str(_WHISPER_DIR) not in sys.path:
    sys.path.insert(0, str(_WHISPER_DIR))

pytest.importorskip("cv2")

import ocr_pipeline  # noqa: E402
import pdf_ocr  # noqa: E402
from ocr_pipeline import (  # noqa: E402
    Block,
    Line,
    OCRResult,
    Word,
    analysis,
    engines,
    formatter,
    layout,
    pipeline,
    preprocess,
    quality,
    structure,
)


def _clean_text_image(bg=(255, 255, 255), fg=(0, 0, 0), size=(1000, 600)) -> np.ndarray:
    img = Image.new("RGB", size, bg)
    draw = ImageDraw.Draw(img)
    for row in range(6):
        y = 60 + row * 70
        for col in range(12):
            x = 60 + col * 70
            draw.rectangle([x, y, x + 20, y + 32], fill=fg)
    return np.array(img)


def test_analysis_and_preprocess_skip_unnecessary_steps_on_clean_image():
    rgb = _clean_text_image()
    prof = analysis.analyze(rgb)
    assert not prof.dark_background
    assert prof.chroma < 0.05
    prep = preprocess.prepare(rgb, prof)
    assert "invert" not in prep.steps
    assert "chroma_suppression" not in prep.steps
    assert "denoise" not in prep.steps


def test_preprocess_inverts_dark_background():
    rgb = _clean_text_image(bg=(20, 20, 24), fg=(240, 240, 240))
    prof = analysis.analyze(rgb)
    assert prof.dark_background is True
    prep = preprocess.prepare(rgb, prof)
    assert "invert" in prep.steps


def test_preprocess_suppresses_bright_colored_background():
    rgb = _clean_text_image(bg=(0, 255, 0), fg=(0, 0, 0))
    prof = analysis.analyze(rgb)
    assert prof.chroma >= preprocess.CHROMA_T
    prep = preprocess.prepare(rgb, prof)
    assert "chroma_suppression" in prep.steps
    assert int(np.median(prep.image)) >= 250


def test_quality_penalizes_garbage_even_with_high_engine_confidence():
    clean_q = quality.text_quality(["Cryptography", "and", "Network", "Security"], [92.0, 95.0, 94.0, 93.0])
    garbage_q = quality.text_quality(["CREIAARWN", "CHannih", "OfCrales", "¥", "¢"], [92.0, 91.0, 90.0, 90.0, 90.0])
    assert clean_q > 0.85
    assert garbage_q < 0.55


def test_quality_accepts_arabic_and_alphanumeric_codes():
    assert quality.token_plausible("SFWE343") is True
    assert quality.token_plausible("مرحبا") is True
    assert quality.token_plausible("2026") is True


def test_merge_close_tokens_joins_split_digits_but_keeps_words_apart():
    split_digits = Line([
        Word("2", 100, 50, 20, 40, 95),
        Word("6", 122, 50, 20, 40, 95),  # gap = 2px (< 0.12 * 40 = 4.8px)
        Word("AT", 180, 50, 40, 40, 95),  # gap = 38px (separate word)
    ])
    merged = structure.merge_close_tokens(split_digits)
    assert [w.text for w in merged.words] == ["26", "AT"]


def test_dehyphenate_joins_split_words():
    assert structure.dehyphenate(["implemen-", "tation is complete."]) == "implementation is complete."
    assert structure.dehyphenate(["2-3", "students."]) == "2-3 students."


def test_classify_bullet_and_numbered_lists_by_geometry():
    bullet_lines = [
        Line([Word("«", 50, 100, 12, 20, 80), Word("First", 80, 100, 50, 20, 95), Word("item", 140, 100, 40, 20, 95)]),
        Line([Word("¢", 52, 130, 12, 20, 80), Word("Second", 80, 130, 60, 20, 95), Word("item", 150, 130, 40, 20, 95)]),
    ]
    b = structure.classify(Block(bullet_lines, (50, 100, 200, 150)), page_h=20.0)
    assert b.kind == "list"
    assert b.ordered is False
    assert b.items == ["First item", "Second item"]

    num_lines = [
        Line([Word("1.", 50, 100, 18, 20, 95), Word("Alpha", 80, 100, 50, 20, 95)]),
        Line([Word("2.", 50, 130, 18, 20, 95), Word("Beta", 80, 130, 45, 20, 95)]),
    ]
    n = structure.classify(Block(num_lines, (50, 100, 150, 150)), page_h=20.0)
    assert n.kind == "list"
    assert n.ordered is True


def test_xy_cut_preserves_two_column_reading_order():
    words = [
        Word("Left1", 40, 40, 80, 20, 95),
        Word("Left2", 40, 75, 80, 20, 95),
        Word("Right1", 400, 40, 80, 20, 95),
        Word("Right2", 400, 75, 80, 20, 95),
    ]
    groups = layout.xy_cut(words, h=20.0)
    ordered = [w.text for g in groups for w in g]
    assert ordered == ["Left1", "Left2", "Right1", "Right2"]


def test_detect_tables_finds_ruled_grid():
    img = Image.new("L", (600, 400), 255)
    draw = ImageDraw.Draw(img)
    for r in range(3):
        for c in range(3):
            x0, y0 = 50 + c * 150, 50 + r * 80
            draw.rectangle([x0, y0, x0 + 150, y0 + 80], outline=0, width=2)
    tables = layout.detect_tables(np.array(img))
    assert len(tables) == 1
    assert len(tables[0].cells) == 3
    assert len(tables[0].cells[0]) == 3


def test_formatter_plain_markdown_and_blocks():
    res = OCRResult(
        blocks=[
            Block([Line([Word("Title", 10, 10, 80, 30, 95)])], (10, 10, 90, 40), kind="heading", quality=0.95),
            Block([], (10, 60, 200, 120), kind="list", ordered=False, items=["One", "Two"], quality=0.9),
            Block([], (10, 140, 300, 220), kind="table", rows=[["A", "B"], ["1", "2"]], quality=0.9),
        ],
        lang="eng",
    )
    assert formatter.render(res, "plain") == "Title - One - Two - A | B - 1 | 2"
    md = formatter.render(res, "markdown")
    assert "## Title" in md
    assert "- One\n- Two" in md
    assert "| A | B |" in md
    blocks = formatter.to_blocks(res)
    assert [b["type"] for b in blocks] == ["heading", "list", "table"]


def test_router_skips_fallback_when_primary_quality_is_high(monkeypatch):
    calls = {"fallback": 0}

    class FakeTess:
        name = "tesseract"

        def available(self):
            return True

        def page_words(self, img, lang, psm=3):
            return [
                Word("Hello", 40, 40, 60, 24, 96, (1, 1, 1)),
                Word("world", 110, 40, 60, 24, 95, (1, 1, 1)),
            ]

        def read_region(self, crop, offset, lang, single_line=False):
            return [Line(self.page_words(crop, lang))]

    class FakeFallback:
        name = "rapidocr"

        def available(self):
            return True

        def read_region(self, crop, offset, lang, single_line=False):
            calls["fallback"] += 1
            return []

    monkeypatch.setattr(pipeline, "get_engine", lambda name: FakeTess() if name == "tesseract" else FakeFallback())
    res = pipeline.run(_clean_text_image(), lang="eng", engine="auto")
    assert calls["fallback"] == 0
    assert res.primary_engine == "tesseract"
    assert "Hello world" in formatter.render(res, "plain")


def test_blank_image_skips_ocr_fast(monkeypatch):
    def fail_if_called(name):
        raise AssertionError("OCR engine should not be called on a blank image")

    monkeypatch.setattr(pipeline, "get_engine", fail_if_called)
    blank = np.full((600, 800, 3), 255, dtype=np.uint8)
    res = pipeline.run(blank, lang="eng", engine="auto")
    assert res.blocks == []
    assert res.steps == ["blank_skip"]
    assert res.quality == 0.0


def test_rapidocr_phrase_split_preserves_word_spaces(monkeypatch):
    from ocr_pipeline.engines import RapidOCREngine

    eng = RapidOCREngine()
    fake_output = types.SimpleNamespace(  # RapidOCR 3.x output: parallel boxes / txts / scores
        boxes=[[[10, 10], [410, 10], [410, 34], [10, 34]]],
        txts=("Smart Home or IoT System",),
        scores=(0.98,),
    )
    monkeypatch.setattr(eng, "_get", lambda: (lambda img: fake_output))
    lines = eng.read_region(np.full((60, 450), 255, dtype=np.uint8), (0, 0), "eng")
    merged = [structure.merge_close_tokens(l) for l in lines]
    assert merged[0].text == "Smart Home or IoT System"
    assert lines[0].words[0].conf == pytest.approx(98.0)


def test_rapidocr_empty_output_reads_nothing(monkeypatch):
    from ocr_pipeline.engines import RapidOCREngine

    eng = RapidOCREngine()
    empty = types.SimpleNamespace(boxes=None, txts=None, scores=None)
    monkeypatch.setattr(eng, "_get", lambda: (lambda img: empty))
    assert eng.read_region(np.full((60, 450), 255, dtype=np.uint8), (0, 0), "eng") == []


def test_rapidocr_defaults_to_pp_ocrv6_small():
    from ocr_pipeline import engines as eng_mod

    assert eng_mod.RAPID_VERSION == "PP-OCRv6"
    assert eng_mod.RAPID_MODEL == "small"


@pytest.mark.parametrize(
    "confs, expected",
    [
        ([33, 20, 55, 61, 40, 12], True),     # handwriting: low mean, most words under 60
        ([95, 96, 94, 97, 93, 95], False),    # clean print
        ([84, 90, 40, 95, 88, 91], False),    # print with one bad word (decorative heading)
        ([30, 20, 10, 40], False),            # too few words to decide
        ([64, 66, 62, 63, 65, 61], False),    # low mean, but almost no word under 60
        ([], False),
    ],
)
def test_looks_handwritten(confs, expected):
    assert quality.looks_handwritten(confs) is expected


def _fake_engines(page_conf: float, calls: dict, tables: bool = False):
    class FakeTess:
        name = "tesseract"

        def available(self):
            return True

        def page_words(self, img, lang, psm=3):
            return [Word(f"w{i}", 40 + 70 * i, 40, 60, 24, page_conf, (1, 1, 1)) for i in range(8)]

        def read_region(self, crop, offset, lang, single_line=False):
            calls["tess_region"] += 1
            return [Line(self.page_words(crop, lang))]

    class FakeRapid:
        name = "rapidocr"

        def available(self):
            return True

        def read_region(self, crop, offset, lang, single_line=False):
            calls["rapid"] += 1
            return [Line([Word("Dear", 40, 40, 60, 24, 90), Word("Sara", 110, 40, 60, 24, 88)])]

    engines_by_name = {"tesseract": FakeTess(), "rapidocr": FakeRapid()}
    return lambda name: engines_by_name.get(name)


def test_handwritten_page_goes_to_rapidocr_whole_page(monkeypatch):
    calls = {"rapid": 0, "tess_region": 0}
    monkeypatch.setattr(pipeline, "get_engine", _fake_engines(30, calls))
    res = pipeline.run(_clean_text_image(), lang="eng", engine="auto")
    assert "handwriting_route" in res.steps
    assert calls == {"rapid": 1, "tess_region": 0}  # one whole-page read, no region re-reads
    assert res.engines == {"rapidocr": 1}
    assert "Dear Sara" in formatter.render(res, "plain")


def test_printed_page_never_takes_the_handwriting_route(monkeypatch):
    calls = {"rapid": 0, "tess_region": 0}
    monkeypatch.setattr(pipeline, "get_engine", _fake_engines(95, calls))
    res = pipeline.run(_clean_text_image(), lang="eng", engine="auto")
    assert "handwriting_route" not in res.steps
    assert calls["rapid"] == 0
    assert res.primary_engine == "tesseract"


def test_page_with_a_table_keeps_the_normal_path(monkeypatch):
    calls = {"rapid": 0, "tess_region": 0}
    monkeypatch.setattr(pipeline, "get_engine", _fake_engines(30, calls))
    real_plan = pipeline.plan_regions

    def plan_with_table(words, gray):
        _tables, groups, h = real_plan(words, gray)
        return [types.SimpleNamespace(cells=[], bbox=(0, 0, 10, 10))], groups, h

    monkeypatch.setattr(pipeline, "plan_regions", plan_with_table)
    res = pipeline.run(_clean_text_image(), lang="eng", engine="auto")
    assert "handwriting_route" not in res.steps


def test_forced_tesseract_engine_skips_the_handwriting_route(monkeypatch):
    calls = {"rapid": 0, "tess_region": 0}
    monkeypatch.setattr(pipeline, "get_engine", _fake_engines(30, calls))
    res = pipeline.run(_clean_text_image(), lang="eng", engine="tesseract")
    assert "handwriting_route" not in res.steps
    assert calls["rapid"] == 0


def test_florence_removed_from_engines_and_fallback():
    assert engines.get_engine("florence-2") is None
    assert "florence-2" not in pipeline.FALLBACK_ORDER


def _make_sample_pdf(pages_text: list[str]) -> bytes:
    doc = fitz.open()
    for text in pages_text:
        page = doc.new_page(width=300, height=200)
        page.insert_text((36, 72), text, fontsize=16)
    data = doc.tobytes()
    doc.close()
    return data


def _make_sample_png() -> bytes:
    buf = io.BytesIO()
    Image.fromarray(_clean_text_image(size=(200, 100))).save(buf, format="PNG")
    return buf.getvalue()


def _load_whisper_app(monkeypatch):
    # The OCR service has no speech model since AL-426: it must import without `whisper`.
    monkeypatch.setitem(sys.modules, "whisper", None)
    spec = importlib.util.spec_from_file_location("whisper_ocr_app", _WHISPER_DIR / "app.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_is_pdf_detection():
    assert pdf_ocr.is_pdf(b"%PDF-1.7\n...") is True
    assert pdf_ocr.is_pdf(b"not-pdf-header", filename="Report.PDF") is True
    assert pdf_ocr.is_pdf(b"not-pdf-header", content_type="application/pdf") is True
    assert pdf_ocr.is_pdf(b"not-pdf-header", content_type="application/pdf; charset=utf-8") is True
    assert pdf_ocr.is_pdf(b"\x89PNG\r\n\x1a\n", filename="scan.png", content_type="image/png") is False
    assert pdf_ocr.is_pdf(b"") is False


def test_ocr_pdf_aggregates_pages_and_blocks(monkeypatch):
    pdf_bytes = _make_sample_pdf(["Page one text", "Page two text"])
    call_idx = {"n": 0}

    def fake_run(rgb, lang="eng", engine="auto"):
        assert isinstance(rgb, np.ndarray)
        assert rgb.ndim == 3 and rgb.shape[2] == 3
        call_idx["n"] += 1
        idx = call_idx["n"]
        if idx == 1:
            blk = Block(
                [Line([Word("Page", 10, 10, 40, 20, 95), Word("one", 55, 10, 35, 20, 95)])],
                (10, 10, 90, 30),
                kind="paragraph",
                engine="tesseract",
                quality=0.9,
            )
            return OCRResult(
                blocks=[blk],
                lang=lang,
                steps=["deskew"],
                engines={"tesseract": 1},
                quality=0.9,
                dropped_lines=1,
                seconds=0.05,
            )
        blk1 = Block(
            [Line([Word("Page", 10, 10, 40, 20, 92), Word("two", 55, 10, 35, 20, 92)])],
            (10, 10, 90, 30),
            kind="paragraph",
            engine="rapidocr",
            quality=0.6,
        )
        blk2 = Block(
            [Line([Word("Extra", 10, 40, 50, 20, 90)])],
            (10, 40, 60, 60),
            kind="paragraph",
            engine="tesseract",
            quality=0.6,
        )
        return OCRResult(
            blocks=[blk1, blk2],
            lang=lang,
            steps=["deskew", "denoise"],
            engines={"rapidocr": 1, "tesseract": 1},
            quality=0.6,
            dropped_lines=2,
            seconds=0.07,
        )

    monkeypatch.setattr(ocr_pipeline, "run", fake_run)

    res = pdf_ocr.ocr_pdf(pdf_bytes, lang="eng", engine="auto", fmt="blocks", dpi=100)
    assert res["pages"] == 2
    assert "Page one" in res["text"]
    assert "Page two" in res["text"]
    assert res["primary_engine"] == "tesseract"
    assert res["engines"] == {"tesseract": 2, "rapidocr": 1}
    assert res["steps"] == ["deskew", "denoise"]
    assert res["dropped_lines"] == 3
    assert pytest.approx(res["quality"], rel=1e-3) == (0.9 * 1 + 0.6 * 2) / 3
    assert [b["page"] for b in res["blocks"]] == [1, 2, 2]


def test_ocr_pdf_caps_max_pages_and_rejects_corrupt(monkeypatch):
    pdf_bytes = _make_sample_pdf(["One", "Two", "Three"])
    calls = {"count": 0}

    def fake_run(rgb, lang="eng", engine="auto"):
        calls["count"] += 1
        return OCRResult(blocks=[], lang=lang, engines={}, quality=0.0)

    monkeypatch.setattr(ocr_pipeline, "run", fake_run)

    res = pdf_ocr.ocr_pdf(pdf_bytes, max_pages=2, dpi=72)
    assert res["pages"] == 2
    assert calls["count"] == 2

    with pytest.raises(ValueError):
        pdf_ocr.ocr_pdf(b"")
    with pytest.raises(ValueError):
        pdf_ocr.ocr_pdf(b"%PDF-corrupt-bytes")


def test_app_ocr_engines_excludes_florence_and_easyocr(monkeypatch):
    whisper_app = _load_whisper_app(monkeypatch)
    assert "florence-2" not in whisper_app.ENGINES
    assert "easyocr" not in whisper_app.ENGINES
    assert whisper_app.ENGINES == {"auto", "tesseract", "rapidocr"}

    client = TestClient(whisper_app.app)
    resp = client.get("/ocr/engines")
    assert resp.status_code == 200
    body = resp.json()
    assert "florence-2" not in body["available"]
    assert "florence-2" not in body["modes"]
    assert "easyocr" not in body["available"]


def test_ocr_service_has_no_speech_endpoint_and_reports_engines(monkeypatch):
    whisper_app = _load_whisper_app(monkeypatch)
    client = TestClient(whisper_app.app)
    assert client.post("/transcribe", files={"file": ("a.webm", b"x", "audio/webm")}).status_code == 404
    health = client.get("/health").json()
    assert set(health) == {"status", "engines"}
    assert set(health["engines"]) <= {"tesseract", "rapidocr"}
    assert health["status"] == ("ok" if health["engines"] else "degraded")


def test_app_ocr_endpoint_handles_png_and_pdf(monkeypatch):
    whisper_app = _load_whisper_app(monkeypatch)

    def fake_run(image, lang="eng", engine="auto"):
        blk = Block(
            [Line([Word("Readable", 10, 10, 80, 20, 95), Word("document", 95, 10, 80, 20, 95), Word("content", 180, 10, 70, 20, 95)])],
            (10, 10, 250, 30),
            kind="paragraph",
            engine="tesseract",
            quality=0.92,
        )
        return OCRResult(
            blocks=[blk],
            lang=lang,
            steps=[],
            engines={"tesseract": 1},
            quality=0.92,
            dropped_lines=0,
            seconds=0.02,
        )

    monkeypatch.setattr(ocr_pipeline, "run", fake_run)
    client = TestClient(whisper_app.app)

    # Rejects removed engines
    bad_eng = client.post(
        "/ocr",
        files={"file": ("doc.png", _make_sample_png(), "image/png")},
        data={"engine": "florence-2"},
    )
    assert bad_eng.status_code == 400

    # PNG request succeeds
    png_resp = client.post(
        "/ocr",
        files={"file": ("doc.png", _make_sample_png(), "image/png")},
        data={"engine": "auto", "format": "plain", "min_chars": "10"},
    )
    assert png_resp.status_code == 200
    png_data = png_resp.json()
    assert "Readable document content" in png_data["text"]
    assert png_data["engine"] == "tesseract"
    assert "pages" not in png_data

    # PDF request succeeds and returns page count + blocks with page numbers
    pdf_bytes = _make_sample_pdf(["Hello PDF world"])
    pdf_resp = client.post(
        "/ocr",
        files={"file": ("scan.pdf", pdf_bytes, "application/pdf")},
        data={"engine": "auto", "format": "blocks", "min_chars": "10"},
    )
    assert pdf_resp.status_code == 200
    pdf_data = pdf_resp.json()
    assert pdf_data["pages"] == 1
    assert "Readable document content" in pdf_data["text"]
    assert pdf_data["blocks"][0]["page"] == 1

    # min_chars=0 skips 422 check even for empty OCR output
    monkeypatch.setattr(
        ocr_pipeline,
        "run",
        lambda image, lang="eng", engine="auto": OCRResult(blocks=[], lang=lang, engines={}, quality=0.0),
    )
    empty_422 = client.post(
        "/ocr",
        files={"file": ("empty.pdf", pdf_bytes, "application/pdf")},
        data={"min_chars": "10"},
    )
    assert empty_422.status_code == 422

    empty_ok = client.post(
        "/ocr",
        files={"file": ("empty.pdf", pdf_bytes, "application/pdf")},
        data={"min_chars": "0"},
    )
    assert empty_ok.status_code == 200
    assert empty_ok.json()["text"] == ""
