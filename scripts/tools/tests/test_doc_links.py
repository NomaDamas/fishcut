"""./fishcut check's document link check (#639): Markdown links to files that are not there, repository paths in inline
code that are not there, and inline code that names an old layout. Nothing here goes online."""

import importlib.machinery
import importlib.util
import os
import shutil
import subprocess
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_cli", str(TOOLS))
cli = importlib.util.module_from_spec(
    importlib.util.spec_from_loader("fishcut_tools_cli", loader)
)
loader.exec_module(cli)


def tree(tmp_path: Path, docs: dict[str, str]) -> tuple[Path, list[str]]:
    """Write docs under tmp_path and return it with the file list the check reads."""
    for path, text in docs.items():
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_text(text, encoding="utf-8")
    return tmp_path, sorted(docs)


def problems(tmp_path: Path, docs: dict[str, str]) -> list[str]:
    root, files = tree(tmp_path, docs)
    return cli.doc_link_problems(root, files)


# 23a5ac5a7: every local reference to the current architecture page is accepted, at any document depth.
@pytest.mark.parametrize("depth", range(5))
def test_current_architecture_page_resolves_from_any_directory(tmp_path, depth):
    folder = "/".join(["docs"] + [f"group{i}" for i in range(depth)])
    href = "../" * depth + "architecture.md"
    assert problems(tmp_path, {"docs/architecture.md": "# Architecture", f"{folder}/a.md": f"[read]({href})"}) == []


def test_the_current_tree_has_no_broken_link_or_old_path():
    assert cli.doc_link_problems() == []


def test_a_planted_broken_link_in_a_copy_of_the_docs_fails(tmp_path):
    for name in ("README.md", "AGENTS.md", "CONTRIBUTING.md"):
        shutil.copy(TOOLS.parents[2] / name, tmp_path / name)
    for path in (".agents/skills/fishcut/references/WORKFLOW.md", "packages/core/library/README.md"):
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(TOOLS.parents[2] / path, tmp_path / path)
    files = sorted(str(p.relative_to(tmp_path)) for p in tmp_path.rglob("*.md"))
    before = cli.doc_link_problems(tmp_path, files)
    with (tmp_path / "README.md").open("a", encoding="utf-8") as f:
        f.write("\n더 읽을 것: [없는 문서](docs/missing-page.md)\n")
    after = cli.doc_link_problems(tmp_path, files)
    assert [p for p in after if p not in before] == [
        f"README.md:{len((tmp_path / 'README.md').read_text(encoding='utf-8').splitlines())}: broken link docs/missing-page.md"
    ]


def test_a_repository_listed_by_git_is_read_without_a_file_list(tmp_path, monkeypatch):
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/a.md").write_text("[b](b.md) [c](c.md)\n", encoding="utf-8")
    (tmp_path / "docs/b.md").write_text("b\n", encoding="utf-8")
    assert cli.doc_link_problems(tmp_path) == ["docs/a.md:1: broken link c.md"]


def test_links_resolve_from_the_file_and_from_the_root(tmp_path):
    docs = {
        "README.md": "[a](docs/a.md) [dir](docs/) [root](/docs/a.md#top) [bad](docs/b.md)\n",
        "docs/a.md": "# Top\n[up](../README.md) [sibling](./c.md?x=1) [esc](../../x.md) [enc](my%20doc.md)\n",
        "docs/c.md": "c\n",
        "docs/my doc.md": "d\n",
    }
    assert problems(tmp_path, docs) == [
        "README.md:1: broken link docs/b.md",
        "docs/a.md:2: broken link ../../x.md",
    ]


def test_images_are_links_too(tmp_path):
    docs = {"a.md": "![shot](shot.png) ![gone](gone.png)\n", "shot.png": "png"}
    assert problems(tmp_path, docs) == ["a.md:1: broken link gone.png"]


@pytest.mark.parametrize("link", [
    "https://example.com/x", "http://example.com", "mailto:a@example.com", "", "tel:+82", "data:text/plain,a",
])
def test_external_addresses_and_empty_links_are_not_followed(tmp_path, link):
    assert problems(tmp_path, {"a.md": f"[x]({link})\n"}) == []


