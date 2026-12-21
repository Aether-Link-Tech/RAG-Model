"""Adaptive multi-engine OCR with layout awareness (shared by the backend and the OCR service).

Public API:
    run(image, lang="eng", engine="auto") -> OCRResult
    render(result, fmt)  # "plain" (" - " joined, legacy), "markdown", "lines"
    to_blocks(result)    # structured blocks with type, text, bbox, engine, quality
"""
from .formatter import render, to_blocks, to_markdown, to_plain
from .pipeline import available, run
from .types import Block, Line, OCRResult, Word

__all__ = ["run", "available", "render", "to_blocks", "to_markdown", "to_plain", "OCRResult", "Block", "Line", "Word"]
