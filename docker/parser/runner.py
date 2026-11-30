# pyright: reportMissingImports=false
"""Sandboxed document parser entrypoint (FR-067 / AL-163).

Executed inside an isolated Docker container with no network access,
read-only rootfs, and non-root user. Reads the mounted input file and
outputs extracted text or structured layout JSON to stdout.
"""
from __future__ import annotations

import importlib
import json
import math
import os
import re
import sys
from pathlib import Path


def extract_txt(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def extract_pdf(path: Path) -> str:
    try:
        from PyPDF2 import PdfReader  # type: ignore
    except ImportError:
        try:
            pypdf_mod = importlib.import_module("pypdf")
            PdfReader = getattr(pypdf_mod, "PdfReader")
        except ImportError as exc:
            raise RuntimeError("PDF parsing library not available") from exc

    reader = PdfReader(str(path))
    pages = [page.extract_text() or "" for page in reader.pages]
    return "\n".join(pages)


def extract_docx(path: Path) -> str:
    import docx  # type: ignore

    document = docx.Document(str(path))
    return "\n".join(paragraph.text for paragraph in document.paragraphs)


# --- Layout mode (FR-058 / AL-236) ---------------------------------------------------
# PARSER_MODE=layout returns JSON with text blocks and embedded images in reading order.
# PARSER_MODE=structure returns text blocks and heading metadata without image payloads:
#   {"version": 1, "pages": [{"page": 1, "blocks": [{"type": "text", "bbox": [...], "text": "...",
#                                                     "section": "...", "parent_heading": "..."},
#                                                   {"type": "image", "bbox": [...], "image": 0}]}],
#    "images": [{"index": 0, "page": 1, "bbox": [...], "ext": "png", "width": 640, "height": 480,
#                "data": "<base64>"}],
#    "skipped_images": 0}
# Structure mode omits image blocks and returns an empty images list.
# Images travel back in the JSON (base64) so the sandbox keeps --network none, --read-only
# and no writable host mount. Caps keep the output bounded.
MAX_IMAGES = 40
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024
MIN_IMAGE_SIDE = 24  # icons and bullets carry no text worth OCR
OCR_IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "gif", "bmp", "tiff", "tif", "webp"}


class _ImageCollector:
    def __init__(self) -> None:
        self.images: list[dict] = []
        self.total = 0
        self.skipped = 0

    def add(self, data: bytes, ext: str, page, bbox, width, height):
        import base64

        ext = (ext or "").lower().lstrip(".")
        too_small = width is not None and height is not None and min(width, height) < MIN_IMAGE_SIDE
        if (
            ext not in OCR_IMAGE_EXTENSIONS
            or too_small
            or len(data) > MAX_IMAGE_BYTES
            or len(self.images) >= MAX_IMAGES
            or self.total + len(data) > MAX_TOTAL_IMAGE_BYTES
        ):
            self.skipped += 1
            return None
        index = len(self.images)
        self.total += len(data)
        self.images.append({
            "index": index, "page": page, "bbox": bbox, "ext": "jpg" if ext == "jpeg" else ext,
            "width": width, "height": height, "data": base64.b64encode(data).decode("ascii"),
        })
        return index


def _bbox(values) -> list[float]:
    return [round(float(v), 1) for v in values]


def _pdf_outline_events(doc) -> dict:
    """Return positioned outline headings, omitting pages with ambiguous anchors."""
    events_by_page = {}
    heading_stack = []

    for entry in doc.get_toc(simple=False):
        if not isinstance(entry, (list, tuple)) or len(entry) < 3:
            continue
        try:
            level = int(entry[0])
            page_number = int(entry[2])
        except (TypeError, ValueError):
            continue
        title = str(entry[1]).strip()
        if level < 1 or page_number < 1 or not title:
            continue

        while heading_stack and heading_stack[-1][0] >= level:
            heading_stack.pop()
        parent_heading = " > ".join(item[1] for item in heading_stack)
        heading_stack.append((level, title))

        destination = entry[3] if len(entry) > 3 and isinstance(entry[3], dict) else {}
        destination_page = destination.get("page")
        page_index = destination_page if isinstance(destination_page, int) else page_number - 1
        if page_index < 0 or page_index >= len(doc):
            continue
        point = destination.get("to")
        y = getattr(point, "y", None)
        try:
            y = float(y)
        except (TypeError, ValueError):
            y = None
        if y is not None and not math.isfinite(y):
            y = None
        events_by_page.setdefault(page_index, []).append((y, title, parent_heading))

    for page_index, events in list(events_by_page.items()):
        positions = [event[0] for event in events]
        if len(events) == 1:
            if positions[0] is None:
                events_by_page[page_index] = [(0.0, events[0][1], events[0][2])]
        elif any(position is None for position in positions) or len(set(positions)) != len(positions):
            events_by_page[page_index] = None
        else:
            events.sort(key=lambda event: event[0])
    return events_by_page


