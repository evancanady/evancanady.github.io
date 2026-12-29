#!/usr/bin/env python3
"""Update the photos page from ~/Pictures/Website Photos.

    python3 scripts/update_photos.py             # prepare, then ask to publish
    python3 scripts/update_photos.py --no-push   # prepare only

Put photos in the folder to add them; take them out to remove them. Originals are
never changed. Published copies get random names and carry no metadata: no location,
date, camera or original file name. Capture dates are read here only to sort the page,
and are remembered in a hidden file beside the originals, never in the repo.
"""

import argparse
import hashlib
import json
import os
import secrets
import struct
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True   # keep scripts/ free of __pycache__
from site_publish import REPO, publish

SOURCE = Path.home() / "Pictures" / "Website Photos"
STATE = SOURCE / ".published.json"          # private: file hash -> random id and date
PHOTOS = REPO / "assets" / "photos"
OUTPUT = REPO / "_data" / "photos.json"
TYPES = {".jpg", ".jpeg", ".heic", ".heif", ".png", ".tif", ".tiff"}
SIZES = {"s": 800, "m": 1800}               # page copies, longest side; clicks open the full file
MAX_MB = 95                                 # GitHub refuses files over 100 MB


# --- Metadata ---------------------------------------------------------------

def exif_orientation(payload):
    """Orientation from an Exif segment, or 1."""
    t = payload[6:]
    e = "<" if t[:2] == b"II" else ">"
    start = struct.unpack(e + "I", t[4:8])[0]
    for i in range(struct.unpack(e + "H", t[start:start + 2])[0]):
        entry = t[start + 2 + 12 * i:start + 14 + 12 * i]
        if struct.unpack(e + "H", entry[:2])[0] == 0x0112:
            return struct.unpack(e + "H", entry[8:10])[0]
    return 1


def orientation_segment(value):
    """An Exif segment holding the orientation and nothing else."""
    body = b"Exif\0\0MM\0*" + struct.pack(">IHHHIHHI", 8, 1, 0x0112, 3, 1, value, 0, 0)
    return b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body


def segments(data):
    """Yield (marker, bytes, payload) up to the end-of-image marker. Compressed image
    data comes with its scan header; anything after the image is left out."""
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG")
    i = 2
    while True:
        while data[i + 1] == 0xFF:
            i += 1
        if data[i] != 0xFF:
            raise ValueError("damaged JPEG")
        marker = data[i + 1]
        if marker == 0xD9:
            return
        end = i + 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
        payload = data[i + 4:end]
        if marker == 0xDA:
            while True:
                end = data.index(b"\xff", end)
                if data[end + 1] == 0 or 0xD0 <= data[end + 1] <= 0xD7:
                    end += 2
                else:
                    break
        yield marker, data[i:end], payload
        i = end


def needed(marker, payload):
    """Image data, the color profile and Adobe's color flag. Everything else goes."""
    if 0xE0 <= marker <= 0xEF:
        return (marker == 0xE2 and payload.startswith(b"ICC_PROFILE\0")
                or marker == 0xEE and payload.startswith(b"Adobe"))
    return marker != 0xFE


def clean(data):
    """The same JPEG without metadata. The image itself is copied, not re-encoded."""
    turn, kept = 1, []
    for marker, raw, payload in segments(data):
        if marker == 0xE1 and payload.startswith(b"Exif\0\0"):
            turn = exif_orientation(payload)
        if needed(marker, payload):
            kept.append(raw)
    head = orientation_segment(turn) if 2 <= turn <= 8 else b""
    return b"\xff\xd8" + head + b"".join(kept) + b"\xff\xd9"


def problems(path):
    """Why a finished file must not be published, or None."""
    data = path.read_bytes()
    allowed = {orientation_segment(n) for n in range(2, 9)}
    size = 2
    for marker, raw, payload in segments(data):
        size += len(raw)
        if raw not in allowed and not needed(marker, payload):
            return f"has metadata (marker {marker:02X})"
    if size + 2 != len(data):
        return "has extra data after the image"
    if len(data) > MAX_MB * 1e6:
        return f"is over {MAX_MB} MB, more than GitHub accepts"


def display_size(path):
    """Width and height as shown, after any rotation."""
    turn = 1
    for marker, _, p in segments(path.read_bytes()):
        if marker == 0xE1:
            turn = exif_orientation(p)
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack(">HH", p[1:5])
            return (h, w) if turn >= 5 else (w, h)
    raise ValueError("no image size")


# --- Preparing --------------------------------------------------------------

def sips(*args):
    r = subprocess.run(["sips", *map(str, args)], capture_output=True, text=True)
    if r.returncode or "Error" in r.stderr:
        raise RuntimeError(r.stderr.strip() or "sips failed")
    return r.stdout


def taken(path):
    """When the photo was taken, or the file's date if it doesn't say."""
    text = sips("-g", "creation", path).split("creation:")[-1].strip()
    try:
        return datetime.strptime(text, "%Y:%m:%d %H:%M:%S").isoformat(), True
    except ValueError:
        return datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="seconds"), False


