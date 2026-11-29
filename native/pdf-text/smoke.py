"""Run the standalone extractor against self-contained PDF fixtures."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile


def stream(data, attributes=b''):
    return (b'<< /Length %d %s >>\nstream\n' % (len(data), attributes)
            + data + b'\nendstream')


def document(contents):
    objects = [None, b'<< /Type /Catalog /Pages 2 0 R >>', None,
               b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
               stream(b'\x00', b'/Type /XObject /Subtype /Image /Width 1 /Height 1 '
                      b'/ColorSpace /DeviceGray /BitsPerComponent 8'),
               b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>',
               stream(b'/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
                      b'/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n'
                      b'2 beginbfchar\n<41> <4E2D>\n<42> <6587>\nendbfchar\n'
                      b'endcmap\nCMapName currentdict /CMap defineresource pop\nend end')]
    pages = []
    for data in contents:
        page = len(objects)
        pages.append(b'%d 0 R' % page)
        objects.extend([
            b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
            b'/Resources << /Font << /F1 3 0 R /F2 5 0 R >> /XObject << /Scan 4 0 R >> >> '
            b'/Contents %d 0 R >>' % (page + 1),
            stream(data),
        ])
    objects[2] = b'<< /Type /Pages /Count %d /Kids [%s] >>' % (len(pages), b' '.join(pages))
    output = bytearray(b'%PDF-1.4\n')
    offsets = [0]
    for index, obj in enumerate(objects[1:], 1):
        offsets.append(len(output))
        output.extend(b'%d 0 obj\n%s\nendobj\n' % (index, obj))
    xref = len(output)
    output.extend(b'xref\n0 %d\n0000000000 65535 f \n' % len(offsets))
    for offset in offsets[1:]:
        output.extend(b'%010d 00000 n \n' % offset)
    output.extend(b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(offsets), xref))
    return output


def text(content, x=60, y=720, font=b'F1'):
    return b'BT /%s 12 Tf %d %d Td (%s) Tj ET\n' % (font, x, y, content)


def verify(executable):
    with tempfile.TemporaryDirectory(prefix='a9-78-pdf-text-') as temporary:
        root = Path(temporary) / '文档 样例'
        root.mkdir()
        source = root / 'input.pdf'

        def run(payload, *args):
            source.write_bytes(payload)
            return subprocess.run([executable, *args], cwd=root, capture_output=True, timeout=15)

        initial = (text(b'Income and expenses') + text(b'Amount', y=690)
                   + text(b'12.50', x=200, y=690) + text(b'ABAB', y=660, font=b'F2'))
        healthy = run(document([initial, text(b'Page two, total 25.00')]), '--text-v1')
        assert healthy.returncode == 0 and not healthy.stderr, healthy
        result = json.loads(healthy.stdout.decode('utf-8'))
        assert result['schemaVersion'] == 1
        assert [item['page'] for item in result['pages']] == [1, 2]
        assert 'Amount\t12.50' in result['pages'][0]['text'], result
        assert '中文中文' in result['pages'][0]['text'], result
        assert 'Page two, total 25.00' in result['pages'][1]['text'], result

        image = b'q 320 0 0 560 60 125 cm /Scan Do Q\n'
        fixtures = [
            (document([image]), 6, 'A9_PDF_SCANNED_UNSUPPORTED'),
            (document([image + text(str(page).encode()) for page in range(1, 12)]),
             6, 'A9_PDF_SCANNED_UNSUPPORTED'),
            (b'this is not PDF', 3, 'A9_PDF_INVALID'),
            (b'X' * (4 * 1024 * 1024 + 1), 5, 'A9_PDF_INPUT_LIMIT'),
            (document([b''] * 257), 5, 'A9_PDF_INPUT_LIMIT'),
        ]
        for payload, code, error in fixtures:
            rejected = run(payload, '--text-v1')
            assert rejected.returncode == code and not rejected.stdout, rejected
            assert rejected.stderr.decode('ascii').strip() == error, rejected
        invalid_args = run(document([initial]), '--text-v1', 'other.pdf')
        assert invalid_args.returncode == 2 and not invalid_args.stdout, invalid_args
        assert invalid_args.stderr.decode('ascii').strip() == 'A9_PDF_REQUEST_INVALID', invalid_args
    print('PDF text CLI: 1 healthy and 6 rejection cases passed')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('usage: smoke.py <absolute a9_pdf_text path>')
    verify(str(Path(sys.argv[1]).resolve(strict=True)))
