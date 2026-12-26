# packages/core/review

초안을 검토하는 두 가지다. 검토 목록(#766)은 문서를 읽기만 하고, 검토 루프(#778)는 문서를 명령으로만 바꾼다. 둘 다 저장하는 데이터를 더하지 않는다. 고칠 점을 남기는 노트는 문서의 `notes[]`다(`packages/core/document/README.md`의 "노트"). 둘 다 타임라인의 노트(`timelineNotes`)만 읽고, 레퍼런스의 시각에 둔 노트(`reference_id`, #904)는 보지 않는다. 말의 뜻은 `docs/glossary.md`의 노트, 검토 목록, 검토 루프, 검토자다.

## 검토 목록 (`rows.ts`)

`reviewRows(doc)`는 대본 줄마다 한 행이다: 줄 번호, 글, 시각(`lineSpan`: 정렬된 단어, 없으면 줄 단어에 묶인 조각의 계획 시각), 줄 단어에 묶인 조각(트랙, 시각, `timing`, 글자 조각이면 그 글), 그 줄이나 그 조각에 닻을 둔 노트 id, 그리고 추측하지 않고 알리는 표시다.

| 표시 | 뜻 |
|---|---|
| `no_time` | 정렬된 단어도 묶인 조각도 없다 |
| `estimated` | 계획 시각뿐이다(나레이션 정렬 전) |
| `partial_alignment` | 단어 일부만 시각이 있다(정렬 뒤 글이 바뀜) |
| `stale_segment` | 줄은 정렬됐는데 묶인 조각이 아직 계획 시각이다 |
| `no_segment` | 묶인 조각이 없다 |
| `many_segments` | 묶인 조각이 여럿이다. 행은 모두 보이고 하나를 고르지 않는다 |

`rowSeekUs(row)`는 행을 고를 때 재생 위치가 갈 곳이다(줄 시작, 없으면 첫 조각, 둘 다 없으면 없음). 화면(`apps/web/src/widgets/review`)이 이 행을 그대로 그린다.

## 검토 루프 (`loop.ts`)

`runReviewLoop({reviewer, target, apply, maxRounds?})`는 회차마다

1. `target.read()`로 문서를 읽고 검토자에게 `{round, max_rounds, document, open_notes, previous}`를 준다.
2. 검토자 답 `{commands, resolve?, done?, summary?}`를 `readProposal`로 검사한다(모르는 칸, 틀린 모양은 `error`).
3. 고칠 묶음과 노트 해결을 합쳐 `target.dryRun`으로 한 번 확인한다. 거절되면 아무것도 적용하지 않고 `error`로 멈춘다.
4. `apply`가 없으면 여기서 `dry_run`으로 멈춘다. 있으면 묶음을 `target.apply`(라벨 `검토 루프 N회차`)로 적용하고, 해결할 노트는 그 기록 칸 id를 `entry_id`로 넣어 따로 적용한다(`검토 루프 N회차 노트 해결`). 노트 하나의 상태 변화는 기록 한 칸이다.

| 종료 사유 | 언제 |
|---|---|
| `fixed` | 검토자가 `done`을 말했다(마지막 묶음을 적용한 뒤, 또는 고칠 것이 없을 때) |
| `no_change` | 검토자가 아무것도 내지 않았는데 `done`이 아니거나, 묶음이 아무 노드도 바꾸지 않는다 |
| `round_limit` | `MAX_REVIEW_ROUNDS`(3)회를 적용했는데 `done`이 없었다 |
| `error` | 검토자 실패, 틀린 답, 거절된 묶음. 거절된 묶음은 문서를 바꾸지 않는다(데몬의 원자적 묶음) |
| `dry_run` | 적용을 요청하지 않았다. 첫 제안을 dry-run으로만 확인했다 |

보고서(`ReviewReport`)는 종료 사유, 한 줄 설명, 회차 기록(제안, dry-run 결과, 적용한 기록 칸 id, 오류), 시작과 끝의 문서 해시(`hashDocument`)다. 검토자는 문서 JSON만 읽고 프레임을 보지 않으므로, 화면이 어떻게 보이는지에 대한 판단은 검토자의 몫이 아니다(#778 범위).

`target`은 문서를 읽고 바꾸는 곳이다. CLI는 데몬(`apps/cli/src/review.ts`, 한 실행의 모든 칸이 같은 `group`이라 화면의 실행 취소 한 번이 루프 전체를 되돌린다), 시험은 `CommandRunner`다. 검토자는 호출한 에이전트가 정하는 프로그램이고(CLI `review --reviewer`), 이 루프는 유료 API를 부르지 않는다(#766). 시험은 모델 없이 정해진 대로 답하는 `../test/fixtures/fake-reviewer.ts`를 쓴다.

시험: `review.test.ts`(검토 목록의 행과 표시, 결함을 심은 시료가 3회 안에 `fixed`, 거절된 묶음과 적용 때 실패한 묶음이 문서 해시를 지킴, `dry_run`, `round_limit`, `no_change`, 틀린 답). CLI 끝까지는 `apps/cli/test/review.e2e.test.ts`, 화면은 `apps/web/test/review.e2e.test.ts`.
