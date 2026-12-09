"""生成原创几何图标和商店宣传图；仅制作素材时需要 Pillow。"""
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
INK = "#14161B"
LIGHT = "#FFC933"
PAPER = "#F7F6F3"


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
    out = ROOT / "store"
    # 放大绘制再缩小，让小尺寸文字和边缘清晰。
    im = Image.new("RGB", (880, 560), PAPER)
    d = ImageDraw.Draw(im)
    font_path = Path("/System/Library/Fonts/Supplemental/Arial.ttf")
    if not font_path.exists():
        font_path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    def font(size): return ImageFont.truetype(str(font_path), size)
    logo = icon(156)
    im.paste(logo, (56, 46), logo)
    d.text((234, 71), "XPand", fill=INK, font=font(43))
    d.text((234, 130), "Connect with a bigger world on X.", fill="#62666E", font=font(24))
    for y, name, count in [(250, "Demo Author", "12.3K"), (372, "Demo Builder", "913")]:
        d.rounded_rectangle((62, y, 818, y + 92), radius=20, fill="white", outline="#E6E5E0", width=2)
        d.ellipse((84, y + 22, 132, y + 70), fill="#E4E5E2")
        d.text((158, y + 27), name, fill=INK, font=font(29))
        d.rounded_rectangle((571, y + 20, 788, y + 72), radius=10, fill="#FFF1BF")
        d.text((589, y + 32), "Followers " + count, fill=INK, font=font(22))
    im.resize((440, 280), Image.Resampling.LANCZOS).save(out / "promo-440x280.png")


if __name__ == "__main__":
    make_assets()