def test_fragments_resolve_to_headings_and_explicit_ids(tmp_path):
    docs = {
        "a.md": "[underlined](b.md#다른-제목) [one](b.md#편집과-제작) [again](b.md#편집과-제작-1) [id](b.md#legacy) [self](#missing)\n",
        "b.md": "# 편집과 제작\n## 편집과 **제작**\n<a name='legacy'></a>\n"
                "```md\n# example\n```\n[bad](#example)\n\n다른 제목\n====\n",
    }
    assert problems(tmp_path, docs) == [
        "a.md:1: no such anchor #missing", "b.md:7: no such anchor #example",
    ]


def test_gfm_headings_use_rendered_text_and_ignore_html_comments(tmp_path):
    docs = {
        "README.md": (
            "[quick](#quick-start) [code](#node) [dup](#node-1) [identifier](#snake_case) "
            "[literal](#_literal_) [comment](#hidden-heading) [comment anchor](#hidden-id)\n"
            "## _Quick start_\n## `<Node>`\n## **Node**\n## snake_case\n## `_literal_`\n"
            "<!--\n## Hidden heading\n<a id='hidden-id'></a>\n-->\n"
        )
    }
    assert problems(tmp_path, docs) == [
        "README.md:1: no such anchor #hidden-heading",
        "README.md:1: no such anchor #hidden-id",
    ]


def test_shell_fences_check_literal_repo_entry_points_without_running_examples(tmp_path):
    docs = {
        "docs/a.md": "```sh\nbun scripts/tools/kept.ts --out result\n"
                     "python3 scripts/tools/missing.py --input example\n"
                     "echo 'bun scripts/tools/printed.ts'\npython3 example.py\n"
                     "cd other-project\nbun scripts/tools/their-script.ts\n```\n"
                     "```text\nbash scripts/tools/example.sh\n```\n",
        "scripts/tools/kept.ts": "",
    }
    assert problems(tmp_path, docs) == ["docs/a.md:3: no such script scripts/tools/missing.py"]


def test_an_anchor_does_not_make_the_file_optional(tmp_path):
    docs = {"a.md": "[x](b.md#part) [y](c.md#part)\n", "b.md": "# part\n"}
    assert problems(tmp_path, docs) == ["a.md:1: broken link c.md#part"]


def test_code_fences_and_inline_code_are_not_links(tmp_path):
    text = "```md\n[x](gone.md)\n```\n~~~\n[y](gone.md)\n~~~\n`[z](gone.md)` and `![i](gone.png)`\n[w](gone.md)\n"
    assert problems(tmp_path, {"a.md": text}) == ["a.md:8: broken link gone.md"]


def test_a_link_into_a_tree_that_leaves_before_publishing_is_not_checked(tmp_path):
    docs = {"a.md": "[r](research/2026-10-22-x/notes.md) [p](projects/x/project.json) [m](missing.md)\n"}
    assert problems(tmp_path, docs) == ["a.md:1: broken link missing.md"]


def test_records_and_symlinks_are_not_read(tmp_path):
    docs = {
        "prompts/a.md": "[x](gone.md)\n", "goal-evidence/a.md": "[x](gone.md)\n", "GOAL.md": "[x](gone.md)\n",
        "guide.md": "[x](gone.md)\n",
    }
    root, files = tree(tmp_path, docs)
    (root / "guide-link.md").symlink_to("guide.md")
    assert cli.doc_link_problems(root, [*files, "guide-link.md"]) == ["guide.md:1: broken link gone.md"]


def test_files_other_than_markdown_are_not_read(tmp_path):
    assert problems(tmp_path, {"a.py": "# [x](gone.md)\n", "a.txt": "`library/formats/`\n"}) == []


@pytest.mark.parametrize("code", [
    "library/formats/", "library/formats/dev-demo/refs", ".agents/skills/shorts-quality-pipeline/SKILL.md",
    "templates/<engine>/<template>/", "templates/ffmpeg/tips-post/", "templates/hyperframes/explainer/",
])
def test_an_old_layout_in_inline_code_fails(tmp_path, code):
    assert problems(tmp_path, {"a.md": f"옛 구조 `{code}` 설명\n"}) == [f"a.md:1: old layout `{code}`"]


