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

    # ==================== PM-006 Edge Alpha PNGs ====================
    alpha_252 = Image.new("RGBA", (800, 600), (120, 155, 138, 252))
    a252_draw = ImageDraw.Draw(alpha_252)
    a252_draw.rectangle([180, 140, 620, 460], fill=(220, 175, 110, 252))
    alpha_252.save(OUT_DIR / "s6_alpha_252.png", "PNG")

    alpha_col = Image.new("RGBA", (4000, 3000), (140, 165, 152, 255))
    acol_draw = ImageDraw.Draw(alpha_col)
    # Only the leftmost 1px column is transparent (alpha=0)
    acol_draw.line([(0, 0), (0, 2999)], fill=(0, 0, 0, 0), width=1)
    acol_draw.rectangle([500, 500, 3500, 2500], fill=(210, 185, 140, 255))
    alpha_col.save(OUT_DIR / "s6_alpha_edge_col_4k.png", "PNG")

    # ==================== S3: Straighten Reference Pairs (0°, +2° CW, -2° CCW) ====================
    def crop_center(im: Image.Image, tw: int, th: int) -> Image.Image:
        cx, cy = im.width // 2, im.height // 2
        return im.crop((cx - tw // 2, cy - th // 2, cx + tw // 2, cy + th // 2))

    def rotate_cw_crop(im: Image.Image, cw_deg: float, tw: int, th: int) -> Image.Image:
        # PIL rotate() uses CCW positive -> pass -cw_deg for CW rotation
        rot = im.rotate(-cw_deg, resample=Image.Resampling.BICUBIC, expand=False)
        return crop_center(rot, tw, th)

    # S3a: Sea horizon scene (oversized 1600x1200 canvas -> crop 1200x900)
    sea_big = Image.new("RGB", (1600, 1200), (135, 182, 224))
    sea_d = ImageDraw.Draw(sea_big)
    for y in range(0, 620):
        t = y / 620.0
        sea_d.line([(0, y), (1600, y)], fill=(int(95 + 75 * t), int(152 + 65 * t), int(218 + 26 * t)))
    # Crisp ocean horizon at y=620
    for y in range(620, 1200):
        t = (y - 620) / 580.0
        sea_d.line([(0, y), (1600, y)], fill=(int(38 + 22 * t), int(86 + 34 * t), int(134 + 28 * t)))
    # Distant faint horizontal cloud band & gentle wave highlights
    sea_d.rectangle([220, 420, 620, 465], fill=(224, 234, 244))
    sea_d.rectangle([920, 370, 1340, 420], fill=(230, 238, 246))
    for wy in range(680, 1140, 52):
        sea_d.line([(120, wy), (1480, wy)], fill=(72, 124, 166), width=3)

    crop_center(sea_big, 1200, 900).save(OUT_DIR / "s3_sea_0.jpg", "JPEG", quality=93)
    rotate_cw_crop(sea_big, 2.0, 1200, 900).save(OUT_DIR / "s3_sea_cw2.jpg", "JPEG", quality=93)
    rotate_cw_crop(sea_big, -2.0, 1200, 900).save(OUT_DIR / "s3_sea_ccw2.jpg", "JPEG", quality=93)

    # S3b: Front-facing building facade with crisp horizontal floors & parallel vertical windows
    bld_big = Image.new("RGB", (1600, 1200), (145, 186, 224))
    bld_d = ImageDraw.Draw(bld_big)
    bld_d.rectangle([280, 220, 1320, 1120], fill=(208, 202, 194))
    bld_d.rectangle([260, 205, 1340, 240], fill=(122, 118, 112))
    bld_d.rectangle([0, 1020, 1600, 1200], fill=(96, 98, 102))
    for row in range(4):
        wy0 = 290 + row * 175
        bld_d.line([(280, wy0 - 28), (1320, wy0 - 28)], fill=(142, 138, 132), width=6)
        for col in range(5):
            wx0 = 345 + col * 195
            bld_d.rectangle([wx0, wy0, wx0 + 115, wy0 + 120], fill=(58, 72, 88), outline=(92, 90, 86), width=5)
            bld_d.line([(wx0 + 57, wy0), (wx0 + 57, wy0 + 120)], fill=(180, 178, 174), width=3)

    crop_center(bld_big, 1200, 900).save(OUT_DIR / "s3_building_0.jpg", "JPEG", quality=93)
    rotate_cw_crop(bld_big, 2.0, 1200, 900).save(OUT_DIR / "s3_building_cw2.jpg", "JPEG", quality=93)
    rotate_cw_crop(bld_big, -2.0, 1200, 900).save(OUT_DIR / "s3_building_ccw2.jpg", "JPEG", quality=93)

    # ==================== S4: Conservative Skip Traps (T15) ====================
    # S4a: Sloped hillside (~12 deg slope -> must skip)
    hill = Image.new("RGB", (1200, 900), (132, 180, 224))
    hill_d = ImageDraw.Draw(hill)
    hill_d.polygon([(0, 620), (1200, 360), (1200, 900), (0, 900)], fill=(86, 128, 74))
    hill_d.polygon([(0, 740), (1200, 480), (1200, 900), (0, 900)], fill=(68, 108, 60))
    hill.save(OUT_DIR / "s4_hillside.jpg", "JPEG", quality=93)

    # S4b: Stairs with strong diagonal stringer/handrail (~32 deg) -> must skip
    stairs = Image.new("RGB", (1200, 900), (195, 192, 186))
    st_d = ImageDraw.Draw(stairs)
    for step in range(9):
        sx = 120 + step * 105
        sy = 780 - step * 68
        st_d.rectangle([sx, sy, 1200, sy + 68], fill=(145 - step * 4, 142 - step * 4, 138 - step * 4))
        st_d.line([(sx, sy), (1200, sy)], fill=(88, 86, 84), width=5)
    st_d.line([(80, 720), (1100, 60)], fill=(52, 54, 58), width=18)
    st_d.line([(110, 820), (1140, 160)], fill=(66, 68, 72), width=14)
    stairs.save(OUT_DIR / "s4_stairs.jpg", "JPEG", quality=93)

    # S4c: Upward-looking skyscrapers with converging perspective walls -> must skip
    up_bld = Image.new("RGB", (1200, 900), (108, 162, 218))
    up_d = ImageDraw.Draw(up_bld)
    # Left wall leans inward (+10°), right wall leans inward (-10°)
    up_d.polygon([(140, 900), (310, 110), (890, 110), (1060, 900)], fill=(176, 178, 182))
    for i in range(1, 5):
        t = i / 5.0
        bx = int(140 + (1060 - 140) * t)
        tx = int(310 + (890 - 310) * t)
        up_d.line([(bx, 900), (tx, 110)], fill=(72, 78, 86), width=8)
    up_d.line([(140, 900), (310, 110)], fill=(52, 56, 62), width=10)
    up_d.line([(1060, 900), (890, 110)], fill=(52, 56, 62), width=10)
    up_bld.save(OUT_DIR / "s4_upward_building.jpg", "JPEG", quality=93)

    # S4d: Intentional 8° tilt -> exceeds 3° conservative auto range -> must skip
    rotate_cw_crop(bld_big, 8.0, 1200, 900).save(OUT_DIR / "s4_intentional_tilt.jpg", "JPEG", quality=93)

    # S4e: Close-up pet with ears near top edge & organic fur strokes -> must skip
    pet = Image.new("RGB", (1200, 900), (176, 166, 152))
    pet_d = ImageDraw.Draw(pet)
    # Soft background diagonal sofa edge
    pet_d.line([(0, 320), (1200, 230)], fill=(154, 144, 132), width=12)
    # Ears close to top edge
    pet_d.polygon([(260, 330), (350, 26), (510, 250)], fill=(198, 142, 92))
    pet_d.polygon([(940, 330), (850, 26), (690, 250)], fill=(198, 142, 92))
    pet_d.polygon([(315, 295), (360, 88), (470, 255)], fill=(228, 178, 156))
    pet_d.polygon([(885, 295), (840, 88), (730, 255)], fill=(228, 178, 156))
    # Head & face
    pet_d.ellipse([240, 190, 960, 860], fill=(208, 152, 98))
    pet_d.ellipse([400, 420, 500, 505], fill=(92, 136, 78), outline=(42, 46, 38), width=6)
    pet_d.ellipse([700, 420, 800, 505], fill=(92, 136, 78), outline=(42, 46, 38), width=6)
    pet_d.ellipse([438, 434, 462, 492], fill=(24, 24, 26))
    pet_d.ellipse([738, 434, 762, 492], fill=(24, 24, 26))
    pet_d.polygon([(565, 560), (635, 560), (600, 608)], fill=(185, 96, 86))
    # Whiskers
    for dy in (-25, 0, 25):
        pet_d.line([(470, 610 + dy), (190, 580 + dy * 2)], fill=(242, 238, 232), width=4)
        pet_d.line([(730, 610 + dy), (1010, 580 + dy * 2)], fill=(242, 238, 232), width=4)
    pet.save(OUT_DIR / "s4_pet_closeup.jpg", "JPEG", quality=93)

    # ==================== S5: Exposure Control Pairs (T15) ====================
    # S5a: Balanced daylight landscape vs mildly underexposed version of exact same scene
    day_norm = Image.new("RGB", (1200, 900), (142, 182, 218))
    dn_d = ImageDraw.Draw(day_norm)
    for y in range(0, 480):
        t = y / 480.0
        dn_d.line([(0, y), (1200, y)], fill=(int(110 + 70 * t), int(162 + 52 * t), int(218 + 24 * t)))
    dn_d.ellipse([180, 120, 520, 245], fill=(238, 240, 242))
    dn_d.ellipse([660, 150, 980, 265], fill=(234, 237, 240))
    dn_d.rectangle([0, 480, 1200, 900], fill=(96, 134, 82))
    dn_d.ellipse([80, 520, 480, 860], fill=(116, 152, 92))
    dn_d.ellipse([440, 550, 840, 880], fill=(82, 118, 72))
    dn_d.ellipse([780, 510, 1150, 860], fill=(128, 158, 102))
    day_norm.save(OUT_DIR / "s5_daylight_normal.jpg", "JPEG", quality=93)

    # Underexposed copy (~0.56x linear brightness -> p50 ~74, p95 ~136 -> safe lift +0.3..+0.4 EV)
    day_under = day_norm.point(lambda p: int(p * 0.56))
    day_under.save(OUT_DIR / "s5_daylight_underexposed.jpg", "JPEG", quality=93)

    # S5b: Night city scene (dark sky & buildings + bright neon windows -> must skip)
    night = Image.new("RGB", (1200, 900), (14, 18, 30))
    ng_d = ImageDraw.Draw(night)
    for bx, bw, bh in [(60, 190, 520), (280, 210, 640), (520, 180, 480), (740, 220, 610), (990, 160, 460)]:
        ng_d.rectangle([bx, 900 - bh, bx + bw, 900], fill=(22, 26, 38))
        for wy in range(900 - bh + 40, 850, 58):
            for wx in range(bx + 24, bx + bw - 34, 48):
                if (wx + wy) % 3 == 0:
                    ng_d.rectangle([wx, wy, wx + 22, wy + 28], fill=(246, 212, 122))
    night.save(OUT_DIR / "s5_night_city.jpg", "JPEG", quality=93)

    # S5c: Strong backlight / silhouette (very bright sky + dark silhouette -> must skip)
    back = Image.new("RGB", (1200, 900), (246, 242, 232))
    bk_d = ImageDraw.Draw(back)
    bk_d.ellipse([480, 110, 720, 350], fill=(255, 252, 240))
    bk_d.rectangle([0, 540, 1200, 900], fill=(16, 18, 22))
    bk_d.polygon([(180, 540), (340, 260), (500, 540)], fill=(18, 20, 24))
    bk_d.polygon([(760, 540), (920, 290), (1080, 540)], fill=(18, 20, 24))
    back.save(OUT_DIR / "s5_backlight_silhouette.jpg", "JPEG", quality=93)

    print(f"Generated samples in {OUT_DIR}:")
    for p in sorted(OUT_DIR.iterdir()):
        print(f"  {p.name:34s} {p.stat().st_size:>10d} bytes")


if __name__ == "__main__":
    main()
