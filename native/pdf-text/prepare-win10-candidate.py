"""Prepare a Win10 two-directory build from the pinned PDFium offline inputs."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import shutil
import tarfile
from zipfile import ZIP_STORED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
LOCK_PATH = HERE.parent.parent / 'release/win7-product-v3/a9-78-pdfium-candidate-source-lock.json'
MANIFEST = 'BUILD_INPUTS_MANIFEST.json'
SOURCE_LOCK = 'a9-78-pdfium-source-lock.json'


def digest(data):
    return sha256(data).hexdigest()


def checked(data, expected, name):
    if digest(data) != expected:
        raise ValueError('A9_PDF_CANDIDATE_INPUT_HASH: ' + name)
    return data


def json_bytes(value):
    return (json.dumps(value, indent=2, ensure_ascii=True) + '\n').encode('ascii')


def replace_once(text, original, replacement):
    if text.count(original) != 1:
        raise ValueError('A9_PDF_CANDIDATE_DRIVER_ANCHOR: ' + original.splitlines()[0])
    return text.replace(original, replacement)


def candidate_inputs(base_kit, notices, lock):
    raw = checked(base_kit.read_bytes(), lock['baseKitSha256'], base_kit.name)
    with ZipFile(BytesIO(raw)) as kit:
        manifest = json.loads(kit.read(MANIFEST))
        rows = manifest['files']
        paths = {row['path'] for row in rows}
        if len(paths) != 25 or len(rows) != len(paths) or len(kit.namelist()) != 26 or set(kit.namelist()) != paths | {MANIFEST}:
            raise ValueError('A9_PDF_CANDIDATE_BASE_CLOSURE')
        files = {}
        for row in rows:
            name = row['path']
            data = checked(kit.read(name), row['sha256'], name)
            if len(data) != row['size']:
                raise ValueError('A9_PDF_CANDIDATE_INPUT_SIZE: ' + name)
            files[name] = data

    source = json.loads(checked(files[SOURCE_LOCK], lock['baseSourceLockSha256'], SOURCE_LOCK))
    for pin in lock['noticeInputs']:
        name = pin['filename']
        files['notice-inputs/' + name] = checked((notices / name).read_bytes(), pin['sha256'], name)
    zlib = lock['zlibAttribution']
    archive = checked(files['inputs/' + zlib['archive']], zlib['archiveSha256'], zlib['archive'])
    headers = []
    with tarfile.open(fileobj=BytesIO(archive), mode='r:gz') as source_archive:
        for member, expected in zlib['members'].items():
            data = checked(source_archive.extractfile(member).read(), expected, member)
            end = data.find(b'*/')
            if not data.startswith(b'/*') or end < 0:
                raise ValueError('A9_PDF_CANDIDATE_ZLIB_ATTRIBUTION: ' + member)
            headers.append(member.encode('ascii') + b'\n' + data[:end + 2])
    if sum(b'Copyright (C) 2017 ARM, Inc.' in header for header in headers) != 2:
        raise ValueError('A9_PDF_CANDIDATE_ZLIB_ARM_NOTICE_COUNT')
    files['notice-inputs/zlib-ARM-source-notices.txt'] = b'\n\n'.join(headers) + b'\n'
    files[LOCK_PATH.name] = LOCK_PATH.read_bytes()
    files['extractor/BUILD.gn'] = (HERE / 'BUILD.gn').read_bytes()
    for name in ('main.cpp', 'smoke.py'):
        checked((HERE / name).read_bytes(), digest(files['extractor/' + name]), name)
    manifest['status'] = 'CANDIDATE_BUILD_INPUTS_ONLY'
    manifest['upstreamCommit'] = source['upstream']['commit']
    manifest['files'] = [
        {'path': name, 'size': len(data), 'sha256': digest(data)}
        for name, data in sorted(files.items())
    ]
    files[MANIFEST] = json_bytes(manifest)
    return files


def candidate_driver(base_driver, lock, kit_sha, member_count):
    text = checked(base_driver.read_bytes(), lock['baseWin10DriverSha256'], base_driver.name).decode('utf-8')
    text = replace_once(text, 'from contextlib import contextmanager\n', '')
    text = replace_once(text, lock['baseKitSha256'], kit_sha)
    text = replace_once(text, 'len(rows) != 25 or len(names) != 26',
                        'len(rows) != %d or len(names) != %d' % (member_count, member_count + 1))
    text = replace_once(text, "            'use_custom_libcxx=false clang_use_chrome_plugins=false')",
                        "            'use_custom_libcxx=false clang_use_chrome_plugins=false '\n"
                        "            'symbol_level=1 use_full_pdb_paths=false')")
    first = "    json_file('verbose-link-command',"
    last = "    for label in ('headers', 'imports', 'dependents'):"
    if text.count(first) != 1 or text.count(last) != 1:
        raise ValueError('A9_PDF_CANDIDATE_DRIVER_LINK_ANCHOR')
    start, end = text.index(first), text.index(last)
    if start >= end:
        raise ValueError('A9_PDF_CANDIDATE_DRIVER_LINK_ORDER')
    text = text[:start] + r"""    response = (build / 'a9_pdf_text.exe.rsp').read_text(encoding='ascii').lower()
    if any(flag not in response for flag in (
            '/pdbaltpath:%_pdb%', '/pdbsourcepath:o:\\fake\\prefix', '/manifest:embed', '/manifestuac:no',
            '/manifestinput:', '/incremental:no')) or 'as_invoker.manifest' not in response or 'compatibility.manifest' not in response:
        raise RuntimeError('Candidate linker options do not match the frozen profile.')
    # The verbose diagnostic has its own EXE and PDB. The canonical build is
    # audited and tested even if the separate link produces different bytes.
    diagnostic = target_link[0].replace('/OUT:./a9_pdf_text.exe ', '/OUT:./a9_pdf_text-diagnostic.exe ')
    if diagnostic.count('/PDB:./a9_pdf_text.exe.pdb') != 1:
        raise RuntimeError('Unexpected PDB argument in diagnostic link.')
    diagnostic = diagnostic.replace('/PDB:./a9_pdf_text.exe.pdb', '/PDB:./a9_pdf_text-diagnostic.exe.pdb') + ' /verbose'
    json_file('verbose-link-command', {'command': diagnostic, 'cwd': str(build)})
    with (ROOT / 'verbose-link.out').open('xb') as stdout, (ROOT / 'verbose-link.err').open('xb') as stderr:
        subprocess.run(diagnostic, executable=clangbin / 'lld-link.exe', cwd=build, env=env, stdout=stdout,
                       stderr=stderr, stdin=subprocess.DEVNULL, timeout=90, check=True)
    if sha(exe) != sha(saved):
        raise RuntimeError('Diagnostic link changed the canonical artifact.')
    json_file('diagnostic-link', {'canonicalSha256': sha(saved), 'diagnosticSha256': sha(build / 'a9_pdf_text-diagnostic.exe'),
                                  'verboseLinkExitCode': 0})
