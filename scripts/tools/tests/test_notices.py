"""./fishcut licenses and the third-party notices check: what a bun.lock installs, PEP 723 headers, the license
allowlist, and a notice that goes stale when the tree changes. Nothing here goes online."""

import argparse
import hashlib
import importlib.machinery
import importlib.util
import json
import subprocess
from pathlib import Path
import pytest

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_cli", str(TOOLS))
cli = importlib.util.module_from_spec(
    importlib.util.spec_from_loader("fishcut_tools_cli", loader)
)
loader.exec_module(cli)

# app needs util ^1, which sits under app's own node_modules because the root util is 2.0.0 for the dev tool.
LOCK = """{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "dependencies": { "app": "1.0.0", },
      "devDependencies": { "tool": "2.0.0", },
    },
  },
  "packages": {
    "@x/bin-darwin-arm64": ["@x/bin-darwin-arm64@1.0.0", "", { "os": "darwin", "cpu": "arm64" }, "sha512-d"],
    "app": ["app@1.0.0", "", { "dependencies": { "util": "^1" }, "optionalDependencies": { "@x/bin-darwin-arm64": "1.0.0" } }, "sha512-a"],
    "tool": ["tool@2.0.0", "", { "dependencies": { "util": "^2" } }, "sha512-e"],
    "util": ["util@2.0.0", "", {}, "sha512-b"],
    "app/util": ["util@1.5.0", "", {}, "sha512-c"],
  }
}
"""
CACHE = {
    ("npm", "app", "1.0.0"): "MIT",
    ("npm", "util", "1.5.0"): "ISC",
    ("npm", "@x/bin-darwin-arm64", "1.0.0"): "MIT",
    ("pypi", "numpy"): ("2.5.3", "BSD-3-Clause"),
}


NO_SOURCE = (
    "no known source; add it to ASSET_SOURCES in fishcut_tools.py "
    "(logos: packages/core/library/logos/source.json; this repository's own files: LIBRARY_OWN)"
)


def make_repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "packages/x").mkdir(parents=True)
    (root / "packages/x/bun.lock").write_text(LOCK)
    (root / "packages/x/tool.py").write_text(
        '# /// script\n# dependencies = ["numpy"]\n# ///\n'
    )
    (root / "packages/core/library/fonts").mkdir(parents=True)
    (root / "packages/core/library/fonts/Pretendard-Regular.otf").write_bytes(b"otf")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    track(root)
    return root


def track(root: Path) -> None:
    """The notice reads tracked files only, so a file a test adds counts once it is added to git."""
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)


def write_notice(root: Path, cache: dict = CACHE) -> str:
    text, missing, _, _ = cli.notices_text(root, cache)
    assert missing == []
    (root / cli.NOTICES).write_text(text, encoding="utf-8")
    return text


def test_lock_lists_what_dependencies_install_without_dev_tools():
    assert cli.lock_packages(LOCK) == [
        ("@x/bin-darwin-arm64", "1.0.0", "darwin arm64"),
        ("app", "1.0.0", ""),
        ("util", "1.5.0", ""),
    ]


def test_lock_lists_a_shipped_dev_dependency_and_what_it_pulls_in():
    """#630: electron-builder takes electron only from devDependencies, yet the desktop app runs and ships it."""
    assert cli.lock_packages(LOCK, frozenset({"tool"})) == [
        ("@x/bin-darwin-arm64", "1.0.0", "darwin arm64"),
        ("app", "1.0.0", ""),
        ("tool", "2.0.0", ""),
        ("util", "1.5.0", ""),
        ("util", "2.0.0", ""),
    ]
    assert cli.SHIPPED_DEV_DEPENDENCIES["apps/desktop/electron/bun.lock"] == {"electron"}


