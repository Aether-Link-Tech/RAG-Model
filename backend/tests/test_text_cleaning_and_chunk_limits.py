"""Text cleaning rules, chunk size limits and the OCR embedding label (FR-015 / FR-016)."""
import random

import pytest

from backend.app.core.config import settings
from backend.app.services.chunk_context import build_embedding_text
from backend.app.services.chunking import has_enough_text, split_text
from backend.app.services.ocr_merge import Segment, chunks_from_segments, clean_segments, merge_short_chunks
from backend.app.services.text_cleaning import clean_text


# ------------------------------------------------------------------ cleaning

@pytest.mark.parametrize(
    "raw, cleaned",
    [
        ("Introduction ........ 5\nScope . . . . . . 7", "Introduction ... 5\nScope ... 7"),
        ("Wow!!!!!!!! ok???????", "Wow!!! ok???"),
        ("Name: ______________", "Name: ___"),
        ("Wait... really………", "Wait... really…"),
        ("-----------\nTitle\n==========\n***\n|   |\nBody", "Title\nBody"),
        ("Body text here​.", "Body text here."),
        ("soft­hyphen and ﻿BOM", "softhyphen and BOM"),
        ("ﬁle and ﬂow", "file and flow"),
        ("infor-\nmation", "information"),
        ("a\n\n\n---\n\n\nb", "a\n\nb"),
    ],
)
def test_clean_text_removes_extraction_noise(raw, cleaned):
    assert clean_text(raw) == cleaned


@pytest.mark.parametrize(
    "text",
    [
        "Covid-\n19",  # a hyphen before a digit is real
        "self-\nService",  # a hyphen before a capital is real
        "IP 192.168.1.1 and v1.2.3.4",
        "Price: $5.00 (approx.) - 3 items...",
        "Crème brûlée — مرحبًا بالعالم",
        "می‌خواهم",  # Persian keeps its ZWNJ
    ],
)
def test_clean_text_keeps_meaningful_text(text):
    assert clean_text(text) == text


def test_clean_segments_cleans_text_and_drops_empty_segments():
    segments = [Segment("text", "Intro ........ 1", 1), Segment("text", "-----", 1), Segment("ocr", "Chart!!!!!", 2)]
    assert [(s.source_type, s.text, s.page) for s in clean_segments(segments)] == [
        ("text", "Intro ... 1", 1),
        ("ocr", "Chart!!!", 2),
    ]


# ------------------------------------------------------------------ chunk limits

def _words(count: int, seed: int = 7) -> str:
    rng = random.Random(seed)
    return " ".join("".join(rng.choice("abcdefghij") for _ in range(rng.randint(2, 11))) for _ in range(count))


@pytest.mark.parametrize("seed", range(25))
def test_chunks_respect_max_and_min_and_never_split_words(seed):
    text = _words(random.Random(seed).randint(150, 900), seed)
    words = set(text.split())
    chunks = split_text(text, chunk_size=300, overlap=60, min_size=80)

    assert all(len(chunk) <= 300 for chunk in chunks)
    assert all(set(chunk.split()) <= words for chunk in chunks)  # every piece is a whole word
    if len(chunks) > 1:
        # The last chunk adds at least min_size characters beyond the overlap.
        assert len(chunks[-1]) - 60 >= 80 - 12  # within one word of the target
    # Nothing is lost: the first and last words are in the chunks.
    assert chunks[0].split()[0] == text.split()[0] and chunks[-1].split()[-1] == text.split()[-1]


def test_short_tail_is_balanced_with_the_chunk_before_it():
    words = _words(200).split()
    text = ""
    while len(text) < 330:  # a plain cut at 300 would leave a tail of ~30 new characters
        text = f"{text} {words.pop(0)}".strip()
    chunks = split_text(text, chunk_size=300, overlap=60, min_size=100)
    assert len(chunks) == 2
    assert all(150 <= len(c) <= 300 for c in chunks)  # about (330 + 60) / 2 each


def test_short_text_stays_one_chunk_and_whitespace_is_collapsed():
    assert split_text("  one\n\n two\tthree  ") == ["one two three"]
    assert split_text("   ") == []


def test_unreachable_minimum_is_capped_not_an_error():
    chunks = split_text(_words(200), chunk_size=100, overlap=20, min_size=500)
    assert chunks and all(len(c) <= 100 for c in chunks)


def test_a_word_longer_than_half_a_chunk_is_cut_hard():
    chunks = split_text("x" * 250, chunk_size=100, overlap=10, min_size=20)
    assert all(len(c) <= 100 for c in chunks) and "".join(chunks).count("x") >= 250


def test_noise_chunks_are_recognised():
    assert not has_enough_text("12")
    assert not has_enough_text("- • -")
    assert has_enough_text("Yes, 20 days")


def test_short_chunks_join_neighbours_only_on_the_same_page_and_section():
    text = {"source_type": "text", "page": 1, "section": "Leave"}
    chunks = [
        ("Annual leave is twenty days.", dict(text)),
        ("Ask your lead.", dict(text)),
        ("Other section.", {**text, "section": "Travel"}),
        ("Next page.", {**text, "page": 2}),
        ("Chart: sales up", {"source_type": "ocr", "page": 2}),
        ("More text.", {**text, "page": 2}),
    ]
    merged = merge_short_chunks(chunks, max_size=1000, min_size=200)
    assert [piece for piece, _ in merged] == [
        "Annual leave is twenty days. Ask your lead.",
        "Other section.",
        "Next page.",
        "Chart: sales up",  # OCR is never joined with text
        "More text.",
    ]


def test_joining_never_exceeds_the_maximum():
    meta = {"source_type": "text", "page": 1}
    chunks = [("a" * 950, dict(meta)), ("b" * 60, dict(meta))]
    assert merge_short_chunks(chunks, max_size=1000, min_size=200) == chunks


def test_chunks_from_segments_applies_the_join(monkeypatch):
    monkeypatch.setattr(settings, "CHUNK_MIN_SIZE", 200)
    segments = [Segment("text", "First part.", 1, section="S"), Segment("text", "Second part.", 1, section="S")]
    assert [piece for piece, _ in chunks_from_segments(segments)] == ["First part. Second part."]


# ------------------------------------------------------------------ OCR embedding label

def test_ocr_chunks_are_labelled_as_image_text_for_the_embedding():
    result = build_embedding_text("Upload API ClamAV scan", "diagram.png", None, source_type="ocr")
    assert result == (
        "Document: diagram.png | Source: image (picture, screenshot or diagram)\n"
        "Text read from the image by OCR:\nUpload API ClamAV scan"
    )
    assert build_embedding_text("Body.", "notes.txt", None) == "Document: notes.txt\nBody."
