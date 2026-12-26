"""Recognition-quality score that does not rely only on engine confidence.

Engine confidences are often high on garbage (decorations read as letters). The score blends:
- engine confidence (0..1)
- lexical plausibility: share of tokens that look like real words/numbers in their script
- symbol ratio: share of characters that are neither letters, digits nor common punctuation
- fragment ratio: share of 1-character tokens that are not legitimate single characters
Script-aware: Arabic/other non-Latin letters are accepted as letters; the vowel heuristic is
only applied to Latin-alphabet tokens.
"""
from __future__ import annotations

import os
import re
import unicodedata

W_CONF = float(os.getenv("OCR_Q_W_CONF", "0.25"))
W_PLAUSIBLE = float(os.getenv("OCR_Q_W_PLAUSIBLE", "0.45"))
W_SYMBOL = float(os.getenv("OCR_Q_W_SYMBOL", "0.15"))
W_FRAGMENT = float(os.getenv("OCR_Q_W_FRAGMENT", "0.15"))

_PUNCT = set(".,;:!?'\"()[]{}-–—/&%$€£#@+*=<>’‘“”•·|_")
_SINGLE_OK = set("aAI&+=-–—•·|/0123456789@#%$€£xX")
_LATIN_VOWELS = set("aeiouyAEIOUYàáâäèéêëìíîïòóôöùúûüÀÁÂÄÈÉÊËÌÍÎÏÒÓÔÖÙÚÛÜ")
_CONSONANT_RUN = re.compile(r"[b-df-hj-np-tv-xzB-DF-HJ-NP-TV-XZ]{5,}")
_INNER_CAPS = re.compile(r"[a-z][A-Z]")
_LEADING_MULTI_CAPS = re.compile(r"^[A-Z]{2,}[a-z]")
_RARE_ALLCAPS_CLUSTER = re.compile(r"[BCDFGHJKLMNPQRSTVWXYZ]{4,}|[AEIOU]{3,}")


def _is_latin_letter(ch: str) -> bool:
    return ch.isalpha() and "LATIN" in unicodedata.name(ch, "")


def token_plausible(token: str) -> bool:
    core = token.strip("".join(_PUNCT))
    if not core:
        return token in _SINGLE_OK
    if len(core) == 1:
        return core in _SINGLE_OK or core.isdigit()
    letters = [c for c in core if c.isalpha()]
    digits = [c for c in core if c.isdigit()]
    others = [c for c in core if not (c.isalnum() or c in _PUNCT)]
    if others:
        return False
    if digits and not letters:
        return True  # numbers, dates, prices, codes
    if letters and digits:
        # codes like SFWE343, 2nd, 10am are fine; random mixes of many switches are not
        switches = sum(1 for a, b in zip(core, core[1:]) if a.isdigit() != b.isdigit())
        return switches <= 2
    latin = [c for c in letters if _is_latin_letter(c)]
    if latin and len(latin) == len(letters):
        word = "".join(latin)
        if len(word) >= 4 and not any(c in _LATIN_VOWELS for c in word):
            return False
        if _CONSONANT_RUN.search(word):
            return False
        if _LEADING_MULTI_CAPS.match(core) and not re.fullmatch(r"[A-Z]{2,5}s", core):
            return False
        if _INNER_CAPS.search(core) and not core.isupper():
            return False
        if core.isupper() and len(word) >= 7 and _RARE_ALLCAPS_CLUSTER.search(word):
            return False
    return True


def text_quality(tokens: list[str], confidences: list[float]) -> float:
    tokens = [t for t in tokens if t]
    if not tokens:
        return 0.0
    chars = "".join(tokens)
    conf = (sum(confidences) / len(confidences) / 100.0) if confidences else 0.5
    conf = max(0.0, min(1.0, conf))
    plausible = sum(token_plausible(t) for t in tokens) / len(tokens)
    symbols = sum(1 for c in chars if not (c.isalnum() or c in _PUNCT)) / max(1, len(chars))
    fragments = sum(1 for t in tokens if len(t) == 1 and t not in _SINGLE_OK) / len(tokens)
    # Weight confidence by plausibility so high-confidence garbage still scores low.
    effective_conf = conf * (0.25 + 0.75 * plausible)
    score = W_CONF * effective_conf + W_PLAUSIBLE * plausible + W_SYMBOL * (1 - symbols) + W_FRAGMENT * (1 - fragments)
    return max(0.0, min(1.0, score))


# Handwriting check (AL-426, from the AL-425 spike): the quality score above rates Tesseract's
# garbage on handwriting as fine (0.73-0.90), but Tesseract's own word confidence does not lie.
# On 40 handwritten photos the page's mean word confidence never went above 64 (median 33); on
# printed pages the median was 95. A page that matches goes straight to RapidOCR, whole page.
HW_MAX_MEAN_CONF = float(os.getenv("OCR_HANDWRITING_MAX_CONF", "65"))
HW_MIN_LOW_SHARE = float(os.getenv("OCR_HANDWRITING_MIN_LOW_SHARE", "0.3"))
HW_LOW_CONF = 60.0
HW_MIN_WORDS = int(os.getenv("OCR_HANDWRITING_MIN_WORDS", "5"))


def looks_handwritten(confidences: list[float]) -> bool:
    """True when Tesseract could not read the page with confidence, as on handwriting.

    Needs at least HW_MIN_WORDS words, a mean confidence under HW_MAX_MEAN_CONF and at least
    HW_MIN_LOW_SHARE of the words under 60. Costs nothing: it reuses the page pass's words.
    """
    confs = [c for c in confidences if c >= 0]
    if len(confs) < HW_MIN_WORDS:
        return False
    mean = sum(confs) / len(confs)
    low_share = sum(c < HW_LOW_CONF for c in confs) / len(confs)
    return mean < HW_MAX_MEAN_CONF and low_share >= HW_MIN_LOW_SHARE


def lines_quality(lines) -> float:
    words = [w for l in lines for w in l.words if w.text]
    return text_quality([w.text for w in words], [w.conf for w in words if w.conf >= 0])
