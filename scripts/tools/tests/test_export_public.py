"""./fishcut export-public: which paths PUBLIC_EXPORT.md leaves out, and a written export that starts a fresh
history with modes kept, a notice that fits it, and findings that name the place of a key but not the key."""

import argparse
import importlib.machinery
import importlib.util
import json
import os
import re
import subprocess
import time
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_cli", str(TOOLS))
cli = importlib.util.module_from_spec(
    importlib.util.spec_from_loader("fishcut_tools_cli", loader)
)
loader.exec_module(cli)

POLICY = """# 공개본

| 경로 | 이유 |
|---|---|
| `research/` | 실험 기록 |
| `projects/` | 작업 폴더 |
| `docs/private/` | 내부 문서 |
| `**/prompts/*.json` | 대화 기록 |
| `packages/core/templates/guides/*/*/refs/*/` | 남의 영상 원자료 |
| `packages/core/library/logos/*.svg` | 상표 |
"""

NEVER_PUBLIC = (*cli.SKIP_TREES, cli.PRIVATE_DOCS)


def git(root: Path, *args: str) -> str:
    res = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, check=True)
    return res.stdout.strip()


@pytest.fixture
def repo(tmp_path, monkeypatch) -> Path:
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)  # the developer's git config stays out
    for var in ("GIT_AUTHOR", "GIT_COMMITTER"):
        monkeypatch.setenv(f"{var}_NAME", "tester")
        monkeypatch.setenv(f"{var}_EMAIL", "tester@localhost")
    root = tmp_path / "repo"
    for path, text in {
        "README.md": "# repo\n",
        "AGENTS.md": "rules\n",
        "research/notes.md": "notes\n",
        "tools/prompts/2026-09-30.json": "[]\n",
        "packages/core/library/logos/a.svg": "<svg/>",
        "packages/core/library/logos/source.json": '{"a": {"brand": "A", "file": "a.svg", "source_url": "https://a.example"}}\n',
        "PUBLIC_EXPORT.md": POLICY,
    }.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text, encoding="utf-8")
    (root / "run.sh").write_text("#!/bin/sh\n")
    (root / "run.sh").chmod(0o755)
    (root / "guide-link.md").symlink_to("README.md")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    git(root, "add", "-A")
    (root / cli.NOTICES).write_text(cli.notices_text(root, {})[0], encoding="utf-8")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "first")
    monkeypatch.setattr(cli, "ROOT", root)
    monkeypatch.setattr(cli, "export_test", lambda dest, env: (True, ["ok    total: 1 checks passed"]))
    return root


# 0d4c850d1, 9d09357be: validation must cover each excluded tree and prompt logs regardless of rule order.
@pytest.mark.parametrize("mask", range(1 << (len(NEVER_PUBLIC) + 1)))
def test_mandatory_export_rules_are_independently_required(mask):
    rows = [f"| `{tree}` | excluded |" for tree in NEVER_PUBLIC] + ["| `**/prompts/*.json` | excluded |"]
    included = [row for i, row in enumerate(rows) if mask & (1 << i)]
    for ordered in (included, list(reversed(included))):
        document = "| path | reason |\n|---|---|\n" + "\n".join(ordered)
        if len(included) == len(rows):
            result = cli.validated_export_rules(document)
            assert len(result) == len(rows)
        else:
            with pytest.raises(SystemExit):
                cli.validated_export_rules(document)


def test_paths_match_from_the_root():
    rules = cli.export_rules(POLICY)

    def left_out(path: str) -> str | None:
        return next((p for p, _, rx in rules if rx.match(path)), None)

    assert left_out("research/a/b.md") == "research/"
    assert left_out("docs/research/a.md") is None
    assert left_out("research.md") is None
    assert left_out("prompts/a.json") == "**/prompts/*.json"
    assert left_out("a/b/prompts/c.json") == "**/prompts/*.json"
    assert left_out("a/prompts/c/d.json") is None
    assert left_out("packages/core/templates/guides/styles/x/refs/a/sheet.jpg") == "packages/core/templates/guides/*/*/refs/*/"
    assert left_out("packages/core/templates/guides/styles/x/refs/README.md") is None
    assert left_out("packages/core/library/logos/a.svg") == "packages/core/library/logos/*.svg"
    assert left_out("packages/core/library/logos/source.json") is None
    assert left_out("packages/core/library/logos/old/a.svg") is None


def test_rows_without_outer_pipes_or_indented_still_count():
    text = "| 경로 | 이유 |\n|---|---|\n  | `research/` | 기록 |\n| `projects/` | 작업 폴더\n`prompts/` | 대화 기록\n"
    assert [r[0] for r in cli.export_rules(text + "\n---\n본문\n")] == ["research/", "projects/", "prompts/"]


@pytest.mark.parametrize("path", [
    "prompts/2026-10-27.json",
    "prompts/2026-10-27.json.tmp",
    "apps/web/prompts/2026-10-27.json.tmp",
    "packages/core/templates/guides/styles/tips/prompts/2026-10-27.json.tmp",
])
def test_forbidden_check_skips_prompt_records_and_atomic_writes(tmp_path, monkeypatch, path):
    file = tmp_path / path
    file.parent.mkdir(parents=True)
    file.write_text(cli.FORBIDDEN[0], encoding="utf-8")
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: [path])
    assert cli.forbidden_problems() == []