def test_lock_lists_shipped_workspace_dependencies_not_their_dev_tools():
    """#1239: apps/web's react ships in the web bundle, yet only the root workspace was read."""
    lock = """{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "devDependencies": { "lint": "1.0.0", }, },
    "apps/web": { "name": "@x/web", "dependencies": { "@x/core": "workspace:*", "react": "1.0.0", },
                  "devDependencies": { "@types/react": "1.0.0", }, },
    "packages/core": { "name": "@x/core", "dependencies": { "hb": "2.0.0", }, },
    "apps/other": { "name": "@x/other", "dependencies": { "unshipped": "1.0.0", }, },
  },
  "packages": {
    "@x/core": ["@x/core@workspace:packages/core"],
    "@x/web": ["@x/web@workspace:apps/web"],
    "@types/react": ["@types/react@1.0.0", "", {}, "sha512-a"],
    "hb": ["hb@2.0.0", "", {}, "sha512-b"],
    "lint": ["lint@1.0.0", "", {}, "sha512-c"],
    "react": ["react@1.0.0", "", { "dependencies": { "loose": "1.0.0" } }, "sha512-d"],
    "loose": ["loose@1.0.0", "", {}, "sha512-e"],
    "unshipped": ["unshipped@1.0.0", "", {}, "sha512-f"],
  }
}
"""
    assert cli.lock_packages(lock) == []
    assert cli.lock_packages(lock, workspaces=("apps/web", "packages/core")) == [
        ("hb", "2.0.0", ""),
        ("loose", "1.0.0", ""),
        ("react", "1.0.0", ""),
    ]
    assert cli.SHIPPED_WORKSPACES["bun.lock"] == ("apps/cli", "apps/server", "apps/web", "packages/core")



# 2f78306ea, e7f55273f: a peer is shipped if at least one selected workspace actually installs it.
@pytest.mark.parametrize("selected", range(8))
@pytest.mark.parametrize("required", range(8))
def test_notice_set_follows_selected_workspaces_and_required_peers(selected, required):
    workspaces, packages, shipped, expected = {}, {}, [], set()
    for i in range(3):
        ws, app, peer = f"apps/app{i}", f"app{i}", f"peer{i}"
        workspaces[ws] = {"dependencies": {app: "*"}}
        packages[peer] = [f"{peer}@1.0.0", "", {}]
        edge = {"peerDependencies": {peer: "*"}}
        if not required & (1 << i):
            edge["optionalPeers"] = [peer]
        packages[app] = [f"{app}@1.0.0", "", edge]
        if selected & (1 << i):
            shipped.append(ws)
            expected.add(app)
            if required & (1 << i):
                expected.add(peer)
    lock = json.dumps({"workspaces": workspaces, "packages": packages})
    assert cli.lock_packages(lock, workspaces=tuple(shipped)) == [(n, "1.0.0", "") for n in sorted(expected)]


def test_lock_skips_optional_peers():
    """#1234: @base-ui/react names @types/react as an optional peer; it ships only when something else installs it."""
    lock = """{
  "lockfileVersion": 1,
  "workspaces": {
    "apps/web": { "name": "@x/web", "dependencies": { "ui": "1.0.0", "react": "1.0.0", },
                  "devDependencies": { "@types/react": "1.0.0", }, },
  },
  "packages": {
    "@x/web": ["@x/web@workspace:apps/web"],
    "@types/react": ["@types/react@1.0.0", "", { "dependencies": { "csstype": "^3" } }, "sha512-a"],
    "csstype": ["csstype@3.0.0", "", {}, "sha512-b"],
    "react": ["react@1.0.0", "", {}, "sha512-c"],
    "ui": ["ui@1.0.0", "", { "peerDependencies": { "@types/react": "*", "react": "*" }, "optionalPeers": ["@types/react"] }, "sha512-d"],
  }
}
"""
    assert cli.lock_packages(lock, workspaces=("apps/web",)) == [
        ("react", "1.0.0", ""),
        ("ui", "1.0.0", ""),
    ]


