"""Make the website's front page images: WebP copies of screenshots in docs/, in two widths.

    python3 -I scripts/site-images.py docs _site/img dashboard-dark dashboard-light ...

Run by scripts/build-site.sh. The PNGs in docs/ stay the only ones to keep up to date.
"""
import sys
from pathlib import Path

from PIL import Image

src, out, names = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
out.mkdir(parents=True, exist_ok=True)
for name in names:
    image = Image.open(src / f"{name}.png").convert("RGB")
    for width in (1280, 2560):
        size = (width, round(image.height * width / image.width))
        image.resize(size, Image.LANCZOS).save(out / f"{name}-{width}.webp", quality=82, method=6)
