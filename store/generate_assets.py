"""生成原创几何图标；仅制作素材时需要 Pillow。商店截图和宣传图由 render-listing.mjs 生成。"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
INK = "#14161B"
LIGHT = "#FFC933"


def icon(size):
    scale = 8
    im = Image.new("RGBA", (128 * scale, 128 * scale))
    d = ImageDraw.Draw(im)
    unit = 124 / 48 * scale
    def at(v): return 2 * scale + v * unit
    d.rounded_rectangle((at(0), at(0), at(48), at(48)), radius=13 * unit, fill=INK)
    # 圆环开一个口，一个点从口子出去，与官网 mark.svg 的「破圈」标记一致。
    cx, cy, r, w = 21.75, 26.3, 11, 5
    half = r + w / 2
    d.arc((at(cx - half), at(cy - half), at(cx + half), at(cy + half)), start=-10, end=280, fill="white", width=round(w * unit))
    for angle in (-10, 280):
        x, y = cx + r * math.cos(math.radians(angle)), cy + r * math.sin(math.radians(angle))
        d.ellipse((at(x - w / 2), at(y - w / 2), at(x + w / 2), at(y + w / 2)), fill="white")
    d.ellipse((at(35.19 - 4.6), at(12.86 - 4.6), at(35.19 + 4.6), at(12.86 + 4.6)), fill=LIGHT)
    return im.resize((size, size), Image.Resampling.LANCZOS)


def make_assets():
    icons = ROOT / "extension/icons"
    icons.mkdir(exist_ok=True)
    for size in [16, 32, 48, 128]:
        icon(size).save(icons / f"icon{size}.png")


if __name__ == "__main__":
    make_assets()
