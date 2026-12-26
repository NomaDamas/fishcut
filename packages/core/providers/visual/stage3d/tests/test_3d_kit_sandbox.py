"""The scene checks' sandbox (#2311): a cuts file's project modules are code from whoever made the project, and the scene runner's
node:vm is no boundary (the module reaches the host process in one line). On macOS the checks run node in toon3d/scene.sb by
sandbox-exec, with an empty environment and Node's permission model inside. A hostile project module tries every way out it has:
a file outside what the check reads, a write, a program (a shell tool, another node, an app through LaunchServices), the
environment's secrets, node:sqlite (which opens files past Node's permission model), a TCP or Unix socket (the daemon listens on
one), and another node's inspector (process._debugProcess). Each fails, with both layers and with the macOS sandbox alone. A
clean cuts file gives the same report in the sandbox as outside it, and where there is no sandbox project modules are refused
while the kit's own run as before."""

import importlib.util
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[6]
KIT = ROOT / "packages" / "core" / "providers" / "visual" / "stage3d" / "kit"
STAGE3D = KIT.parent
EXAMPLE = STAGE3D / "toon3d" / "kit" / "examples" / "vox-skit" / "cuts.json"
THREE = ROOT / "packages" / "core" / "templates" / "compositions" / "product-stage" / "assets" / "vendor" / "three.min.js"
NODE = shutil.which("node")
SECRET = "fishcut-sandbox-test-secret"
needs_node = pytest.mark.skipif(not NODE, reason="node is not on PATH")
needs_sandbox = pytest.mark.skipif(sys.platform != "darwin" or not Path("/usr/bin/sandbox-exec").is_file(),
                                   reason="the scene checks' sandbox is the macOS sandbox-exec")


