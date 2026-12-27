"""Independent image verifier (Pillow) for PhotoMagic E2E exports."""
import json
import sys
from pathlib import Path
from PIL import Image


def inspect(path_str: str) -> dict:
    p = Path(path_str)
    raw = p.read_bytes()
    with Image.open(p) as im:
        exif = im.getexif()
        has_gps = 0x8825 in exif
        orientation = exif.get(0x0112, None)
        exif_keys = list(exif.keys())
        fmt = im.format
        mode = im.mode
        w, h = im.size
        rgba = im.convert("RGBA")
        m = max(10, min(w, h) // 30)
        corners = {
            "tl": list(rgba.getpixel((m, m))),
            "tr": list(rgba.getpixel((w - 1 - m, m))),
            "bl": list(rgba.getpixel((m, h - 1 - m))),
            "br": list(rgba.getpixel((w - 1 - m, h - 1 - m))),
        }
        edges = {
            "top": list(rgba.getpixel((w // 2, 4))),
            "bottom": list(rgba.getpixel((w // 2, h - 5))),
            "left": list(rgba.getpixel((4, h // 2))),
            "right": list(rgba.getpixel((w - 5, h // 2))),
            "center": list(rgba.getpixel((w // 2, h // 2))),
        }

        # Sample a 32x32 grid across the image to compute mean RGB & max chroma diff (for B&W check)
        sum_r = sum_g = sum_b = 0
        max_chroma_diff = 0
        count = 0
        step_x = max(1, w // 32)
        step_y = max(1, h // 32)
        for y in range(step_y // 2, h, step_y):
            for x in range(step_x // 2, w, step_x):
                r, g, b, _ = rgba.getpixel((x, y))
                sum_r += r
                sum_g += g
                sum_b += b
                diff = max(abs(r - g), abs(g - b), abs(r - b))
                if diff > max_chroma_diff:
                    max_chroma_diff = diff
                count += 1
        mean_rgb = [
            round(sum_r / max(1, count), 2),
            round(sum_g / max(1, count), 2),
            round(sum_b / max(1, count), 2),
        ]

    return {
        "file": p.name,
        "bytes": len(raw),
        "format": fmt,
        "mode": mode,
        "width": w,
        "height": h,
        "orientation": orientation,
        "hasGps": has_gps,
        "exifKeyCount": len(exif_keys),
        "hasExifAscii": b"Exif\x00\x00" in raw[:65536],
        "corners": corners,
        "edges": edges,
        "meanRgb": mean_rgb,
        "maxChromaDiff": max_chroma_diff,
    }


if __name__ == "__main__":
    print(json.dumps(inspect(sys.argv[1])))