@pytest.mark.parametrize("path", [
    "src/example.json.tmp",
    "prompts/example.txt",
    "prompts/example.json.tmp.py",
    "prompts/nested/example.json.tmp",
])
def test_forbidden_check_does_not_skip_non_prompt_or_nested_files(tmp_path, monkeypatch, path):
    file = tmp_path / path
    file.parent.mkdir(parents=True)
    file.write_text(cli.FORBIDDEN[0], encoding="utf-8")
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: [path])
    assert cli.forbidden_problems() == [f"{path}:1: {cli.FORBIDDEN[0]}"]


# Split so this file does not name them itself: the check reads it too.
MAINTAINER_ONLY = ["html-" "explainer", "agent-" "team", "her" "dr", "session-" "history", "camo" "ufox", "apple-" "stt",
                   "aside " "guide", "~/" "Dev/", "Dev/" "1-project", "Dev/" "2-area", "Dev/" "3-tool"]


@pytest.mark.parametrize("word", MAINTAINER_ONLY)
def test_a_tool_or_folder_only_the_maintainer_has_is_reported(tmp_path, monkeypatch, word):
    (tmp_path / "guide.md").write_text(f"첫 줄\n`{word}`의 절차를 따른다\n", encoding="utf-8")
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: ["guide.md"])
    assert cli.forbidden_problems() == [f"guide.md:2: {word}"]


def test_words_that_only_resemble_a_maintainer_tool_pass(tmp_path, monkeypatch):
    line = "다른 엔진의 브라우저(Camoufox 등), an agent team, the session history, set aside a guide, /dev/null\n"
    (tmp_path / "guide.md").write_text(line, encoding="utf-8")
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: ["guide.md"])
    assert cli.forbidden_problems() == []


@pytest.mark.parametrize("path,reported", [
    (".agents/skills/fishcut/references/audio-mix.md", True),
    ("packages/core/templates/guides/styles/tips/README.md", True),
    ("packages/core/templates/styles/tips.json", True),
    ("packages/core/templates/frames/letterbox.json", False),  # the default sound the code looks up
    ("packages/core/library/README.md", False),  # the index's own document
])
def test_a_guide_or_style_names_a_sound_by_its_name(tmp_path, monkeypatch, path, reported):
    file = tmp_path / path
    file.parent.mkdir(parents=True)
    file.write_text("반전에는 급브레이크\n곡은 bgm_009, 반전에는 `sfx_108` 급브레이크\n", encoding="utf-8")
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: [path])
    assert cli.forbidden_problems() == ([f"{path}:2: bgm_009, sfx_108"] if reported else [])


@pytest.mark.parametrize("row", ["| `a/` `b/` | 두 경로 |", "| a/ | 백틱 없음 |", "| `a/` |  |", "| `a/` | 이유 | 남는 칸 |"])
def test_a_rule_row_that_does_not_read_stops_the_export(row, capsys):
    with pytest.raises(SystemExit):
        cli.export_rules(f"| 경로 | 이유 |\n|---|---|\n{row}\n")
    assert f"{cli.POLICY}:3:" in capsys.readouterr().err


@pytest.mark.parametrize("tree", NEVER_PUBLIC)
def test_the_policy_must_leave_out_every_tree_the_checks_skip(tree, repo, tmp_path, capsys):
    # A tree ./fishcut check does not check, and the internal documents (#2568), cannot stay in the export.
    policy = "".join(line for line in POLICY.splitlines(keepends=True) if not line.startswith(f"| `{tree}`"))
    (repo / cli.POLICY).write_text(policy, encoding="utf-8")
    with pytest.raises(SystemExit):
        cli.cmd_export_public(argparse.Namespace(dest=str(tmp_path / "export"), write=False))
    assert f"{tree}a.md" in capsys.readouterr().err


def test_plan_writes_nothing(repo, tmp_path, capsys):
    dest = tmp_path / "export"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=False)) == 0
    out = capsys.readouterr().out
    assert "leave out 3 files" in out
    assert "packages/core/templates/guides/*/*/refs/*/  (matches nothing)" in out
    assert "copy 7 files" in out
    assert not dest.exists()


def test_write_is_one_fresh_commit_without_what_the_policy_leaves_out(repo, tmp_path, capsys):
    dest = tmp_path / "export"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True)) == 0
    assert git(dest, "ls-files").split("\n") == [
        "AGENTS.md", "PUBLIC_EXPORT.md", "README.md", cli.NOTICES, "guide-link.md", "packages/core/library/logos/source.json", "run.sh",
    ]
    assert git(dest, "rev-list", "--count", "HEAD") == "1"
    assert git(dest, "remote") == ""
    assert os.access(dest / "run.sh", os.X_OK)
    assert os.readlink(dest / "guide-link.md") == "README.md"
    # The notice listed the logo that stayed behind; the export's own notice fits the export.
    assert "로고 파일은 들어 있지 않습니다" in (dest / cli.NOTICES).read_text(encoding="utf-8")
    assert cli.notices_problems(dest) == []
    assert "ok    export: 7 files" in capsys.readouterr().out


