"""Check the ad hoc signature of a macOS arm64 executable, on any system. Uses no signing tool.

Usage: python3 croche/check-mac-signature.py dist/darwin-arm64/croche-code
Apple silicon kills an executable without a signature, or with a page that differs from its signed hash.
"""
import hashlib
import struct
import sys

data = open(sys.argv[1], "rb").read()
magic, cpu, _, _, count = struct.unpack_from("<5I", data)
assert (magic, cpu) == (0xFEEDFACF, 0x100000C), "not a macOS arm64 executable"
at, signature = 32, None
for _ in range(count):
    command, size = struct.unpack_from("<2I", data, at)
    if command == 0x1D:  # LC_CODE_SIGNATURE
        signature = struct.unpack_from("<2I", data, at + 8)
    at += size
assert signature, "no signature: macOS would kill it"
start, size = signature
assert start + size == len(data), "the signature does not end the file"
magic, _, blobs = struct.unpack_from(">3I", data, start)
assert magic == 0xFADE0CC0, "not an embedded signature"
slots = dict(struct.unpack_from(">2I", data, start + 12 + 8 * i) for i in range(blobs))
code = start + slots[0]
magic, _, _, flags, hashes, identifier, _, pages, limit = struct.unpack_from(">9I", data, code)
hash_size, hash_type, _, page_bits = struct.unpack_from("4B", data, code + 36)
assert (magic, hash_size, hash_type) == (0xFADE0C02, 32, 2), "not a SHA-256 code directory"
assert flags & 2, "not an ad hoc signature"
page = 1 << page_bits
assert limit == start and pages == (limit + page - 1) // page, "the signature does not cover the whole executable"
for i in range(pages):
    expected = data[code + hashes + 32 * i:code + hashes + 32 * (i + 1)]
    assert hashlib.sha256(data[i * page:min((i + 1) * page, limit)]).digest() == expected, f"page {i} differs from its signed hash"
name = data[code + identifier:data.index(b"\0", code + identifier)].decode()
print(f"ad hoc signature OK: {name}, {pages} pages of {page} bytes")
