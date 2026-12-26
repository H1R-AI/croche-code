"""Write THIRD-PARTY-NOTICES.txt for a Croche Code build: Pi, Node.js, the Croche packages, npm packages and musl.

usage: notices.py <dist/PLATFORM/meta.json> <Node LICENSE> <musl COPYRIGHT> <output>
Run it in the checkout that made the build. It stops at a bundled package without a licence text.
"""
import json
from pathlib import Path
import re
import sys

meta, node, musl, output = map(Path, sys.argv[1:])
# These two publish no licence file. The first has its text in the README; the second names MIT in package.json only,
# and its repository holds this copyright line.
NO_FILE = {"data-uri-to-buffer", "standardwebhooks"}
root = Path.cwd()
bundle = next(v for k, v in json.loads(meta.read_text())["outputs"].items() if k.endswith("bundle.mjs"))
packages, own = {}, []
for name, use in bundle["inputs"].items():
    path = re.sub(r"^[a-z][a-z-]+:(?=[./np])", "", name)
    if not use["bytesInOutput"] or not (root / path).is_file():
        continue
    if path.startswith("dist/"):  # The two Croche packages, bundled alone by build.mjs.
        continue
    if "node_modules/" not in path:
        own.append(root / path)
        continue
    head, tail = path.rsplit("node_modules/", 1)
    parts = tail.split("/")
    folder = root / head / "node_modules" / "/".join(parts[:2 if parts[0].startswith("@") else 1])
    info = json.loads((folder / "package.json").read_text())
    packages[f"{info['name']} {info['version']}"] = (folder, info)

sections = [("Pi (Croche Code is built on Pi)", (root / "LICENSE").read_text()),
            ("Node.js", node.read_text()), ("musl (Linux x64 file only)", musl.read_text())]
# Croche Code uses the Croche SDK and CLI like any other app: they and the Croche service have their own terms.
for name in ("croche", "croche-cli"):
    folder = root / "node_modules/@h1r-ai" / name
    title = f"@h1r-ai/{name} {json.loads((folder / 'package.json').read_text())['version']}"
    sections += [(f"{title} (its own licence)", "The MIT licence does not cover the Croche SDK and CLI.\n\n" + (folder / "LICENSE").read_text()),
                 (f"{title}: third-party parts", (folder / "THIRD-PARTY-NOTICES").read_text())]
for folder in sorted({p for f in own for p in f.parents if (p / "THIRD_PARTY_NOTICES").exists()}):
    for file in sorted(p for p in (folder / "THIRD_PARTY_NOTICES").rglob("*") if p.is_file()):
        sections.append((f"Code inside Pi: {file.stem}", file.read_text()))
# Pi keeps some copied code with its notice at the top of the file.
seen = set()
for file in own:
    for comment in re.findall(r"/\*.*?\*/", file.read_text(), re.S):
        text = re.sub(r"^[ \t]*/?\*+/?[ \t]?", "", comment, flags=re.M).strip()
        if "copyright" in text.lower() and text not in seen:
            seen.add(text)
            sections.append((f"Code inside Pi: {file.stem}", text))
missing = []
for title, (folder, info) in sorted(packages.items()):
    files = sorted(p for p in folder.iterdir() if p.is_file() and re.match(r"licen[sc]e|copying|notice", p.name, re.I))
    if files:
        text = "\n\n".join(p.read_text() for p in files)
    elif info["name"] in NO_FILE:
        readme = (folder / "README.md").read_text()
        found = re.search(r"\(The MIT License\).*?SOFTWARE\.", readme, re.S)
        text = found.group() if found else (Path(__file__).parent / f"{info['name']}.LICENSE").read_text()
    else:
        missing.append(title)
        continue
    sections.append((f"{title} ({info.get('license')})", text))
if missing:
    sys.exit("No licence text for: " + ", ".join(missing))
line = "=" * 80
output.write_text("Croche Code contains the software below. Each part has its own licence. Croche Code is a separate app that\n"
                  "uses the Croche SDK. The SDK and the Croche service have their own terms.\n" +
                  "".join(f"\n{line}\n{title}\n{line}\n\n{text.strip()}\n" for title, text in sections))
print(f"{len(sections)} sections, {len(packages)} npm packages, {output.stat().st_size} bytes")