def test_public_export_generates_gsap_notice_from_exported_tree_pin(repo, tmp_path, capsys):
    pin = repo / cli.GSAP_PIN_REL
    pin.parent.mkdir(parents=True)
    pin.write_text('{"version":"4.3.0"}\n', encoding="utf-8")
    git(repo, "add", cli.GSAP_PIN_REL)
    git(repo, "commit", "-q", "-m", "add GSAP pin")

    dest = tmp_path / "export-with-gsap-pin"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True)) == 0
    notice = (dest / cli.NOTICES).read_text(encoding="utf-8")
    assert "| GSAP 4.3.0 |" in notice
    assert cli.notices_problems(dest) == []
    assert "ok    export:" in capsys.readouterr().out


# 94112820e: reserved example domains remain usable in public examples, including nested labels in different case.
@pytest.mark.parametrize("domain", ["example.com", "example.net", "example.org", "invalid", "test", "localhost"])
@pytest.mark.parametrize("labels", range(4))
def test_example_email_domains_are_allowed_at_every_depth(tmp_path, domain, labels):
    address = "sample@" + ("sub." * labels) + domain.upper()
    p = tmp_path / "identity.txt"
    p.write_text(f"Display example <{address}>")
    assert cli.export_findings(tmp_path, [(p.name, "100644", "sample", p.stat().st_size)])["email addresses"] == []


@pytest.mark.parametrize("project", ["libvpx", "opus"])
def test_only_the_original_upstream_author_list_keeps_its_addresses(tmp_path, project):
    path = f"packages/core/ffmpeg/licenses/{project}/AUTHORS"
    notice = tmp_path / path
    notice.parent.mkdir(parents=True)
    original = (cli.ROOT / path).read_bytes()
    notice.write_bytes(original)

    def findings(file):
        return cli.export_findings(tmp_path, [(file.relative_to(tmp_path).as_posix(), "100644", "", file.stat().st_size)])

    assert not any(findings(notice).values())
    copy = tmp_path / "COPY"
    copy.write_bytes(original)
    assert findings(copy)["email addresses"]
    notice.write_bytes(b"\0" + original + b"\n" + b"/" + b"Users/example\n" + b"sk-" + b"a1B2" * 8)
    changed = findings(notice)
    assert changed["email addresses"]
    assert changed["personal paths"]
    assert changed["key-like strings"]


def address_findings(root: Path, path: str, text: str) -> list[str]:
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")
    return cli.export_findings(root, [(path, "100644", "", file.stat().st_size)])["email addresses"]


# #2497: a file name for a dense screen has the shape of an address; an address at a domain that starts with a number is one.
@pytest.mark.parametrize("name", ["logo@2x.png", "a.b@3x.JPG", "icon@1x.svg", "hero@2x.webp"])
def test_a_scaled_picture_name_is_not_an_address(tmp_path, name):
    assert address_findings(tmp_path, "a.ts", f'"{name}"') == []
    assert address_findings(tmp_path, "a.ts", f'"{name}.com"') == ["a.ts:1: email address"]
    assert address_findings(tmp_path, "a.ts", '"someone' + '@2x.com"') == ["a.ts:1: email address"]


