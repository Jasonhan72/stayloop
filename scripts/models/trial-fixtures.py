# Regenerates lib/models/trialFixtures.ts: the two synthetic documents the weekly model-upgrade
# trial shows a candidate model (lib/models/trial.ts). A pay-stub IMAGE and a one-page offer-letter
# PDF, both about a made-up person, with values the trial checks exactly. Standard library only
# (no Pillow on the build machine), ASCII only (system python is 3.9).
#
#   python3 scripts/models/trial-fixtures.py
#
# Changing a value here changes what the trial expects: keep EXPECTED in lib/models/trial.ts in step.
import base64, io, os, struct, zlib

FONT = {
    'A': '01110,10001,10001,11111,10001,10001,10001', 'B': '11110,10001,10001,11110,10001,10001,11110',
    'C': '01110,10001,10000,10000,10000,10001,01110', 'D': '11110,10001,10001,10001,10001,10001,11110',
    'E': '11111,10000,10000,11110,10000,10000,11111', 'F': '11111,10000,10000,11110,10000,10000,10000',
    'G': '01110,10001,10000,10111,10001,10001,01111', 'H': '10001,10001,10001,11111,10001,10001,10001',
    'I': '01110,00100,00100,00100,00100,00100,01110', 'J': '00111,00010,00010,00010,00010,10010,01100',
    'K': '10001,10010,10100,11000,10100,10010,10001', 'L': '10000,10000,10000,10000,10000,10000,11111',
    'M': '10001,11011,10101,10101,10001,10001,10001', 'N': '10001,11001,10101,10011,10001,10001,10001',
    'O': '01110,10001,10001,10001,10001,10001,01110', 'P': '11110,10001,10001,11110,10000,10000,10000',
    'Q': '01110,10001,10001,10001,10101,10010,01101', 'R': '11110,10001,10001,11110,10100,10010,10001',
    'S': '01111,10000,10000,01110,00001,00001,11110', 'T': '11111,00100,00100,00100,00100,00100,00100',
    'U': '10001,10001,10001,10001,10001,10001,01110', 'V': '10001,10001,10001,10001,10001,01010,00100',
    'W': '10001,10001,10001,10101,10101,10101,01010', 'X': '10001,10001,01010,00100,01010,10001,10001',
    'Y': '10001,10001,01010,00100,00100,00100,00100', 'Z': '11111,00001,00010,00100,01000,10000,11111',
    '0': '01110,10001,10011,10101,11001,10001,01110', '1': '00100,01100,00100,00100,00100,00100,01110',
    '2': '01110,10001,00001,00010,00100,01000,11111', '3': '11110,00001,00001,01110,00001,00001,11110',
    '4': '00010,00110,01010,10010,11111,00010,00010', '5': '11111,10000,11110,00001,00001,10001,01110',
    '6': '00110,01000,10000,11110,10001,10001,01110', '7': '11111,00001,00010,00100,01000,01000,01000',
    '8': '01110,10001,10001,01110,10001,10001,01110', '9': '01110,10001,10001,01111,00001,00010,01100',
    '.': '00000,00000,00000,00000,00000,01100,01100', '-': '00000,00000,00000,11111,00000,00000,00000',
    ':': '00000,01100,01100,00000,01100,01100,00000', '$': '00100,01111,10100,01110,00101,11110,00100',
    ',': '00000,00000,00000,00000,01100,00100,01000', ' ': '00000,00000,00000,00000,00000,00000,00000',
}

STUB_LINES = [
    'PAY STUB',
    'EMPLOYER: MAPLE TEST FOODS LTD',
    'EMPLOYEE: ALEX SAMPLE',
    'PAY DATE: 2026-11-27',
    'GROSS PAY: $3,105.40',
    'NET PAY: $2,468.13',
]

LETTER_LINES = [
    'RENTAL OFFER LETTER',
    'Applicant: Alex Sample',
    'Unit: 12 Sample Street, Unit 4, Toronto',
    'Monthly rent: $2,150.00',
    'Lease start date: February 1, 2027',
]


def png(lines, scale=3, margin=18, gap=4):
    cw, ch = 6 * scale, (7 + gap) * scale
    width = margin * 2 + max(len(l) for l in lines) * cw
    height = margin * 2 + len(lines) * ch
    rows = [bytearray([255] * width) for _ in range(height)]
    for li, line in enumerate(lines):
        for ci, c in enumerate(line):
            glyph = FONT[c].split(',')
            for gy, bits in enumerate(glyph):
                for gx, bit in enumerate(bits):
                    if bit != '1':
                        continue
                    x0, y0 = margin + ci * cw + gx * scale, margin + li * ch + gy * scale
                    for y in range(y0, y0 + scale):
                        for x in range(x0, x0 + scale):
                            rows[y][x] = 0
    raw = b''.join(b'\x00' + bytes(r) for r in rows)

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 0, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def pdf(lines):
    text = 'BT /F1 14 Tf 72 720 Td 22 TL ' + ' '.join('(%s) Tj T*' % l.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)') for l in lines) + ' ET'
    objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        '<< /Length %d >>\nstream\n%s\nendstream' % (len(text), text),
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ]
    out = io.BytesIO()
    out.write(b'%PDF-1.4\n')
    offsets = []
    for i, body in enumerate(objs):
        offsets.append(out.tell())
        out.write(('%d 0 obj\n%s\nendobj\n' % (i + 1, body)).encode('ascii'))
    xref = out.tell()
    out.write(('xref\n0 %d\n' % (len(objs) + 1)).encode('ascii'))
    out.write(b'0000000000 65535 f \n')
    for off in offsets:
        out.write(('%010d 00000 n \n' % off).encode('ascii'))
    out.write(('trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, xref)).encode('ascii'))
    return out.getvalue()


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    target = os.path.join(here, '..', '..', 'lib', 'models', 'trialFixtures.ts')
    p, d = png(STUB_LINES), pdf(LETTER_LINES)
    body = (
        '// GENERATED by scripts/models/trial-fixtures.py -- do not edit by hand.\n'
        '// Two synthetic documents about a made-up person (no real data): a pay-stub image and a one-page\n'
        '// offer-letter PDF. lib/models/trial.ts shows them to a model and checks what it reads off them.\n'
        "export const TRIAL_STUB_PNG_BASE64 =\n  '%s'\n"
        "export const TRIAL_LETTER_PDF_BASE64 =\n  '%s'\n"
    ) % (base64.b64encode(p).decode('ascii'), base64.b64encode(d).decode('ascii'))
    with io.open(target, 'w', encoding='ascii') as f:
        f.write(body)
    scratch = os.environ.get('TRIAL_FIXTURE_DIR')
    if scratch:
        with open(os.path.join(scratch, 'trial-stub.png'), 'wb') as f:
            f.write(p)
        with open(os.path.join(scratch, 'trial-letter.pdf'), 'wb') as f:
            f.write(d)
    print('png %d bytes, pdf %d bytes -> %s' % (len(p), len(d), os.path.normpath(target)))


main()