def test_ui_icon_sets_and_brand_marks_are_listed(tmp_path):
    """#1234: the artwork react-icons bundles is listed per set, and each brand's logo as a trademark."""
    root = make_repo(tmp_path)
    icons = root / cli.UI_ICONS
    icons.parent.mkdir(parents=True)
    icons.write_text(
        'import type { IconType } from "react-icons";\n'
        'import {\n\tLuPlay,\n} from "react-icons/lu";\n'
        'import { SiTiktok, SiX, SiYoutube } from "react-icons/si";\n'
        'import { TbBrandOpenai, TbHeartFilled } from "react-icons/tb";\n'
    )
    track(root)
    text = write_notice(root)
    assert "| Lucide | `react-icons/lu` | https://lucide.dev | ISC" in text
    assert "| Simple Icons | `react-icons/si` | https://simpleicons.org | CC0-1.0" in text
    assert "| `SiYoutube` | YouTube | https://simpleicons.org | Trademark of Google." in text
    assert "| `SiTiktok` | TikTok |" in text and "SiInstagram" not in text
    # an owner whose name ends with a period closes its sentence once
    assert "Trademark of X Corp. Simple Icons" in text
    assert "| `TbBrandOpenai` | OpenAI | https://tabler.io/icons | Trademark of OpenAI. Tabler Icons (MIT)" in text
    assert "TbHeartFilled" not in text
    assert cli.notices_problems(root) == []

    icons.write_text(
        'import { PiPlay } from "react-icons/pi";\nimport { SiNetflix } from "react-icons/si";\n'
        'import { TbBrandNetflix, TbPlay } from "react-icons/tb";\n'
    )
    _, _, _, unsourced = cli.notices_text(root, CACHE)
    assert unsourced == [
        f"{cli.UI_ICONS} imports react-icons/pi (UI_ICON_SETS)",
        f"{cli.UI_ICONS} imports SiNetflix (UI_BRAND_ICONS)",
        f"{cli.UI_ICONS} imports TbBrandNetflix (UI_BRAND_ICONS)",
    ]

def test_script_header():
    text = (
        "#!/usr/bin/env -S uv run --script\n# /// script\n"
        '# requires-python = ">=3.14"  # a comment\n'
        '# dependencies = ["pillow>=10", "numpy"]\n#\n# [tool.uv]\n'
        '# exclude-newer = "2026-09-24T00:00:00Z"\n# ///\n"""doc"""\n'
    )
    assert cli.script_dependencies(text) == ["pillow>=10", "numpy"]
    assert cli.script_dependencies("import os\n") == []


def test_script_lock_pins_transitive_license_version_and_detects_changes(tmp_path):
    root = make_repo(tmp_path)
    lock = root / "packages/x/tool.py.lock"
    lock.write_text('''version = 1
[[package]]
name = "numpy"
version = "2.5.3"
source = { registry = "https://pypi.org/simple" }
''')
    track(root)
    deps = cli.python_dependencies(root, cli.repo_files(root))
    assert deps["numpy"]["decl"] == {"numpy", "numpy==2.5.3"}
    assert "packages/x/tool.py.lock" in deps["numpy"]["files"]
    write_notice(root)
    assert cli.notices_problems(root) == []
    lock.write_text(lock.read_text().replace('version = "2.5.3"', 'version = "2.6.0"'))
    assert any("no license" in p and "numpy" in p for p in cli.notices_problems(root))


# 652ec6bbe, f7159d16e: transitive registry dependencies must agree on their pin across all script locks.
@pytest.mark.parametrize("pins", range(8))
def test_script_lock_package_pin_is_independent_of_lock_order(tmp_path, pins):
    files = []
    versions = set()
    for i, spelling in enumerate(("Some-Tool", "some.tool", "some_tool")):
        version = "1.0.1" if pins & (1 << i) else "1.0.0"
        versions.add(version)
        name = f"script{i}.py.lock"
        (tmp_path / name).write_text(
            f'[[package]]\nname = "{spelling}"\nversion = "{version}"\n'
            'source = { registry = "https://pypi.org/simple" }\n'
        )
        files.append(name)
    for ordered in (files, list(reversed(files))):
        if len(versions) == 1:
            result = cli.python_dependencies(tmp_path, ordered)
            assert result["some-tool"]["files"] == set(files)
            assert cli.pinned_version(result["some-tool"]["decl"]) == next(iter(versions))
        else:
            with pytest.raises(ValueError, match="some-tool.*multiple pinned versions"):
                cli.python_dependencies(tmp_path, ordered)


