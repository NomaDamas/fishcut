"""Shared Python verification for the HyperFrames-owned GSAP pin."""

import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNTIME_DIR = HERE.parent
PIN_FILE = RUNTIME_DIR / "gsap.json"


def read_pin(path: Path = PIN_FILE) -> dict[str, str]:
    pin = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(pin, dict)
        or not isinstance(pin.get("version"), str)
        or not isinstance(pin.get("sha256"), str)
        or len(pin["sha256"]) != 64
        or not isinstance(pin.get("url"), str)
    ):
        raise ValueError(f"invalid GSAP pin: {path}")
    return pin


PIN = read_pin()


def verify_bytes(data: bytes, pin: dict[str, str] = PIN) -> bytes:
    digest = hashlib.sha256(data).hexdigest()
    if digest != pin["sha256"]:
        raise ValueError(
            f"GSAP file sha256 is {digest}; expected GSAP {pin['version']} {pin['sha256']}"
        )
    return data


def read_verified_file(path: Path, pin: dict[str, str] = PIN) -> bytes:
    return verify_bytes(Path(path).expanduser().read_bytes(), pin)


def installed_path(pin: dict[str, str] = PIN, runtime_dir: Path = RUNTIME_DIR) -> Path:
    return (
        Path(runtime_dir)
        / "node_modules/hyperframes/dist/vendor/npm"
        / f"gsap@{pin['version']}/dist/gsap.min.js"
    )


def addon_path(pin: dict[str, str] = PIN, runtime_dir: Path = RUNTIME_DIR) -> Path | None:
    """The same file in the data folder's HyperFrames addon (packages/core/addons), or None without a pin to key it."""
    import sys

    addons_dir = str(Path(runtime_dir).resolve().parents[2] / "addons")  # packages/core/addons
    if addons_dir not in sys.path:
        sys.path.insert(0, addons_dir)
    import addons

    key = addons.hyperframes_key(Path(runtime_dir))
    if not key:
        return None
    return addons.addon_dir("hyperframes", key) / "node_modules/hyperframes/dist/vendor/npm" / f"gsap@{pin['version']}/dist/gsap.min.js"


def installed_file(pin: dict[str, str] = PIN, runtime_dir: Path = RUNTIME_DIR) -> Path:
    """The pinned GSAP of the installed HyperFrames, in the provider's order: the data folder's addon, then this
    checkout's own node_modules (installed_path, the developer install). The last one when neither has it."""
    addon = addon_path(pin, runtime_dir)
    return addon if addon is not None and addon.is_file() else installed_path(pin, runtime_dir)

