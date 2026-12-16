#!/usr/bin/env python3
# بيجهّز ملفات القياس: 12 و60 و90 صفحة، 2481×3508 (300dpi)، ملصق QR كل 3 صفحات بكود مختلف.
# الصفحة الواحدة ~500 كيلو (زي ملف المراجع).
# الاستخدام: python3 make_fixtures.py <appRoot> <outDir>
import os
import sys
import subprocess
import numpy as np
from PIL import Image

APP = sys.argv[1]
OUT = sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
QR = os.path.join(OUT, 'qr')
os.makedirs(OUT, exist_ok=True)

W, H = 2481, 3508

subprocess.run(['node', os.path.join(HERE, 'mkqr.js'), APP, QR], check=True)


def page(seed):
    rnd = np.random.default_rng(seed)
    a = np.full((H, W, 3), 250, dtype=np.int16)
    for y in range(120, H - 120, 58):
        x = W - 60
        while x > 60:
            w = int(rnd.integers(40, 160))
            if x - w < 60:
                break
            a[y:y + 22, x - w:x] = 35
            x -= w + int(rnd.integers(10, 26))
    a = np.clip(a + rnd.normal(0, 6, a.shape[:2])[:, :, None], 0, 255).astype(np.uint8)
    return Image.fromarray(a)


def build(count, path):
    files = []
    for i in range(count):
        code = 'ZK%d' % (3000 + i // 3)
        im = page(i + 1)
        # ركن الملصق لازم يفضل فاضي في كل الصفحات: لو فيه حبر في الركن السيرفر
        # بيفتكره ملصق مش مقروء ويحوّل الصفحة لـ«غير معروف» بدل ما يربطها بالطالب.
        im.paste((255, 255, 255), (W - 700, 0, W, 620))
        if i % 3 == 0:
            qr = Image.open(os.path.join(QR, code + '.png')).convert('RGB')
            im.paste(qr.resize((380, 380)), (W - 500, 60))
        fp = os.path.join(OUT, 'p%03d.jpg' % i)
        im.save(fp, quality=62, subsampling=2)
        files.append(fp)
    subprocess.run(['node', os.path.join(HERE, 'mkpdf.js'), APP, path] + files, check=True)


for n in (12, 60, 90):
    p = os.path.join(OUT, 'batch%d.pdf' % n)
    build(n, p)
    print('built', p, os.path.getsize(p) // 1048576, 'MB')
