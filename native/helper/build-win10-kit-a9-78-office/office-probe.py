"""Disposable fixture run by the packaged Python through the native helper."""

from base64 import b64encode
from importlib.metadata import version
import json
import os
from pathlib import Path
import subprocess
import sys


def wait_for_cancel():
    # The direct child reports its own creation time. The build-host observer
    # also opens both processes and independently verifies both parent edges.
    command = (
        '[Console]::WriteLine("A9_RELEASE_CHILD:"+$PID+":"'
        '+[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks);'
        '[Threading.Thread]::Sleep(60000); exit 73'
    )
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    encoded = b64encode(command.encode("utf-16le")).decode("ascii")
    child = subprocess.Popen(
        [str(powershell), "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        stdin=subprocess.DEVNULL, stdout=sys.stdout, stderr=sys.stderr,
    )
    return child.wait()


def probe():
    import et_xmlfile
    import openpyxl
    import xlrd

    print(json.dumps({
        "marker": "A9_D013_\u4e2d\u6587",
        "runtime": sys.version.split()[0],
        "utf8_mode": sys.flags.utf8_mode,
        "no_bytecode": sys.dont_write_bytecode,
        "cwd": os.getcwd(),
        "script": os.path.abspath(sys.argv[0]),
        "executable": sys.executable,
        "wheels": {
            "openpyxl": openpyxl.__version__,
            "et_xmlfile": version("et-xmlfile"),
            "xlrd": xlrd.__version__,
        },
        "wheel_files": {
            "openpyxl": openpyxl.__file__,
            "et_xmlfile": et_xmlfile.__file__,
            "xlrd": xlrd.__file__,
        },
    }, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    if Path(__file__).parent.name == "cancel":
        sys.exit(wait_for_cancel())
    probe()