# #2497: `./fishcut check` runs the scan every time. A pattern that grows with the square of a line needs half a minute here.
@pytest.mark.parametrize("line", ["x", "ab-_09"])
def test_one_long_line_does_not_stall_the_scan(tmp_path, line):
    (tmp_path / "data.json").write_text(line * (200_000 // len(line)))
    started = time.monotonic()
    found = cli.export_findings(tmp_path, [("data.json", "100644", "", 200_000)])
    assert not any(found.values())
    assert time.monotonic() - started < 5


def test_the_published_contact_passes_only_in_the_one_file_that_defines_it(tmp_path):
    [path] = cli.PUBLISHED_CONTACTS
    text = (cli.ROOT / path).read_text(encoding="utf-8")
    [contact] = cli.EMAIL.findall(text)
    assert address_findings(tmp_path, path, text) == []
    assert address_findings(tmp_path, "docs/a.md", contact) == ["docs/a.md:1: email address"]
    assert address_findings(tmp_path, path, f"x{contact}") == [f"{path}:1: email address"]


def account_findings(root: Path, text: str) -> list[str]:
    (root / "a.md").write_text(text, encoding="utf-8")
    return cli.export_findings(root, [("a.md", "100644", "", len(text))])["people's accounts and posts"]


ACCOUNT_AT = ["a.md:1: address of an account or a post"]

# The hosts are put together here, so this file holds no address the check would stop on.
NAMED = [f"{site}.com/{at}" for site, at in (
    ("https://www.tiktok", "@{}"), ("tiktok", "@{}/video/7000000000000000001"), ("https://M.TikTok", "@{}?x=1"),
    ("https://vm.tiktok", "{}"), ("https://vt.tiktok", "{}/"), ("https://www.tiktok", "t/{}/"),
    ("https://www.youtube", "@{}"), ("youtube", "c/{}"), ("https://m.youtube", "user/{}/videos"),
    ("https://www.instagram", "{}/"), ("instagram", "{}"), ("https://www.instagram", "stories/{}/1"),
    ("https://x", "{}/status/1700000000000000001"), ("https://twitter", "{}"), ("https://www.threads", "@{}"),
    ("https://www.reddit", "user/{}"), ("https://www.linkedin", "in/{}/"),
    ("https://www.pexels", "@{}"), ("https://pixabay", "users/{}-1/"))] + [
    f"{site}.org/{at}" for site, at in (
        ("https://freesound", "people/{}/sounds/1/"), ("//commons.wikimedia", "wiki/User:{}"),
        ("https://commons.wikimedia", "wiki/User_talk:{}"), ("//commons.wikimedia", "w/index.php?title=User:{}&amp;action=edit"))]
VIDEOS = [f"{site}/{at}" for site, at in (
    ("https://www.youtube" + ".com", "watch?v={}"), ("https://www.youtube" + ".com", "watch?t=3&v={}"),
    ("youtube" + ".com", "shorts/{}?feature=share"), ("https://www.youtube-nocookie" + ".com", "embed/{}"),
    ("https://youtu" + ".be", "{}?t=1"), ("https://i.ytimg" + ".com", "vi/{}/hqdefault.jpg"),
    ("https://www.instagram" + ".com", "reel/{}/"), ("https://www.instagram" + ".com", "p/{}/"))]


# #2507, #2611: somebody's account, post or video stays out of the repository; tests and examples use made-up ones.
@pytest.mark.parametrize("name", ["dancer", "fixt", "xy", "study_with_me_", "someone_else"])
def test_a_real_looking_account_is_a_finding(tmp_path, name):
    for address in NAMED:
        assert account_findings(tmp_path, f"see {address.format(name)}") == ACCOUNT_AT, address
    assert account_findings(tmp_path, " ".join(NAMED[0].format(n) for n in ("fixture_one", name))) == ACCOUNT_AT


@pytest.mark.parametrize("post", ["q7Rk-2mZ_pL", "Zz9abcdefgh"])
def test_a_real_looking_video_is_a_finding(tmp_path, post):
    for address in VIDEOS:
        assert account_findings(tmp_path, f"[video]({address.format(post)})") == ACCOUNT_AT, address
    channel = "https://www.youtube" + ".com/channel/UC"
    assert account_findings(tmp_path, f"{channel}{post}{post}") == ACCOUNT_AT


@pytest.mark.parametrize("name", ["a", "x", "SomeOne", "sample", "author", "example", "fixture_one", "fakehacker", "filler"])
def test_made_up_accounts_pass(tmp_path, name):
    for address in NAMED:
        assert account_findings(tmp_path, address.format(name)) == [], address
        assert account_findings(tmp_path, f"It reads {address.format(name)}.") == []  # the end of a sentence


@pytest.mark.parametrize("post", ["abcdefghijk", "AbCdEfGhIjK", "zzzzzzzzzzz", "v0000000000", "FixtureAAA1", "SynthReel01", "synthetic01"])
def test_made_up_videos_pass(tmp_path, post):
    for address in VIDEOS:
        assert account_findings(tmp_path, address.format(post)) == [], address


def test_the_sites_own_pages_and_shapes_that_name_nobody_pass(tmp_path):
    for page in ("www.tiktok.com/oembed", "www.tiktok.com/legal/page/row/privacy-policy/en", "www.tiktok.com/v2/auth/authorize/",
                 "www.tiktok.com/embed/v2/1", "www.tiktok.com/@${handle}", "www.tiktok.com/@계정", "www.tiktok.com/@", "www.tiktok.com/discover",
                 "developers.tiktok.com/doc/login-kit-web", "www.youtube.com/audiolibrary", "www.youtube.com/t/terms",
                 "www.youtube.com/feeds/videos.xml?channel_id=UC...", "www.youtube.com/channel/UC...", "www.youtube.com/shorts/${id}",
                 "studio.youtube.com", "i.ytimg.com/vi/<id>/hqdefault.jpg", "www.instagram.com/explore/", "www.instagram.com/reels/audio/564/",
                 "www.instagram.com/reel/", "www.instagram.com/reel/ABC_123/", "help.instagram.com/1013292530224018",
                 "scontent.cdninstagram.com/v/picture.jpg", "www.instagram.com.evil.test/dancer", "platform.twitter.com/embed/Tweet.html",
                 "x.com/i/flow/login", "docs.x.com/overview", "box.com/dancer", "www.reddit.com/r/dance/", "www.linkedin.com/company/dancer",
                 "freesound.org/apiv2/apply/", "commons.wikimedia.org/wiki/File:Dancer.jpg", "www.pexels.com/photo/dancer-1/"):
        assert account_findings(tmp_path, f"https://{page}") == [], page


# #2496: the development repository is private, so an address in it opens for no reader of the public copy.
PRIVATE = "github" + ".com/NomaDamas/fishcut-dev"  # in two pieces, so this file does not hold the address


def private_links(root: Path, text: str) -> list[str]:
    (root / "a.md").write_text(text, encoding="utf-8")
    return cli.export_findings(root, [("a.md", "100644", "", len(text))])["links to the private repository"]


@pytest.mark.parametrize("line", [
    f"see [#873](https://{PRIVATE}/issues/873).", f"[branch](https://{PRIVATE}/tree/prototype/a)", f"<https://{PRIVATE}>",
    f"[873]: http://www.{PRIVATE}/pull/873", f"`https://{PRIVATE}.git`", f"https://{PRIVATE.lower()}/releases/tag/v1",
    "git@" + PRIVATE.replace("/", ":", 1) + ".git"])
def test_an_address_in_the_private_repository_is_a_finding(tmp_path, line):
    assert private_links(tmp_path, f"first line\n{line}\n") == ["a.md:2"]


@pytest.mark.parametrize("line", [
    "see #873.", "`NomaDamas/fishcut-dev`", '"repository": "NomaDamas/fishcut-dev"', "https://github.com/NomaDamas/fishcut/pull/5",
    f"https://{PRIVATE}tools", f"https://{PRIVATE}-docs"])
def test_the_name_of_the_private_repository_and_other_repositories_pass(tmp_path, line):
    assert private_links(tmp_path, line) == []


def test_a_private_link_is_found_in_the_decision_log_and_not_in_a_file_the_export_leaves_out(repo):
    link = f"[#873](https://{PRIVATE}/issues/873)\n"
    (repo / "docs").mkdir(exist_ok=True)
    (repo / "docs/decisions.md").write_text(link)  # the document link check skips this file, and the export keeps it
    (repo / "research/notes.md").write_text(link)  # left out of the export
    assert cli.export_content_problems(repo) == ["docs/decisions.md:1 [links to the private repository]"]


# #910, #1207, #2497: the export ran only before publishing, so the change that broke it had already passed.
def test_the_regular_check_stops_on_what_would_stop_the_export(repo, tmp_path, monkeypatch, capsys):
    key, mail = "sk-" + "a1B2" * 8, "someone" + "@" + "gmail.com"
    assert cli.export_content_problems(repo) == []
    (repo / ".gitignore").write_text("local.md\n")
    (repo / "local.md").write_text(key)  # ignored: git would not add it
    (repo / "research/notes.md").write_text(mail)  # left out of the export
    assert cli.export_content_problems(repo) == []
    (repo / "README.md").write_text(f"# repo\n{mail}\n")  # tracked, changed and not committed
    (repo / "new.ts").write_text(f'"{key}"\n')  # not added yet
    (repo / "home").symlink_to("/" + "Users/someone/x")
    (repo / "gone.md").write_text("x")
    git(repo, "add", "gone.md")
    (repo / "gone.md").unlink()  # tracked, and no longer on disk
    monkeypatch.setattr(cli, "LARGE_FILE", 1_000_000)
    (repo / "big.txt").write_text("x" * 1_000_001)
    problems = cli.export_content_problems(repo)
    assert problems == [
        "home (link target) [personal paths]",
        "README.md:2: email address [email addresses]",
        "new.ts:1: OpenAI or Anthropic key [key-like strings]",
        "big.txt: 1.0 MB [files over 1 MB]",
    ]
    # the command runs it, fails on it and prints neither value
    monkeypatch.setattr(cli, "export_content_problems", lambda: problems)
    for other in ("forbidden_problems", "doc_link_problems", "doc_map_problems", "export_reference_problems",
                  "kit_problems", "notices_problems"):
        monkeypatch.setattr(cli, other, list)
    assert cli.cmd_check(argparse.Namespace(suites=False, only=None)) == 1
    out = capsys.readouterr().out
    assert "FAIL  export contents" in out and "new.ts:1" in out
    assert key not in out and mail not in out
    # and the export stops on the same places
    (repo / "big.txt").unlink()
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "bad")
    assert cli.cmd_export_public(argparse.Namespace(dest=str(tmp_path / "export"), write=True)) == 1
    out = capsys.readouterr().out
    assert "new.ts:1: OpenAI or Anthropic key" in out and "README.md:2: email address" in out


def test_findings_name_the_place_of_a_key_but_not_the_key(repo, tmp_path, capsys):
    key, header, bearer = "sk-" + "a1B2" * 8, "A1b2" * 6, "abc.DEF_123-" * 3
    (repo / "notes.md").write_text(
        f"OPENAI={key}\nmail: someone" + "@" + "gmail.com\n" + "/" + "Users/someone/x\n"
        f"X-API-KEY: {header}\nAuthorization: Bearer {bearer}\n"
        "git -c user.email=t@example.com, ci@build.test, a@b.example.org\n"  # names kept for examples
    )
    (repo / "home").symlink_to("/" + "Users/someone/x")
    git(repo, "add", "notes.md", "home")
    git(repo, "commit", "-q", "-m", "notes")
    assert cli.cmd_export_public(argparse.Namespace(dest=str(tmp_path / "export"), write=True)) == 1
    out = capsys.readouterr().out
    assert "notes.md:1: OpenAI or Anthropic key" in out
    assert "notes.md:4: value set for a key name" in out
    assert "notes.md:5: bearer token" in out
    assert key not in out and header not in out and bearer not in out
    assert "notes.md:2: email address" in out and "gmail" not in out
    assert "FAIL  email addresses: 1" in out and "notes.md:6" not in out
    assert "FAIL  personal paths: 2" in out and "home (link target)" in out
    assert out.rstrip().splitlines()[-1].startswith("FAIL  export: personal paths, email addresses, key-like strings")


def test_write_needs_an_empty_folder_outside_the_checkout(repo, tmp_path):
    dest = tmp_path / "export"
    dest.mkdir()
    (dest / "keep.txt").write_text("mine")
    with pytest.raises(SystemExit):
        cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True))
    with pytest.raises(SystemExit):
        cli.cmd_export_public(argparse.Namespace(dest=str(repo / "public"), write=True))
    assert [p.name for p in dest.iterdir()] == ["keep.txt"]
    assert not (repo / "public").exists()


