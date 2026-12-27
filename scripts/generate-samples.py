"""Generate reproducible, public-safe S1 and S6 test fixtures for PhotoMagic M1."""
from pathlib import Path
import struct
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(__file__).resolve().parent.parent / "test-samples"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def make_marker_image(width: int, height: int, label: str) -> Image.Image:
    """Create a crisp test image with 4 distinct color corners and directional markers."""
    img = Image.new("RGB", (width, height), (235, 236, 238))
    draw = ImageDraw.Draw(img)

    # Subtle grid
    step = max(80, min(width, height) // 10)
    for x in range(0, width, step):
        draw.line([(x, 0), (x, height)], fill=(205, 208, 212), width=2)
    for y in range(0, height, step):
        draw.line([(0, y), (width, y)], fill=(205, 208, 212), width=2)

    # Four corner color blocks (exact verifiable colors)
    cw = max(80, width // 6)
    ch = max(80, height // 6)
    # TL = Red, TR = Green, BL = Blue, BR = Yellow
    draw.rectangle([0, 0, cw, ch], fill=(225, 45, 45))
    draw.rectangle([width - cw, 0, width, ch], fill=(40, 195, 70))
    draw.rectangle([0, height - ch, cw, height], fill=(45, 90, 225))
    draw.rectangle([width - cw, height - ch, width, height], fill=(240, 205, 40))

    # Border frame
    draw.rectangle([4, 4, width - 5, height - 5], outline=(40, 42, 46), width=6)

    # Center orientation arrow pointing UP
    cx, cy = width // 2, height // 2
    arm = min(width, height) // 5
    draw.polygon(
        [(cx, cy - arm), (cx - arm // 2, cy), (cx + arm // 2, cy)],
        fill=(98, 133, 116),
    )
    draw.rectangle(
        [cx - arm // 5, cy, cx + arm // 5, cy + arm],
        fill=(55, 65, 60),
    )

    try:
        font = ImageFont.truetype("arial.ttf", max(28, min(width, height) // 18))
    except OSError:
        font = ImageFont.load_default()

    pad = max(24, min(width, height) // 36)
    draw.text((cx, pad), "TOP", fill=(28, 30, 34), font=font, anchor="mt")
    draw.text((cx, height - pad), "BOTTOM", fill=(28, 30, 34), font=font, anchor="mb")
    draw.text((pad, cy), "LEFT", fill=(28, 30, 34), font=font, anchor="lm")
    draw.text((width - pad, cy), "RIGHT", fill=(28, 30, 34), font=font, anchor="rm")
    draw.text((cx, cy + arm + pad), label, fill=(28, 30, 34), font=font, anchor="mt")
    return img


def inverse_exif_transform(upright: Image.Image, orientation: int) -> Image.Image:
    """
    Transform an upright image into the raw stored pixel layout corresponding to EXIF orientation.
    When a viewer properly applies EXIF orientation 1..8, the output MUST recover `upright`.
    """
    if orientation == 1:
        return upright
    if orientation == 2:
        return upright.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    if orientation == 3:
        return upright.transpose(Image.Transpose.ROTATE_180)
    if orientation == 4:
        return upright.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    if orientation == 5:
        # Applying EXIF 5 is transpose (swap x,y); its inverse is transpose itself.
        return upright.transpose(Image.Transpose.TRANSPOSE)
    if orientation == 6:
        # Applying EXIF 6 rotates 90 deg CW -> raw pixels are rotated 90 deg CCW (PIL ROTATE_90).
        return upright.transpose(Image.Transpose.ROTATE_90)
    if orientation == 7:
        # Applying EXIF 7 is transverse; its inverse is transverse itself.
        return upright.transpose(Image.Transpose.TRANSVERSE)
    if orientation == 8:
        # Applying EXIF 8 rotates 90 deg CCW -> raw pixels are rotated 90 deg CW (PIL ROTATE_270).
        return upright.transpose(Image.Transpose.ROTATE_270)
    raise ValueError(orientation)


def build_exif_with_orientation(orientation: int, with_gps: bool = False) -> bytes:
    exif = Image.Exif()
    exif[0x0112] = orientation  # Orientation
    exif[0x010F] = "PhotoMagicTestCam"  # Make
    if with_gps:
        # Synthetic public coordinates (35.6762 N, 139.6503 E)
        exif[0x8825] = {
            1: "N",
            2: (35.0, 40.0, 34.32),
            3: "E",
            4: (139.0, 39.0, 1.08),
        }
    return exif.tobytes()


def inject_jpeg_segment(jpeg_bytes: bytes, marker: int, payload: bytes) -> bytes:
    """Insert an APPn segment immediately after SOI (FF D8)."""
    assert jpeg_bytes[:2] == b"\xff\xd8"
    seg = bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload
    return jpeg_bytes[:2] + seg + jpeg_bytes[2:]


def main() -> None:
    # S1: Landscape & Portrait JPEGs
    landscape = make_marker_image(1600, 1200, "S1-LANDSCAPE")
    landscape.save(OUT_DIR / "s1_landscape.jpg", "JPEG", quality=92)

    portrait = make_marker_image(1200, 1600, "S1-PORTRAIT")
    portrait.save(OUT_DIR / "s1_portrait.jpg", "JPEG", quality=92)

    # S1: Exact 4000x3000 4-corner color grid
    grid4k = make_marker_image(4000, 3000, "S1-4000x3000")
    grid4k.save(OUT_DIR / "s1_4000x3000_grid.jpg", "JPEG", quality=92)

    # S1: All 8 EXIF orientations (upright target is 1200x800)
    base_orient = make_marker_image(1200, 800, "S1-ORIENT")
    for orient in range(1, 9):
        raw_img = inverse_exif_transform(base_orient, orient)
        exif_bytes = build_exif_with_orientation(orient, with_gps=False)
        raw_img.save(
            OUT_DIR / f"s1_orient_{orient}.jpg",
            "JPEG",
            quality=92,
            exif=exif_bytes,
        )

    # S6: Corrupt JPEG
    (OUT_DIR / "s6_corrupt.jpg").write_bytes(
        b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        + b"\xde\xad\xbe\xef" * 64
    )

    # S6: 0-byte empty file
    (OUT_DIR / "s6_empty.jpg").write_bytes(b"")

    # S6: Unsupported format (plain text & GIF)
    (OUT_DIR / "s6_unsupported.txt").write_text(
        "This is not a supported photo file.\n", encoding="utf-8"
    )
    gif_img = Image.new("RGB", (64, 64), (98, 133, 116))
    gif_img.save(OUT_DIR / "s6_unsupported.gif", "GIF")

    # S6: Transparent PNG (800x600 with fully transparent corners & opaque Morandi-green center)
    alpha_img = Image.new("RGBA", (800, 600), (0, 0, 0, 0))
    adraw = ImageDraw.Draw(alpha_img)
    adraw.rounded_rectangle(
        [140, 100, 660, 500], radius=48, fill=(98, 133, 116, 255)
    )
    adraw.ellipse([280, 180, 520, 420], fill=(240, 210, 80, 220))
    alpha_img.save(OUT_DIR / "s6_transparent.png", "PNG")

    # S6: JPEG with synthetic GPS EXIF
    gps_img = make_marker_image(1200, 900, "S6-GPS-TEST")
    gps_img.save(
        OUT_DIR / "s6_gps_location.jpg",
        "JPEG",
        quality=92,
        exif=build_exif_with_orientation(1, with_gps=True),
    )

    # S6: Large 27MP JPEG (6000x4500)
    large_img = make_marker_image(6000, 4500, "S6-6000x4500")
    large_img.save(OUT_DIR / "s6_large_6000x4500.jpg", "JPEG", quality=88)

    # S6: Synthetic Display P3 + HDR XMP notice verification JPEG (not a real iPhone S2)
    base_bytes = (OUT_DIR / "s1_landscape.jpg").read_bytes()
    icc_payload = b"ICC_PROFILE\x00\x01\x01" + b"\x00" * 16 + b"Display P3 synthetic profile"
    xmp_payload = (
        b"http://ns.adobe.com/xap/1.0/\x00"
        b'<x:xmpmeta xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"><hdrgm:Version>1.0</hdrgm:Version></x:xmpmeta>'
    )
    p3_bytes = inject_jpeg_segment(base_bytes, 0xE2, icc_payload)
    p3_bytes = inject_jpeg_segment(p3_bytes, 0xE1, xmp_payload)
    (OUT_DIR / "s6_synthetic_p3_hdr_markers.jpg").write_bytes(p3_bytes)

    # S5: Synthetic multi-scene color & tone fixture (sky/clouds, foliage, sunset, neutral whites/grays, fur/stone lines)
    s5_w, s5_h = 1600, 1200
    s5 = Image.new("RGB", (s5_w, s5_h), (240, 240, 240))
    s5_draw = ImageDraw.Draw(s5)

    # Top-left: Blue sky + white clouds
    for y in range(0, 600):
        t = y / 600.0
        r = int(68 + 72 * t)
        g = int(132 + 68 * t)
        b = int(214 + 30 * t)
        s5_draw.line([(0, y), (800, y)], fill=(r, g, b))
    s5_draw.ellipse([110, 140, 420, 290], fill=(246, 248, 250))
    s5_draw.ellipse([260, 180, 560, 330], fill=(252, 252, 252))
    s5_draw.ellipse([470, 130, 720, 270], fill=(238, 242, 247))

    # Top-right: Warm sunset + golden architecture silhouettes
    for y in range(0, 600):
        t = y / 600.0
        r = int(235 - 35 * t)
        g = int(145 - 55 * t)
        b = int(85 - 45 * t)
        s5_draw.line([(800, y), (1600, y)], fill=(r, g, b))
    s5_draw.ellipse([1120, 140, 1320, 340], fill=(252, 224, 155))
    s5_draw.rectangle([860, 380, 1020, 600], fill=(64, 52, 56))
    s5_draw.rectangle([1060, 310, 1210, 600], fill=(48, 42, 48))
    s5_draw.rectangle([1340, 350, 1540, 600], fill=(74, 58, 54))

    # Bottom-left: Natural foliage greens & terracotta warmth
    s5_draw.rectangle([0, 600, 800, 1200], fill=(74, 118, 66))
    for idx, (cx, cy, rad, col) in enumerate([
        (160, 760, 110, (92, 146, 78)),
        (350, 740, 130, (62, 106, 56)),
        (560, 770, 120, (112, 156, 86)),
        (220, 980, 115, (186, 128, 86)),
        (480, 990, 125, (208, 152, 104)),
        (660, 950, 95, (148, 112, 82)),
    ]):
        s5_draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=col)

    # Bottom-right: Neutral grayscale ramp + white/orange fur-like fine strokes
    s5_draw.rectangle([800, 600, 1600, 1200], fill=(38, 40, 44))
    gray_steps = [250, 215, 175, 132, 92, 56, 26]
    step_w = 800 // len(gray_steps)
    for idx, gval in enumerate(gray_steps):
        gx0 = 800 + idx * step_w
        s5_draw.rectangle([gx0, 630, gx0 + step_w - 6, 890], fill=(gval, gval, gval))
    # Fine fur / stone detail lines
    for x in range(820, 1580, 8):
        shade = 225 if (x // 8) % 2 == 0 else 95
        s5_draw.line([(x, 920), (x + 12, 1170)], fill=(shade, shade, shade), width=3)

    s5.save(OUT_DIR / "s5_scene_palette.jpg", "JPEG", quality=94)

    print(f"Generated samples in {OUT_DIR}:")
    for p in sorted(OUT_DIR.iterdir()):
        print(f"  {p.name:34s} {p.stat().st_size:>10d} bytes")


if __name__ == "__main__":
    main()
