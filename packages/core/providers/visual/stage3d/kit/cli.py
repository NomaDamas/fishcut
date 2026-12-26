#!/usr/bin/env python3
"""fishcut 3d: list and check the modules of every backend, render cuts written as data, check a toon3d cuts file
against its continuity ledger, and check it for overlapping solids and broken arms. Standard library only.

The CLI's `3d` (apps/cli/src/three-d.ts, the same in fishcut.app and a checkout) and the daemon's 3D provider
(blender-kit.ts, stage3d-cli.ts) run this file with python3 from PATH. `render` checks for the programs its backend
draws with before it starts and says what to install (render_needs)."""

import argparse
import json
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PYTHON_MIN = (3, 11)  # the repository's Python floor (labels.py, scripts/tools); this file needs 3.10 syntax at least
if sys.version_info < PYTHON_MIN:
    raise SystemExit(f"fishcut 3d needs Python {'.'.join(map(str, PYTHON_MIN))} or later, and python3 here is {sys.version.split()[0]} "
                     f"({sys.executable}): install a newer one (https://www.python.org/downloads/ or `brew install python`) "
                     "and put it first on PATH as python3")

# This interpreter imports kit modules directly from the signed app bundle.
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import registry  # noqa: E402

KIT_ENV = "FISHCUT_3D_KIT"  # another kit folder, for tests that add and remove modules without touching this one
TOON3D_KIT_ENV = "FISHCUT_3D_TOON3D_KIT"  # the same for the toon3d backend
TOON3D = HERE.parent / "toon3d"
SCRIPTS = HERE.parent  # the stage3d folder: continuity.py, the ledger's one reader


def kit_root() -> Path:
    return Path(os.environ.get(KIT_ENV) or HERE)


def kit(extra=()) -> registry.Kit:
    roots = {"blender": kit_root()}
    if os.environ.get(TOON3D_KIT_ENV):
        roots["toon3d"] = Path(os.environ[TOON3D_KIT_ENV])
    return registry.Kit(roots, extra)


def module_folders(path: Path, data) -> list[Path]:
    """A cuts file's "modules": its project's own module folders, relative to the file, added beside the kit's."""
    if not isinstance(data, dict) or "modules" not in data:
        return []
    more = data["modules"]
    if not isinstance(more, list) or not all(isinstance(x, str) and x for x in more):
        raise registry.KitError('modules is a list of folders, relative to the cuts file, laid out like the kit (stages/, props/, motions/, ...)')
    out = [(path.resolve().parent / x).resolve() for x in more]
    for x in out:
        if not x.is_dir():
            raise registry.KitError(f"modules: no module folder at {x}")
    return out


def kit_for(path: Path, data=None) -> registry.Kit:
    """The kit with the module folders the cuts file at path names."""
    if data is None:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    return kit(module_folders(Path(path), data))


def _stop(message: str, code: int = 2) -> int:
    """Say what is wrong on stderr and give back the exit code."""
    print(message, file=sys.stderr)
    return code


def _problems_exit(k: registry.Kit) -> int | None:
    if not k.problems:
        return None
    for p in k.problems:
        print(f"problem: {p}", file=sys.stderr)
    return 1


def cmd_list(a) -> int:
    k = kit(a.modules)
    rows = k.listing(a.kind, a.backend)
    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        for m in rows:
            tail = "" if m["backend"] == "blender" else f" [{m['backend']}]"
            print(f"{m['kind']:7} {m['id']:15} {m['name']['en']:22} {m['description']['en']}{tail}")
    for p in k.problems:
        print(f"problem: {p}", file=sys.stderr)
    return 1 if k.problems else 0


def cmd_check(a) -> int:
    k = kit(a.modules)
    for p in k.problems:
        print(f"FAIL  {p}")
    for name, reg in k.registries.items():
        counts = ", ".join(f"{len(reg.modules[kd])} {kd}s" for kd in registry.KINDS)
        bad = [p for p in k.problems if p.startswith(f"{name}: ")] if name != "blender" else reg.problems
        head = "" if name == "blender" else f"{name}: "
        print(f"{'FAIL' if bad else 'ok':4}  {head}{counts}" + (f"; {len(bad)} problems" if bad else ""))
    return 1 if k.problems else 0


