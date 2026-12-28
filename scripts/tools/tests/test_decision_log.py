"""./fishcut check's decision log check (#2508): the logs go public, so they hold decisions and reasons, not what a person
said word for word or how the work went. Nothing here goes online."""

import importlib.machinery
import importlib.util
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[3] / "scripts/tools/fishcut_tools.py"
loader = importlib.machinery.SourceFileLoader("fishcut_tools_cli", str(TOOLS))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("fishcut_tools_cli", loader))
loader.exec_module(cli)

ITEM = """# 결정 로그

```markdown
## 날짜: 결정을 한 줄로 (#이슈)
- 이유: "보기"
```

## 2026-12-23: 틀을 하나로 둔다 (#1)

틀은 하나만 둔다. 이름은 `"frame"`이다.

- 이유: 「틀」이 둘이면 어긋난다.
"""


def problems(tmp_path: Path, docs: dict[str, str]) -> list[str]:
    for path, text in docs.items():
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_text(text, encoding="utf-8")
    return cli.decision_log_problems(tmp_path, sorted(docs))


def test_a_decision_with_its_reason_passes_and_code_and_the_example_may_quote(tmp_path):
    assert problems(tmp_path, {"docs/decisions.md": ITEM, "docs/decisions/2026-11.md": ITEM}) == []


@pytest.mark.parametrize("line, what", [
    ('- 이유: "하나로 하자"고 했다.', "a quotation"),
    ("- 이유: “하나로 하자”고 했다.", "a quotation"),
    ("사용자 결정(2026-12-23): 하나로 둔다.", "a quoted request"),
    ("사용자 요청 (2026-12-23)에 따라 하나로 둔다.", "a quoted request"),
    ("- 원문: 하나로 하자", "a quoted request"),
    ("- goal v2-finish 행 13에서 정했다.", "a work record"),
    ("- 검사: 전체 시험 1,204 pass, 3 skip.", "a work record"),
])
def test_words_and_work_records_are_found_by_line(tmp_path, line, what):
    found = problems(tmp_path, {"docs/decisions/2026-12.md": ITEM + line + "\n"})
    where = f"docs/decisions/2026-12.md:{len(ITEM.splitlines()) + 1}: "
    assert [p.removeprefix(where).split(";")[0] for p in found] == [what]


def test_only_the_decision_logs_are_read(tmp_path):
    text = ITEM + '사용자 결정(2026-12-23, 원문): "하나로 하자"\n'
    assert problems(tmp_path, {"docs/private/decisions/2026-12.md": text, "docs/guide.md": text}) == []


def test_the_current_logs_hold_only_decisions():
    assert cli.decision_log_problems() == []
