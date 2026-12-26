"""One run of install.sh from first install to update, offline, with a stand-in for curl and in a new home folder.

usage: test_install.py [a real croche-code file for this computer]
Without a file it installs a small stand-in, so it runs anywhere. With one it installs and starts that file.
"""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import time

here = Path(__file__).resolve().parent
real = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
arch = "arm64" if platform.machine() in ("arm64", "aarch64") else "x64"
own = f"{'darwin' if sys.platform == 'darwin' else 'linux'}-{arch}"
FAKE = '#!/bin/sh\n# %s\n[ -z "$FAKE_SAYS" ] || { echo "$FAKE_SAYS" >&2; exit 127; }\n[ "$1" = --version ] && [ "$HOME" != "$REAL_HOME" ]\n'
CURL = """#!/bin/sh
[ -z "$CURL_WAITS" ] || { touch "$CURL_WAITS"; exec sleep 30; }
[ -z "$CURL_FAILS" ] || exit 18
while [ $# -gt 1 ]; do [ "$1" != -o ] || out=$2; shift; done
case "$1" in "https://github.com/H1R-AI/croche-code/releases/download/v$VERSION/"*) ;; *) echo "wrong address $1" >&2; exit 22 ;; esac
echo "asked for ${1##*/}"
cp "$ASSETS/${1##*/}" "$out"
[ -z "$CURL_CORRUPTS" ] || echo x >> "$out"
"""
MV = """#!/bin/sh
for target; do :; done
[ -z "$MV_FAILS" ] || [ "${target##*/}" != croche-code ] || exit 1
exec /bin/mv "$@"
"""

