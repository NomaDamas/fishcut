#!/usr/bin/env python3
"""기능 표 대 시험 초안 덮임 검사.

기능 표(`docs/capcut/feature-table.md`)에서 분류가 `rendered`나 `local-cache`로 시작하는 줄마다
`testset.json`의 초안 중 그 id를 `features`로 가진 것이 하나 이상 있는지 본다. 표의 「시험」 칸과
`testset.json`이 같은지도 본다. 빠진 줄 수를 출력하고, 있으면 종료 코드 1이다.

    python3 -I scripts/capcut-proof/testset/coverage.py [--table <표>] [--testset <json>]
"""

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def rows(table):
    out = []
    for line in Path(table).read_text(encoding="utf-8").splitlines():
        if not line.startswith("| `"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 7:
            continue
        out.append({
            "id": cells[0].strip("`"),
            "status": cells[3],
            "tests": re.findall(r"`([^`]+)`", cells[5]),
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--table", default=str(ROOT / "docs/capcut/feature-table.md"))
    ap.add_argument("--testset", default=str(Path(__file__).with_name("testset.json")))
    a = ap.parse_args()
    ts = json.loads(Path(a.testset).read_text(encoding="utf-8"))
    by_feature = {}
    for d in ts["drafts"]:
        for f in d["features"]:
            by_feature.setdefault(f, set()).add(d["tag"])
    no_test = set(ts.get("no_test_rows", {}) if isinstance(ts.get("no_test_rows"), dict) else [r["id"] for r in ts.get("no_test_rows", [])])
    table = rows(a.table)
    needed = [r for r in table if r["status"].startswith(("rendered", "local-cache")) and r["id"] not in no_test]
    missing = [r["id"] for r in needed if not by_feature.get(r["id"])]
    mismatch = []
    for r in table:
        if r["id"] in no_test:
            continue
        if set(r["tests"]) != by_feature.get(r["id"], set()):
            mismatch.append(r["id"])
    covered = len(needed) - len(missing)
    print(f"coverage: {len(needed)} rendered/local-cache rows, {covered} used by at least one test draft, {len(missing)} missing")
    for m in missing:
        print(f"  missing: {m}")
    for m in mismatch:
        print(f"  table/testset mismatch: {m}")
    print(f"not-supported rows covered by unsupported-probe: {sorted(f for f, t in by_feature.items() if 'unsupported-probe' in t)}")
    return 1 if missing or mismatch else 0


if __name__ == "__main__":
    sys.exit(main())