def plan_for(data: dict, only: list[str]) -> dict:
    return {"w": data["w"], "h": data["h"], "fps": data["fps"],
            "shots": [{"shot": c["id"], "frames": c["frames"], "cues": {}, "opts": c} for c in data["cuts"] if not only or c["id"] in only]}


def toon3d_used(cuts: list[dict]) -> set[tuple[str, str]]:
    """Every (kind, module id) these toon3d cuts use."""
    used = {(kind, c[kind]) for c in cuts for kind in ("look", "stage", "camera")}
    return used | {(kind, a[kind]) for c in cuts for a in c["actors"] for kind in ("prop", "motion")}


def toon3d_scene(reg: registry.Registry, cuts: list[dict]) -> str:
    """One scene file for render.py: the shared kit code, then each module these cuts use, wrapped so it stays private."""
    used = toon3d_used(cuts)
    parts = [(reg.root / name).read_text(encoding="utf-8") for name in ("lib.js", "runtime.js")]
    for kind, mid in sorted(used):
        code = (reg.folder(kind, mid) / "module.js").read_text(encoding="utf-8")
        parts.append(f"Toon3D.kit.define({json.dumps(kind)}, {json.dumps(mid)}, (function () {{\n{code}\nreturn {registry.ENTRY[kind]};\n}})());")
    return "\n".join(parts) + "\nToon3D.kit.start();\n"


def toon3d_images(reg: registry.Registry, cuts: list[dict], base: Path, tex: Path | None) -> None:
    """Check every image a cut names, relative to the cuts file. With tex, copy each there under its content hash and point the cut at it."""
    for cut in cuts:
        for holder, name, value in registry.image_slots(reg, cut):
            src = (base / value).resolve()
            if not src.is_file():
                raise registry.KitError(f"cut {cut['id']}: param {name}: no image at {src}")
            if src.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
                raise registry.KitError(f"cut {cut['id']}: param {name}: {src.name} is not a png, jpg or webp image")
            if tex is None:
                continue
            tex.mkdir(parents=True, exist_ok=True)
            target = f"{hashlib.sha256(src.read_bytes()).hexdigest()[:16]}{src.suffix.lower()}"
            shutil.copy2(src, tex / target)
            holder[name] = target


