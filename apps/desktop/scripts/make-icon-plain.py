"""
Windows のタスクバー用に、ロゴだけ（背景なし・透明）のアイコンを作る。
ロゴの SVG（多角形3つと円1つ）をそのまま描き、4倍の大きさで描いてから縮めてなめらかにする。
  python make-icon-plain.py ../../../packages/ui/src/assets/logo.svg ../build/icon-win.png
  python make-icon-plain.py ../../../packages/ui/src/assets/logo.svg ../build/icon-dev-win.png "#e0a84a"
"""
import re
import sys

from PIL import Image, ImageDraw

logo_file, out = sys.argv[1], sys.argv[2]
color = sys.argv[3] if len(sys.argv) > 3 else '#8c86f0'
svg = open(logo_file, encoding='utf-8').read()

SIZE = 1024
SS = 4
W, H = 290.0, 251.15
# 透明な正方形いっぱいに近く置く（タスクバーで小さくならないよう、余白は少しだけ）
margin = 0.04 * SIZE
scale = (SIZE - margin * 2) / W
ox = margin
# 三角形は重心が下にあるので、縦は真ん中より少し上に寄せる
oy = (SIZE - H * scale) / 2 - 0.02 * SIZE

big = Image.new('RGBA', (SIZE * SS, SIZE * SS), (0, 0, 0, 0))
draw = ImageDraw.Draw(big)


def pt(x, y):
    return ((ox + x * scale) * SS, (oy + y * scale) * SS)


for m in re.finditer(r'points="([^"]+)"', svg):
    nums = [float(n) for n in m.group(1).split()]
    draw.polygon([pt(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)], fill=color)
for m in re.finditer(r'<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"', svg):
    cx, cy, r = (float(v) for v in m.groups())
    x0, y0 = pt(cx - r, cy - r)
    x1, y1 = pt(cx + r, cy + r)
    draw.ellipse([x0, y0, x1, y1], fill=color)

big.resize((SIZE, SIZE), Image.LANCZOS).save(out)
print(f'wrote {out}')