def layout_pdf(path: Path, include_images: bool = True) -> dict:
    import fitz  # type: ignore  # PyMuPDF

    collector = _ImageCollector()
    pages = []
    with fitz.open(str(path)) as doc:
        outline_events = _pdf_outline_events(doc)
        active_heading = (None, None)
        for number, page in enumerate(doc, start=1):
            blocks = []
            page_events = outline_events.get(number - 1, [])
            if page_events is None:
                active_heading = (None, None)
                page_events = []
            event_index = 0
            text_flags = fitz.TEXTFLAGS_DICT
            if not include_images:
                text_flags &= ~fitz.TEXT_PRESERVE_IMAGES
            for block in page.get_text("dict", flags=text_flags)["blocks"]:
                if block.get("type") == 0:
                    text = "\n".join(
                        "".join(span["text"] for span in line["spans"]) for line in block.get("lines", [])
                    ).strip()
                    if text:
                        blocks.append({"type": "text", "bbox": _bbox(block["bbox"]), "text": text})
                elif include_images and block.get("type") == 1 and block.get("image"):
                    bbox = _bbox(block["bbox"])
                    index = collector.add(block["image"], block.get("ext", ""), number, bbox,
                                          block.get("width"), block.get("height"))
                    if index is not None:
                        blocks.append({"type": "image", "bbox": bbox, "image": index})
            blocks.sort(key=lambda b: (b["bbox"][1], b["bbox"][0]))  # top-to-bottom, left-to-right
            for block in blocks:
                top = block["bbox"][1]
                while event_index < len(page_events) and page_events[event_index][0] <= top:
                    _, section, parent_heading = page_events[event_index]
                    active_heading = (section, parent_heading or None)
                    event_index += 1
                section, parent_heading = active_heading
                if section:
                    block["section"] = section
                if parent_heading:
                    block["parent_heading"] = parent_heading
            while event_index < len(page_events):
                _, section, parent_heading = page_events[event_index]
                active_heading = (section, parent_heading or None)
                event_index += 1
            pages.append({"page": number, "blocks": blocks})
    return {"version": 1, "pages": pages, "images": collector.images, "skipped_images": collector.skipped}


def _image_size(data: bytes):
    try:
        import fitz  # type: ignore

        pix = fitz.Pixmap(data)
        return pix.width, pix.height
    except Exception:
        return None, None


MAX_SECTION_CHARS = 300


def _docx_heading_level(paragraph) -> int | None:
    style = paragraph.style
    while style is not None:
        for value in (getattr(style, "style_id", ""), getattr(style, "name", "")):
            normalized = str(value).strip()
            if normalized.lower() == "title":
                return 0
            match = re.fullmatch(r"heading\s*([1-9]\d*)", normalized, re.IGNORECASE)
            if match:
                return int(match.group(1))
        style = style.base_style
    return None


def layout_docx(path: Path, include_images: bool = True) -> dict:
    import docx  # type: ignore

    document = docx.Document(str(path))
    collector = _ImageCollector()
    blocks = []
    heading_stack = []
    if include_images:
        from docx.oxml.ns import qn  # type: ignore

    for paragraph in document.paragraphs:  # body order; DOCX has no fixed pages or coordinates
        text = paragraph.text.strip()
        if text:
            level = _docx_heading_level(paragraph)
            if level is not None:
                while heading_stack and heading_stack[-1][0] >= level:
                    heading_stack.pop()
                parent_heading = " > ".join(item[1] for item in heading_stack)
                heading_stack.append((level, text[-MAX_SECTION_CHARS:]))
                section = heading_stack[-1][1]
                heading = True
            elif heading_stack:
                section = heading_stack[-1][1]
                parent_heading = " > ".join(item[1] for item in heading_stack[:-1])
                heading = False
            else:
                section = parent_heading = ""
                heading = False
            block = {"type": "text", "bbox": None, "text": text}
            if section:
                block["section"] = section
            if parent_heading:
                block["parent_heading"] = parent_heading
            if heading:
                block["heading"] = True
            blocks.append(block)
        if include_images:
            for blip in paragraph._p.iter(qn("a:blip")):
                part = document.part.related_parts.get(blip.get(qn("r:embed")))
                if part is None:
                    continue
                ext = part.content_type.split("/")[-1]
                width, height = _image_size(part.blob)
                index = collector.add(part.blob, ext, None, None, width, height)
                if index is not None:
                    image_block = {"type": "image", "bbox": None, "image": index}
                    if heading_stack:
                        image_block["section"] = heading_stack[-1][1]
                        parent_heading = " > ".join(item[1] for item in heading_stack[:-1])
                        if parent_heading:
                            image_block["parent_heading"] = parent_heading
                    blocks.append(image_block)
    return {"version": 1, "pages": [{"page": None, "blocks": blocks}], "images": collector.images,
            "skipped_images": collector.skipped}