# 02f5c898d, c6678d498: every nested output folder is inside its owning checkout, across all registered worktrees.
def test_registered_worktrees_cover_every_nested_output_location(repo, tmp_path):
    second = tmp_path / "linked tree"
    git(repo, "worktree", "add", "-q", "--detach", str(second))
    trees = cli.worktrees()
    assert {p.resolve() for p in trees} == {repo.resolve(), second.resolve()}
    for base in (repo, second, tmp_path / "unrelated"):
        for depth in range(4):
            dest = base.joinpath(*[f"folder{i}" for i in range(depth)])
            assert any(cli.inside(dest, tree) for tree in trees) == (base in (repo, second))


def test_write_refuses_a_folder_inside_another_worktree_of_the_repository(repo, tmp_path, monkeypatch, capsys):
    linked = tmp_path / "linked"
    git(repo, "worktree", "add", "-q", str(linked), "-b", "other")
    # from the main checkout into a linked worktree, and from a linked worktree into the main checkout
    for root, dest in ((repo, linked / "public"), (linked, repo / "public")):
        monkeypatch.setattr(cli, "ROOT", root)
        with pytest.raises(SystemExit):
            cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True))
        assert "a checkout of this repository" in capsys.readouterr().err
        assert not dest.exists()


@pytest.mark.parametrize("path", ["../x", "a/../../x", ".git/config", "a/.GIT/hooks/post-checkout", "/x", "a//b"])
def test_a_tree_path_that_leaves_the_export_stops_it(tmp_path, path):
    with pytest.raises(SystemExit):
        cli.export_target(tmp_path, path)
    assert list(tmp_path.iterdir()) == []


