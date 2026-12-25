"""Fetch only pinned SadTalker inference sources, verified by Git blob SHA-1."""
from pathlib import Path
import json, hashlib, urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parent
REV = (ROOT / "source_revision.txt").read_text().strip()
TREE = json.loads((ROOT / "source_tree.json").read_text(encoding="utf-8-sig"))["tree"]
DEST = ROOT / "source"
selected = [item for item in TREE if item["type"] == "blob" and
            (item["path"].startswith("src/") or item["path"] in
             ["inference.py", "LICENSE", "README.md", "requirements.txt", "scripts/download_models.sh"])]

def fetch(item):
    target = DEST / item["path"]
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        data = target.read_bytes()
        if hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == item["sha"]:
            return item["path"]
    req = urllib.request.Request(f"https://raw.githubusercontent.com/OpenTalker/SadTalker/{REV}/{item['path']}", headers={"User-Agent": "AlgonneyVideoFactory"})
    with urllib.request.urlopen(req, timeout=35) as response:
        data = response.read()
    assert len(data) == item["size"]
    assert hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == item["sha"]
    target.write_bytes(data)
    return item["path"]

with ThreadPoolExecutor(max_workers=8) as pool:
    files = list(pool.map(fetch, selected))
(ROOT / "source_provenance.json").write_text(json.dumps({"repository": "https://github.com/OpenTalker/SadTalker", "revision": REV, "git_blob_hashes_verified": True, "files": files}, indent=2))
print(f"Verified {len(files)} pinned inference source files ({sum(item['size'] for item in selected)} bytes)")