def layout_txt(path: Path) -> dict:
    text = extract_txt(path).strip()
    blocks = [{"type": "text", "bbox": None, "text": text}] if text else []
    return {"version": 1, "pages": [{"page": 1, "blocks": blocks}], "images": [], "skipped_images": 0}


def extract_layout(path: Path, mime_type: str = "", include_images: bool = True) -> dict:
    suffix = path.suffix.lower()
    if mime_type == "application/pdf" or suffix == ".pdf":
        return layout_pdf(path, include_images=include_images)
    if suffix == ".docx" or mime_type.endswith("wordprocessingml.document"):
        return layout_docx(path, include_images=include_images)
    if mime_type == "text/plain" or suffix == ".txt":
        return layout_txt(path)
    raise ValueError(f"Unsupported document type: suffix={suffix}, mime={mime_type}")


MAX_STDIN_BYTES = 30 * 1024 * 1024  # above the 25 MB upload limit
STDIN_SUFFIXES = {".txt", ".pdf", ".docx"}


def _read_stdin_to_tmp(suffix: str) -> Path | None:
    """Stdin mode: copy the streamed document into the tmpfs scratch area."""
    if suffix not in STDIN_SUFFIXES:
        sys.stderr.write(f"Unsupported document type: suffix={suffix}\n")
        return None
    data = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
    if len(data) > MAX_STDIN_BYTES:
        sys.stderr.write("Input exceeds maximum size\n")
        return None
    target = Path("/tmp") / f"input{suffix}"
    target.write_bytes(data)
    return target


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: runner.py <file_path|-> [mime_type] [suffix]\n")
        return 1

    mime_type = sys.argv[2] if len(sys.argv) > 2 else ""
    if sys.argv[1] == "-":
        suffix = (sys.argv[3] if len(sys.argv) > 3 else "").lower()
        streamed = _read_stdin_to_tmp(suffix)
        if streamed is None:
            return 2 if suffix not in STDIN_SUFFIXES else 1
        file_path = streamed
    else:
        file_path = Path(sys.argv[1])

    if not file_path.exists() or not file_path.is_file():
        sys.stderr.write(f"File not found: {file_path}\n")
        return 1

    suffix = file_path.suffix.lower()

    parser_mode = os.environ.get("PARSER_MODE", "text")
    if parser_mode in ("layout", "structure"):
        try:
            if suffix not in STDIN_SUFFIXES:
                sys.stderr.write(f"Unsupported document type: suffix={suffix}, mime={mime_type}\n")
                return 2
            json.dump(extract_layout(file_path, mime_type, include_images=parser_mode == "layout"), sys.stdout)
            sys.stdout.flush()
            return 0
        except Exception as exc:
            sys.stderr.write(f"Extraction failed: {type(exc).__name__}: {exc}\n")
            return 1

    try:
        if mime_type == "text/plain" or suffix == ".txt":
            text = extract_txt(file_path)
        elif mime_type == "application/pdf" or suffix == ".pdf":
            text = extract_pdf(file_path)
        elif (
            mime_type
            == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            or suffix == ".docx"
        ):
            text = extract_docx(file_path)
        else:
            sys.stderr.write(f"Unsupported document type: suffix={suffix}, mime={mime_type}\n")
            return 2

        # Emit extracted text cleanly to stdout
        sys.stdout.write(text)
        sys.stdout.flush()
        return 0
    except Exception as exc:
        sys.stderr.write(f"Extraction failed: {type(exc).__name__}: {exc}\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
