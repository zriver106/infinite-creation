"""Deterministic explicit-polygon mask and decoded-pixel audit; no model inference."""
import json
import sys
from PIL import Image, ImageDraw, ImageChops


def protected(spec):
    size = spec['source_size']
    mask = Image.new('L', (size['width'], size['height']), 0)
    draw = ImageDraw.Draw(mask)
    for polygon in spec['protection']['polygons']:
        draw.polygon([tuple(p) for p in polygon], fill=255)
    return mask


def run(req):
    spec = req['spec']
    full = protected(spec)
    i = spec['inner']
    box = (i['x'], i['y'], i['x'] + i['width'], i['y'] + i['height'])
    if req['action'] == 'mask':
        mask = full.crop(box)
        count = mask.histogram()[255]
        if not count or count == i['width'] * i['height']:
            raise ValueError('Protection must intersect inner and leave editable pixels')
        # No anti-aliasing or alpha inversion: red=255 means fully protected.
        with open(req['output'], 'xb') as out:
            mask.convert('RGB').save(out, format='PNG')
        return {'protected_pixels_in_inner': count, 'protected_pixels_total': full.histogram()[255], 'channel': 'red'}
    if req['action'] != 'verify':
        raise ValueError('Unknown mask operation')
    original = Image.open(req['source']).convert('RGBA')
    output = Image.open(req['output']).convert('RGBA')
    if original.size != full.size or output.size != full.size:
        raise ValueError('Pixel verification dimensions changed')
    diff = ImageChops.difference(original, output)
    r, g, b, a = diff.split()
    changed = ImageChops.lighter(ImageChops.lighter(r, g), ImageChops.lighter(b, a)).point(lambda v: 255 if v else 0)
    outside = Image.new('L', full.size, 255)
    outside.paste(0, box)
    outside_changed = ImageChops.multiply(changed, outside).histogram()[255]
    protected_changed = ImageChops.multiply(changed, full).histogram()[255]
    return {'ok': not outside_changed and not protected_changed, 'outside_inner_changed_pixels': outside_changed,
            'protected_changed_pixels': protected_changed, 'protected_pixels_total': full.histogram()[255],
            'measurement': 'decoded RGBA bytes; explicit polygon union plus outside inner'}


if __name__ == '__main__':
    print(json.dumps(run(json.load(sys.stdin))))