def test_script_lock_with_multiple_versions_cannot_reuse_one_license(tmp_path):
    root = make_repo(tmp_path)
    lock = root / "packages/x/tool.py.lock"
    lock.write_text('''version = 1
[[package]]
name = "numpy"
version = "2.5.3"
source = { registry = "https://pypi.org/simple" }
[[package]]
name = "numpy"
version = "2.6.0"
source = { registry = "https://pypi.org/simple" }
''')
    track(root)
    with pytest.raises(ValueError, match="numpy.*multiple pinned versions"):
        cli.notices_text(root, CACHE)


# 8ec42fa1e: Unlicense is accepted as a standalone license and in allowed compound expressions.
@pytest.mark.parametrize("other", ["MIT", "Apache-2.0", "ISC", "BSD-3-Clause"])
@pytest.mark.parametrize("op", ["AND", "OR"])
def test_unlicense_combines_with_other_accepted_licenses(other, op):
    assert cli.license_ok("Unlicense")
    assert cli.license_ok(f"Unlicense {op} {other}")
    assert cli.license_ok(f"{other} {op} Unlicense")


def test_spdx_expressions():
    ok = cli.license_ok
    assert ok("MIT") and ok("MIT OR Apache-2.0") and ok("GPL-3.0-only OR MIT")
    assert ok("Unlicense")  # allowed since 2026-10-07 (fast-sha256 in the Anthropic SDK)
    assert not ok("MIT AND GPL-3.0-only")
    assert not ok("AGPL-3.0-only")
    assert not ok("(MIT OR GPL-3.0-only)")
    assert not ok("")
    # an exception clause only adds permissions
    assert ok("Apache-2.0 WITH LLVM-exception")
    assert not ok("Apache-2.0 AND LGPL-3.0-or-later")
    assert ok("Apache-2.0 AND LGPL-3.0-or-later", {"LGPL-3.0-or-later"})


def test_audio_analysis_license_exceptions_are_package_scoped():
    reviewed = [("pypi", "audioop-lts", "0.2.2", "PSF-2.0"),
                ("pypi", "standard-aifc", "3.13.0", "PSF-2.0"),
                ("pypi", "standard-chunk", "3.13.0", "PSF-2.0"),
                ("pypi", "standard-sunau", "3.13.0", "PSF-2.0"),
                ("pypi", "cffi", "2.1.1", "MIT-0"),
                ("pypi", "soxr", "1.1.0", "LGPL-2.1-or-later")]
    assert cli.license_problems(reviewed) == []
    assert len(cli.license_problems([(k, "unreviewed-package", v, lic)
                                   for k, _, v, lic in reviewed])) == len(reviewed)
    assert not cli.license_ok("LGPL-2.1-or-later")


def test_fresh_notice_passes_and_keeps_its_own_lookups(tmp_path):
    root = make_repo(tmp_path)
    text = write_notice(root)
    assert cli.notices_problems(root) == []
    assert "| `util` | 1.5.0 | ISC |  |" in text
    assert "| `@x/bin-darwin-arm64` | 1.0.0 | MIT | darwin arm64 전용 |" in text
    assert "| `tool` |" not in text and "| `util` | 2.0.0 |" not in text
    assert cli.notice_cache(text) == CACHE


def test_new_package_needs_the_licenses_command(tmp_path):
    root = make_repo(tmp_path)
    write_notice(root)
    lock = root / "packages/x/bun.lock"
    lock.write_text(
        LOCK.replace('"util": "^1" }', '"util": "^1", "left-pad": "1" }').replace(
            '"tool": ["tool@2.0.0"',
            '"left-pad": ["left-pad@1.3.0", "", {}, "sha512-f"],\n    "tool": ["tool@2.0.0"',
        )
    )
    problems = cli.notices_problems(root)
    assert len(problems) == 1
    assert "npm left-pad" in problems[0] and "./fishcut licenses" in problems[0]


def test_hand_edit_is_stale(tmp_path):
    root = make_repo(tmp_path)
    write_notice(root)
    path = root / cli.NOTICES
    path.write_text(path.read_text().replace("# 제3자 고지", "# 고지"))
    problems = cli.notices_problems(root)
    assert len(problems) == 1 and "is stale" in problems[0]


