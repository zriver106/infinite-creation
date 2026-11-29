"""IC deterministic UI projection. No model, OCR, inferred corners, or asset adoption."""
import json
import sys
from PIL import Image, ImageDraw, ImageChops


def solve(rows, rhs):
    a = [list(row) + [value] for row, value in zip(rows, rhs)]
    for k in range(8):
        pivot = max(range(k, 8), key=lambda j: abs(a[j][k]))
        a[k], a[pivot] = a[pivot], a[k]
        if abs(a[k][k]) < 1e-10:
            raise ValueError('Degenerate screen transform')
        divisor = a[k][k]
        a[k] = [v / divisor for v in a[k]]
        for j in range(8):
            if j != k:
                value = a[j][k]
                a[j] = [u - value * v for u, v in zip(a[j], a[k])]
    return [a[j][-1] for j in range(8)]


def run(request):
    p = request['plan']
    base = Image.open(request['base']).convert('RGB')
    master = Image.open(request['master']).convert('RGBA')
    if base.size != (p['width'], p['height']):
        raise ValueError('Base dimensions changed')
    if abs(p['viewport']['aspect'] - master.width / master.height) > 1e-6:
        raise ValueError('Viewport/master aspect mismatch; no padding or stretching allowed')
    if master.getchannel('A').getextrema()[0] != 255:
        raise ValueError('UI master must be opaque; transparent pixels would expose the old page')
    if p['opacity'] != 1:
        raise ValueError('Partial opacity would expose the old page')
    # Matching rectified viewport ratio keeps glyphs and replaces the entire page.
    vw, vh = master.size
    scale, pad = 1, (0, 0)
    viewport = master
    rows, rhs = [], []
    for (x, y), (u, v) in zip(p['quad'], [(0, 0), (vw - 1, 0), (vw - 1, vh - 1), (0, vh - 1)]):
        rows.extend([[x, y, 1, 0, 0, 0, -u*x, -u*y], [0, 0, 0, x, y, 1, -v*x, -v*y]])
        rhs.extend([u, v])
    inverse = solve(rows, rhs)
    warped = viewport.transform(base.size, Image.Transform.PERSPECTIVE, inverse, Image.Resampling.BICUBIC, fillcolor=(0, 0, 0, 0))
    screen = Image.new('L', base.size, 0)
    ImageDraw.Draw(screen).polygon([tuple(q) for q in p['quad']], fill=255)
    foreground = Image.new('L', base.size, 0)
    draw = ImageDraw.Draw(foreground)
    for polygon in p['occlusion']['polygons']:
        draw.polygon([tuple(q) for q in polygon], fill=255)
    foreground = ImageChops.multiply(foreground, screen)
    foreground.save(request['mask'])
    alpha = ImageChops.multiply(warped.getchannel('A'), screen)
    alpha = ImageChops.multiply(alpha, ImageChops.invert(foreground))
    alpha = alpha.point(lambda value: round(value * p['opacity']))
    visible = sum(alpha.histogram()[1:])
    if visible < 16:
        raise ValueError('No readable visible screen region remains')
    # Outside the exact screen/foreground mask these are original RGB pixels.
    Image.composite(warped.convert('RGB'), base, alpha).save(request['output'])
    with open(request['manifest'], 'w', encoding='utf-8') as handle:
        json.dump({'inverse_perspective': inverse, 'viewport_size': [vw, vh], 'master_size': list(master.size), 'uniform_scale': scale, 'padding': list(pad), 'visible_pixels': visible, 'plan': p}, handle, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as handle:
        run(json.load(handle))