def render_toon3d(reg: registry.Registry, data: dict, plan: dict, a) -> int:
    out = Path(a.out).resolve()
    build = (Path(a.build) if a.build else out / ".build").resolve()
    tex = build / "kit-tex"
    if tex.exists():
        shutil.rmtree(tex)
    build.mkdir(parents=True, exist_ok=True)
    cuts = [s["opts"] for s in plan["shots"]]
    toon3d_images(reg, cuts, Path(a.cuts).resolve().parent, tex)
    scene = build / "kit-scene.js"
    scene.write_text(toon3d_scene(reg, cuts), encoding="utf-8")
    plan_path = build / "kit-plan.json"
    plan_path.write_text(json.dumps(plan, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    cmd = [sys.executable, str(TOON3D / "render.py"), "--scene", str(scene), "--plan", str(plan_path), "--build", str(build)]
    cmd += ["--tex", str(tex)] if tex.is_dir() else []
    cmd += ["--stills", a.stills] if a.stills else ["--out", str(out)]
    return subprocess.run(cmd, check=False).returncode


# The programs `render` starts, by what needs them, and how to get each (the daemon's 3D provider checks the same in
# blender-kit.ts available()).
INSTALL = {
    "uv": ("draws the label textures (kit/labels.py)", "https://docs.astral.sh/uv/getting-started/installation/ or `brew install uv`"),
    "blender": ("renders the EEVEE cuts (Blender 5.2)", "https://www.blender.org/download/ or `brew install --cask blender`, with `blender` on PATH"),
    "node": ("runs the pinned HyperFrames that draws toon3d cuts", "https://nodejs.org/ or `brew install node`"),
}


def render_needs(backend: str, renderer: str | None) -> list[str]:
    """What a render of this backend runs besides Python: toon3d draws through `fishcut hf render` (node and the
    HyperFrames addon, which `hf` itself names when it is missing); the Blender kit draws its labels with uv, then
    renders with Blender EEVEE, or with Unity through render.sh (`--renderer unity`, a checkout only)."""
    if backend == "toon3d":
        return ["node"]
    return ["uv"] if renderer == "unity" else ["uv", "blender"]


def missing_programs(names: list[str]) -> list[str]:
    return [n for n in names if not shutil.which(n)]


def cmd_render(a) -> int:
    root = kit_root()
    path = Path(a.cuts)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        k = kit_for(path, raw)
        if _problems_exit(k):
            return 1
        data = k.resolve_file(raw)
        reg = k.registries[data["backend"]]
        if data["backend"] == "toon3d":
            toon3d_images(reg, data["cuts"], path.resolve().parent, None)
    except OSError as e:
        return _stop(f"cannot read {path}: {e}")
    except ValueError as e:  # KitError and JSON errors alike
        return _stop(f"{path}: {e}")
    unknown = sorted(set(a.only) - {c["id"] for c in data["cuts"]})
    if unknown:
        return _stop(f"{path}: no cut named {', '.join(unknown)}")
    plan = plan_for(data, a.only)
    if data["backend"] == "toon3d" and a.renderer:
        return _stop(f"{path}: --renderer is for the Blender backend only")
    if data["backend"] == "blender" and a.renderer != "unity":
        import eevee

        plan["renderer"] = "eevee"
        try:
            stills = eevee.fractions(a.stills)
            # compose.py loads only the local Blender kit. Do not take module code or label definitions from a cuts file.
            if raw.get("modules"):
                raise ValueError("EEVEE uses built-in Blender modules only")
        except ValueError as e:
            return _stop(f"{path}: {e}")
    if a.dry_run:
        print(json.dumps(plan, ensure_ascii=False, indent=1))
        return 0
    if data["backend"] == "toon3d" and (a.alpha or a.manifest):
        return _stop(f"{path}: --alpha and --manifest are for the Blender backend only")
    missing = missing_programs(render_needs(data["backend"], a.renderer))
    if missing:
        print(f"{path}: cannot render, {', '.join(missing)} {'is' if len(missing) == 1 else 'are'} not on PATH. Install:", file=sys.stderr)
        for name in missing:
            why, how = INSTALL[name]
            print(f"  {name} {why}: {how}", file=sys.stderr)
        return 1
    if data["backend"] == "toon3d":
        return render_toon3d(reg, data, plan, a)
    out = Path(a.out)
    build = Path(a.build) if a.build else out / ".build"
    tex = build / "tex"
    build.mkdir(parents=True, exist_ok=True)
    font = HERE.parents[3] / "library" / "fonts" / "Pretendard-ExtraBold.otf"
    items = {t["name"]: t for s in plan["shots"] for t in registry.textures_of(reg, s["opts"])}
    with tempfile.TemporaryDirectory() as d:
        listing = Path(d) / "labels.json"
        listing.write_text(json.dumps(list(items.values()), ensure_ascii=False), encoding="utf-8")
        done = subprocess.run(["uv", "run", "-q", "--script", str(HERE / "labels.py"), str(listing), str(tex), str(font)], check=False)
        if done.returncode:
            return done.returncode
    plan_path = build / "kit-plan.json"
    plan_path.write_text(json.dumps(plan, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    compose = root / "compose.py"
    if plan.get("renderer") == "eevee":
        try:
            return eevee.render(plan, plan_path, compose, build, out, tex, font, stills, a.alpha, a.manifest)
        except (OSError, ValueError, subprocess.CalledProcessError) as e:
            return _stop(f"EEVEE: {e}", 1)
    cmd = ["bash", str(HERE.parent / "render.sh"), "--shots", str(compose), "--plan", str(plan_path), "--build", str(build), "--tex", str(tex), "--font", str(font)]
    cmd += ["--stills", a.stills] if a.stills else ["--out", str(out)]
    cmd += ["--alpha"] if a.alpha else []
    cmd += ["--manifest", str(Path(a.manifest).resolve())] if a.manifest else []
    return subprocess.run(cmd, check=False).returncode


def _module(name: str, path: Path):
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# The macOS sandbox the scene checks run node in (#2311): toon3d/scene.sb, by the system's sandbox-exec. A cuts file's project
# modules are code from whoever made the project, and the scene runner's node:vm is no boundary; Node's permission model is
# not one either (its own documentation: "does not protect against malicious code"), so it only runs inside as a second layer.
SANDBOX_EXEC = Path("/usr/bin/sandbox-exec")
SCENE_PROFILE = TOON3D / "scene.sb"
# Node's second layer: no file reads outside what --allow-fs-read names, no writes, child processes, workers or addons
# (--permission), and no node:sqlite, which opens files past the permission model. --openssl-config=/dev/null keeps a node
# linked against a shared OpenSSL (Homebrew's) from reading its config file, which the sandbox does not allow.
NODE_LAYER = ["--permission", "--no-experimental-sqlite"]
# The only variables the sandboxed node gets: overlap.js's debugging switches (stderr only). Keys and tokens stay out.
SCENE_ENV = ("OVERLAP_DEBUG", "OVERLAP_TRACE")


def scene_sandbox() -> str | None:
    """Why the scene checks cannot run in the sandbox here, or None when they can."""
    if sys.platform != "darwin":
        return f"the sandbox is the macOS sandbox-exec, and this is {sys.platform}"
    if not SANDBOX_EXEC.is_file():
        return f"there is no {SANDBOX_EXEC}"
    return None


def node_binary(node: str) -> tuple[str, bool]:
    """The node binary that node on PATH runs (a version manager's shim, such as volta's or asdf's, execs the real one, and
    the sandbox lets only that one file start) and whether it takes the permission flags (Node 22.13 or later; an older one
    fails on an unknown flag). Asked with the caller's environment, which a shim reads to pick its node."""
    for layer in (True, False):
        done = subprocess.run([node, *(NODE_LAYER if layer else []), "-p", "process.execPath"], capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, check=False, timeout=60)
        if done.returncode == 0 and done.stdout.strip():
            return os.path.realpath(done.stdout.strip()), layer
    return os.path.realpath(node), False


def scene_argv(node: str, script: Path, job: Path, reads: list[Path], layer: bool = True) -> list[str]:
    """The command that runs a scene check in the sandbox: node may read only its own binary, the system libraries, reads
    (the stage3d folder and the three.js bundle) and the job's folder. Every path is resolved, since the sandbox and the
    permission model both compare the real path. layer: add Node's permission model inside."""
    node = os.path.realpath(node)
    stage3d, three = (Path(p).resolve() for p in reads)
    job = job.resolve()
    argv = [str(SANDBOX_EXEC), "-f", str(SCENE_PROFILE.resolve()), "-D", f"NODE={node}", "-D", f"STAGE3D={stage3d}",
            "-D", f"THREE={three}", "-D", f"JOB={job.parent}", node, "--openssl-config=/dev/null"]
    if layer:
        argv += [*NODE_LAYER, *(f"--allow-fs-read={p}" for p in (stage3d, three, job.parent))]
    return argv + [str(script.resolve()), str(job)]


def _run_scene(k: registry.Kit, data: dict, cuts: list[dict], script: str, extra: dict):
    """Run one of toon3d's pixel-free scene checks (continuity.js, overlap.js) on these cuts: the cuts' kit scene, three.js and the
    toon3d sources in a Node sandbox (toon3d/scene_runner.js), itself inside the macOS sandbox (scene.sb) with no environment
    but the debugging switches and nothing on stdin. Where there is no sandbox, cuts that use a project's own modules are
    refused and the kit's own run as before. None when node is missing or the check is refused (both said on stderr)."""
    node = shutil.which("node")
    if not node:
        print("node is not on PATH: the scene checks run the cut's modules in Node", file=sys.stderr)
        return None
    reg = k.registries["toon3d"]
    project = sorted(f"{kind}/{mid}" for kind, mid in toon3d_used(cuts) if not reg.folder(kind, mid).resolve().is_relative_to(reg.root.resolve()))
    why = scene_sandbox()
    node, layer = node_binary(node) if why is None else (node, False)
    if project and why:
        print(f"the scene check does not run a project's own modules ({', '.join(project)}) here: their code runs only in the macOS "
              f"sandbox, and {why}. Check the cuts with the kit's modules only, or on a Mac", file=sys.stderr)
        return None
    if project and not layer:
        print(f"the scene check does not run a project's own modules ({', '.join(project)}) with this node "
              f"({node}): their code runs only under Node's permission model (--permission), which needs "
              "Node 22.13 or later. Install a newer node (https://nodejs.org/ or `brew install node`)", file=sys.stderr)
        return None
    render = _module("toon3d_render", TOON3D / "render.py")
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp).resolve()  # the real path (/private/var, not /var), the one the permission model compares
        scene = d / "kit-scene.js"
        scene.write_text(toon3d_scene(reg, cuts), encoding="utf-8")
        src = [str(render.THIRD_PARTY.get(n, TOON3D / "src" / n)) for n in render.SOURCES if n != "stage.js"]
        job = {"three": str(render.THREE_BUNDLE), "src": src, "scene": str(scene), "fps": data["fps"], "w": data["w"], "h": data["h"],
               "cuts": cuts, **extra}
        job_path = d / "job.json"
        job_path.write_text(json.dumps(job, ensure_ascii=False), encoding="utf-8")
        if why:  # no sandbox here, and only the kit's own modules: as before
            return subprocess.run([node, str(TOON3D / script), str(job_path)], capture_output=True, text=True, check=False)
        argv = scene_argv(node, TOON3D / script, job_path, [SCRIPTS, render.THREE_BUNDLE], layer)
        # stdin too: an open descriptor passes both layers (they check a path when it is opened), so the caller's terminal stays out
        env = {k: os.environ[k] for k in SCENE_ENV if k in os.environ}
        return subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False)


def _toon3d_file(path: Path, what: str):
    """The kit with the file's module folders and the resolved toon3d cuts file, or an exit code after saying why not."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        k = kit_for(path, raw)
        if _problems_exit(k):
            return 1
        data = k.resolve_file(raw)
    except OSError as e:
        return _stop(f"cannot read {path}: {e}")
    except ValueError as e:
        return _stop(f"{path}: {e}")
    if data["backend"] != "toon3d":
        return _stop(f"{path}: {what}")
    return k, data


def cmd_continuity(a) -> int:
    """The ledger's logic check first; if it passes, the scene check runs every cut's modules in Node and compares the cast with the ledger."""
    continuity = _module("continuity", SCRIPTS / "continuity.py")
    ledger_path = Path(a.ledger) if a.ledger else Path(a.cuts).with_name("continuity.json")
    led = continuity.load(ledger_path)
    for p in led.problems:
        print(f"FAIL  ledger  {p}")
    if led.problems:
        print(f"{ledger_path}: {len(led.problems)} ledger problems; the scene is not checked until the ledger holds")
        return 1
    path = Path(a.cuts)
    got = _toon3d_file(path, "the scene check runs toon3d cuts; for other cuts run stage3d/continuity.py check")
    if isinstance(got, int):
        return got
    k, data = got
    done = _run_scene(k, data, data["cuts"], "continuity.js", {"ledger": led.data, "fold": led.fold})
    if done is None:
        return 2
    if done.returncode:
        print(done.stderr.strip(), file=sys.stderr)
        return _stop(f"{path}: the scene check did not run to the end")
    result = json.loads(done.stdout.strip().splitlines()[-1])
    if a.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
    else:
        shown = set()
        for x in result["fails"]:
            key = (x["cut"], x["kind"], "".join(c for c in x["msg"] if not c.isdigit()))
            if key in shown:
                continue
            shown.add(key)
            print(f"FAIL  {x['cut']:<6} {x['kind']:<10} {x['msg']}")
        n = len(result["report"])
        print(f"{path}: {len(result['fails'])} failures in {n} cuts" if result["fails"] else f"ok    {path}: {n} cuts match {ledger_path.name}")
    return 1 if result["fails"] else 0


OVERLAP_KEYS = {"_doc", "tolerance_m", "step", "contacts", "joints"}
CONTACT_KEYS = {"a", "b", "max_m", "why"}
JOINT_LIMITS = {"elbow_max_deg", "wrist_max_deg", "elbow_forward_max", "elbow_jump_m"}


def _is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def overlap_rule_problems(rules, where: str) -> list[str]:
    """What is wrong with one overlap rules file, by the schema in toon3d/overlap.json's _doc."""
    if not isinstance(rules, dict):
        return [f"{where}: the rules are a JSON object"]
    out = [f"{where}: unknown key {k} (known: {', '.join(sorted(OVERLAP_KEYS))})" for k in sorted(set(rules) - OVERLAP_KEYS)]
    if "tolerance_m" in rules and not (_is_number(rules["tolerance_m"]) and 0 <= rules["tolerance_m"] < 0.1):
        out.append(f"{where}: tolerance_m is metres, a number from 0 below 0.1")
    if "step" in rules and not (isinstance(rules["step"], int) and not isinstance(rules["step"], bool) and rules["step"] >= 1):
        out.append(f"{where}: step is a whole number of frames, 1 or more")
    contacts = rules.get("contacts", [])
    if not isinstance(contacts, list):
        out.append(f"{where}: contacts is a list of {{a, b, max_m?, why?}}")
        contacts = []
    for i, c in enumerate(contacts):
        if not isinstance(c, dict) or not isinstance(c.get("a"), str) or not isinstance(c.get("b"), str) or not c["a"] or not c["b"]:
            out.append(f"{where}: contact {i} needs a and b, the two names (or patterns) that may touch")
            continue
        out += [f"{where}: contact {i} has an unknown key {k}" for k in sorted(set(c) - CONTACT_KEYS)]
        if "max_m" in c and not (_is_number(c["max_m"]) and c["max_m"] >= 0):
            out.append(f"{where}: contact {i} max_m is the deepest it may go, in metres, 0 or more")
    joints = rules.get("joints", {})
    if not isinstance(joints, dict):
        out.append(f"{where}: joints maps an actor id (or '*') to its limits")
        joints = {}
    for who, lim in joints.items():
        if not isinstance(lim, dict):
            out.append(f"{where}: joints {who} is an object of limits")
            continue
        out += [f"{where}: joints {who}: unknown joint limit {k} (known: {', '.join(sorted(JOINT_LIMITS))})" for k in sorted(set(lim) - JOINT_LIMITS)]
        out += [f"{where}: joints {who}: {k} is a number of 0 or more" for k, v in lim.items() if k in JOINT_LIMITS and not (_is_number(v) and v >= 0)]
    return out


def overlap_rules(extra: Path | None) -> tuple[dict, list[str]]:
    """The kit's default rules with a project's added: tolerance_m and step replace, contacts add, joints replace per actor id."""
    base = json.loads((TOON3D / "overlap.json").read_text(encoding="utf-8"))
    problems = overlap_rule_problems(base, str(TOON3D / "overlap.json"))
    rules = {"tolerance_m": base["tolerance_m"], "step": base["step"], "contacts": list(base["contacts"]), "joints": {k: dict(v) for k, v in base["joints"].items()}}
    if extra is not None:
        try:
            more = json.loads(extra.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            return rules, [f"{extra}: {e}"]
        problems += overlap_rule_problems(more, str(extra))
        if not problems:
            rules.update({k: more[k] for k in ("tolerance_m", "step") if k in more})
            rules["contacts"] += more.get("contacts", [])
            for who, lim in more.get("joints", {}).items():
                rules["joints"][who] = {**rules["joints"].get(who, {}), **lim}
    return rules, problems


def cmd_overlap(a) -> int:
    """Nothing solid passes into anything else beyond the tolerance, except declared contacts; no arm breaks its joint limits."""
    path = Path(a.cuts)
    extra = Path(a.rules) if a.rules else path.with_name("overlap.json")
    rules, problems = overlap_rules(extra if a.rules or extra.is_file() else None)
    for p in problems:
        print(f"rules: {p}", file=sys.stderr)
    if problems:
        return 2
    got = _toon3d_file(path, "the overlap check runs toon3d cuts")
    if isinstance(got, int):
        return got
    k, data = got
    cuts = [c for c in data["cuts"] if not a.only or c["id"] in a.only]
    missing = sorted(set(a.only) - {c["id"] for c in data["cuts"]})
    if missing:
        return _stop(f"{path}: no cut named {', '.join(missing)}")
    step = a.step or rules["step"]
    done = _run_scene(k, data, cuts, "overlap.js", {"rules": rules, "step": step})
    if done is None:
        return 2
    if done.returncode:
        print(done.stderr.strip()[-3000:], file=sys.stderr)
        return _stop(f"{path}: the overlap check did not run to the end")
    result = json.loads(done.stdout.strip().splitlines()[-1])
    if a.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
        return 1 if result["fails"] else 0
    for x in result["fails"]:
        span = f"(frames {x['first']}-{x['last']}, {x['frames']} checked frames)"
        if x.get("joint"):
            print(f"FAIL  {x['cut']:<6} {x['a']} {x['b']}: {x['worst']:.2f} (limit {x['limit']}) at frame {x['worst_frame']} {span}")
        else:
            print(f"FAIL  {x['cut']:<6} {x['a']} x {x['b']}: {x['worst'] * 1000:.0f} mm deep at frame {x['worst_frame']} {x['at']} {span}")
    if a.joints:
        for c in result["cuts"]:
            for key, v in c["joints"].items():
                print(f"arm   {c['cut']:<6} {key}: elbow fold max {v['flex_max']:.0f} deg, wrist bend max {v['wrist_max']:.0f} deg, "
                      f"elbow forward share max {v['fwd_max']:.2f}, elbow move max {v['jump_max'] * 100:.1f} cm per {step} frames")
    n = len(result["cuts"])
    tol = rules["tolerance_m"] * 1000
    print(f"{path}: {len(result['fails'])} failures in {n} cuts (tolerance {tol:g} mm, every {step} frames)" if result["fails"]
          else f"ok    {path}: {n} cuts, nothing overlaps beyond {tol:g} mm and no arm past its limits (every {step} frames)")
    return 1 if result["fails"] else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="fishcut 3d", description="Modular 3D cuts: cameras, motions, looks, props and stages as folders")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("list", help="list the modules")
    p.add_argument("--kind", choices=list(registry.KINDS))
    p.add_argument("--backend", choices=list(registry.BACKENDS))
    p.add_argument("--json", action="store_true", help="print the module.json data the editor reads")
    p.add_argument("--modules", action="append", default=[], metavar="DIR", help="a project's own module folder to list beside the kit's (a cuts file names its own in \"modules\")")
    p.set_defaults(func=cmd_list)
    p = sub.add_parser("check", help="validate every module folder, with no Blender")
    p.add_argument("--modules", action="append", default=[], metavar="DIR", help="a project's own module folder to check beside the kit's")
    p.set_defaults(func=cmd_check)
    p = sub.add_parser("render", help="check a cuts file, then render with Blender EEVEE, Unity or toon3d")
    p.add_argument("cuts", help="JSON file: {w, h, fps, defaults, modules, cuts: [{id, frames, prop, motion, camera, look, stage, params, cues, seed}]}. A toon3d cut has actors: [{id, prop, motion, params, cues}] in place of prop and motion")
    p.add_argument("--out", required=True, help="folder for <id>.mp4 (stills go to <build>/stills)")
    p.add_argument("--renderer", choices=("eevee", "unity"), help="Blender kit only: EEVEE (default) or legacy Unity")
    p.add_argument("--build", help="folder for intermediate files and stills (default <out>/.build)")
    p.add_argument("--stills", help="fractions such as 0.25,0.5: write stills instead of clips")
    p.add_argument("--only", nargs="+", action="extend", default=[], metavar="ID", help="render only these cuts (repeatable: --only=a --only=b)")
    p.add_argument("--dry-run", action="store_true", help="check the cuts and print the plan without rendering")
    p.add_argument("--alpha", action="store_true", help="transparent background: <id>.webm (VP9 with alpha) and <out>/manifest.json in place of <id>.mp4")
    p.add_argument("--manifest", help="write the per-cut manifest here (id, frames, fps, size, file, sha256, recipe hash)")
    p.set_defaults(func=cmd_render)
    p = sub.add_parser("continuity", help="check a toon3d cuts file against its continuity ledger: the ledger on its own, then each cut's running scene, with no pixels")
    p.add_argument("cuts", help="a toon3d cuts file whose actors use Toon3D.cast members")
    p.add_argument("--ledger", help="the continuity ledger (default: continuity.json next to the cuts file)")
    p.add_argument("--json", action="store_true", help="print every failure and the per-cut report as JSON")
    p.set_defaults(func=cmd_continuity)
    p = sub.add_parser("overlap", help="check a toon3d cuts file for bodies, props and set passing into each other, and arms past their joint limits, with no pixels")
    p.add_argument("cuts", help="a toon3d cuts file")
    p.add_argument("--rules", help="contacts and limits added to the kit's (default: overlap.json next to the cuts file, if there is one)")
    p.add_argument("--step", type=int, help="check every n-th frame (default: the rules' step)")
    p.add_argument("--only", nargs="+", default=[], metavar="ID", help="check only these cuts")
    p.add_argument("--joints", action="store_true", help="print each cut's arm maxima too")
    p.add_argument("--json", action="store_true", help="print every failure and the per-cut summary as JSON")
    p.set_defaults(func=cmd_overlap)
    a = ap.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    raise SystemExit(main())
