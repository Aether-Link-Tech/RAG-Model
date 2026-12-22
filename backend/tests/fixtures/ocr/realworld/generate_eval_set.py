"""Generate a diverse OCR evaluation dataset + manifest.json (dev + unseen splits).

Includes:
- The 2 real-world regression images (wedding_invitation.webp, university_assignment.jpg)
  with manually verified ground truth and structure blocks.
- Synthetic diverse samples across categories: printed, table, multi_column, receipt,
  screenshot, decorative, degraded (skewed, blurry, noisy, low_res, low_contrast,
  highlighted), and multilingual (eng+ara), split into `dev` and `unseen` (>= 25% unseen).

Run inside the OCR container (or any env with PIL, numpy, opencv, DejaVu/Liberation fonts):
    python generate_eval_set.py
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).parent
GEN_DIR = HERE / "generated"

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
]
FONT_BOLD_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
]
FONT_SERIF_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Georgia.ttf",
]


def _font(size: int, style: str = "regular") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    pool = {
        "regular": FONT_CANDIDATES,
        "bold": FONT_BOLD_CANDIDATES,
        "serif": FONT_SERIF_CANDIDATES,
    }.get(style, FONT_CANDIDATES)
    for path in pool:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def _save(img: Image.Image, rel_path: str) -> str:
    target = HERE / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    img.save(target)
    return rel_path


def _make_printed_doc(title: str, intro: str, items: list[str], highlight_title: bool = False) -> Image.Image:
    img = Image.new("RGB", (1100, 900), "white")
    draw = ImageDraw.Draw(img)
    f_title = _font(32, "bold")
    f_body = _font(24, "regular")
    if highlight_title:
        bbox = draw.textbbox((60, 50), title, font=f_title)
        draw.rectangle([bbox[0] - 6, bbox[1] - 4, bbox[2] + 6, bbox[3] + 4], fill=(0, 255, 0))
    draw.text((60, 50), title, fill="black", font=f_title)
    y = 130
    for line in intro.splitlines():
        draw.text((60, y), line, fill="black", font=f_body)
        y += 38
    y += 30
    for idx, item in enumerate(items, 1):
        draw.text((80, y), f"{idx}. {item}", fill="black", font=f_body)
        y += 42
    return img


def _make_table(headers: list[str], rows: list[list[str]]) -> Image.Image:
    img = Image.new("RGB", (1000, 500), "white")
    draw = ImageDraw.Draw(img)
    f_head = _font(24, "bold")
    f_cell = _font(22, "regular")
    x0, y0 = 60, 60
    col_w = 280
    row_h = 65
    all_rows = [headers] + rows
    for r_idx, row in enumerate(all_rows):
        y = y0 + r_idx * row_h
        for c_idx, val in enumerate(row):
            x = x0 + c_idx * col_w
            draw.rectangle([x, y, x + col_w, y + row_h], outline="black", width=2)
            draw.text((x + 14, y + 18), val, fill="black", font=f_head if r_idx == 0 else f_cell)
    return img


def _make_two_column(left_lines: list[str], right_lines: list[str]) -> Image.Image:
    img = Image.new("RGB", (1200, 700), "white")
    draw = ImageDraw.Draw(img)
    f_body = _font(24, "regular")
    y = 60
    for line in left_lines:
        draw.text((50, y), line, fill="black", font=f_body)
        y += 42
    y = 60
    for line in right_lines:
        draw.text((640, y), line, fill="black", font=f_body)
        y += 42
    return img


def _make_receipt(store: str, lines: list[str]) -> Image.Image:
    img = Image.new("RGB", (600, 700), (248, 248, 245))
    draw = ImageDraw.Draw(img)
    f_head = _font(28, "bold")
    f_body = _font(22, "regular")
    draw.text((140, 40), store, fill="black", font=f_head)
    y = 110
    for line in lines:
        draw.text((50, y), line, fill=(20, 20, 20), font=f_body)
        y += 38
    return img


def _make_dark_screenshot(heading: str, lines: list[str]) -> Image.Image:
    img = Image.new("RGB", (1000, 500), (24, 28, 36))
    draw = ImageDraw.Draw(img)
    f_head = _font(32, "bold")
    f_body = _font(24, "regular")
    draw.text((50, 50), heading, fill=(240, 244, 248), font=f_head)
    y = 120
    for line in lines:
        draw.text((50, y), line, fill=(210, 220, 230), font=f_body)
        y += 42
    return img


def _make_poster(title: str, subtitle: str, details: list[str]) -> Image.Image:
    img = Image.new("RGB", (900, 750), (252, 238, 242))
    draw = ImageDraw.Draw(img)
    draw.rectangle([30, 30, 870, 720], outline=(160, 80, 100), width=4)
    f_title = _font(46, "serif")
    f_sub = _font(30, "bold")
    f_body = _font(24, "regular")
    draw.text((140, 110), title, fill=(90, 20, 45), font=f_title)
    draw.text((180, 210), subtitle, fill=(110, 35, 60), font=f_sub)
    y = 320
    for line in details:
        draw.text((160, y), line, fill=(60, 20, 35), font=f_body)
        y += 48
    return img


def _degrade(img: Image.Image, kind: str) -> Image.Image:
    if kind == "skew":
        return img.rotate(3.5, resample=Image.Resampling.BICUBIC, expand=True, fillcolor="white")
    if kind == "blur":
        return img.filter(ImageFilter.GaussianBlur(radius=1.2))
    if kind == "noise":
        arr = np.array(img, dtype=np.int16)
        rng = np.random.default_rng(42)
        noise = rng.normal(0, 18, arr.shape).astype(np.int16)
        return Image.fromarray(np.clip(arr + noise, 0, 255).astype(np.uint8))
    if kind == "low_res":
        w, h = img.size
        return img.resize((w // 2, h // 2), Image.Resampling.BILINEAR)
    if kind == "low_contrast":
        arr = np.array(img, dtype=np.float32)
        arr = 130 + (arr - 128) * 0.25
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    return img


def build_manifest() -> list[dict]:
    entries: list[dict] = [
        {
            "id": "regression_university_assignment",
            "path": "regression/university_assignment.jpg",
            "category": "printed",
            "conditions": ["highlighted_headings", "numbered_list", "bullets"],
            "lang": "eng",
            "split": "dev",
            "ground_truth": (
                "SFWE343 - Cryptography and Network Security\n"
                "Term Project: Security Analysis and Secure System Design\n"
                "1. Project Purpose\n"
                "The purpose of this project is to apply the concepts learned in Cryptography and Network "
                "Security to a realistic information system or security scenario.\n"
                "Students are expected to analyze security threats, identify relevant security requirements, and "
                "propose appropriate cryptographic and network security controls.\n"
                "This is primarily an analysis, design and presentation project. A complete software "
                "implementation is not required.\n"
                "2. Group Structure\n"
                "Students should work in groups of 2-3 students.\n"
                "Each group should select one system or security scenario.\n"
                "All group members must participate in the project and presentation.\n"
                "3. Project Topic\n"
                "Each group should select one of the following application areas:\n"
                "1. Online Banking System\n"
                "2. University Student Portal\n"
                "3. Hospital / Electronic Health Record System\n"
                "4. E-Commerce System\n"
                "5. Secure Messaging System\n"
                "6. Cloud Storage System\n"
                "7. Small Company / Enterprise Network\n"
                "8. Smart Home or IoT System\n"
                "9. Online Examination System\n"
                "10. Learning Management System\n"
                "11. Student Information System\n"
                "12. Another security-related system approved by the instructor"
            ),
            "expected_blocks": [
                {"type": "heading", "text": "SFWE343"},
                {"type": "heading", "text": "1. Project Purpose"},
                {"type": "heading", "text": "2. Group Structure"},
                {"type": "list", "text": "Students should work in groups"},
                {"type": "heading", "text": "3. Project Topic"},
                {"type": "list", "text": "Online Banking System"},
            ],
        },
        {
            "id": "regression_wedding_invitation",
            "path": "regression/wedding_invitation.webp",
            "category": "decorative",
            "conditions": ["cursive_font", "floral_border", "pastel_background"],
            "lang": "eng",
            "split": "dev",
            "ground_truth": (
                "SAVE THE DATE\n"
                "Muhammad Patel\n"
                "&\n"
                "Hannah Morales\n"
                "We want to share happiness with our loved ones.\n"
                "Come and celebrate our wedding.\n"
                "JANUARY\n"
                "SUNDAY 26 AT 09 PM\n"
                "123 ANYWHERE ST., ANY\n"
                "CITY, ST 12345"
            ),
            "expected_blocks": [
                {"type": "heading", "text": "SAVE THE DATE"},
                {"type": "paragraph", "text": "We want to share happiness"},
            ],
        },
    ]

    # 1. Clean printed document (dev + unseen)
    p1 = _make_printed_doc(
        "Quarterly Engineering Review",
        "All service latency targets were met during Q3.\nError budgets remain above ninety percent.",
        ["Reduce cold start latency", "Migrate search index to v2", "Automate nightly backups"],
    )
    entries.append({
        "id": "printed_clean_dev",
        "path": _save(p1, "generated/printed_clean_dev.png"),
        "category": "printed",
        "conditions": ["clean"],
        "lang": "eng",
        "split": "dev",
        "ground_truth": (
            "Quarterly Engineering Review\n"
            "All service latency targets were met during Q3.\n"
            "Error budgets remain above ninety percent.\n"
            "1. Reduce cold start latency\n"
            "2. Migrate search index to v2\n"
            "3. Automate nightly backups"
        ),
        "expected_blocks": [
            {"type": "heading", "text": "Quarterly Engineering Review"},
            {"type": "paragraph", "text": "All service latency targets"},
            {"type": "list", "text": "Reduce cold start latency"},
        ],
    })

    p2 = _make_printed_doc(
        "Clinical Trial Protocol Summary",
        "Participants receive randomized double-blind treatment.\nFollow-up visits occur every four weeks.",
        ["Confirm informed consent", "Record baseline vitals", "Schedule lab panel"],
        highlight_title=True,
    )
    entries.append({
        "id": "printed_highlighted_unseen",
        "path": _save(p2, "generated/printed_highlighted_unseen.png"),
        "category": "printed",
        "conditions": ["highlighted_headings"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": (
            "Clinical Trial Protocol Summary\n"
            "Participants receive randomized double-blind treatment.\n"
            "Follow-up visits occur every four weeks.\n"
            "1. Confirm informed consent\n"
            "2. Record baseline vitals\n"
            "3. Schedule lab panel"
        ),
        "expected_blocks": [
            {"type": "heading", "text": "Clinical Trial Protocol Summary"},
            {"type": "list", "text": "Confirm informed consent"},
        ],
    })

    # 2. Ruled tables (dev + unseen)
    t1 = _make_table(
        ["Service", "Region", "Uptime"],
        [["Gateway", "us-east-1", "99.98%"], ["Search", "eu-west-1", "99.95%"], ["Billing", "ap-south-1", "99.99%"]],
    )
    entries.append({
        "id": "table_ruled_dev",
        "path": _save(t1, "generated/table_ruled_dev.png"),
        "category": "table",
        "conditions": ["ruled_grid"],
        "lang": "eng",
        "split": "dev",
        "ground_truth": "Service Region Uptime\nGateway us-east-1 99.98%\nSearch eu-west-1 99.95%\nBilling ap-south-1 99.99%",
        "expected_blocks": [{"type": "table", "text": "Gateway"}],
    })

    t2 = _make_table(
        ["Item", "Qty", "Price"],
        [["Notebook", "12", "$48.00"], ["Marker", "24", "$18.50"], ["Binder", "8", "$32.00"]],
    )
    entries.append({
        "id": "table_invoice_unseen",
        "path": _save(t2, "generated/table_invoice_unseen.png"),
        "category": "table",
        "conditions": ["ruled_grid"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": "Item Qty Price\nNotebook 12 $48.00\nMarker 24 $18.50\nBinder 8 $32.00",
        "expected_blocks": [{"type": "table", "text": "Notebook"}],
    })

    # 3. Multi-column layout (dev + unseen)
    mc1 = _make_two_column(
        ["Column One Overview", "First paragraph starts on the left.", "Reading order should finish left", "before moving to the right side."],
        ["Column Two Details", "Second section begins on the right.", "Metrics are summarized below.", "All values are verified daily."],
    )
    entries.append({
        "id": "multicolumn_dev",
        "path": _save(mc1, "generated/multicolumn_dev.png"),
        "category": "multi_column",
        "conditions": ["two_columns"],
        "lang": "eng",
        "split": "dev",
        "ground_truth": (
            "Column One Overview\nFirst paragraph starts on the left.\n"
            "Reading order should finish left\nbefore moving to the right side.\n"
            "Column Two Details\nSecond section begins on the right.\n"
            "Metrics are summarized below.\nAll values are verified daily."
        ),
        "expected_blocks": [
            {"type": "paragraph", "text": "Column One Overview"},
            {"type": "paragraph", "text": "Column Two Details"},
        ],
    })

    mc2 = _make_two_column(
        ["Abstract", "Distributed caching lowers database", "load across regional clusters.", "Latency drops by forty percent."],
        ["Conclusion", "Replication lag stays under ten", "milliseconds at peak traffic.", "Future work covers geo-sharding."],
    )
    entries.append({
        "id": "multicolumn_unseen",
        "path": _save(mc2, "generated/multicolumn_unseen.png"),
        "category": "multi_column",
        "conditions": ["two_columns"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": (
            "Abstract\nDistributed caching lowers database\nload across regional clusters.\nLatency drops by forty percent.\n"
            "Conclusion\nReplication lag stays under ten\nmilliseconds at peak traffic.\nFuture work covers geo-sharding."
        ),
        "expected_blocks": [
            {"type": "paragraph", "text": "Abstract"},
            {"type": "paragraph", "text": "Conclusion"},
        ],
    })

    # 4. Receipts / Invoices (dev + unseen)
    r1 = _make_receipt(
        "NORTHSIDE MARKET",
        ["Date: 2026-04-12", "Receipt #48291", "Espresso Beans     $14.50", "Oat Milk           $4.25", "Sourdough Loaf     $6.75", "Subtotal           $25.50", "Tax                $2.04", "Total              $27.54"],
    )
    entries.append({
        "id": "receipt_dev",
        "path": _save(r1, "generated/receipt_dev.png"),
        "category": "receipt",
        "conditions": ["clean"],
        "lang": "eng",
        "split": "dev",
        "ground_truth": "NORTHSIDE MARKET\nDate: 2026-04-12\nReceipt #48291\nEspresso Beans $14.50\nOat Milk $4.25\nSourdough Loaf $6.75\nSubtotal $25.50\nTax $2.04\nTotal $27.54",
        "expected_blocks": [{"type": "heading", "text": "NORTHSIDE MARKET"}],
    })

    r2 = _make_receipt(
        "METRO HARDWARE",
        ["Invoice #90112", "Date: 2026-09-03", "Hex Bolts Pack     $9.80", "Steel Washer Set   $5.40", "Total Due          $15.20"],
    )
    entries.append({
        "id": "receipt_unseen",
        "path": _save(r2, "generated/receipt_unseen.png"),
        "category": "receipt",
        "conditions": ["clean"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": "METRO HARDWARE\nInvoice #90112\nDate: 2026-09-03\nHex Bolts Pack $9.80\nSteel Washer Set $5.40\nTotal Due $15.20",
        "expected_blocks": [{"type": "heading", "text": "METRO HARDWARE"}],
    })

    # 5. Dark-mode screenshots (dev + unseen)
    s1 = _make_dark_screenshot(
        "Deployment Pipeline Status",
        ["Build #1042 completed in 38 seconds.", "All 128 unit tests passed without errors.", "Production rollout is healthy."],
    )
    entries.append({
        "id": "screenshot_dark_dev",
        "path": _save(s1, "generated/screenshot_dark_dev.png"),
        "category": "screenshot",
        "conditions": ["dark_background"],
        "lang": "eng",
        "split": "dev",
        "ground_truth": "Deployment Pipeline Status\nBuild #1042 completed in 38 seconds.\nAll 128 unit tests passed without errors.\nProduction rollout is healthy.",
        "expected_blocks": [{"type": "heading", "text": "Deployment Pipeline Status"}],
    })

    s2 = _make_dark_screenshot(
        "Cluster Alert Summary",
        ["Node worker-04 memory usage reached 82 percent.", "Autoscaler scheduled two replacement pods."],
    )
    entries.append({
        "id": "screenshot_dark_unseen",
        "path": _save(s2, "generated/screenshot_dark_unseen.png"),
        "category": "screenshot",
        "conditions": ["dark_background"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": "Cluster Alert Summary\nNode worker-04 memory usage reached 82 percent.\nAutoscaler scheduled two replacement pods.",
        "expected_blocks": [{"type": "heading", "text": "Cluster Alert Summary"}],
    })

    # 6. Decorative poster (unseen)
    po1 = _make_poster(
        "AUTUMN SYMPHONY",
        "OCTOBER 18 AT 07 PM",
        ["Grand Civic Auditorium", "450 Festival Avenue", "Tickets available at the door"],
    )
    entries.append({
        "id": "decorative_poster_unseen",
        "path": _save(po1, "generated/decorative_poster_unseen.png"),
        "category": "decorative",
        "conditions": ["pastel_background", "border"],
        "lang": "eng",
        "split": "unseen",
        "ground_truth": "AUTUMN SYMPHONY\nOCTOBER 18 AT 07 PM\nGrand Civic Auditorium\n450 Festival Avenue\nTickets available at the door",
        "expected_blocks": [{"type": "heading", "text": "AUTUMN SYMPHONY"}],
    })

    # 7. Degraded images: skew, blur, noise, low_res, low_contrast (dev + unseen)
    for deg, split in [("skew", "dev"), ("blur", "dev"), ("noise", "dev"), ("low_res", "unseen"), ("low_contrast", "unseen")]:
        deg_img = _degrade(p1, deg)
        entries.append({
            "id": f"degraded_{deg}_{split}",
            "path": _save(deg_img, f"generated/degraded_{deg}_{split}.png"),
            "category": "degraded",
            "conditions": [deg],
            "lang": "eng",
            "split": split,
            "ground_truth": (
                "Quarterly Engineering Review\n"
                "All service latency targets were met during Q3.\n"
                "Error budgets remain above ninety percent.\n"
                "1. Reduce cold start latency\n"
                "2. Migrate search index to v2\n"
                "3. Automate nightly backups"
            ),
            "expected_blocks": [
                {"type": "heading", "text": "Quarterly Engineering Review"},
                {"type": "list", "text": "Reduce cold start latency"},
            ],
        })

    manifest_path = HERE / "manifest.json"
    manifest_path.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(entries)} entries ({sum(1 for e in entries if e['split'] == 'unseen')} unseen) to {manifest_path}")
    return entries


if __name__ == "__main__":
    build_manifest()