# 7b21573cd: writing a normal tracked symlink must occur after every ordinary file, regardless of Git tree order.
@pytest.mark.parametrize("first", range(3))
def test_export_writes_regular_files_before_a_tracked_guide_link(repo, tmp_path, monkeypatch, first):
    records = {row[0]: row for row in cli.head_files(repo)}
    files = [records["README.md"], records["run.sh"]]
    files.insert(first, records["guide-link.md"])
    dest = tmp_path / "export"
    dest.mkdir()
    actual = Path.symlink_to
    def link_after_files(path, target, *args, **kwargs):
        assert (dest / "README.md").read_bytes() == (repo / "README.md").read_bytes()
        assert os.access(dest / "run.sh", os.X_OK)
        return actual(path, target, *args, **kwargs)
    monkeypatch.setattr(Path, "symlink_to", link_after_files)
    cli.write_blobs(dest, files)
    assert os.readlink(dest / "guide-link.md") == "README.md"


# 80fd2c8ee: reports locate ordinary authorization headers without printing their configured values.
@pytest.mark.parametrize("header", ["X-API-Key", "Authorization"])
@pytest.mark.parametrize("length", [24, 32, 48])
def test_export_header_findings_only_name_location(tmp_path, header, length):
    value = ("aB12" * length)[:length]
    content = f"{header}: " + ("Bearer " if header == "Authorization" else "") + value
    (tmp_path / "notes.txt").write_text(content)
    result = cli.export_findings(tmp_path, [("notes.txt", "100644", "test", len(content))])
    [location] = result["key-like strings"]
    assert location.startswith("notes.txt:1:")
    assert value not in location


def test_a_link_cannot_carry_a_file_out_of_the_export(repo, tmp_path):
    # On macOS `A` and `a` are one name, so in tree order (A first) a/b used to be written through the link A.
    outside = tmp_path / "outside"
    outside.mkdir()

    def run(*args: str, data: str | None = None) -> str:
        res = subprocess.run(["git", "-C", str(repo), *args], input=data, capture_output=True, text=True, check=True)
        return res.stdout.strip()

    link, blob = run("hash-object", "-w", "--stdin", data=str(outside)), run("hash-object", "-w", "--stdin", data="hi\n")
    run("update-index", "--add", "--cacheinfo", f"120000,{link},A")
    run("update-index", "--add", "--cacheinfo", f"100644,{blob},a/b")
    run("commit", "-q", "-m", "link and folder")
    insensitive = Path(str(tmp_path).upper()).exists()
    try:
        cli.cmd_export_public(argparse.Namespace(dest=str(tmp_path / "export"), write=True))
        assert not insensitive, "a name taken twice should stop the export"
    except SystemExit:
        assert insensitive
    assert list(outside.iterdir()) == []


def test_another_spelling_of_the_checkout_is_still_inside_it(repo, tmp_path):
    upper = repo.parent / repo.name.upper()
    if not upper.exists():
        pytest.skip("case-sensitive file system")
    with pytest.raises(SystemExit):
        cli.cmd_export_public(argparse.Namespace(dest=str(upper / "public"), write=True))
    assert not (repo / "public").exists()


# 14640cb00: the export uses a clean Git configuration and its fixed identity for every subset of caller options.
@pytest.mark.parametrize("mask", range(16))
def test_export_git_configuration_is_independent_of_caller_options(monkeypatch, mask):
    names = ("GIT_PAGER", "GIT_AUTHOR_NAME", "GIT_COMMITTER_EMAIL", "GIT_CONFIG_GLOBAL")
    original = {"LANG": "C"}
    monkeypatch.setattr(cli, "child_env", lambda: dict(original))
    expected = cli.export_env()
    original.update({name: f"caller-{i}" for i, name in enumerate(names) if mask & (1 << i)})
    assert cli.export_env() == expected
    assert expected["LANG"] == "C"