def test_gsap_notice_tracks_target_pin_and_preserves_older_pinless_snapshots(tmp_path):
    root = make_repo(tmp_path)
    pin_path = root / cli.GSAP_PIN_REL
    pin_path.parent.mkdir(parents=True)
    pin_path.write_text(json.dumps({"version": "4.1.0"}), encoding="utf-8")
    untracked, _, _, _ = cli.notices_text(root, CACHE)
    assert "| GSAP |" in untracked and "GSAP 4.1.0" not in untracked
    track(root)

    first = write_notice(root)
    assert "| GSAP 4.1.0 |" in first
    pin_path.write_text(json.dumps({"version": "4.2.0"}), encoding="utf-8")
    track(root)
    assert any("THIRD_PARTY_NOTICES.md is stale" in p for p in cli.notices_problems(root))
    second, missing, _, _ = cli.notices_text(root, CACHE)
    assert missing == []
    assert "| GSAP 4.2.0 |" in second

    # Older public snapshots may not carry the provider pin. Preserve their recorded version instead of
    # borrowing the current checkout's pin or failing the pure notice check.
    pin_path.unlink()
    track(root)
    assert cli.notices_problems(root) == []


def test_the_app_uv_notice_follows_its_pin(tmp_path):
    root = make_repo(tmp_path)
    pin_path = root / cli.UV_PIN
    pin_path.parent.mkdir(parents=True)
    pin = {"version": "1.2.3", "url": "https://files.example.test/uv-1.2.3.whl", "sha256": "0" * 64, "license": "MIT OR Apache-2.0"}
    pin_path.write_text(json.dumps(pin), encoding="utf-8")
    untracked, _, _, _ = cli.notices_text(root, CACHE)
    assert "### uv (uv, uvx)" not in untracked
    track(root)

    text = write_notice(root)
    section = text.split("### uv (uv, uvx)")[1].split("\n## ")[0]
    assert "uv 1.2.3" in section and pin["url"] in section and pin["license"] in section
    pin_path.write_text(json.dumps({**pin, "version": "1.3.0"}), encoding="utf-8")
    track(root)
    assert any("THIRD_PARTY_NOTICES.md is stale" in p for p in cli.notices_problems(root))


# ddb568d02: public checkout audio instructions depend on the tracked index, independent of untracked audio data.
@pytest.mark.parametrize("on_disk, tracked", [(False, False), (True, False), (True, True)])
@pytest.mark.parametrize("wave", [False, True])
def test_audio_notice_follows_tracked_index_only(tmp_path, on_disk, tracked, wave):
    root = make_repo(tmp_path)
    audio = root / "packages/core/library/audio"
    audio.mkdir()
    index = audio / "index.jsonl"
    if on_disk:
        index.write_text("")
        if tracked:
            subprocess.run(["git", "-C", str(root), "add", "--force", str(index)], check=True)
    if wave:
        (audio / "waves").mkdir()
        (audio / "waves/sample.png").write_bytes(b"example")
    text, _, _, _ = cli.notices_text(root, CACHE)
    audio_notice = text.split("### 오디오\n", 1)[1].split("## 설치해서 쓰는 패키지", 1)[0]
    assert ("audio_index.py build" in audio_notice) == (not tracked)
    assert ("index.jsonl" in audio_notice) == tracked


def test_library_file_without_a_source(tmp_path):
    root = make_repo(tmp_path)
    (root / "packages/core/library/misc").mkdir()
    (root / "packages/core/library/misc/new.png").write_bytes(b"png")
    track(root)
    write_notice(root)
    assert cli.notices_problems(root) == [f"packages/core/library/misc/new.png: {NO_SOURCE}"]


