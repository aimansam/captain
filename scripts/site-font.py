"""Make the website's font: the app's Inter with only the characters the front page uses.

    python3 -I scripts/site-font.py landing/index.html _site/fonts

Run by scripts/build-site.sh. The whole variable font is 350 KB.
"""
import shutil
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

page, out = Path(sys.argv[1]), Path(sys.argv[2])
fonts = Path(__file__).resolve().parent.parent / "web" / "src" / "assets" / "fonts"
out.mkdir(parents=True, exist_ok=True)

# Plain ASCII as well, for what a script puts on the page (the download count, "Copied").
text = "".join(map(chr, range(0x20, 0x7F))) + page.read_text(encoding="utf-8")
options = subset.Options()
options.flavor = "woff2"
options.layout_features = ["kern", "liga", "calt", "ccmp", "locl", "mark", "mkmk", "tnum"]
font = TTFont(fonts / "InterVariable.woff2")
subsetter = subset.Subsetter(options)
subsetter.populate(text=text)
subsetter.subset(font)
subset.save_font(font, str(out / "inter.woff2"), options)
shutil.copy(fonts / "Inter-LICENSE.txt", out / "Inter-LICENSE.txt")