def test_the_callers_git_variables_do_not_reach_the_export(repo, tmp_path, monkeypatch):
    # With an absolute GIT_DIR, as inside a git hook, the export's add and commit used to land in this repository.
    before = git(repo, "rev-list", "--count", "HEAD")
    monkeypatch.setenv("GIT_DIR", str(repo / ".git"))
    monkeypatch.setenv("GIT_INDEX_FILE", str(repo / ".git" / "index"))
    dest = tmp_path / "export"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True)) == 0
    monkeypatch.delenv("GIT_DIR")
    monkeypatch.delenv("GIT_INDEX_FILE")
    assert git(repo, "rev-list", "--count", "HEAD") == before
    assert git(repo, "status", "--porcelain") == ""
    assert git(dest, "rev-list", "--count", "HEAD") == "1"
    assert git(dest, "log", "-1", "--format=%an <%ae>") == "fishcut <noreply@fishcut.invalid>"


def test_the_export_commit_carries_a_fixed_identity_not_the_callers(repo, tmp_path):
    # The caller's git identity (here the fixture's "tester", in practice a personal name and address) never reaches
    # the public history, as author or as committer (#128).
    assert git(repo, "log", "-1", "--format=%an <%ae>") == "tester <tester@localhost>"
    dest = tmp_path / "export"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True)) == 0
    assert git(dest, "log", "-1", "--format=%an <%ae> / %cn <%ce>") == (
        "fishcut <noreply@fishcut.invalid> / fishcut <noreply@fishcut.invalid>"
    )
    assert cli.RESERVED_EMAIL.search(cli.EXPORT_IDENTITY[1])  # the email gate treats it as no one's address


def test_the_exceptions_in_the_real_policy_stay_in_the_export():
    # PUBLIC_EXPORT.md lists what the public tree keeps although a search for personal names finds it (#128): notices,
    # the voice contract and the repository's own skill path. A rule that leaves one of them out contradicts that list,
    # and the list (a bullet list, not a table) must not be read as rules.
    text = (cli.ROOT / cli.POLICY).read_text(encoding="utf-8")
    rules = cli.export_rules(text)
    assert not [p for p, _, _ in rules if p.startswith("-") or " " in p]
    for kept in (
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "packages/core/library/logos/source.json",
        ".agents/skills/fishcut/SKILL.md",
        "packages/core/providers/speech/python/tts.py",
        ".agents/skills/fishcut/references/voice-and-timing.md",
        "packages/core/providers/visual/hyperframes/python/mix_audio.py",
    ):
        assert not [p for p, _, rx in rules if rx.match(kept)], kept
    for left_out in (
        ".gstack-redact-allowlist",
        ".gjc/_session-1/ledger.json",
        ".gjc/state.json",
        "apps/web/.run/a.json",
        "packages/core/providers/visual/hyperframes/.run/b.log",
        "goal-evidence/v1-cleanup-20261104/logs/385/run.log",
        # with this file a build runs the person's Claude Code, which no build for other people does yet (#2826)
        "apps/server/src/claude-code-enabled.json",
    ):
        assert [p for p, _, rx in rules if rx.match(left_out)], left_out


def test_placeholders_and_names_are_not_key_like_but_a_real_looking_value_is(tmp_path):
    root = tmp_path
    (root / "a.ts").write_text(
        'secret: "FISHCUT_YOUTUBE_CLIENT_SECRET",\n'      # an environment variable name: no digit
        'ytSecret: "yt-app-secret-CANARY-9999",\n'         # marked as a test placeholder
        'igSecret: "0123456789abcdef0123456789abcdef",\n'  # the placeholder pattern
        'apiKey: "q8Zr2LkP9v' + 'Xw3NtY7bHd5Gc"\n'         # looks real (a digit among 20+ characters), split so this file does not match
    )
    found = cli.export_findings(root, [("a.ts", "100644", "x", 400)])
    assert found["key-like strings"] == ["a.ts:4: value set for a key name"]
    assert "q8Zr2" not in "".join(found["key-like strings"])


def test_a_placeholder_word_elsewhere_on_the_line_exempts_nothing(tmp_path):
    real = "sk-" + "a1B2" * 8
    (tmp_path / "b.ts").write_text(
        f"// CANARY check\nCANARY_URL=http://x OPENAI_API_KEY={real}\n"   # a real-shaped key next to the word
        'ytSecret: "yt-app-secret-CANARY-9999"\n'                          # the placeholder alone
    )
    found = cli.export_findings(tmp_path, [("b.ts", "100644", "x", 200)])["key-like strings"]
    assert found == ["b.ts:2: OpenAI or Anthropic key", "b.ts:2: value set for a key name"]
    assert real not in "".join(found)


def test_a_placeholder_word_in_the_key_name_or_value_exempts_nothing_but_the_exact_forms_pass(tmp_path):
    real = "q8Zr2LkP9v" + "Xw3NtY7bHd5Gc"
    (tmp_path / "c.ts").write_text(
        f'CANARY_TOKEN="{real}"\n'                       # CANARY in the key name, a real-looking value: reported
        f'apiKey: "{real}-CANARY"\n'                     # the word inside a longer real-looking value: reported
        'ytSecret: "yt-app-secret-CANARY-9999"\n'        # the tests' placeholder forms: not reported
        'igUser: "igusertokenCANARY666666666666666666666666666666"\n'
        'igSecret: "0123456789abcdef0123456789abcdef"\n'
    )
    found = cli.export_findings(tmp_path, [("c.ts", "100644", "x", 400)])["key-like strings"]
    assert found == ["c.ts:1: value set for a key name", "c.ts:2: value set for a key name"]
    assert real not in "".join(found)


