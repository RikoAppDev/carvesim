"""Move a checked build from data-src/work/<id>/out to public/resorts/<id> and pack its grids for the download.
Usage: install.py <resort>"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import OUT, WORK  # noqa: E402

FILES = {"meta.json", "core.bin", "far.bin", "pistedist.bin", "pistedir.bin", "canopy.bin", "trees.bin"}


def install(rid):
    src, dst, old = WORK / rid / "out", OUT / rid, WORK / rid / "old"
    missing = FILES - {f.name for f in src.iterdir()}
    assert not missing, missing
    assert json.loads((src / "meta.json").read_text())["id"] == rid
    OUT.mkdir(parents=True, exist_ok=True)
    if old.exists():
        shutil.rmtree(old)
    if dst.exists():
        # The menu picture stays available until the preview tool writes a new one.
        if (dst / "preview.webp").exists():
            shutil.copy2(dst / "preview.webp", src / "preview.webp")
        dst.rename(old)
    src.rename(dst)
    if old.exists():
        shutil.rmtree(old)
    subprocess.run(["node", str(Path(__file__).resolve().parent / "pack.ts"), rid], check=True)
    return dst


if __name__ == "__main__":
    print("installed", install(sys.argv[1]))
