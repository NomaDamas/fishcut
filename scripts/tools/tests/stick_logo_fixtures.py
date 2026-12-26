"""Write synthetic images under the public logo catalog's SVG and PNG filenames."""
import base64
import json
import sys
from pathlib import Path


if __name__ == "__main__":
    catalog = Path(__file__).resolve().parents[3] / "packages/core/library/logos/source.json"
    output = Path(sys.argv[1])
    output.mkdir()
    shapes = {
        ".svg": b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="12"/></svg>',
        ".png": base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNwAAAAQgBBKTf07wAAAABJRU5ErkJggg=="),
    }
    for logo in json.loads(catalog.read_text(encoding="utf-8")).values():
        name = Path(logo["file"])
        if name.suffix in shapes:
            (output / name.name).write_bytes(shapes[name.suffix])