# 52a52c717: ordinary tokenizer metadata is allowed for bounded, generated model identifiers.
@pytest.mark.parametrize("name", ["tokenizer", "tokenizer_type", "tokenization_model", "tokenization_id"])
@pytest.mark.parametrize("index", [1, 7, 24, 48000])
def test_model_tokenizer_metadata_never_looks_like_a_secret(tmp_path, name, index):
    p = tmp_path / "model.json"
    p.write_text(json.dumps({name: f"model_{index}_tokenizer_1200"}))
    findings = cli.export_findings(tmp_path, [(p.name, "100644", "x", p.stat().st_size)])
    assert findings["key-like strings"] == []


# ae4b7fabb, dd93cf45f: the exemption predicate receives the complete captured value of each match.
# Instrument its operand with ordinary colour labels; the fixture contains no credentials or key-shaped strings.
@pytest.mark.parametrize("separator", [" ", " | ", ", "])
@pytest.mark.parametrize("count", range(1, 6))
def test_export_exemption_receives_each_individual_value(monkeypatch, tmp_path, separator, count):
    values = [f"blue{i}" for i in range(count)]
    content = separator.join(f"colour={v}" for v in values)
    seen = []
    class ObserveValues:
        def fullmatch(self, text):
            seen.append(text)
            return True

    monkeypatch.setattr(cli, "KEY_LIKE", [("colour", re.compile(r"colour=(?P<val>blue[0-9]+)"))])
    monkeypatch.setattr(cli, "FAKE_SECRET", ObserveValues())
    (tmp_path / "palette.txt").write_text(content)
    result = cli.export_findings(tmp_path, [("palette.txt", "100644", "test", len(content))])
    assert result["key-like strings"] == []
    assert seen == values


def test_tokenizer_names_are_not_key_names_but_credential_token_names_still_are(tmp_path):
    val = "a1B2" * 6  # 24 characters with digits, plainly a test value
    (tmp_path / "d.ts").write_text(
        'tokenizer_type: "qwen3_tts_tokenizer_12hz",\n'   # an NLP word, a model identifier: not reported
        f'access_token = "{val}"\n'
        f'refresh_token: "{val}"\n'
        f'tokenValue: "{val}"\n'
        f'X-Auth-Token: {val}\n'
        f'api_key = "{val}"\n'
    )
    found = cli.export_findings(tmp_path, [("d.ts", "100644", "x", 400)])["key-like strings"]
    assert found == [f"d.ts:{n}: value set for a key name" for n in range(2, 7)]
    assert val not in "".join(found)


@pytest.mark.parametrize("path,context", cli.OPERATION_ALLOWED)
def test_maintainer_tool_exception_is_word_file_and_line_scoped(tmp_path, monkeypatch, path, context):
    file = tmp_path / path
    file.parent.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    monkeypatch.setattr(cli, "repo_files", lambda: [path])
    file.write_text(f"{context} {cli.OPERATION_TOOL} run KEY -- command", encoding="utf-8")
    assert cli.forbidden_problems() == []
    # The legitimate command cannot hide a personal path or obsolete layout on its line.
    for forbidden in [cli.FORBIDDEN[0], cli.FORBIDDEN[4]]:
        file.write_text(f"{context} {cli.OPERATION_TOOL} {forbidden}", encoding="utf-8")
        assert cli.forbidden_problems() == [f"{path}:1: {forbidden}"]
    # The same file still rejects an ordinary-user dependency outside the operation context.
    file.write_text(f"Install {cli.OPERATION_TOOL} to use the editor", encoding="utf-8")
    assert cli.forbidden_problems() == [f"{path}:1: {cli.OPERATION_TOOL}"]
    # Nor does copying an approved command into end-user instructions grant an exception.
    other = tmp_path / "README.md"
    other.write_text(f"{context} {cli.OPERATION_TOOL} run KEY -- command", encoding="utf-8")
    monkeypatch.setattr(cli, "repo_files", lambda: ["README.md"])
    assert cli.forbidden_problems() == [f"README.md:1: {cli.OPERATION_TOOL}"]


def test_a_retained_doc_naming_an_omitted_file_fails_in_the_checkout_and_in_the_export_alike(repo, tmp_path):
    """The local and the public contract are separate runs of one rule: it reads the policy, not the files on disk."""
    (repo / "docs").mkdir()
    (repo / "docs/a.md").write_text("로고는 `packages/core/library/logos/a.svg`다.\n", encoding="utf-8")
    git(repo, "add", "docs/a.md")
    git(repo, "commit", "-q", "-m", "doc")
    line = "docs/a.md:1: names packages/core/library/logos/a.svg, which the public export leaves out, with no word on the line saying so"
    assert cli.export_reference_problems(repo) == [line]
    dest = tmp_path / "export"
    assert cli.cmd_export_public(argparse.Namespace(dest=str(dest), write=True)) == 0
    assert not (dest / "packages/core/library/logos/a.svg").exists()
    assert cli.export_reference_problems(dest) == [line]
    (dest / "docs/a.md").write_text("로고는 `packages/core/library/logos/a.svg`다(공개본에는 없다).\n", encoding="utf-8")
    assert cli.export_reference_problems(dest) == []
