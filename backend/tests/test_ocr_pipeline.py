"""Unit tests for the shared adaptive OCR pipeline (fast, synthetic images, no network)."""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw

from backend.app.services.ocr_pipeline import (
    Block,
    Line,
    OCRResult,
    Word,
    analysis,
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
    from backend.app.services.ocr_pipeline.engines import RapidOCREngine

    eng = RapidOCREngine()
    fake_boxes = [
        ([[[10, 10], [410, 10], [410, 34], [10, 34]], "Smart Home or IoT System", 0.98]),
    ]
    monkeypatch.setattr(eng, "_get", lambda: (lambda img: (fake_boxes, None)))
    lines = eng.read_region(np.full((60, 450), 255, dtype=np.uint8), (0, 0), "eng")
    merged = [structure.merge_close_tokens(l) for l in lines]
    assert merged[0].text == "Smart Home or IoT System"
