"""Host side of the Blender kit's EEVEE path. Only compose.py runs inside Blender."""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

LIB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LIB))
import clips  # noqa: E402


def fractions(value: str | None) -> list[float]:
    if value is None:
        return []
    try:
        values = [float(x) for x in value.split(",")]
        if all(0 <= x <= 1 for x in values):
            return values
    except ValueError:
        pass
    raise ValueError("--stills expects comma-separated fractions between 0 and 1")


def publish_stills(frames: Path, target: Path, samples: list[int]) -> None:
    # Only the generated still-NNNN.png names in this cut's build folder belong to us.
    if target.parent.is_symlink() or target.is_symlink():
        raise ValueError(f"refusing a linked stills folder: {target}")
    target.mkdir(parents=True, exist_ok=True)
    names = {f"still-{frame:04d}.png" for frame in samples}
    for name in names:
        (frames / name).replace(target / name)
    for image in target.glob("still-[0-9][0-9][0-9][0-9].png"):
        if image.name not in names and not image.is_symlink() and image.is_file():
            image.unlink()


def render(plan, plan_path, compose, build, out, tex, font, stills, alpha, manifest) -> int:
    blender = shutil.which("blender")
    if not blender:
        raise FileNotFoundError("blender is not on PATH")
    fmt = "webm" if alpha else "mp4"
    names = [clips.check_id(s["shot"]) for s in plan["shots"]]
    for shot in plan["shots"]:
        name, count = shot["shot"], shot["frames"]
        # Unity samples the inclusive 1..N interval, rounding ties to even.
        samples = sorted({1 + round(f * (count - 1)) for f in stills})
        with tempfile.TemporaryDirectory(prefix="eevee-", dir=build.resolve()) as temp:
            frames = Path(temp)
            cmd = [
                blender, "-b", "--factory-startup", "--disable-autoexec", "-noaudio", "--python-exit-code", "1",
                "-P", str(compose.resolve()), "--", "--shot", name, "--frames", str(count),
                "--w", str(plan["w"]), "--h", str(plan["h"]), "--fps", str(plan["fps"]),
                "--opts", json.dumps(shot["opts"], ensure_ascii=False), "--tex", str(tex.resolve()),
                "--font", str(font.resolve()), "--lib", str(LIB), "--eevee", str(frames),
            ]
            if alpha:
                cmd.append("--alpha")
            if samples:
                cmd.extend(["--stills", *map(str, samples)])
            subprocess.run(cmd, check=True)
            # A cancelled Blender render can exit successfully but leave a short sequence.
            prefix = "still-" if samples else ""
            for frame in samples or range(1, count + 1):
                image = frames / f"{prefix}{frame:04d}.png"
                if not image.is_file() or not image.stat().st_size:
                    raise ValueError(f"{name}: missing frame {image.name}")
            if samples:
                publish_stills(frames, build / "stills" / name, samples)
            else:
                clips.encode(frames, out.resolve() / f"{name}.{fmt}", plan["fps"], alpha)
        print(f"[shots] {name} ok", flush=True)
    if not stills and (alpha or manifest):
        path = Path(manifest) if manifest else out / "manifest.json"
        return clips.main(["manifest", str(plan_path.resolve()), str(out.resolve()), "--format", fmt, "--manifest", str(path.resolve()), *names])
    return 0