def average_color(path, tmp):
    bmp = tmp / "dot.bmp"
    sips("-z", 1, 1, "-s", "format", "bmp", path, "--out", bmp)
    d = bmp.read_bytes()
    at = struct.unpack("<I", d[10:14])[0]
    return "#%02x%02x%02x" % (d[at + 2], d[at + 1], d[at])


def names(pid):
    return [PHOTOS / f"{pid}.jpg"] + [PHOTOS / f"{pid}-{s}.jpg" for s in SIZES]


def prepare(path, pid):
    """Write the full-size and page copies, and return the page's entry."""
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        data = path.read_bytes()
        if data[:2] != b"\xff\xd8":        # browsers need a JPEG: every pixel, top quality
            sips("-s", "format", "jpeg", "-s", "formatOptions", 100, path, "--out", tmp / "full.jpg")
            data = (tmp / "full.jpg").read_bytes()
        full = PHOTOS / f"{pid}.jpg"
        full.write_bytes(clean(data))
        w, h = display_size(full)
        for name, longest in SIZES.items():
            sips("-s", "format", "jpeg", "-s", "formatOptions", 82, "-Z", min(longest, max(w, h)),
                 full, "--out", tmp / "page.jpg")
            (PHOTOS / f"{pid}-{name}.jpg").write_bytes(clean((tmp / "page.jpg").read_bytes()))
        return {"id": pid, "w": w, "h": h, "color": average_color(PHOTOS / f"{pid}-s.jpg", tmp)}


def main():
    ap = argparse.ArgumentParser(description="Update the photos page.")
    ap.add_argument("--no-push", action="store_true", help="stop before publishing")
    args = ap.parse_args()
    if not SOURCE.is_dir():
        sys.exit(f"Folder not found: {SOURCE}")
    files = sorted(p for p in SOURCE.iterdir() if p.suffix.lower() in TYPES and p.name[0] != ".")
    if not files:
        sys.exit(f"No photos in {SOURCE}. Nothing was changed.")
    skipped = sorted(p.name for p in SOURCE.iterdir() if p.name[0] != "." and p not in files)
    published = {e["id"]: e for e in json.loads(OUTPUT.read_text())} if OUTPUT.exists() else {}
    if published and not STATE.exists():
        sys.exit(f"{STATE} is missing, so I can't tell which photos are already published. "
                 "Restore it before running this again.")
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    PHOTOS.mkdir(parents=True, exist_ok=True)

    photos, new = {}, []                    # file hash -> path; identical copies collapse
    for p in files:
        key = hashlib.sha256(p.read_bytes()).hexdigest()
        if key in photos:
            print(f"  {p.name} is an exact copy of {photos[key].name}; using one")
            continue
        photos[key] = p
        if key not in state:
            date, known = taken(p)
            state[key] = {"id": secrets.token_hex(6), "taken": date}
            if not known:
                print(f"  {p.name} has no capture date; sorting it by its file date, {date[:10]}")
        if state[key]["id"] not in published or not all(f.exists() for f in names(state[key]["id"])):
            new.append(key)

    if new:
        print(f"Preparing {len(new)} photo(s)...")
    with ThreadPoolExecutor(4) as pool:
        jobs = [(k, pool.submit(prepare, photos[k], state[k]["id"])) for k in new]
    for k, job in jobs:
        if job.exception():
            sys.exit(f"Stopped, nothing published. Couldn't read {photos[k].name}: {job.exception()}")
        published[state[k]["id"]] = job.result()

    order = sorted(photos, key=lambda k: (state[k]["taken"], state[k]["id"]), reverse=True)
    entries = [published[state[k]["id"]] for k in order]
    keep = {f.name for e in entries for f in names(e["id"])}
    removed = [f for f in PHOTOS.iterdir() if f.name not in keep]
    for f in removed:
        f.unlink()

    bad = [f"{f.name} {why}" for f in sorted(PHOTOS.iterdir()) for why in [problems(f)] if why]
    if bad:
        sys.exit("Stopped, nothing published:\n  " + "\n  ".join(bad))
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps({k: state[k] for k in photos}, indent=1))
    os.replace(tmp, STATE)
    OUTPUT.write_text("[\n" + ",\n".join(json.dumps(e) for e in entries) + "\n]\n")

    total = sum(f.stat().st_size for f in PHOTOS.iterdir()) / 1e6
    print(f"{len(entries)} photos on the page, {len(new)} new, "
          f"{len({f.name.split('-')[0].split('.')[0] for f in removed})} removed. "
          f"All files checked: no metadata. Total {total:.0f} MB.")
    if total > 800:
        print("  Careful: GitHub Pages sites are limited to about 1 GB.")
    if skipped:
        print("  Skipped, not a photo: " + ", ".join(skipped))
    if not args.no_push:
        print("Anything published stays in the site's public history, even if removed later.")
        publish([PHOTOS, OUTPUT], "Update photos")


if __name__ == "__main__":
    main()