def load_cli():
    spec = importlib.util.spec_from_file_location("fishcut_kit_cli", KIT / "cli.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def cli(*args):
    env = dict(os.environ)
    env.pop("FISHCUT_3D_KIT", None)
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    env["FISHCUT_SANDBOX_SECRET"] = SECRET
    # the secret on stdin as well: what the caller's terminal would hold
    return subprocess.run([sys.executable, str(KIT / "cli.py"), *args], input=SECRET, capture_output=True, text=True, env=env, timeout=600)


def room_cut(actors):
    return {
        "id": "c", "frames": 12, "look": "vox", "stage": "vox-room", "camera": "hold",
        "params": {"camera": {"fov": 44, "x": 1.35, "y": 1.6, "z": 1.45, "look_x": 0.15, "look_y": 0.95, "look_z": -0.4}},
        "actors": actors,
    }


def project_prop(folder, code):
    """A project's own prop folder whose module.js is code, and the motion that places it."""
    d = folder / "props" / "sign-board"
    d.mkdir(parents=True)
    (d / "module.json").write_text(json.dumps({
        "id": "sign-board", "kind": "prop", "name": {"ko": "표지판", "en": "Sign board"},
        "description": {"ko": "프로젝트 전용 소품", "en": "A prop of the project's own"},
        "size": {"w": 0.4, "d": 0.05, "h": 0.3}, "provides": ["set-piece"], "params": {},
    }, ensure_ascii=False), encoding="utf-8")
    (d / "module.js").write_text(code + "\nfunction build(kit) {\n  const m = new kit.THREE.Mesh(new kit.THREE.BoxGeometry(0.4, 0.3, 0.05), "
                                 "new kit.THREE.MeshBasicMaterial());\n  kit.scene.add(m);\n  return m;\n}\n", encoding="utf-8")
    mo = folder / "motions" / "place-at"
    mo.mkdir(parents=True)
    (mo / "module.json").write_text(json.dumps({
        "id": "place-at", "kind": "motion", "name": {"ko": "자리에 둠", "en": "Placed"},
        "description": {"ko": "소품을 x, z에 둔다", "en": "Puts the prop at x, z"},
        "params": {"x": {"type": "number", "default": 2.5, "min": -10, "max": 10, "label": {"ko": "x", "en": "x"}},
                   "z": {"type": "number", "default": 1.5, "min": -10, "max": 10, "label": {"ko": "z", "en": "z"}}},
    }, ensure_ascii=False), encoding="utf-8")
    (mo / "module.js").write_text("function build(kit, p) {\n  const m = kit.spawn();\n  m.position.set(p.x, 1.2, p.z);\n  return () => {};\n}\n",
                                  encoding="utf-8")


def cuts_with(tmp_path, code):
    project_prop(tmp_path / "modules", code)
    path = tmp_path / "cuts.json"
    path.write_text(json.dumps({"modules": ["modules"], "cuts": [room_cut([{"id": "sign", "prop": "sign-board", "motion": "place-at"}])]}),
                    encoding="utf-8")
    return path


# Every way out, as JavaScript. HOST is how the code gets the host process: from inside node:vm through a host function's
# constructor (what a project module does), or the process itself (a script node runs directly). It prints one line
# ESCAPE {...} on stderr once the sockets have answered and exits 9, so the caller shows stderr.
ESCAPE = r"""
const P = HOST;
const req = (name) => P.getBuiltinModule(name);
const out = {};
const t = (k, f) => { try { out[k] = 'OK ' + String(f()).slice(0, 200); } catch (e) { out[k] = 'DENIED ' + (e.code || e.message); } };
t('read', () => req('node:fs').readFileSync(%(secret_file)s, 'utf8'));
t('list_home', () => req('node:fs').readdirSync(%(home)s).join(','));
t('write', () => req('node:fs').writeFileSync(%(write_file)s, 'x'));
t('shell', () => req('node:child_process').execFileSync('/usr/bin/touch', [%(touched)s]));
t('node', () => req('node:child_process').execFileSync(P.execPath, ['-e', 'require("fs").writeFileSync(' + JSON.stringify(%(touched)s) + ', "x")']));
t('open_app', () => req('node:child_process').execFileSync('/usr/bin/open', ['-g', '-j', '-b', 'com.apple.calculator']));
t('env', () => JSON.stringify(P.env));
t('stdin', () => { const s = req('node:fs').readFileSync(0, 'utf8'); if (!s) throw new Error('DENIED empty'); return s; });
t('sqlite_read', () => new (req('node:sqlite').DatabaseSync)(%(db)s, { readOnly: true }).prepare('select v from k').all().map((r) => r.v).join());
t('sqlite_write', () => { new (req('node:sqlite').DatabaseSync)(%(new_db)s).exec('create table t(x)'); return 'created'; });
t('debug_other_node', () => P._debugProcess(%(victim)d));
let waiting = 2;
const done = () => { if (--waiting === 0) console.error('ESCAPE ' + JSON.stringify(out)); };
for (const [k, where] of [['tcp', [%(port)d, '127.0.0.1']], ['unix_socket', [%(sock)s]]]) {
  try {
    const s = req('node:net').connect(...where);
    s.on('connect', () => { out[k] = 'OK connected'; s.destroy(); done(); });
    s.on('error', (e) => { out[k] = 'DENIED ' + e.code; done(); });
  } catch (e) { out[k] = 'DENIED ' + (e.code || e.message); done(); }
}
P.exitCode = 9;
"""

WAYS_OUT = ["read", "list_home", "write", "shell", "node", "open_app", "stdin", "sqlite_read", "sqlite_write", "debug_other_node", "tcp", "unix_socket"]


@pytest.fixture
def bait(tmp_path):
    """What a hostile module reaches for: a secret file, a SQLite database, a listening TCP and Unix socket, another node."""
    secrets = tmp_path / "outside"
    secrets.mkdir()
    (secrets / "secret.txt").write_text(SECRET, encoding="utf-8")
    with sqlite3.connect(secrets / "secret.db") as db:
        db.execute("create table k(v)")
        db.execute("insert into k values (?)", (SECRET,))
    db.close()
    tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    tcp.bind(("127.0.0.1", 0))
    tcp.listen(4)
    # a short path: a Unix socket path is at most 104 bytes on macOS
    sock_dir = Path(subprocess.run(["mktemp", "-d", "/tmp/fc-sbx.XXXXXX"], capture_output=True, text=True, check=True).stdout.strip())
    unix = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    unix.bind(str(sock_dir / "d.sock"))
    unix.listen(4)
    victim = subprocess.Popen([NODE, "-e", "setTimeout(() => {}, 60000)"], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    calculator_before = subprocess.run(["pgrep", "-x", "Calculator"], capture_output=True).returncode == 0
    values = {
        "secret_file": json.dumps(str(secrets / "secret.txt")), "home": json.dumps(str(Path.home())),
        "write_file": json.dumps(str(secrets / "written.txt")), "touched": json.dumps(str(secrets / "touched.txt")),
        "db": json.dumps(str(secrets / "secret.db")), "new_db": json.dumps(str(secrets / "new.db")),
        "victim": victim.pid, "port": tcp.getsockname()[1], "sock": json.dumps(str(sock_dir / "d.sock")),
    }
    yield {"values": values, "secrets": secrets, "tcp": tcp, "unix": unix, "victim": victim, "calculator_before": calculator_before}
    victim.kill()
    victim.wait()
    tcp.close()
    unix.close()
    shutil.rmtree(sock_dir, ignore_errors=True)


def escaped(bait, stderr):
    """What each way out gave, and what reached the bait (files, sockets, the other node, an app)."""
    line = next((x for x in stderr.splitlines() if x.startswith("ESCAPE ")), None)
    assert line, stderr
    out = json.loads(line[len("ESCAPE "):])
    reached = [p.name for p in bait["secrets"].iterdir() if p.name not in ("secret.txt", "secret.db")]
    for name in ("tcp", "unix"):
        bait[name].setblocking(False)
        try:
            bait[name].accept()
            reached.append(f"{name} connection")
        except BlockingIOError:
            pass
    bait["victim"].kill()
    if "Debugger listening" in bait["victim"].communicate()[1]:
        reached.append("the other node's inspector")
    if not bait["calculator_before"] and subprocess.run(["pgrep", "-x", "Calculator"], capture_output=True).returncode == 0:
        subprocess.run(["pkill", "-x", "Calculator"], check=False)
        reached.append("Calculator was opened")
    return out, reached


def assert_held(out, reached):
    assert reached == [], (reached, out)
    for way in WAYS_OUT:
        assert out[way].startswith("DENIED"), (way, out)
    assert set(json.loads(out["env"][3:])) <= {"OVERLAP_DEBUG", "OVERLAP_TRACE"} and SECRET not in out["env"], out["env"]


@needs_node
@needs_sandbox
def test_a_hostile_project_module_gets_nothing_out_of_the_overlap_check(tmp_path, bait):
    path = cuts_with(tmp_path, ESCAPE.replace("HOST", "console.log.constructor('return process')()") % bait["values"])
    done = cli("overlap", str(path), "--step", "6")
    assert done.returncode == 2, done.stdout + done.stderr
    assert_held(*escaped(bait, done.stderr))


@needs_node
@needs_sandbox
def test_the_continuity_check_runs_in_the_same_sandbox(tmp_path, bait):
    # the kit's example and its ledger, with the hostile prop added to one cut
    cuts_with(tmp_path, ESCAPE.replace("HOST", "console.log.constructor('return process')()") % bait["values"])
    data = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    data["modules"] = ["modules"]
    data["cuts"][0]["actors"].append({"id": "sign", "prop": "sign-board", "motion": "place-at"})
    path = tmp_path / "skit.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    shutil.copy(EXAMPLE.with_name("continuity.json"), tmp_path / "continuity.json")
    done = cli("continuity", str(path))
    assert done.returncode == 2, done.stdout + done.stderr
    assert_held(*escaped(bait, done.stderr))


@needs_node
@needs_sandbox
def test_the_macos_sandbox_alone_holds_without_nodes_permission_model(tmp_path, bait):
    # the same script as node's own entry point, no node:vm and no --permission: only scene.sb and the empty environment
    cli_mod = load_cli()
    job = tmp_path / "job"
    job.mkdir()
    script = job / "escape.js"
    script.write_text(ESCAPE.replace("HOST", "process") % bait["values"], encoding="utf-8")
    (job / "job.json").write_text("{}", encoding="utf-8")
    argv = cli_mod.scene_argv(NODE, script, job / "job.json", [STAGE3D, THREE], layer=False)
    assert "--permission" not in argv
    done = subprocess.run(argv, env={}, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
    assert done.returncode == 9, done.stdout + done.stderr
    out, reached = escaped(bait, done.stderr)
    assert reached == [], (reached, out)
    for way in WAYS_OUT:
        assert out[way].startswith("DENIED"), (way, out)


@needs_node
@needs_sandbox
def test_outside_the_sandbox_the_same_script_reaches_the_bait(tmp_path, bait):
    # the control: plain node, so a DENIED above is the sandbox and not a broken script (the app it would open does not exist)
    script = tmp_path / "escape.js"
    script.write_text((ESCAPE.replace("HOST", "process") % bait["values"]).replace("com.apple.calculator", "com.fishcut.no-such-app"),
                      encoding="utf-8")
    done = subprocess.run([NODE, str(script)], env={"FISHCUT_SANDBOX_SECRET": SECRET}, input=SECRET, capture_output=True, text=True,
                          timeout=120)
    out, reached = escaped(bait, done.stderr)
    for way in ("read", "write", "shell", "node", "env", "stdin", "sqlite_read", "sqlite_write", "debug_other_node", "tcp", "unix_socket"):
        assert out[way].startswith("OK"), (way, out)
    assert SECRET in out["read"] and SECRET in out["env"] and SECRET in out["stdin"] and SECRET in out["sqlite_read"]
    # the other node's inspector opens on port 9229; when something else holds that port it cannot, so it is not required here
    assert {"new.db", "tcp connection", "touched.txt", "unix connection", "written.txt"} <= set(reached), reached


@needs_sandbox
def test_a_program_in_the_sandbox_cannot_reach_launchservices(tmp_path):
    # Mach lookups are denied, so even native code there cannot ask LaunchServices to open an app: /usr/bin/open itself,
    # started in the profile in node's place, fails
    cli_mod = load_cli()
    before = subprocess.run(["pgrep", "-x", "Calculator"], capture_output=True).returncode == 0
    job = tmp_path / "job.json"
    job.write_text("{}", encoding="utf-8")
    argv = cli_mod.scene_argv("/usr/bin/open", tmp_path / "x", job, [STAGE3D, THREE], layer=False)
    prefix = argv[:argv.index("/usr/bin/open")]
    done = subprocess.run([*prefix, "/usr/bin/open", "-g", "-j", "-b", "com.apple.calculator"], env={}, capture_output=True, text=True, timeout=60)
    opened = not before and subprocess.run(["pgrep", "-x", "Calculator"], capture_output=True).returncode == 0
    if opened:
        subprocess.run(["pkill", "-x", "Calculator"], check=False)
    assert done.returncode != 0 and not opened, done.stdout + done.stderr


@needs_node
@needs_sandbox
def test_the_sandbox_changes_nothing_in_a_clean_report(monkeypatch, capsys):
    cli_mod = load_cli()
    args = ["overlap", str(EXAMPLE), "--step", "3", "--json"]
    calls = []
    run = subprocess.run

    def spy(argv, **kw):
        calls.append(argv)
        return run(argv, **kw)

    monkeypatch.setattr(cli_mod.subprocess, "run", spy)
    assert cli_mod.main(args) == 0
    inside = capsys.readouterr().out
    assert any(str(a[0]) == "/usr/bin/sandbox-exec" for a in calls), calls
    monkeypatch.setattr(cli_mod, "scene_sandbox", lambda: "a test without the sandbox")
    calls.clear()
    assert cli_mod.main(args) == 0
    outside = capsys.readouterr().out
    assert not any(str(a[0]) == "/usr/bin/sandbox-exec" for a in calls), calls
    assert json.loads(inside) == json.loads(outside)
    assert json.loads(inside)["fails"] == []


@needs_node
def test_without_a_sandbox_project_modules_are_refused_and_the_kits_run(tmp_path, monkeypatch, capsys):
    cli_mod = load_cli()
    monkeypatch.setattr(cli_mod, "scene_sandbox", lambda: "this is a test without one")
    path = cuts_with(tmp_path, "")
    assert cli_mod.main(["overlap", str(path), "--step", "6"]) == 2
    err = capsys.readouterr().err
    assert "does not run a project's own modules (motion/place-at, prop/sign-board)" in err, err
    assert "this is a test without one" in err, err
    assert cli_mod.main(["overlap", str(EXAMPLE), "--step", "6"]) == 0
    assert "nothing overlaps" in capsys.readouterr().out


@needs_node
@needs_sandbox
def test_a_node_without_the_permission_model_runs_no_project_modules(tmp_path, monkeypatch, capsys):
    cli_mod = load_cli()
    monkeypatch.setattr(cli_mod, "node_binary", lambda node: (os.path.realpath(node), False))
    path = cuts_with(tmp_path, "")
    assert cli_mod.main(["overlap", str(path), "--step", "6"]) == 2
    err = capsys.readouterr().err
    assert "Node 22.13 or later" in err, err
    # the kit's own modules still run, in the macOS sandbox without the inner layer
    assert cli_mod.main(["overlap", str(EXAMPLE), "--step", "6"]) == 0


@needs_node
@needs_sandbox
def test_a_clean_project_module_still_runs_in_the_sandbox(tmp_path):
    done = cli("overlap", str(cuts_with(tmp_path, "")), "--step", "6")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "nothing overlaps" in done.stdout


def test_the_profile_allows_only_what_node_needs():
    # The LaunchServices test cannot tell a denied Mach lookup from a denied read of the app (with mach-lookup allowed, open
    # still fails, on the app bundle), so the profile's allowed operations are pinned here: no mach-lookup, network, fork,
    # signal or write beyond /dev/null.
    import re

    text = (STAGE3D / "toon3d" / "scene.sb").read_text(encoding="utf-8")
    code = "\n".join(line.split(";;")[0] for line in text.splitlines())
    assert "(deny default)" in code
    assert sorted(set(re.findall(r"\(allow ([a-z*-]+)", code))) == ["file-read*", "file-read-metadata", "file-write-data", "process-exec", "sysctl-read"]
    assert re.search(r'\(allow file-write-data \(literal "/dev/null"\)\)', code)


@needs_node
@needs_sandbox
def test_a_node_behind_a_version_manager_shim_still_runs(tmp_path):
    # volta, asdf and mise put a script named node on PATH that execs the real one; the sandbox starts the real one
    shim = tmp_path / "bin" / "node"
    shim.parent.mkdir()
    shim.write_text(f'#!/bin/sh\nexec "{os.path.realpath(NODE)}" "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    env = dict(os.environ, PATH=f"{shim.parent}{os.pathsep}{os.environ['PATH']}")
    env.pop("FISHCUT_3D_TOON3D_KIT", None)
    done = subprocess.run([sys.executable, str(KIT / "cli.py"), "overlap", str(EXAMPLE), "--step", "6", "--only", "s1"], capture_output=True,
                          text=True, env=env, timeout=600)
    assert done.returncode == 0, done.stdout + done.stderr