# 60f2c32c1: every derived asset of a source loses its inherited notice together if the source bytes change.
@pytest.mark.parametrize("variant_count", [1, 3, 6])
def test_derived_logo_provenance_follows_the_shared_source_content(tmp_path, variant_count):
    root = make_repo(tmp_path)
    logos = root / "packages/core/library/logos"
    logos.mkdir()
    source = logos / "primary.svg"
    source.write_bytes(b"<svg/>")
    derivatives = {}
    for i in range(variant_count):
        name = f"tint{i}.svg"
        (logos / name).write_text(f"<svg><title>{i}</title></svg>")
        derivatives[name] = {"source_file": source.name, "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                             "treatment": f"Tint {i}"}
    (logos / "source.json").write_text(json.dumps({"example": {"brand": "Example", "file": source.name,
        "license_note": "Original", "source_url": "https://example.org/", "derived_files": derivatives}}))
    track(root)
    assert cli.notices_text(root, CACHE)[3] == []
    source.write_bytes(b"<svg>updated</svg>")
    assert set(cli.notices_text(root, CACHE)[3]) == {f"packages/core/library/logos/{n}" for n in derivatives}


def test_derived_logo_keeps_source_license_and_requires_matching_source_hash(tmp_path):
    root = make_repo(tmp_path)
    logos = root / "packages/core/library/logos"
    logos.mkdir()
    original = b'<svg fill="black"/>'
    (logos / "brand.svg").write_bytes(original)
    (logos / "brand-dark.svg").write_text('<svg fill="white"/>')
    metadata = {"brand": {"brand": "Example", "file": "brand.svg",
        "page_url": "https://example.com/logo", "license_note": "Trademark; identification only.",
        "derived_files": {"brand-dark.svg": {"source_file": "brand.svg",
            "source_sha256": hashlib.sha256(original).hexdigest(),
            "treatment": "Light foreground; geometry unchanged."}}}}
    (logos / "source.json").write_text(json.dumps(metadata), encoding="utf-8")
    track(root)
    text = write_notice(root)
    row = next(line for line in text.splitlines() if line.startswith("| `packages/core/library/logos/brand-dark.svg`"))
    assert "https://example.com/logo" in row
    assert "Trademark; identification only." in row
    assert "Light foreground; geometry unchanged." in row
    assert "brand.svg" in row
    assert cli.notices_problems(root) == []
    (logos / "brand.svg").write_bytes(b"changed")
    write_notice(root)
    assert cli.notices_problems(root) == [f"packages/core/library/logos/brand-dark.svg: {NO_SOURCE}"]
    (logos / "brand.svg").unlink()
    track(root)
    write_notice(root)
    assert cli.notices_problems(root) == [f"packages/core/library/logos/brand-dark.svg: {NO_SOURCE}"]


def test_derived_logo_cannot_claim_another_files_source(tmp_path):
    root = make_repo(tmp_path)
    logos = root / "packages/core/library/logos"
    logos.mkdir()
    (logos / "brand.svg").write_bytes(b"official")
    (logos / "different.svg").write_bytes(b"other")
    (logos / "brand-dark.svg").write_bytes(b"derived")
    metadata = {"brand": {"brand": "Example", "file": "brand.svg",
        "page_url": "https://example.com/logo", "license_note": "Trademark.",
        "derived_files": {"brand-dark.svg": {"source_file": "different.svg",
            "source_sha256": hashlib.sha256(b"other").hexdigest(), "treatment": "recolored"}}}}
    (logos / "source.json").write_text(json.dumps(metadata), encoding="utf-8")
    track(root)
    write_notice(root)
    assert f"packages/core/library/logos/brand-dark.svg: {NO_SOURCE}" in cli.notices_problems(root)


# 94f2e764d: exactly the tracked subset of unknown library assets needs source declarations.
@pytest.mark.parametrize("tracked", range(8))
def test_notice_sources_only_include_tracked_assets(tmp_path, tracked):
    root = make_repo(tmp_path)
    folder = root / "packages/core/library/misc"
    folder.mkdir()
    expected = set()
    for i in range(3):
        file = folder / f"image{i}.png"
        file.write_bytes(b"sample")
        if tracked & (1 << i):
            subprocess.run(["git", "-C", str(root), "add", str(file)], check=True)
            expected.add(str(file.relative_to(root)))
    assert set(cli.notices_text(root, CACHE)[3]) == expected


def test_only_tracked_files_count_and_all_of_library_needs_a_source(tmp_path):
    root = make_repo(tmp_path)
    (root / "packages/core/library/README.md").write_text("# library\n")  # this repository's own (LIBRARY_OWN)
    (root / "packages/core/library/misc").mkdir()
    (root / "packages/core/library/misc/photo.png").write_bytes(b"png")
    track(root)
    (root / "packages/core/library/misc/scratch.png").write_bytes(b"png")  # nobody has added it yet
    write_notice(root)
    assert cli.notices_problems(root) == [f"packages/core/library/misc/photo.png: {NO_SOURCE}"]


def test_license_outside_the_list_fails(tmp_path):
    root = make_repo(tmp_path)
    write_notice(root, CACHE | {("npm", "util", "1.5.0"): "GPL-3.0-only"})
    problems = cli.notices_problems(root)
    assert len(problems) == 1
    assert problems[0].startswith("npm util 1.5.0: GPL-3.0-only is outside the allowed licenses")


def test_refresh_keeps_a_license_the_registry_cannot_give(tmp_path, monkeypatch, capsys):
    root = make_repo(tmp_path)
    text = write_notice(root)  # as if util's row had been filled in by hand
    monkeypatch.setattr(cli, "ROOT", root)
    monkeypatch.setattr(cli, "npm_license", lambda name, version: None)

    def offline(name, pin):
        raise OSError("offline")

    monkeypatch.setattr(cli, "pypi_license", offline)
    # The notice stays as it was, and the run says the lookups failed instead of passing as "unchanged".
    assert cli.cmd_licenses(argparse.Namespace(refresh=True)) == 1
    assert (root / cli.NOTICES).read_text(encoding="utf-8") == text
    out = capsys.readouterr().out
    assert "unchanged" in out
    assert "4 of 4 lookups failed or found no license; 4 kept the notice's earlier value" in out


def test_refresh_fails_when_any_lookup_fails(tmp_path, monkeypatch, capsys):
    root = make_repo(tmp_path)
    write_notice(root)
    monkeypatch.setattr(cli, "ROOT", root)
    monkeypatch.setattr(cli, "pypi_license", lambda name, pin: CACHE[("pypi", name)])
    monkeypatch.setattr(cli, "npm_license", lambda name, version: "" if name == "util" else CACHE[("npm", name, version)])
    assert cli.cmd_licenses(argparse.Namespace(refresh=True)) == 1
    assert "1 of 4 lookups failed or found no license; 1 kept the notice's earlier value" in capsys.readouterr().out
    monkeypatch.setattr(cli, "npm_license", lambda name, version: CACHE[("npm", name, version)])
    assert cli.cmd_licenses(argparse.Namespace(refresh=True)) == 0
    assert "failed" not in capsys.readouterr().out


# 3bac9deff: the inferred license depends on the set of license classifiers, not their order or multiplicity.
@pytest.mark.parametrize("mit_count", range(4))
@pytest.mark.parametrize("unknown_count", range(3))
def test_license_inference_requires_only_unambiguous_classifiers(mit_count, unknown_count):
    labels = ["Programming Language :: Python", "License :: OSI Approved"]
    labels += ["License :: OSI Approved :: MIT License"] * mit_count
    labels += ["License :: Other/Proprietary License"] * unknown_count
    expected = "MIT" if mit_count and not unknown_count else None
    assert cli.classifier_license(labels) == cli.classifier_license(labels[::-1]) == expected


# d02eaeab4: numeric release ordering survives zero padding and two-digit minor and patch versions.
@pytest.mark.parametrize("major", [0, 1, 10])
def test_release_selection_uses_version_order_in_each_component(major):
    versions = [(major, minor, patch) for minor in range(8, 13) for patch in range(9, 12)]
    for end in range(1, len(versions) + 1):
        allowed = versions[:end]
        spellings = [".".join(map(str, v)) for v in reversed(allowed)]
        top = ".".join(map(str, max(allowed)))
        assert max(spellings, key=cli.version_key) == top
        assert cli.version_key(top + ".0") == cli.version_key(top)


# 5d8fe3834, ef4b3bcc1: any subset of missing lookups must retain its known notices and fail the refresh.
@pytest.mark.parametrize("mask", range(16))
def test_license_refresh_preserves_each_failed_lookup(tmp_path, monkeypatch, mask):
    root = make_repo(tmp_path)
    baseline = write_notice(root)
    monkeypatch.setattr(cli, "ROOT", root)
    keys = list(CACHE)
    def lookup(key):
        return None if mask & (1 << keys.index(key)) else CACHE[key]
    monkeypatch.setattr(cli, "npm_license", lambda name, version: lookup(("npm", name, version)))
    monkeypatch.setattr(cli, "pypi_license", lambda name, pin: lookup(("pypi", name)))
    assert cli.cmd_licenses(argparse.Namespace(refresh=True)) == int(mask != 0)
    assert (root / cli.NOTICES).read_text(encoding="utf-8") == baseline


# af9bca3ff: every package in an otherwise unrestricted dependency chain inherits its parent's platform.
@pytest.mark.parametrize("os_name", ["darwin", "linux", "none"])
@pytest.mark.parametrize("depth", range(1, 6))
def test_platform_restrictions_reach_every_transitive_dependency(os_name, depth):
    packages = {}
    for i in range(depth):
        metadata = {"os": os_name, "cpu": "arm64"} if i == 0 else {}
        if i + 1 < depth:
            metadata["dependencies"] = {f"dep{i + 1}": "*"}
        packages[f"dep{i}"] = [f"dep{i}@1.0.0", "", metadata]
    lock = json.dumps({"workspaces": {"": {"dependencies": {"dep0": "*"}}}, "packages": packages})
    expected = cli.NOWHERE if os_name == "none" else f"{os_name} arm64"
    assert cli.lock_packages(lock) == [(f"dep{i}", "1.0.0", expected) for i in range(depth)]


def test_classifiers_give_a_license_only_when_every_one_maps_to_it():
    mit = "License :: OSI Approved :: MIT License"
    assert cli.classifier_license([mit, "License :: OSI Approved", "Programming Language :: Python"]) == "MIT"
    assert cli.classifier_license([mit, "License :: OSI Approved :: GNU General Public License v3 (GPLv3)"]) is None
    assert cli.classifier_license(["License :: OSI Approved :: BSD License"]) is None
    assert cli.classifier_license([]) is None


def test_the_highest_release_wins_not_the_last_uploaded():
    assert max(["1.26.5", "2.0.0", "1.9.3"], key=cli.version_key) == "2.0.0"
    assert cli.version_key("1.10") > cli.version_key("1.9.9")
    assert cli.version_key("1.0") == cli.version_key("1")
    assert cli.version_key("1.0.post1") > cli.version_key("1.0")


def test_platforms_pass_down_and_none_means_never_installed():
    lock = """{
  "lockfileVersion": 1,
  "workspaces": { "": { "dependencies": { "app": "1.0.0", }, }, },
  "packages": {
    "app": ["app@1.0.0", "", { "optionalDependencies": { "bin-mac": "1.0.0", "bin-odd": "1.0.0" } }, "sha512-a"],
    "bin-mac": ["bin-mac@1.0.0", "", { "dependencies": { "helper": "1.0.0" }, "os": "darwin", "cpu": "arm64" }, "sha512-b"],
    "bin-odd": ["bin-odd@1.0.0", "", { "dependencies": { "shim": "1.0.0" }, "os": "none", "cpu": "arm64" }, "sha512-c"],
    "helper": ["helper@1.0.0", "", {}, "sha512-d"],
    "shim": ["shim@1.0.0", "", {}, "sha512-e"],
  }
}
"""
    assert cli.lock_packages(lock) == [
        ("app", "1.0.0", ""),
        ("bin-mac", "1.0.0", "darwin arm64"),
        ("bin-odd", "1.0.0", cli.NOWHERE),
        ("helper", "1.0.0", "darwin arm64"),  # only bin-mac pulls it in
        ("shim", "1.0.0", cli.NOWHERE),
    ]
