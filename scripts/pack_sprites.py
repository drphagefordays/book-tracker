#!/usr/bin/env python3
"""
Perihelion Sprite & Emblem Packer (Clean Pure-Black Normalized).
Slices 4x2 animated sprite sheets and 4x2 / 3x2 icon atlases from
assets/sprites-raw/ (automatically preferring v3 > v2 > v1),
clamps faint JPG dark-floor noise cleanly to pure #000000 so volumetric
neon glow renders seamlessly inside dark-neumorphic sockets with zero
cutout halo, auto-registers all animation frames to a shared bounding box,
and exports uniform 1x8 WebP strips and square emblems to web/public/sprites/.
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "sprites-raw"
OUT_DIR = ROOT / "web" / "public" / "sprites"


def pick_source(*rel_paths: str) -> Path | None:
    for rel in rel_paths:
        p = RAW_DIR / rel
        if p.exists():
            return p
    return None


def normalize_black_floor(img: Image.Image, floor: int = 16) -> Image.Image:
    """Crush near-black JPG compression seams cleanly to pure (0,0,0) while keeping smooth bloom."""
    rgb = img.convert("RGB")
    lut = [0 if i <= floor else int(((i - floor) / (255 - floor)) * 255) for i in range(256)]
    return rgb.point(lut * 3)


def content_bbox(img: Image.Image, thresh: int = 18) -> tuple[int, int, int, int] | None:
    gray = img.convert("L")
    mask = gray.point(lambda p: 255 if p > thresh else 0)
    return mask.getbbox()


def slice_grid(src_path: Path, cols: int, rows: int) -> list[Image.Image]:
    img = Image.open(src_path).convert("RGB")
    w, h = img.size
    cw = w / cols
    ch = h / rows
    cells: list[Image.Image] = []
    for r in range(rows):
        for c in range(cols):
            # Inset 2px from cell borders to avoid neighbor bleed
            box = (
                round(c * cw) + 2,
                round(r * ch) + 2,
                round((c + 1) * cw) - 2,
                round((r + 1) * ch) - 2,
            )
            cells.append(normalize_black_floor(img.crop(box)))
    return cells


def pack_animated_strip(
    src_path: Path,
    out_path: Path,
    cols: int = 4,
    rows: int = 2,
    frame_w: int = 192,
    frame_h: int = 192,
) -> None:
    cells = slice_grid(src_path, cols, rows)

    union_box: tuple[int, int, int, int] | None = None
    for cell in cells:
        bbox = content_bbox(cell)
        if not bbox:
            continue
        if union_box is None:
            union_box = bbox
        else:
            union_box = (
                min(union_box[0], bbox[0]),
                min(union_box[1], bbox[1]),
                max(union_box[2], bbox[2]),
                max(union_box[3], bbox[3]),
            )

    strip = Image.new("RGB", (frame_w * len(cells), frame_h), (0, 0, 0))
    for i, cell in enumerate(cells):
        cropped = cell.crop(union_box) if union_box else cell
        pad_w = int(frame_w * 0.94)
        pad_h = int(frame_h * 0.94)
        scale = min(pad_w / max(1, cropped.width), pad_h / max(1, cropped.height))
        nw = max(1, round(cropped.width * scale))
        nh = max(1, round(cropped.height * scale))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
        ox = i * frame_w + (frame_w - nw) // 2
        oy = (frame_h - nh) // 2
        strip.paste(resized, (ox, oy))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    strip.save(out_path, "WEBP", quality=92, method=6)
    print(f"[strip] {src_path.name} -> {out_path.relative_to(ROOT)} ({strip.width}x{strip.height})")


def unpack_emblem_atlas(
    src_path: Path,
    out_dir: Path,
    names: list[str],
    cols: int,
    rows: int,
    size: int = 192,
) -> None:
    cells = slice_grid(src_path, cols, rows)
    out_dir.mkdir(parents=True, exist_ok=True)
    for cell, name in zip(cells, names):
        bbox = content_bbox(cell)
        cropped = cell.crop(bbox) if bbox else cell
        pad = int(size * 0.9)
        scale = min(pad / max(1, cropped.width), pad / max(1, cropped.height))
        nw = max(1, round(cropped.width * scale))
        nh = max(1, round(cropped.height * scale))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGB", (size, size), (0, 0, 0))
        canvas.paste(resized, ((size - nw) // 2, (size - nh) // 2))
        dest = out_dir / f"{name}.webp"
        canvas.save(dest, "WEBP", quality=92, method=6)
    print(f"[atlas] {src_path.name} -> {len(names)} emblems in {out_dir.relative_to(ROOT)}")


def main() -> None:
    codex = pick_source("v3/cover-tba-3d-codex-v3.jpg", "v2/encrypted-dossier-codex-v2.jpg", "cover-tba-scanner-sheet.jpg")
    if codex:
        pack_animated_strip(codex, OUT_DIR / "cover-tba-3d-codex.webp", 4, 2, frame_w=192, frame_h=272)

    boost = pick_source("v3/boost-reactor-v3.jpg", "v2/boost-signal-ignition-v2.jpg", "boost-nova-sheet.jpg")
    if boost:
        pack_animated_strip(boost, OUT_DIR / "boost-ignition.webp", 4, 2, frame_w=160, frame_h=160)

    emblem = pick_source("v3/perihelion-orrery-v3.jpg", "perihelion-emblem-sheet.jpg")
    if emblem:
        pack_animated_strip(emblem, OUT_DIR / "perihelion-emblem.webp", 4, 2, frame_w=144, frame_h=144)

    uplink = pick_source("v3/uplink-beacon-v3.jpg", "uplink-beacon-sheet.jpg")
    if uplink:
        pack_animated_strip(uplink, OUT_DIR / "uplink-beacon.webp", 4, 2, frame_w=128, frame_h=128)

    subgenres = pick_source("v3/subgenre-relics-v3.jpg", "v2/subgenre-emblems-v2.jpg", "subgenre-glyphs-sheet.jpg")
    if subgenres:
        unpack_emblem_atlas(
            subgenres,
            OUT_DIR / "subgenres",
            [
                "hard-sf",
                "space-opera",
                "first-contact",
                "political-imperial-sf",
                "post-human-ai",
                "alien-biology-uplift",
                "climate-sf",
                "near-future-tech",
            ],
            cols=4,
            rows=2,
            size=192,
        )

    patches = pick_source("v3/rebel-patches-v3.jpg", "rebel-patches-sheet.jpg")
    if patches:
        unpack_emblem_atlas(
            patches,
            OUT_DIR / "patches",
            ["patch-1", "patch-2", "patch-3", "patch-4", "patch-5", "patch-6"],
            cols=3,
            rows=2,
            size=160,
        )


if __name__ == "__main__":
    main()
