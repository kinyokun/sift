"""Make a fresh 1,000-file APFS album from the 16 locally supplied JPEGs."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import sys

if len(sys.argv) != 3:
    raise SystemExit("usage: python3 prepare.py SOURCE_DIR NEW_ALBUM_DIR")

source, dest = map(Path, sys.argv[1:])
samples = json.loads(Path(__file__).with_name("samples.json").read_text())
for sample in samples:
    photo = source / sample["name"]
    data = photo.read_bytes()
    if not data.startswith(b"\xff\xd8"):
        raise SystemExit(f"Missing or invalid JPEG: {photo}")
    if hashlib.sha256(data).hexdigest() != sample["sha256"]:
        print("Different source bytes:", sample["name"], file=sys.stderr)

dest.mkdir()  # refuse to overwrite an existing folder
clone = ctypes.CDLL(None, use_errno=True).clonefile
clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
clone.restype = ctypes.c_int
for i in range(1_000):
    photo = source / samples[i % len(samples)]["name"]
    target = dest / f"Grid_{i + 1:04}.jpg"
    if clone(os.fsencode(photo), os.fsencode(target), 0):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(target))
    if photo.stat().st_ino == target.stat().st_ino or photo.stat().st_size != target.stat().st_size:
        raise RuntimeError(f"Failed to clone {photo}")
