"""Character-based chunker of the upload pipeline (FR-016).

Limits:
- CHUNK_SIZE is the hard maximum length of a chunk.
- CHUNK_OVERLAP characters are repeated at the start of the next chunk.
- CHUNK_MIN_SIZE is the minimum amount of new text a chunk adds: when a normal cut would
  leave a shorter tail, the last two chunks share the remaining text evenly instead.
Cuts fall on spaces, so words are never split, unless a single "word" is longer than half a
chunk (for example a long URL or text without spaces).
"""
from backend.app.core.config import settings


def readable_chars(text: str) -> int:
    """Letters and digits in the text."""
    return sum(1 for character in text if character.isalnum())


def has_enough_text(text: str) -> bool:
    """False for noise chunks such as a lone page number or stray symbols."""
    return readable_chars(text) >= settings.CHUNK_MIN_READABLE_CHARS


def _cut_end(text: str, start: int, target: int) -> int:
    """End of the chunk at or before target, on a space when one is in the second half."""
    if target >= len(text) or text[target] == " " or text[target - 1] == " ":
        return target
    space = text.rfind(" ", start + (target - start) // 2, target)
    return space if space > start else target


def _next_start(text: str, position: int, end: int) -> int:
    """Start of the next chunk at or after position, at the beginning of a word."""
    if position <= 0 or text[position - 1] == " ":
        return max(position, 0)
    space = text.find(" ", position, end)
    return space + 1 if space != -1 else position


def split_text(
    text: str,
    chunk_size: int | None = None,
    overlap: int | None = None,
    min_size: int | None = None,
) -> list[str]:
    size = chunk_size or settings.CHUNK_SIZE
    gap = overlap if overlap is not None else settings.CHUNK_OVERLAP
    minimum = min_size if min_size is not None else settings.CHUNK_MIN_SIZE
    cleaned = " ".join(text.split())
    if not cleaned:
        return []
    if size <= 0:
        raise ValueError("chunk_size must be positive")
    if gap < 0 or gap >= size:
        raise ValueError("chunk overlap must be smaller than chunk_size")
    # Keep the minimum reachable: two balanced chunks must each fit in chunk_size.
    minimum = max(0, min(minimum, size - gap))

    chunks: list[str] = []
    start = 0
    length = len(cleaned)
    while start < length:
        remaining = length - start
        if remaining <= size:
            chunks.append(cleaned[start:].strip())
            break
        if remaining - size < minimum:
            # A normal cut would leave a tail with less than `minimum` new characters:
            # split what is left into two chunks of about the same length instead.
            target = start + (remaining + gap + 1) // 2
        else:
            target = start + size
        end = _cut_end(cleaned, start, target)
        chunks.append(cleaned[start:end].strip())
        following = _next_start(cleaned, end - gap, end) if gap else end
        start = following if following > start else end
    return [chunk for chunk in chunks if chunk]
