"""Render the documentation images from their text sources.

    python docs/tools/render_docs.py            # everything
    python docs/tools/render_docs.py slides     # only docs/presentation/src/*.html
    python docs/tools/render_docs.py diagrams   # only the Mermaid sources listed in DIAGRAMS

Slides:   docs/presentation/src/NN_name.html  ->  docs/presentation/NN_name.png (1920x1080)
Diagrams: docs/<path>.mmd                     ->  docs/<path>.png

Needs Google Chrome or Microsoft Edge, and Pillow for trimming diagrams. Diagrams load mermaid.js from the jsDelivr CDN at render time,
so an internet connection is needed for them. Edit the .html / .mmd file, then re-run this script.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DOCS = Path(__file__).resolve().parents[1]

# Mermaid source -> canvas (width, height). The image is trimmed to the drawing afterwards, so the
# canvas only needs to be big enough; the width also sets how wide the diagram is drawn.
DIAGRAMS: dict[str, tuple[int, int]] = {
    "erd/01_ERD_database.mmd": (2600, 4200),
    "dfd/02_DFD_level0_context.mmd": (1900, 1600),
    "dfd/03_DFD_level1_processes.mmd": (2200, 3000),
    "dfd/04_DFD_level2_document_processing.mmd": (2600, 1600),
    "dfd/05_DFD_level2_question_answering.mmd": (2600, 1600),
    "ai_pipeline.mmd": (1800, 3000),
}

BROWSERS = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    "google-chrome", "chromium", "chromium-browser", "microsoft-edge",
]

MERMAID_PAGE = """<!DOCTYPE html><html><head><meta charset="utf-8">
<style>html,body{{margin:0;background:#ffffff;}} .wrap{{padding:28px;}} .mermaid{{width:100%;}}</style>
<script src="https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js"
  integrity="sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2" crossorigin="anonymous"></script></head>
<body><div class="wrap"><pre class="mermaid">
{source}
</pre></div>
<script>mermaid.initialize({{startOnLoad:true, theme:"default", securityLevel:"strict",
  themeVariables:{{fontFamily:"Segoe UI, sans-serif", fontSize:"18px"}},
  flowchart:{{useMaxWidth:true, htmlLabels:true}}, er:{{useMaxWidth:true}}}});</script>
</body></html>"""


def find_browser() -> str:
    for candidate in BROWSERS:
        if os.path.isfile(candidate) or shutil.which(candidate):
            return candidate
    sys.exit("Chrome or Edge not found; edit BROWSERS in docs/tools/render_docs.py")


def screenshot(browser: str, page: Path, out: Path, width: int, height: int) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as profile:
        subprocess.run(
            [browser, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--user-data-dir={profile}",
             f"--window-size={width},{height}", "--virtual-time-budget=15000",
             f"--screenshot={out}", page.as_uri()],
            check=True, capture_output=True, timeout=120,
        )
    print(f"wrote {out.relative_to(DOCS.parent)}")


def render_slides(browser: str) -> None:
    for html in sorted((DOCS / "presentation" / "src").glob("[0-9]*.html")):
        screenshot(browser, html, DOCS / "presentation" / f"{html.stem}.png", 1920, 1080)


def render_diagrams(browser: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        for rel, (width, height) in DIAGRAMS.items():
            source = (DOCS / rel).read_text(encoding="utf-8")
            page = Path(tmp) / (Path(rel).stem + ".html")
            page.write_text(MERMAID_PAGE.format(source=source), encoding="utf-8")
            out = (DOCS / rel).with_suffix(".png")
            screenshot(browser, page, out, width, height)
            trim(out)


def trim(png: Path, margin: int = 30) -> None:
    """Crop the white canvas around a diagram (needs Pillow)."""
    from PIL import Image, ImageChops

    img = Image.open(png).convert("RGB")
    box = ImageChops.difference(img, Image.new("RGB", img.size, (255, 255, 255))).getbbox()
    if box:
        l, t, r, b = box
        img.crop((max(0, l - margin), max(0, t - margin), min(img.width, r + margin),
                  min(img.height, b + margin))).save(png, optimize=True)


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    exe = find_browser()
    if what in ("all", "slides"):
        render_slides(exe)
    if what in ("all", "diagrams"):
        render_diagrams(exe)
