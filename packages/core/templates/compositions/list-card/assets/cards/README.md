# 카드 에셋

`script/list.json`의 `items[].card`, `hook.cuts[].card`, `ending[].card`가 가리키는 파일을 여기에 둔다. 영상(mp4, mov, gif)이나 그림(png, jpg, webp) 모두 되고, `list_card.py video`가 1010x1680(카드 칸 505x840의 두 배)으로 채워 자른다. 세로 3:5 비율로 준비하면 잘리는 곳이 없다.

- 영상이 줄보다 짧으면 끝 프레임을 잡아 둔다. 그림은 멈춘 화면이 되므로 1.5초 넘게 머무는 항목은 움직이는 에셋을 쓴다
- 에셋마다 출처와 라이선스를 `SOURCES.md`에 적는다. 남의 화면, 레퍼런스 영상은 넣지 않는다
- 만드는 방법(공식 데모 자르기, 직접 녹화, 3D 컷)은 `packages/core/templates/compositions/list-card/README.md`의 "카드 에셋" 절
