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
    }


if __name__ == "__main__":
    print(json.dumps(inspect(sys.argv[1])))