def test_an_old_layout_named_on_purpose_is_allowed_on_that_line_of_that_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "DOC_ALLOWED", [("docs/history.md", "지웠다")])
    docs = {
        "docs/history.md": "`templates/ffmpeg/`는 지웠다\n",
        "other.md": "`library/formats/` 와 지웠다\n",
    }
    assert problems(tmp_path, docs) == ["other.md:1: old layout `library/formats/`"]


def test_the_old_layout_words_are_found_in_inline_code_only(tmp_path):
    # the editor's draft folder is templates/<engine>--<id>, which is not the old layout
    assert problems(tmp_path, {"a.md": "templates/ffmpeg/x 산문, `drafts/templates/<engine>--<id>.command`\n"}) == []


def test_a_repository_path_in_inline_code_must_exist(tmp_path):
    docs = {
        "a.md": "`packages/x/scripts/run.py` `packages/x/scripts/gone.py` `packages/x/` `packages/y/` `packages/core/library/README.md`\n",
        "packages/x/scripts/run.py": "",
        "packages/core/library/README.md": "",
    }
    assert problems(tmp_path, docs) == [
        "a.md:1: no such path `packages/x/scripts/gone.py`",
        "a.md:1: no such path `packages/y/`",
    ]


@pytest.mark.parametrize("code", [
    "packages/x/dist", "apps/web/dist/index.html", "apps/web/.run/", "packages/core/providers/visual/hyperframes/node_modules/hyperframes/dist/",
    "packages/core/templates/guides/styles/tips/refs/abc/script.md", "packages/core/library/audio/index.jsonl", "packages/core/library/logos/source.json",
    "packages/<package>/docs/", "packages/*/tests/", "packages/core/templates/styles/{a,b}.json", "src/server/terminal.ts",
    "media/x/clip.mp4", "docs/hyperframes-build.md", "packages/x/scripts/run.py --help",
])
def test_paths_a_checkout_need_not_hold_and_non_paths_are_left_alone(tmp_path, code):
    assert problems(tmp_path, {"a.md": f"`{code}`\n"}) == []


# ---------------------------------------------------------------- the document map (#992)


def map_problems(tmp_path: Path, docs: dict[str, str]) -> list[str]:
    root, files = tree(tmp_path, docs)
    return cli.doc_map_problems(root, files)


def test_the_current_tree_has_every_markdown_in_the_document_map():
    assert cli.doc_map_problems() == []


def test_a_markdown_file_the_map_does_not_list_fails(tmp_path):
    docs = {
        "docs/document-map.md": "`docs/document-map.md` `docs/a.md`\n",
        "docs/a.md": "a\n",
        "docs/b.md": "b\n",
    }
    assert map_problems(tmp_path, docs) == ["docs/b.md: not in docs/document-map.md"]


def test_a_placeholder_path_in_the_map_covers_one_name_per_part(tmp_path):
    docs = {
        "docs/document-map.md": "`docs/document-map.md` `packages/core/templates/guides/styles/<style>/GUIDE.md`\n",
        "packages/core/templates/guides/styles/tips/GUIDE.md": "a\n",
        "packages/core/templates/guides/styles/tips/extra/GUIDE.md": "b\n",
    }
    assert map_problems(tmp_path, docs) == ["packages/core/templates/guides/styles/tips/extra/GUIDE.md: not in docs/document-map.md"]


def test_records_and_fixtures_need_no_map_entry(tmp_path):
    docs = {
        "docs/document-map.md": "`docs/document-map.md`\n",
        "docs/decisions.md": "d\n",
        "research/x/notes.md": "r\n",
        "packages/core/test/fixtures/x.md": "f\n",
        "packages/core/templates/guides/styles/tips/refs/a/script.md": "s\n",
    }
    assert map_problems(tmp_path, docs) == []


def test_a_planted_unlisted_document_in_a_copy_of_the_repository_fails(tmp_path):
    (tmp_path / "docs").mkdir()
    shutil.copy(TOOLS.parents[2] / "docs/document-map.md", tmp_path / "docs/document-map.md")
    (tmp_path / "docs/unlisted-note.md").write_text("n\n", encoding="utf-8")
    found = cli.doc_map_problems(tmp_path, ["docs/document-map.md", "docs/unlisted-note.md"])
    assert [p for p in found if "not in docs/document-map.md" in p] == ["docs/unlisted-note.md: not in docs/document-map.md"]


