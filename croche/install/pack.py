"""Pack the three tested files into the release assets. Publishes nothing.

usage: pack.py <version> <folder with PLATFORM/croche-code> <LICENSE> <THIRD-PARTY-NOTICES.txt> <new output folder>
The output has one archive per platform, SHA256SUMS and install.sh with the version and checksums filled in.
"""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import io
from pathlib import Path
import re
import sys
import tarfile

version, build, license_file, notices, out = sys.argv[1], *map(Path, sys.argv[2:])
if not re.fullmatch(r"\d+\.\d+\.\d+", version):
    sys.exit("The version must look like 0.8.2")
script = (Path(__file__).parent / "install.sh").read_text().replace("@VERSION@", version)
out.mkdir()


def pack(platform):
    target = out / f"croche-code-{version}-{platform}.tar.gz"
    # Fixed times and owners: the same input gives the same checksum.
    with target.open("wb") as raw, gzip.GzipFile("", "wb", 6, raw, mtime=0) as packed, \
            tarfile.open(fileobj=packed, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name, source, mode in (("croche-code", build / platform / "croche-code", 0o755),
                                   ("LICENSE", license_file, 0o644), ("THIRD-PARTY-NOTICES.txt", notices, 0o644)):
            data = source.read_bytes()
            entry = tarfile.TarInfo(name)
            entry.size, entry.mode = len(data), mode
            tar.addfile(entry, io.BytesIO(data))
    return target.name, hashlib.sha256(target.read_bytes()).hexdigest()


platforms = "darwin-arm64", "linux-arm64", "linux-x64"
with ThreadPoolExecutor() as pool:
    sums = dict(pool.map(pack, platforms))
for platform, value in zip(platforms, list(sums.values())):
    script = script.replace(f"@SHA256_{platform.upper().replace('-', '_')}@", value)
if re.search(r"@[A-Z0-9_]+@", script):
    sys.exit("install.sh has a placeholder that pack.py does not fill")
(out / "install.sh").write_text(script)
sums["install.sh"] = hashlib.sha256(script.encode()).hexdigest()
(out / "SHA256SUMS").write_text("".join(f"{value}  {name}\n" for name, value in sums.items()))
print((out / "SHA256SUMS").read_text(), end="")