""" + text[end:]
    scratch_start = text.index('@contextmanager\ndef replay_scratch():')
    main_start = text.index("if __name__ == '__main__':", scratch_start)
    text = text[:scratch_start] + text[main_start:]
    text = replace_once(text, '            with replay_scratch() as directory:\n',
                        "            with tempfile.TemporaryDirectory(prefix='a9pdf-candidate-') as name:\n"
                        "                directory = Path(name).resolve(strict=True)\n")
    compile(text, 'build.py', 'exec')
    return text.encode('utf-8')


def prepare(args):
    lock = json.loads(LOCK_PATH.read_bytes())
    if lock['schemaVersion'] != 1 or lock['profileId'] != 'WIN7_X64_PDFIUM_TEXT_CLI_CANDIDATE_PREPARATION':
        raise ValueError('A9_PDF_CANDIDATE_LOCK_IDENTITY')
    files = candidate_inputs(args.base_kit, args.notice_inputs, lock)
    args.output.mkdir()
    complete = False
    try:
        archive_path = args.output / 'kit.zip'
        with ZipFile(archive_path, 'x') as archive:
            for name, data in sorted(files.items()):
                # ZIP_STORED keeps bytes stable across zlib versions. Most
                # upstream archive members are already compressed.
                archive.writestr(ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0)), data, compress_type=ZIP_STORED)
        kit_sha = digest(archive_path.read_bytes())
        driver = candidate_driver(args.base_driver, lock, kit_sha, len(files) - 1)
        (args.output / 'build.py').write_bytes(driver)
        result = {'status': 'CANDIDATE_BUILD_INPUTS_ONLY', 'kitSha256': kit_sha,
                  'manifestSha256': digest(files[MANIFEST]), 'members': len(files) - 1,
                  'driverSha256': digest(driver), 'windowsBuild': 'NOT_PERFORMED'}
        (args.output / 'prepared.json').write_bytes(json_bytes(result))
        complete = True
    finally:
        if not complete:
            shutil.rmtree(args.output)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('--base-kit', '--base-driver', '--notice-inputs', '--output'):
        parser.add_argument(option, required=True, type=Path)
    print(json.dumps(prepare(parser.parse_args())))
