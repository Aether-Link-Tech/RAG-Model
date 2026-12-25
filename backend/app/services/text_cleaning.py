"""Normalize and clean extracted document text before it is chunked (FR-015).

Parsers and OCR leave noise that wastes chunk space and hurts keyword and semantic search:
dot leaders from tables of contents, long runs of the same symbol, separator lines, invisible
characters, odd space characters, ligatures and words split across lines. Cleaning keeps
words, numbers, punctuation and paragraph breaks.
"""
from __future__ import annotations

import re
import unicodedata

# Invisible characters that carry no meaning in extracted text: zero-width space, word joiner,
# byte order mark and soft hyphen. ZWJ / ZWNJ are kept: Persian, Arabic and emoji need them.
_INVISIBLE = {"​", "⁠", "﻿", "­"}
# Ligatures some PDFs use in their text layer ("ﬁle" must match "file").
_LIGATURES = {ch: unicodedata.normalize("NFKC", ch) for ch in "ﬀﬁﬂﬃﬄﬅﬆ"}

# A word split across two lines: "infor-\nmation" -> "information" (lowercase on both sides,
# so "Covid-\n19" and "self-\nService" keep their hyphen).
_HYPHENATED_BREAK = re.compile(r"(?<=[a-zà-ÿ])-\n(?=[a-zà-ÿ])")
# Dot leaders: "Introduction ........ 5" or ". . . . ." -> "Introduction ... 5"
_DOT_LEADER = re.compile(r"[ ]*(?:[.·][ ]*){4,}")
_REPEATED_ELLIPSIS = re.compile(r"…{2,}")
# Any other symbol repeated 4+ times ("!!!!!!", "------", "=====", "*****") -> 3 of it.
_REPEATED_SYMBOL = re.compile(r"([^\w\s])\1{3,}")
_REPEATED_UNDERSCORE = re.compile(r"_{4,}")  # form blanks "Name: ________"
_REPEATED_SPACES = re.compile(r" {2,}")
_EXCESS_NEWLINES = re.compile(r"\n{3,}")


def _decode(text: str | bytes) -> str:
    if isinstance(text, bytes):
        try:
            return text.decode("utf-8")
        except UnicodeDecodeError:
            import chardet

            encoding = chardet.detect(text).get("encoding")
            if not encoding:
                raise ValueError("Unable to detect text byte encoding.")
            try:
                return text.decode(encoding)
            except (LookupError, UnicodeDecodeError) as exc:
                raise ValueError("Unable to decode text bytes.") from exc
    if not isinstance(text, str):
        raise TypeError("text must be str or bytes")
    return text


def _keep(character: str) -> bool:
    if character == "\n":
        return True
    if character == "�" or character in _INVISIBLE:
        return False
    return unicodedata.category(character) not in {"Cc", "Cs"}


def _has_word_character(line: str) -> bool:
    return any(character.isalnum() for character in line)


def clean_text(text: str | bytes) -> str:
    """Clean extracted text while preserving words, punctuation, and paragraphs."""
    text = _decode(text)
    text = unicodedata.normalize("NFC", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\t", " ")
    text = "".join(
        _LIGATURES.get(character)
        or (" " if character != " " and unicodedata.category(character) == "Zs" else character)
        for character in text
        if _keep(character)
    )
    text = _HYPHENATED_BREAK.sub("", text)
    text = _DOT_LEADER.sub(" ... ", text)
    text = _REPEATED_ELLIPSIS.sub("…", text)
    text = _REPEATED_SYMBOL.sub(r"\1\1\1", text)
    text = _REPEATED_UNDERSCORE.sub("___", text)

    lines: list[str] = []
    for line in text.split("\n"):
        line = _REPEATED_SPACES.sub(" ", line).strip()
        if line and not _has_word_character(line):
            continue  # separator lines and stray symbols ("---", "***", "|  |", "•")
        lines.append(line)
    text = _EXCESS_NEWLINES.sub("\n\n", "\n".join(lines))
    text = text.strip()
    text.encode("utf-8")
    return text
