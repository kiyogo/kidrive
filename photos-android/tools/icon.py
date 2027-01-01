# Xuất icon PNG cho Android 7 (không có adaptive icon).
import sys
from PIL import Image, ImageDraw
S = 4; n = 144 * S; im = Image.new('RGBA', (n, n)); g = ImageDraw.Draw(im); k = n / 72
g.rounded_rectangle((n*.04, n*.04, n*.96, n*.96), n*.2, fill='#1557C0')
p = lambda *a: [((x - 18) * k, (y - 18) * k) for x, y in a]
g.polygon(p((35,34),(46,34),(46,74),(35,74)), fill='white'); g.polygon(p((50,54),(67,34),(80,34),(63,54)), fill='white'); g.polygon(p((50,54),(63,54),(80,74),(67,74)), fill='#9CC2FF')
im.resize((144, 144), Image.LANCZOS).save(sys.argv[1])