with tempfile.TemporaryDirectory() as temp:
    temp = Path(temp).resolve()
    home, tools = temp / "a home", temp / "tools"
    home.mkdir()
    tools.mkdir()

    def tool(name, text):
        (tools / name).write_text(text)
        (tools / name).chmod(0o755)

    def assets(version, file=None):
        build = temp / f"build-{version}"
        for name in ("darwin-arm64", "linux-arm64", "linux-x64"):
            (build / name).mkdir(parents=True)
            target = build / name / "croche-code"
            if file and name == own:
                shutil.copy(file, target)
            else:
                target.write_text(FAKE % f"{version} {name}")
        notices = build / "notices"
        notices.write_text(f"notices {version}\n")
        out = temp / f"assets-{version}"
        subprocess.run([sys.executable, here / "pack.py", version, build, notices, notices, out], check=True,
                       stdout=subprocess.DEVNULL)
        return out

    def environment(version, **more):
        return {"HOME": str(home), "REAL_HOME": str(home), "PATH": f"{tools}:/usr/bin:/bin:/usr/sbin:/sbin", "SHELL": "/bin/zsh",
                "ASSETS": str(temp / f"assets-{version}"), "VERSION": version, **more}

    def install(version, **more):
        script = (temp / f"assets-{version}/install.sh").read_bytes()
        done = subprocess.run(["sh"], input=script, env=environment(version, **more), capture_output=True, timeout=60)
        return done.returncode, (done.stdout + done.stderr).decode()

    def check(condition, output):
        if not condition:
            sys.exit(f"FAIL\n{output}")

    tool("curl", CURL)
    tool("mv", MV)
    program, docs = home / ".local/bin/croche-code", home / ".local/share/croche-code"

    def check_licences(version, output):
        for name in ("LICENSE", "THIRD-PARTY-NOTICES.txt"):
            check((docs / version / name).read_text() == f"notices {version}\n", output)

    first = assets("1.0.0")

    # A script cut off at any line installs nothing.
    lines = (first / "install.sh").read_text().splitlines(keepends=True)
    for end in range(len(lines)):
        subprocess.run(["sh"], input="".join(lines[:end]).encode(), env=environment("1.0.0"), capture_output=True, timeout=20)
        check(not any(home.iterdir()), f"installed something from the first {end} lines")

    # First install: the program, its licences and the line for the terminal.
    code, said = install("1.0.0")
    check(code == 0 and "Croche Code 1.0.0 beta is installed" in said and ">> ~/.zshrc" in said, said)
    check(program.stat().st_mode & 0o777 == 0o755 and "1.0.0" in program.read_text(), said)
    check_licences("1.0.0", said)

    # An update that fails leaves the old program, says why in plain words, and cleans up.
    assets("1.0.1")
    old = program.read_bytes()
    system = platform.system()
    failures = [({"CURL_FAILS": "1"}, "did not finish"), ({"CURL_CORRUPTS": "1"}, "SHA-256"),
                ({"FAKE_SAYS": "odd"}, "The system said: odd"), ({"MV_FAILS": "1"}, "was not changed")]
    if system == "Linux":
        failures += [({"FAKE_SAYS": "libatomic.so.1: cannot open"}, "sudo apt install libatomic1")]
    for more, words in failures:
        code, said = install("1.0.1", **more)
        check(code == 1 and words in said and program.read_bytes() == old, said)
        check([p.name for p in program.parent.iterdir()] == ["croche-code"], said)
        check_licences("1.0.0", said)
    waits = temp / "waits"
    running = subprocess.Popen(["sh", temp / "assets-1.0.1/install.sh"], env=environment("1.0.1", CURL_WAITS=str(waits)),
                               stdout=subprocess.DEVNULL, start_new_session=True)
    end = time.monotonic() + 20
    while not waits.exists() and running.poll() is None and time.monotonic() < end:
        time.sleep(0.05)
    started = waits.exists()
    if running.poll() is None:
        os.killpg(running.pid, signal.SIGINT)
    check(started, f"the download did not start, exit {running.wait(20)}")
    check(running.wait(20) != 0 and [p.name for p in program.parent.iterdir()] == ["croche-code"], "Ctrl-C left files")

    # Each system gets its own file or one plain sentence.
    tool("sysctl", '#!/bin/sh\necho "$APPLE_SILICON"\n')
    tool("uname", '#!/bin/sh\n[ "$1" = -s ] && echo "$SYSTEM" || echo "$MACHINE"\n')
    for name, machine, silicon, answer in (
            ("Darwin", "arm64", "1", "darwin-arm64.tar.gz"), ("Darwin", "x86_64", "1", "darwin-arm64.tar.gz"),
            ("Darwin", "x86_64", "0", "does not run on Intel Macs"), ("Linux", "aarch64", "", "linux-arm64.tar.gz"),
            ("Linux", "x86_64", "", "linux-x64.tar.gz"), ("Linux", "i686", "", "not supported"),
            ("FreeBSD", "amd64", "", "not supported"), ("MINGW64_NT-10.0", "x86_64", "", "not supported")):
        code, said = install("1.0.1", SYSTEM=name, MACHINE=machine, APPLE_SILICON=silicon)
        check(answer in said and (code == 0) == answer.endswith("gz"), f"{name} {machine}: {said}")
    (tools / "uname").unlink()
    (tools / "sysctl").unlink()

    # The same line updates and deletes no file it did not make. With its folder in PATH there is nothing more to set up.
    personal = docs / "personal-notes/notes.txt"
    personal.parent.mkdir()
    personal.write_text("mine")
    assets("1.0.2", real)
    code, said = install("1.0.2", PATH=f"{program.parent}:{tools}:/usr/bin:/bin:/usr/sbin:/sbin")
    check(code == 0 and "Croche Code 1.0.2 beta is installed" in said and "PATH" not in said, said)
    check_licences("1.0.2", said)
    check(personal.read_text() == "mine", said)
    if not real:
        check("1.0.2" in program.read_text(), said)
    else:
        check(hashlib.sha256(program.read_bytes()).digest() == hashlib.sha256(real.read_bytes()).digest(), said)
        said += subprocess.run([program, "--version"], check=True, capture_output=True, text=True, timeout=60).stdout
        work = temp / "work"
        work.mkdir()
        start = subprocess.run([program, "hello"], cwd=work, env={"HOME": str(home), "PATH": "/usr/bin:/bin"},
                               stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        check("Run croche-code login to sign in." in start.stderr, start.stderr)
        said += start.stderr

    # A folder with the program's name is not a place to install to.
    program.unlink()
    program.mkdir()
    code, refused = install("1.0.1")
    check(code == 1 and "is a folder" in refused and not any(program.iterdir()), refused)
    check_licences("1.0.2", refused)
    print(said, end="")
    print(f"PASS on {system} {platform.machine()} with " + (f"the real file {real}" if real else "a stand-in program"))
