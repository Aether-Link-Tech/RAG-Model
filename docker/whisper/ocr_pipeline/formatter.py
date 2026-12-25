"""Output formats. `plain` keeps the existing " - " line joining (backward compatible)."""
from __future__ import annotations

from .structure import dehyphenate
from .types import Block, OCRResult


def _lines(block: Block) -> list[str]:
    if block.kind == "list":
        return list(block.items)
    if block.kind == "table":
        return [" | ".join(r) for r in block.rows]
    return [l.text for l in block.lines if l.text.strip()]


def to_plain(result: OCRResult, sep: str = " - ") -> str:
    return sep.join(line for b in result.blocks for line in _lines(b))


def to_markdown(result: OCRResult) -> str:
    parts: list[str] = []
    for b in result.blocks:
        if b.kind == "heading":
            parts.append("## " + " ".join(_lines(b)))
        elif b.kind == "list":
            if b.ordered:
                parts.append("\n".join(b.items))
            else:
                parts.append("\n".join(f"- {i}" for i in b.items))
        elif b.kind == "table" and b.rows:
            width = max(len(r) for r in b.rows)
            rows = [r + [""] * (width - len(r)) for r in b.rows]
            md = ["| " + " | ".join(c.replace("|", "/") for c in rows[0]) + " |", "|" + "---|" * width]
            md += ["| " + " | ".join(c.replace("|", "/") for c in r) + " |" for r in rows[1:]]
            parts.append("\n".join(md))
        else:
            text = dehyphenate(_lines(b))
            if text:
                parts.append(text)
    return "\n\n".join(parts)


def to_blocks(result: OCRResult) -> list[dict]:
    return [b.as_dict(result.scale) for b in result.blocks]


def render(result: OCRResult, fmt: str) -> str:
    if fmt == "markdown":
        return to_markdown(result)
    if fmt == "lines":
        return "\n".join(line for b in result.blocks for line in _lines(b))
    return to_plain(result)