# ------------------------------------------- references to what the public export leaves out (#1136)

POLICY_TEXT = """# 공개본

| 경로 | 이유 |
|---|---|
| `docs/inner.md` | 내부 문서 |
| `packages/core/library/audio/index.jsonl` | 색인 |
| `packages/core/library/logos/*.png` | 상표 |
| `research/` | 로컬 조사 |
"""


def export_problems(tmp_path: Path, docs: dict[str, str]) -> list[str]:
    root, files = tree(tmp_path, {"PUBLIC_EXPORT.md": POLICY_TEXT, **docs})
    return cli.export_reference_problems(root, files)


# 9bc014ad9: public-export disclosure applies to the line containing the reference, in every retained document.
@pytest.mark.parametrize("depth", range(4))
@pytest.mark.parametrize("disclosed", [False, True])
def test_omitted_relative_links_need_a_same_line_disclosure(tmp_path, depth, disclosed):
    folder = "/".join(["docs"] + [f"part{i}" for i in range(depth)])
    page = f"{folder}/guide.md"
    line = "[internal](" + "../" * depth + "inner.md)"
    content = f"공개본 안내\n{line}" + (" (공개본에서 제외)" if disclosed else "")
    errors = export_problems(tmp_path, {page: content})
    assert errors == ([] if disclosed else [
        f"{page}:2: names docs/inner.md, which the public export leaves out, with no word on the line saying so"
    ])


def test_the_current_tree_names_no_omitted_file_without_saying_so():
    assert cli.export_reference_problems() == []


@pytest.mark.parametrize("line,hit", [
    ("정본은 `docs/inner.md`다.", "docs/inner.md"),
    ("색인은 [여기](../packages/core/library/audio/index.jsonl)다.", "packages/core/library/audio/index.jsonl"),
    ("로고 `packages/core/library/logos/a.png`를 쓴다.", "packages/core/library/logos/a.png"),
])
def test_a_retained_doc_naming_an_omitted_file_without_saying_so_fails(tmp_path, line, hit):
    docs = {"docs/a.md": f"본문\n{line}\n"}
    assert export_problems(tmp_path, docs) == [
        f"docs/a.md:2: names {hit}, which the public export leaves out, with no word on the line saying so"
    ]


@pytest.mark.parametrize("line", [
    "정본은 `docs/inner.md`다(공개본에서 빠진다).",
    "색인 `packages/core/library/audio/index.jsonl`은 공개 export에 없다.",
])
def test_a_line_that_says_the_public_export_lacks_the_file_passes(tmp_path, line):
    assert export_problems(tmp_path, {"docs/a.md": f"{line}\n"}) == []


def test_folders_local_trees_fences_the_policy_and_omitted_docs_are_not_read(tmp_path):
    docs = {
        "docs/a.md": "폴더 `packages/core/library/audio/`와 `research/x/notes.json`, `other/inner.md`\n"
                     "```\n`docs/inner.md`\n```\n",
        "docs/inner.md": "이 문서는 빠지므로 `docs/inner.md`를 읽지 않는다.\n",
        cli.NOTICES: "- `packages/core/library/logos/a.png`\n",
    }
    assert export_problems(tmp_path, docs) == []


def test_a_tree_without_the_policy_has_nothing_to_check(tmp_path):
    root, files = tree(tmp_path, {"docs/a.md": "`docs/inner.md`\n"})
    assert cli.export_reference_problems(root, files) == []


def test_a_map_row_listing_a_missing_document_fails_unless_it_says_the_export_lacks_it(tmp_path):
    docs = {
        "docs/document-map.md": "`docs/document-map.md` `docs/a.md`\n`docs/gone.md` 설명\n`docs/inner.md` 공개본에서 빠진다\n",
        "docs/a.md": "a\n",
    }
    assert map_problems(tmp_path, docs) == ["docs/document-map.md:2: lists docs/gone.md, which is not in the repository"]
