"""Fail closed if the container starts with an external network interface."""

import os
from pathlib import Path
import resource
import sys


def main():
    interfaces = {entry.name for entry in Path("/sys/class/net").iterdir()}
    if interfaces != {"lo"}:
        sys.stderr.write("PenPal analysis requires an isolated network namespace with loopback only.\n")
        return 78
    resource.setrlimit(resource.RLIMIT_CPU, (15, 18))
    runner = str(Path(__file__).with_name("runner.py"))
    os.execv("/usr/bin/timeout", ["timeout", "--signal=TERM", "--kill-after=2s", "20s", sys.executable, "-I", "-B", runner])


if __name__ == "__main__":
    raise SystemExit(main())
