"""Assemble a local PDFium source and tools tree from the offline kit."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import shutil
import tarfile
from zipfile import ZipFile


def verify(data, expected, name):
    if sha256(data).hexdigest() != expected:
        raise ValueError('A9_PDF_BUILD_HASH_MISMATCH: ' + name)
    return data


def read_input(root, pin):
    name = pin['filename']
    if not isinstance(name, str) or not name or any(char in name for char in '/\\:') or name in ('.', '..'):
        raise ValueError('A9_PDF_BUILD_INPUT_NAME')
    file = root / name
    if file.is_symlink() or not file.is_file():
        raise ValueError('A9_PDF_BUILD_INPUT_MISSING: ' + name)
    with file.open('rb') as stream:
        payload = stream.read(128 * 1024 * 1024 + 1)
    if len(payload) > 128 * 1024 * 1024:
        raise ValueError('A9_PDF_BUILD_INPUT_LIMIT: ' + name)
    return verify(payload, pin['sha256'], name)


def local_path(root, name):
    parts = PurePosixPath(name).parts
    if name.startswith('/') or not parts or '..' in parts or any(char in name for char in '\\:\x00'):
        raise ValueError('A9_PDF_BUILD_ARCHIVE_PATH: ' + name)
    return root.joinpath(*parts)


def unpack_source(data, target):
    with tarfile.open(fileobj=BytesIO(data), mode='r:*') as archive:
        seen = set()
        for member in archive:
            file = local_path(target, member.name)
            key = file.relative_to(target).as_posix().casefold()
            if key in seen or not (member.isfile() or member.isdir()):
                raise ValueError('A9_PDF_BUILD_ARCHIVE_MEMBER: ' + member.name)
            seen.add(key)
            if member.isdir():
                file.mkdir(parents=True, exist_ok=True)
            else:
                file.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, file.open('xb') as output:
                    shutil.copyfileobj(source, output)


def stage(kit, output):
    lock = json.loads((kit / 'a9-78-pdfium-source-lock.json').read_text(encoding='utf-8'))
    if lock.get('schemaVersion') != 1 or lock.get('profileId') != 'WIN7_X64_PDFIUM_TEXT_CLI':
        raise ValueError('A9_PDF_BUILD_SOURCE_LOCK_UNSUPPORTED')
    input_root = kit / 'inputs'
    upstream = lock['upstream']
    candidate = lock['buildInputsCandidate']
    output.mkdir()
    complete = False
    try:
        root = output / 'pdfium'
        root.mkdir()
        unpack_source(read_input(input_root, upstream['archive']), root)
        verify((root / 'LICENSE').read_bytes(), upstream['licenseSha256'], 'LICENSE')
        verify((root / 'DEPS').read_bytes(), upstream['depsSha256'], 'DEPS')
        for pin in candidate['sourceDependencies']:
            path = local_path(root, pin['destination'])
            path.mkdir(parents=True, exist_ok=True)
            unpack_source(read_input(input_root, pin), path)
        tool_directory = output / 'tools'
        tool_directory.mkdir()
        tools = candidate['windowsHostTools']
        for key, member in (('gn', 'gn.exe'), ('ninja', 'ninja.exe')):
            pin = tools[key]
            with ZipFile(BytesIO(read_input(input_root, pin))) as archive:
                binary = verify(archive.read(member), pin['members'][member], member)
            (tool_directory / member).write_bytes(binary)
        clang = tools['clang']
        clang_root = root / 'third_party/llvm-build/Release+Asserts'
        clang_root.mkdir(parents=True)
        unpack_source(read_input(input_root, clang), clang_root)
        for name, digest in clang['members'].items():
            verify(local_path(clang_root, name).read_bytes(), digest, name)
        # Chromium's updater derives this stamp from the pinned catalog version.
        (clang_root / 'cr_build_revision').write_bytes((clang['version'] + '\n').encode('ascii'))
        # The pinned DEPS declares an empty gclient_gn_args list.
        (root / 'build/config/gclient_args.gni').touch(exist_ok=False)
        shutil.copytree(kit / 'extractor', root / 'a9_pdf_text')
        complete = True
    finally:
        if not complete:
            shutil.rmtree(output)
    return {'status': 'SOURCE_AND_TOOLS_STAGED', 'upstreamCommit': upstream['commit'], 'windowsBuild': 'NOT_PERFORMED'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        result = stage(Path(__file__).resolve().parent, args.output.resolve())
        print(json.dumps(result))
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, str(error) + '\n')
