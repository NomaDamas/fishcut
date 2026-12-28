# CapCut 렌더 시험 세트

goal capcut-render의 시험 입력이다. 시험 초안 9개(`fishcut-test-<태그>`)와 집중 시험 초안(프로브) 12개를 만든다. CapCut 앱의 로컬 내보내기로 정답 영상(골든)을 만든다. AC-2는 Fishcut의 렌더를 그 정답과 프레임(SSIM)과 소리(파형 상관, 스펙트럼 거리, 통합 음량)로 비교한다. 기능 표(`docs/capcut/feature-table.md`)의 줄이 어느 초안에 들어가는지는 표의 「시험」 칸과 기계가 읽는 정본 `scripts/capcut-proof/testset/testset.json`이 같다(`scripts/capcut-proof/tests/test_testset.py`가 맞는지 본다).

CapCut의 기본 기능을 실제 영상에 가까운 품질로 시험하고, 입력은 모두 Fishcut의 기능으로 만든다. 그래서 입력 영상은 Fishcut의 HyperFrames, 3D 컷, 고정 ffmpeg로 만든다. 음성 합성, 유료 공급자, 외부 서버 호출은 쓰지 않는다.

## 원칙

- 입력 영상은 시간의 함수다. 영상 파일마다 프레임이 자기 원본 시각을 글자로 보여 주므로(시간 카운터) 자르기, 속도, 거꾸로, 정지 프레임이 맞는지 눈과 SSIM이 함께 알아본다. 소리는 스펙트럼과 음량을 아는 신호(사인, 스윕, 핑크 노이즈, 클릭, 음량 계단)라 파형 지표의 기대값을 따로 계산할 수 있다.
- 초안은 `fishcut-test-<태그>`라는 이름으로만 새로 만든다. 기존 초안은 건드리지 않는다. 초안, 입력 영상, 골든은 저장소에 넣지 않는다(기본 체크아웃의 `research/` 아래, git 무시).
- 묶음 시험 초안은 각 10-30초, 30 fps, 9:16(1080x1920) 8개와 16:9(1920x1080) 1개다. 프로브는 3-6초다. 16:9는 가로 초안도 함께 보려고 넣었다.
- 초안은 모두 30 fps이고 골든도 30 fps다. 입력 영상은 30 fps H.264 SDR 48 kHz가 기본이다. 그 밖의 형식은 프로브 다섯만 쓴다: 60 fps 카운터(`probe-60fps-source`)와 휴대폰을 세워 찍은 형식의 클립(`probe-phone-clip`, #1497), 가변 프레임 속도 카운터(`probe-vfr-source`), 10비트 HLG 카운터(`probe-hlg-source`), 모노 소리(`probe-mono-audio`, #1509). 아래 「휴대폰 형식과 60 fps」와 「#1509의 네 입력」이 고른 이유와 빠진 것이다.
- `unsupported-probe`는 지원 안 함 기능을 하나씩 쓴 초안이다. 골든과 비교하지 않는다(AC-2 제외). AC-3이 CapCut 폴더의 이 초안을 분류해 그 기능마다 `not-supported`가 나오는지 본다(없으면 FAIL, 앱에서 아직 넣지 않은 기능도 FAIL이다). 앱-authored 표본의 캐시 부재나 보존 경계는 해당 draft의 `allowed_not_supported`에 기능을 적고 실제 기록을 별도로 확인한다. 렌더가 그 사실을 보고하는지는 아직 어떤 AC도 보지 않는다.

## 시험 초안

| 태그 | 화면 | 길이 | 목적 | 쓰는 입력 |
|---|---|---|---|---|
| `bundle1-timing` | 1080x1920 | 20초 | Canvas, backgrounds, 조각 timing, speed, reverse, freeze, transform, crop, opacity on a time counter so every frame says which source time it shows | `v-counter-portrait.mp4`, `v-counter-landscape.mp4`, `p-counter-4x3.png`, `p-counter-portrait.png` |
| `bundle2-text` | 1080x1920 | 20초 | Text styles, fonts, captions as CapCut stores them, text effects, text templates and stickers over moving shapes | `v-shapes-portrait.mp4`, `v-titles-portrait.mp4`, `p-shapes-portrait.jpg`, `p-badge-alpha.png` |
| `bundle3-audio` | 1080x1920 | 30초 | Volume, fades, speed, pitch, pan, loudness steps, several audio tracks, music and sound effects from the CapCut library | `v-counter-portrait-av.mp4`, `v-metronome-portrait-av.mp4`, `a-sine-440hz-10s.wav`, `a-sweep-100-8000hz-10s.wav`, `a-pink-noise-10s.wav`, `a-click-120bpm-20s.wav`, `a-stereo-l440-r880-10s.wav`, `a-loudness-steps-15s.wav`, `a-chords-bed-30s.wav` |
| `bundle4-motion` | 1080x1920 | 20초 | Transitions between counter 조각, in/out/combo animations, keyframes for position, scale, rotation, opacity and volume with each easing | `v-counter-portrait.mp4`, `v-shapes-portrait.mp4`, `v-3d-yard-tug.mp4`, `v-3d-office-button.mp4`, `p-3d-yard-tug.png` |
| `bundle5-look` | 1080x1920 | 20초 | Filters, LUT, color adjust, HSL, curves, wheels, video effects, masks, blend modes and chroma key on a test chart and a green-screen clip | `v-testsrc-portrait.mp4`, `v-chroma-portrait.mp4`, `v-shapes-portrait.mp4`, `v-counter-portrait.mp4` |
| `bundle6-mix` | 1080x1920 | 24초 | Several tracks over one another, picture in picture, an adjustment layer and a compound 조각 | `v-counter-portrait.mp4`, `v-shapes-portrait.mp4`, `v-3d-yard-tug.mp4`, `v-testsrc-portrait.mp4`, `p-badge-alpha.png` |
| `landscape-basic` | 1920x1080 | 20초 | The same basics on a 16:9 canvas (40 of the user's 49 drafts are landscape), including a 4:3 photo on a 16:9 canvas | `v-counter-landscape.mp4`, `p-counter-landscape.jpg`, `p-counter-4x3.png`, `a-chords-bed-30s.wav`, `a-sine-440hz-10s.wav` |
| `real-short` | 1080x1920 | 30초 | A 9:16 short built the way a user would: 3D and motion-graphics 조각, captions, text template, stickers, music and sound effects, transitions, a filter | `v-3d-yard-tug.mp4`, `v-3d-office-button.mp4`, `v-titles-portrait.mp4`, `v-shapes-portrait.mp4`, `p-3d-yard-tug.png`, `a-chords-bed-30s.wav` |
| `unsupported-probe` | 1080x1920 | 10초 | One use of every not-supported feature, made in the app. Not compared with a golden: AC-2 skips it, AC-3 must list each as not-supported and the render must report them | `v-counter-portrait.mp4`, `v-counter-portrait-av.mp4`, `v-3d-yard-tug.mp4` |

기능 표의 줄과의 연결은 표의 「시험」 칸이 정본이고, 초안별 줄 목록은 `testset.json`의 `features`다.

## 집중 시험 초안 (프로브)

확신이 낮은 렌더 규칙을 하나씩 가려내는 짧은 초안(3-6초)이다. 묶음 초안과 같은 방식으로 `fishcut-test-probe-<이름>`을 만들고 골든을 내보낸다. 묶음 행(9-14)이 렌더를 쓰기 전에 이 골든으로 규칙을 확정한다. 초안마다 한 규칙만 본다.

| 태그 | 화면 | 길이 | 규칙(질문) | 만드는 법 | 비교할 프레임과 값 | 입력 |
|---|---|---|---|---|---|---|
| `probe-kf-source-time` | 1080x1920 | 4초 | Is a video keyframe's time_offset a time in the source media or in the 조각? | One counter 조각: source start 2 s, source length 8 s, speed 2 (4 s on the timeline). PositionX keyframes at time_offset 2 s (value 0) and 4 s (value 0.5), straight line. (앱에서 넣는 기능: 없음(a)) | Output frames 0, 15, 30, 45, 60, 119. If the offset is source time, x reaches 0.5 at output frame 30; if it is 조각 time it reaches 0.5 at frame 120. | `v-counter-portrait.mp4` |
| `probe-text-size-portrait` | 1080x1920 | 4초 | How does a CapCut font size map to pixels on a 1080x1920 canvas, and where does text transform (x, y) put the block? | Plain color background, one font, five text 조각 of 0.8 s each, one after another: sizes 5, 10 and 20 at transform (0, 0), then size 10 at (0, 0) and at (0, -0.73). (앱에서 넣는 기능: 없음(a)) | Frames 12, 36, 60, 84 and 108 (one text 조각, each 0.8 s, in the order of the build): height in px of the capital H of each size, and the center of each text block's bounding box. | 없음(색 배경) |
| `probe-text-size-landscape` | 1920x1080 | 4초 | Does the same font-size rule hold on a 1920x1080 canvas (does the factor follow the canvas width, height or the short side)? | Same text 조각 as probe-text-size-portrait on a 1920x1080 canvas. (앱에서 넣는 기능: 없음(a)) | Frames 12, 36, 60, 84 and 108: the same measurements as the portrait probe; the ratio between the two canvases settles the rule. | 없음(색 배경) |
| `probe-crop` | 1080x1920 | 4초 | Are the crop corners normalised to the source media, and is the cropped region fitted to the canvas again? | Two 2 s 조각 on a 1080x1920 canvas, cropped in the app: the left half of v-counter-portrait, and a 9:16 crop of v-counter-landscape. The saved corner values are read from the draft. (앱에서 넣는 기능: `crop`) | Frames 15 and 45 (and the first frame after the cut at 60 for the border): the visible region and where its edges sit. | `v-counter-landscape.mp4`, `v-counter-portrait.mp4` |
| `probe-transition` | 1080x1920 | 5초 | How do an overlapping and a non-overlapping transition change timeline time and which frames are mixed? | Three 2 s counter 조각 A, B, C taken from different source times so every frame says where it comes from. A to B: a cached transition with is_overlap true, 1 s. B to C: a cached transition with is_overlap false, 1 s. The saved target_timerange of each 조각 is read from the draft. (앱에서 넣는 기능: `transition`) | Every frame from the end of A to the start of C: first and last mixed frame of each transition, and the total length. | `v-counter-portrait.mp4` |
| `probe-bg-blur` | 1080x1920 | 6초 | Which blur radius does each of the four CapCut blur levels (value 0..1) give? | v-counter-landscape on a 1080x1920 canvas, four 1.5 s 조각, one for each of the four blur levels of the background panel. (앱에서 넣는 기능: `background`) | Frame 20 of each 조각: Laplacian variance of the empty top and bottom areas; the saved blur value of each level is read from the draft. | `v-counter-landscape.mp4` |
| `probe-kf-ease` | 1080x1920 | 3초 | Which curve does each easing preset draw between two PositionX keyframes? | Three tracks, each a badge photo 3 s long with PositionX 0 to 0.8 over the whole length and a different UI easing preset on a different row; the preset names and the saved control points are read from the draft. (앱에서 넣는 기능: `keyframe-easing`) | Every frame 0-90: the x position of each badge (target error within 1 px). | `p-badge-alpha.png` |
| `probe-60fps-source` | 1080x1920 | 3초 | Which source frame does each output frame of a 30 fps draft show from a 60 fps clip: the frame that starts at the output frame's time, the next one, or a blend of two? | Three 1 s 조각 of the 60 fps counter on the main track. A: speed 1 from source 1/60 s (an odd 60 fps frame, a time the 30 fps grid does not have). B: speed 0.5 from source 2 s (slow motion). C: speed 1.5 from source 4 s. (앱에서 넣는 기능: 없음(a)) | Output frames 0, 1, 2 and 15 of each 조각 (A 0-29, B 30-59, C 60-89): the counter's 60 fps frame number. Frame that starts at the output time: A f 1, 3, 5, 31; B f 120, 121, 122, 135; C f 240, 243, 246, 285. Frame at the middle of the output frame: A one later (f 2, 4, 6, 32), C one or two later. A blend shows two numbers; B repeating or skipping a number means the source was taken at 30 fps. | `v-counter-portrait-60fps.mp4` |
| `probe-phone-clip` | 1080x1920 | 4초 | Does a clip shot on a phone held upright (.mov, HEVC 8-bit, coded 1920x1080 with display rotation -90, 30000/1001 fps, AAC 44.1 kHz stereo, BT.709) show upright and at its own times, with its own sound? | One 4 s 조각 of the phone clip on the main track, source from its frame 30 (1.001 s), speed 1, with the clip's own sound. (앱에서 넣는 기능: 없음(a)) | Output frames 0, 15, 30, 60, 119 and the sound. Upright and filling the canvas. Output frame k is at source 1.001 s + k/30: the frame that starts at or before it gives f 30, 44, 59, 89, 148, the nearest frame f 30, 45, 60, 90, 149. The click on every half second of source time, at 48 kHz, both channels at the source's level. | `v-phone-hevc-upright.mov` |
| `probe-vfr-source` | 1080x1920 | 3초 | Which source frame does each output frame of a 30 fps draft show from a variable frame rate clip: the last frame that started at or before the output frame's time, or the nearest frame? | One 3 s 조각 of the variable frame rate counter (the 60 fps counter keeping frames n with n mod 6 in 0, 1, 3: gaps of 1/60, 2/60 and 3/60 s) on the main track, from source 61/60 s (an odd 60 fps frame). (앱에서 넣는 기능: 없음(a)) | Output frames 0, 1, 2, 3, 4, 5 and 89: the counter's 60 fps frame number. Last frame at or before the output time: f 61, 63, 63, 67, 69, 69, 237. Nearest frame: f 61, 63, 66, 67, 69, 72, 240 (frames 2, 5 and 89 fall inside a 3/60 s gap). A number the file does not hold (f 62, 64, 65 ...) means the clip was turned into a fixed frame rate first. | `v-counter-vfr.mp4` |
| `probe-hlg-source` | 1080x1920 | 3초 | What does a 10-bit HLG (BT.2020) clip look like in an SDR export: how bright is its reference white, and how are the colours of the BT.709 counter mapped back? | One 3 s 조각 of the HLG counter (ProRes 422 HQ .mov, 10-bit, BT.2020, HLG, SDR white at 75 % HLG) on the main track, the whole clip. (앱에서 넣는 기능: 없음(a)) | Output frame 15 (source 0.5 s): mean RGB of the seven top bars (white, yellow, cyan, green, magenta, red, blue). HLG reference white at SDR white (BT.2408): near the SDR counter, 255,255,255 / 254,255,0 / 0,254,255 / 0,255,1 / 255,0,254 / 254,0,0 / 1,0,255. HLG signal shown without turning the transfer back: 191,191,191 / 189,191,73 / 138,188,191 / 131,187,68 / 171,64,186 / 167,60,28 / 48,25,186. | `v-counter-hlg-prores.mov` |
| `probe-mono-audio` | 1080x1920 | 4초 | How loud is a mono sound in a stereo export: the same level in both channels, or 3 dB lower in each? | The counter for 4 s on the main track and the mono click (AAC-LC 48 kHz, one channel, .m4a) for 4 s from source 0 on an audio track at volume 1. (앱에서 넣는 기능: 없음(a)) | RMS of each output channel over 0-4 s against the mono source (-22.75 dB): a copy into both channels gives -22.75 dB in each, the -3 dB pan law -25.76 dB in each. Clicks every 0.5 s from 0 s in both channels. | `v-counter-portrait.mp4`, `a-click-mono-10s.m4a` |

- 프로브의 `features`는 기능 표의 「시험」 칸에도 들어간다. 그 줄은 묶음 초안과 프로브가 함께 덮는다.
- `method_override`는 묶음의 방법표와 다르게 앱에서 먼저 만들 기능이다(`crop`, `background`, `keyframe-easing`): 앱이 저장한 값(자르기 모서리, 흐림 단계 값, 이징 제어점)을 읽는 것이 시험의 일부다.
- LUT, 필터, 영상 효과는 `not-supported`로 옮기지 않는다. 이 Mac의 캐시에 있는 `.cube` 파일과 효과 번들은 그려 보는 것이 범위다(사용자 결정). 그릴 수 없다고 확인된 것만 `unsupported.md`로 옮긴다.

## 입력 영상 만들기

이 문서의 명령에 나오는 `$research`는 기본 체크아웃의 `research/`다. worktree에서도 같은 폴더를 쓰도록 셸에서 먼저 정한다.

```bash
research="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/research"
python3 -I scripts/capcut-proof/testset/make-media.py --out-root "$research/capcut-testset" [--force] [--only <이름> ...]
```

- 만드는 도구: HyperFrames 컴포지션(`scripts/capcut-proof/testset/hf/*.html`, `./fishcut hf render`), 3D 컷(저장소의 toon3d 예시 `cuts.json`, `./fishcut 3d render`), 고정 ffmpeg(소리, 시험 패턴, 정지 사진). 데몬을 켜지 않는다.
- 같은 입력이면 같은 프레임이다(무작위 값 없음). 있는 파일은 `--force`가 없으면 다시 만들지 않는다. 결과 목록(길이, 크기, sha256)은 `media/manifest.json`이다.
- 조각이 읽는 원본 구간(시작 + 길이 x 속도)은 파일 길이를 한 프레임 넘게 지나지 못한다. 넘으면 코어가 그 조각을 거절해 검게 그려지고 CapCut도 열 때 범위를 고칠 수 있다. 빌더가 만들 때 거절하고, `scripts/capcut-proof/tests/test_testset.py`가 미디어 없이 모든 초안 명세를 검사한다(파일 길이 표는 `build-drafts.py`의 `MEDIA_SECONDS`).
- 라이브러리 효과음과 배경 음악 묶음은 이 Mac에 설치돼 있지 않거나 저장소 밖 자료라 쓰지 않았다. CapCut 라이브러리의 음악과 효과음은 앱에서 넣는다(아래 방법 b).
- 카운터의 프레임 번호는 렌더한 프레임 속도를 따른다(`hf/counter.html`의 `FPS`, 작업마다 `HF_FPS`, 기본 30). 그래서 60 fps와 29.97 fps 카운터도 프레임마다 자기 원본 시각과 번호를 보인다.
- 레시피 하나를 두 번 만들어 sha256이 같은지 본다(`--out-root`를 두 곳으로). #1497의 두 파일과 #1509의 세 파일은 같았다.
- 색 꼬리표: 고정 ffmpeg로 부호화하는 영상(`v-testsrc-portrait`, 휴대폰 클립, 가변 프레임 속도 클립)은 BT.709 행렬로 YUV를 만든 뒤 `setparams`로 세 꼬리표를 쓴다(`make-media.py`의 `BT709`, bt709/bt709/bt709). HLG 클립은 자기 세 꼬리표(bt2020/arib-std-b67/bt2020nc)를 쓴다. HyperFrames와 3D 렌더, 그 영상을 그대로 복사해 소리만 붙인 파일도 bt709 세 꼬리표다. 아래 「결정한 것」의 색 꼬리표 항목이 이유다.
- 아무것도 쓰지 않는 검사: `make-media.py --out-root <폴더> --check`가 레시피의 영상 파일마다 없거나 꼬리표가 레시피와 다른 파일을 이름 대고 종료 코드 1이다(다시 만들 명령도 같이 적는다).

### 휴대폰 형식과 60 fps (#1497)

- `v-phone-hevc-upright.mov`는 휴대폰을 세워 찍은 클립의 형식이다. 컨테이너 `.mov`, HEVC Main 8비트(libx265, 한 스레드라 같은 바이트), 1920x1080으로 부호화하고 회전 표시 -90(세우면 1080x1920), 30000/1001 fps 고정, AAC-LC 44.1 kHz 스테레오, BT.709 꼬리표다. 그림은 29.97 fps로 렌더한 카운터를 반시계로 돌린 것이고, 회전 표시가 다시 세운다. 소리는 원본 시각 0.5초마다의 1 kHz 클릭이다.
- 고른 이유: 휴대폰이 늘 쓰고 시험 세트에 하나도 없던 축을 한 파일에 모았다(컨테이너, HEVC, 세워 찍은 회전, 정수가 아닌 프레임 속도, 44.1 kHz). 축마다 Fishcut이 지금 하는 일을 한 조각 초안으로 렌더해 본 결과는 아래 「골든이 오면 볼 것」 절이다.
- 빠진 것: 10비트 HLG, 가변 프레임 속도, 모노 소리는 이 파일에 없다. #1509가 프로브 셋으로 따로 넣었다(아래 「#1509의 네 입력」).
- `v-counter-portrait-60fps.mp4`는 60 fps로 렌더한 카운터(6초)다. 초안 자신의 fps가 60인 경우는 넣지 않았다: AC-2가 골든 설정(`--fps 30`)으로 렌더하고 `golden_export`가 초안마다 다르지 않아서, 그 경우는 초안별 내보내기 설정과 60 fps 골든이 필요하다. #1509에서도 넣지 않았다(아래 「#1509의 네 입력」).
- 빌더는 이 두 파일의 원본 시작과 파일 길이를 그 파일의 프레임에 맞춘다(`build-drafts.py`의 `MEDIA_FPS`). 원본 길이는 타임라인 길이 x 속도다. 다른 파일은 전처럼 30 fps 격자다.

### #1509의 네 입력

#1497이 남긴 네 입력의 결정이다(2026-11-20 리드 결정, 잰 값은 아래 「골든이 오면 볼 것」).

| 입력 | 결정 | 파일과 프로브 | 이유 |
|---|---|---|---|
| 10비트 HLG(BT.2020) | 넣는다 | `v-counter-hlg-prores.mov`, `probe-hlg-source` | 고정 ffmpeg에서 같은 입력을 두 번 부호화해 바이트가 같은 10비트 인코더는 `prores_ks`와 libx264 High10뿐이었다. ProRes는 카메라와 휴대폰이 실제로 쓰는 녹화 코덱이고 H.264 High10은 아니다 |
| 가변 프레임 속도 | 넣는다 | `v-counter-vfr.mp4`, `probe-vfr-source` | 60 fps 카운터에서 프레임을 골라 만들어 바이트가 같다. 원본을 홀수 60분의 1초에서 시작해 "직전 프레임"과 "가장 가까운 프레임"이 갈리는 출력 프레임을 둔다 |
| 모노 소리 | 넣는다 | `a-click-mono-10s.m4a`, `probe-mono-audio` | AAC-LC 48 kHz 한 채널 `.m4a`(음성 메모의 꼴)다. 오디오 트랙에 음량 1로 두어, 채널마다의 수준이 모노를 스테레오로 바꾸는 규칙만 보인다 |
| 초안 자신의 fps가 60 | 넣지 않는다 | - (아래에 한 번 잰 값) | 60 fps 원본이 어떤 프레임을 보이는지는 이미 `probe-60fps-source`가 본다. 60 fps 비교는 잰 한도가 없다(AC-2 한도는 30 fps 렌더로만 쟀다) |

- HLG 레시피: zscale이 없어(고정 빌드) `colorspace`로 BT.2020 원색의 선형 빛으로 바꾸고, `lutrgb`로 채널마다 BT.2100 HLG OETF를 건다. SDR 흰색은 HLG 75 %(BT.2408의 기준 흰색, 10비트 Y 721)에 둔다. 4:2:2 10비트 ProRes 422 HQ, 3초.
- 덮지 않는 것: 휴대폰 HDR의 기본 형식인 HEVC 10비트의 디코드 길이다. 고정 libx265에 10비트 픽셀 형식이 없고(`-pix_fmt yuv420p10le`을 주면 조용히 8비트가 된다), VideoToolbox HEVC Main10과 VP9 10비트는 실행마다 바이트가 달랐다. 고정 빌드는 이 이슈에서 바꾸지 않는다. `probe-hlg-source`는 HLG를 SDR로 바꾸는 색 길을 보고 그 디코더는 보지 않는다.
- 초안 fps 60을 넣으려면 필요한 것: `testset.json`의 초안별 내보내기 fps(`golden_export.fps`는 값 하나다), 빌더의 초안 `fps`(지금 `FPS = 30`)와 `us()`의 60 fps 격자, AC-2의 `GOLDEN_SETTINGS`(`--fps 30`)를 초안별로, 1프레임 밀기 대조군 `SHIFT_US`(30 fps 1프레임), 60 fps로 다시 잰 한도(`docs/capcut/thresholds.md`), `test_testset.py`의 `fps == 30` 단언, 60 fps 골든 내보내기 단계. 기존 초안은 초안별 fps의 기본값이 30이면 바뀌지 않는다.
- 초안 fps 60에서 Fishcut이 지금 하는 일(2026-11-20, 임시 폴더에서 한 번 잼, 골든이 없어 맞는지는 모른다): 60 fps 카운터를 원본 0.5초부터 2초 쓴 60 fps 초안을 가져오면 문서가 `canvas.fps` 60/1을 지니고, `--fps` 없이 렌더하면 60 fps 120프레임을 쓴다. 출력 프레임 0, 1, 2, 3, 30, 59가 원본 f 30, 31, 32, 33, 60, 89로 60 fps 프레임마다 한 번씩이다.

`make-media.py`가 만드는 입력(레시피의 결과, 길이는 `build-drafts.py`의 `MEDIA_SECONDS`):

| 파일 | 내용 | 길이 |
|---|---|---|
| `a-chords-bed-30s.wav` | 합성 화음 4개를 도는 30초 음악 바탕 | 30.0초 |
| `a-click-120bpm-20s.wav` | 120 bpm 클릭(1 kHz, 0.5초 간격) | 20.0초 |
| `a-loudness-steps-15s.wav` | 핑크 노이즈 -36, -26, -16 dB 계단 5초씩 (음량 맞춤 시험) | 15.0초 |
| `a-pink-noise-10s.wav` | 핑크 노이즈(고정 씨앗) | 10.0초 |
| `a-sine-440hz-10s.wav` | 440 Hz 사인 -20 dB | 10.0초 |
| `a-stereo-l440-r880-10s.wav` | 왼쪽 440 Hz, 오른쪽 880 Hz (좌우 균형 시험) | 10.0초 |
| `a-sweep-100-8000hz-10s.wav` | 100에서 8000 Hz로 올라가는 스윕 | 10.0초 |
| `p-3d-yard-tug.png` | 3D 컷 프레임 | - |
| `p-badge-alpha.png` | 투명 배경 원형 배지 500x500(겹침, 스티커 대용) | - |
| `p-counter-4x3.png` | 카운터 가로 프레임을 4:3으로 자른 사진, 1440x1080 | - |
| `p-counter-landscape.jpg` | 카운터 가로 프레임, 1920x1080 | - |
| `p-counter-portrait.png` | 카운터 4.0초 프레임, 1080x1920 | - |
| `p-shapes-portrait.jpg` | 도형 프레임(JPEG) | - |
| `v-3d-office-button.mp4` | 3D 컷(office-button), 3초 | 3.0초 |
| `v-3d-yard-tug.mp4` | 3D 컷(three.js toon3d 예시 yard-tug), 3초 | 3.0초 |
| `v-chroma-portrait.mp4` | 초록(#00ff00) 배경 위의 움직이는 세 물체. 크로마키 입력 | 10.0초 |
| `v-counter-landscape.mp4` | 같은 카운터, 1920x1080 | 10.0초 |
| `v-counter-portrait-av.mp4` | 위 영상 + 100-8000 Hz 스윕 소리(AAC). 영상 소리 시험용 | 12.0초 |
| `v-counter-portrait.mp4` | 시간 카운터(초와 프레임 번호), 색 막대, 왼쪽에서 오른쪽으로 가는 선, 도는 네모. 1080x1920 | 12.0초 |
| `v-metronome-portrait-av.mp4` | 위 영상 + 같은 박자의 클릭 소리. 소리와 화면 어긋남 시험용 | 20.0초 |
| `v-metronome-portrait.mp4` | 120 bpm 흰 번쩍임과 박자 번호(소리 없음) | 20.0초 |
| `v-shapes-portrait.mp4` | 글자 없는 모션 그래픽(도는 도형 6개) | 10.0초 |
| `v-testsrc-portrait.mp4` | ffmpeg testsrc2 시험 패턴, 1080x1920 | 10.0초 |
| `v-titles-portrait.mp4` | 글자가 있는 모션 그래픽(Pretendard, 외곽선, 상자, 한글과 영문) | 10.0초 |
| `v-counter-portrait-60fps.mp4` | 같은 카운터를 60 fps로(프레임 번호는 60 fps 프레임) | 6.0초 |
| `v-phone-hevc-upright.mov` | 휴대폰을 세워 찍은 형식의 카운터: HEVC 8비트 .mov, 1920x1080에 회전 표시 -90, 29.97 fps, AAC 44.1 kHz 클릭, BT.709 | 6.006초 |
| `v-counter-vfr.mp4` | 60 fps 카운터에서 n mod 6이 0, 1, 3인 프레임만 남긴 가변 프레임 속도(간격 1/60, 2/60, 3/60초, 평균 30 fps), H.264, 시간 단위 1/600 | 5.967초 |
| `v-counter-hlg-prores.mov` | 카운터의 처음 3초를 10비트 HLG로: ProRes 422 HQ .mov, BT.2020, HLG, SDR 흰색이 HLG 75 %. 21.8 MB | 3.0초 |
| `a-click-mono-10s.m4a` | 0.5초마다 1 kHz 클릭, AAC-LC 48 kHz 모노 | 10.0초 |

## 기능마다 만드는 방법

CapCut 고유 기능(효과, 필터, 전환, 글자 효과, 스티커, 음악)은 CapCut 서버 자원이라 이 Mac의 캐시에 있는 것만 쓴다. 초안에 넣는 방법은 셋이다.

| 방법 | 뜻 | 쓰는 때 |
|---|---|---|
| a | 코덱(행 5)이 초안 JSON을 직접 쓴다. 칸의 모양은 스냅샷 초안이나 코덱 계약 근거에서 가져온다 | 숫자로만 정해지거나 코덱 계약으로 모양과 범위가 확인된 기능 |
| clone | 스냅샷 초안의 에셋 항목을 복사하고(실제 자원 id와 캐시 경로가 이 Mac에 있다) 시간과 연결만 새로 쓴다 | 캐시 자원이지만 표본이 있는 기능(LUT, 필터) |
| b | 코덱이 기본 초안을 쓴 뒤 Codex computer use로 CapCut 앱에서 기능을 넣고 저장한다 | 서버 자원, 스냅샷에 표본이 없는 칸, 앱 엔진이 필요한 기능 |

b가 가장 믿을 만하다: 앱이 직접 쓴 칸이라 이름과 모양이 정답이고, 그 초안에서 코덱이 새 칸의 모양을 배운다. 표본이 없는 칸(속도 곡선, 혼합 모드, 크로마키, 곡선, 색 휠, 전환, 글자 조합 묶음, 음높이)은 b로 한 번 만들어 모양을 확인한 뒤에야 a로 쓸 수 있다. 좌우 균형은 코덱 계약으로 확인한 `audio_panning`의 `enable_panning`과 `panning_value`를 코어 `pan`으로 옮긴다. UI 표본과 골든은 별도 렌더 증거로 남긴다.

| 방법 | 기능 id |
|---|---|
| a | `canvas-ratio`, `background`, `media-video`, `media-photo`, `timing`, `main-track`, `speed-constant`, `transform`, `crop`, `opacity`, `text-basic`, `caption`, `text-font`, `audio-volume`, `audio-fade`, `audio-speed`, `audio-pan`, `audio-loudness`, `audio-media`, `keyframe`, `keyframe-easing`, `adjust`, `hsl`, `mask`, `overlay-order`, `adjustment-layer` |
| clone | `lut`, `filter` |
| b | `freeze`, `reverse`, `speed-curve`, `audio-pitch`, `color-curves`, `color-wheels`, `chroma`, `blend`, `transition`, `text-effect`, `text-templates`, `sticker`, `animation-in`, `animation-out`, `animation-combo`, `video-effect`, `music`, `sound-effect`, `audio-extract`, `beats`, `compound`, `video-style`, `text-path`, `audio-voice-effect`, `audio-denoise`, `audio-separation`, `face-beauty`, `smart-video`, `motion-tracking` |

- 초안마다 b로 넣을 기능은 `testset.json`의 `in_app`이다(`unsupported-probe`는 전부 b).
- CapCut이 열린 초안을 다시 저장할 수 있으므로, 방법 b를 마치고 골든을 내보낸 초안의 `draft_info.json` 해시를 매니페스트에 적는다(`golden-manifest.py`).
- 시험 초안을 만들기 전에 `./fishcut capcut resources <초안>`으로 쓴 자원이 `local-cache`나 `rendered`로 분류되는지 확인한다. 캐시에 없는 자원은 `not-supported`가 되므로 초안에 넣지 않는다.

## 초안 만드는 순서 (행 6 B부)

1. 방법 a와 clone 기능은 `build-drafts.py`가 JSON으로 쓴다. 스냅샷 초안(읽기 전용)의 조각과 에셋 항목을 복사해 모양을 가져오고 시간, 연결, 값만 새로 쓴다. 초안 틀은 비어 있는 스냅샷 초안이다. `fishcut-test-<태그>`가 아닌 이름은 쓰지 않는다.

    ```bash
    source scripts/ffmpeg/env.sh
    python3 -I scripts/capcut-proof/testset/build-drafts.py --list
    python3 -I scripts/capcut-proof/testset/build-drafts.py --out-dir <임시 폴더> --media-dir <make-media의 media 폴더> [--only <태그> ...]
    python3 -I scripts/capcut-proof/testset/build-drafts.py --install [--only <태그> ...] [--replace]
    python3 -I scripts/capcut-proof/testset/coverage.py   # 기능 표의 rendered, local-cache 줄이 시험 초안에 모두 쓰이는지(빠진 줄 0)
    ```

    `--install`은 CapCut 초안 폴더에 쓰고, 같은 초안을 `--out-dir`(기본 `research/capcut-testset/drafts/`)에도 쓴다(초안은 사용자 경로와 캐시 경로를 담아 저장소에 넣지 않는다). 어느 쪽이든 초안이 쓰는 입력 영상을 초안 폴더의 `Resources/fishcut-media/`에 복사하므로 `--out-dir` 초안도 그대로 가져오고 렌더할 수 있다. `--media-dir`가 입력 영상 폴더다(기본 `research/capcut-testset/media/`). 쓰고 나서 `./fishcut capcut resources <초안>`(`unclassified=0`, `not-supported=0`)과 `./fishcut capcut import <초안> --out <폴더>`로 확인한다.
2. CapCut 9.8.0에서 열어 오류 없이 열리는지 화면에서 확인한다(AC-5와 같은 Codex computer use).
3. 방법 b 기능을 앱에서 넣고 저장한다. 저장한 초안을 스냅샷에 다시 복사해 칸의 모양을 코덱 시험 입력에 더한다.
4. 초안마다 `./fishcut capcut resources`로 분류를 기록한다. `unsupported-probe` 말고는 `not-supported`가 없어야 한다(있으면 그 기능을 빼거나 기능 표를 고친다).
5. CapCut에서 골든을 로컬로 내보낸다(아래).

## 골든 내보내기

초안마다 CapCut 9.8.0에서 한 번씩 내보낸다. 내보낼 초안은 `unsupported-probe`를 뺀 20개다(묶음 초안 8개와 프로브 12개). #1497과 #1509의 프로브도 모두 30 fps로 내보낸다. 프로브는 3-6초라 내보내기가 짧다.

| 항목 | 값 |
|---|---|
| 해상도 | 1080p (9:16 초안은 1080x1920, `landscape-basic`과 `probe-text-size-landscape`는 1920x1080) |
| 프레임 속도 | 30 fps |
| 코덱 | H.264 |
| 형식 | mp4 |
| 비트레이트(품질) | 가장 높은 쪽(Higher) |
| 색 | SDR (Rec.709). HDR 항목이 있으면 끈다 |
| 소리 | 내보내기 창의 오디오 켬, 형식 AAC. 같은 창에서 WAV도 고를 수 있으면 `<태그>.wav`를 함께 내보낸다(AAC 손실 없이 파형을 비교하려는 것이다) |
| 파일 이름 | `<태그>.mp4` (예: `bundle1-timing.mp4`) |
| 저장 폴더 | 기본 체크아웃의 `research/capcut-golden/` |

- CapCut 9.8.0의 내보내기 창에서 칸 이름이 위와 다르거나 항목이 없으면, 가장 가까운 항목을 고르고 무엇을 골랐는지 알려 준다. 매니페스트에 그 말을 적는다.
- 워터마크와 엔딩 카드(광고 끝 화면)가 붙는 설정은 끈다(Pro 계정이면 없다). 이것이 켜져 있으면 길이가 달라져 매니페스트 검사가 막는다.
- 내보내기 전에 입력이 레시피와 같은지 본다: `python3 -I scripts/capcut-proof/testset/make-media.py --out-root "$research/capcut-testset" --check`가 종료 코드 0이어야 한다. 이름이 나온 파일은 다시 만들고, 그 파일을 쓰는 설치된 초안을 다시 설치한다(아래 「프로브의 남은 단계」 0번).
- 내보내기가 끝나면 매니페스트를 쓴다.

```bash
python3 -I scripts/capcut-proof/testset/golden-manifest.py --golden "$research/capcut-golden"
```

`golden-manifest.py`는 `testset.json`의 골든 대상마다 파일이 있는지, 크기와 fps와 길이(초안 길이에서 1초 이내)와 오디오 트랙이 맞는지 보고, sha256, ffprobe 값, 설치된 CapCut 버전, 그 초안(`fishcut-test-<태그>`)의 `draft_info.json` sha256과 마지막 저장 앱 버전을 `manifest.json`에 적는다. 없는 파일이나 어긋난 값이 있으면 이름을 대며 종료 코드 1이다. 읽기만 하고 CapCut 폴더에는 쓰지 않는다. AC-2는 이 매니페스트의 해시가 어긋나면 실패한다.

## 시험이 없는 줄

기능 표에서 「시험」이 `-`인 줄과 이유(`testset.json`의 `no_test_rows`):

| id | 이유 |
|---|---|
| `cover` | 표지는 내보낸 영상에 나오지 않는다. 왕복(AC-1)이 보존을 본다 |
| `audio-record` | 녹음은 사용자의 마이크가 필요하다. 결과 파일은 스냅샷 초안의 `audio_record/`에 있어 AC-1과 AC-3이 덮고, 렌더는 `audio-media`와 같은 경로다 |
| `audio-tts` | CapCut의 글자 읽어 주기는 음성 합성 호출이고 이 goal은 앱 안의 호출도 하지 않는다. 결과 파일은 스냅샷 초안의 `textReading/`에 있어 AC-1과 AC-3이 덮고, 렌더는 `audio-media`와 같은 경로다 |
| `ai-server` | 서버 결과(AI 디지털 휴먼, 번역, 엔딩 카드)는 오프라인으로 만들 수 없다 |
| `editing-metadata` | 표시와 자리 표시는 그리는 것이 없다. 왕복(AC-1)이 보존을 본다 |
| `generated-clip` | Fishcut이 더하는 증강이라 CapCut에 만들어 둘 원본이 없다(CapCut에는 HyperFrames, three.js로 만든 클립이 없다). `capcut insert`와 그 검사(AC-5)가 덮는다 |
| `unmapped` | 분류기가 모르는 종류를 가리키는 줄이다. AC-3이 보고한다 |

## 결정한 것

- `audio-record`와 `audio-tts`는 시험 초안을 만들지 않는다(2026-11-17 리드 결정). 음성 합성은 CapCut 앱 안의 글자 읽어 주기까지 포함해 일으키지 않고, 녹음은 사용자의 마이크가 필요하다. 두 기능의 결과 파일은 이미 스냅샷 초안의 `textReading/`과 `audio_record/`에 있어서 왕복(AC-1)과 분류(AC-3)가 덮는다. 렌더에서는 결과 파일이 평범한 오디오 파일이므로 파일이 있으면 `user-media`로 읽고 `audio-media`와 같은 경로로 그린다.
- 앱에서 `fishcut-test-*` 초안만 연다. 홈에서 전체 이름으로 검색하고 편집기 제목을 확인한 뒤 편집한다. 내보내기는 골든 대상과 위 설정으로 한정한다. 로그인, 업로드, 공유, 삭제는 범위 밖이다. 저장 전후에 초안 폴더의 수정 시각을 대조하고 화면 캡처와 비교 기록은 Git이 무시하는 로컬 `research/`에 둔다. 사용자가 CapCut을 쓰는 동안 앱 조작을 멈춘다.
- 색 꼬리표(#1509, 2026-11-20 리드 결정): 고정 ffmpeg로 부호화하는 영상은 `scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`로 BT.709 행렬을 명시해 YUV를 만든 뒤 `setparams`로 세 꼬리표를 쓴다. 전의 `v-testsrc-portrait` 레시피는 `-color_primaries/-color_trc/-colorspace` 출력 옵션을 썼고, 고정 ffmpeg 9.0.2에서 matrix만 붙고 primaries와 transfer는 `unknown`이었다(그림은 BT.709 행렬로 맞게 바뀌어 있었다). `setparams`만 붙이는 것은 틀리다: testsrc2는 RGB라서 그때 RGB->YUV를 BT.601로 바꾸면서 BT.709 꼬리표를 단다(원본과의 평균 절대 차이가 BT.709로 읽으면 9.07, BT.601로 읽으면 0.13). 고친 레시피의 디코드한 그림은 전 파일과 같고 Fishcut 렌더도 같다. 꼬리표만 바뀐다. 첫 골든 전이라 다시 만들 골든이 없다.

## 프로브의 남은 단계 (#1497, #1509)

`probe-60fps-source`, `probe-phone-clip`(#1497)과 `probe-vfr-source`, `probe-hlg-source`, `probe-mono-audio`(#1509)는 명세, 레시피, 시험만 있다. 아래가 끝나기 전에는 AC-2와 AC-3이 다섯 초안을 CapCut 폴더에 없는 초안으로 이름을 대고(AC-2는 나머지 초안을 그대로 렌더하고 잰다, `apps/cli/test/capcut-ac2.test.ts`), `golden-manifest.py`가 다섯 골든을 없는 파일로 댄다. 모두 사람이 하는 단계이고 `research/`와 CapCut 초안 폴더에 쓴다.

0. 색 꼬리표를 고친 입력을 다시 만들고(#1509), 그 입력을 담은 설치된 초안 둘을 다시 설치한다(설치된 초안은 입력 사본을 `Resources/fishcut-media/`에 갖고 있다). 「초안 만드는 순서」 3번의 방법 b(앱에서 넣는 기능, `bundle5-look`의 `in_app`, `bundle6-mix`의 `compound`)보다 먼저 한다. `--replace`는 설치된 초안을 휴지통으로 옮기고 빌더가 쓴 것만 다시 쓰므로, 앱에서 넣은 편집이 있으면 함께 사라진다. 2026-11-20에 읽어 본 두 설치 초안에는 아직 앱에서 넣은 항목이 없었다.

    ```bash
    python3 -I scripts/capcut-proof/testset/make-media.py --out-root "$research/capcut-testset" --force --only v-testsrc-portrait
    source scripts/ffmpeg/env.sh
    python3 -I scripts/capcut-proof/testset/build-drafts.py --install --replace --only bundle5-look bundle6-mix
    ```

1. 입력 영상을 만든다(새 파일만이면 `--only`).

    ```bash
    python3 -I scripts/capcut-proof/testset/make-media.py --out-root "$research/capcut-testset" --only v-counter-portrait-60fps v-phone-hevc-upright v-counter-vfr v-counter-hlg-prores a-click-mono-10s
    python3 -I scripts/capcut-proof/testset/make-media.py --out-root "$research/capcut-testset" --check   # 종료 코드 0
    ```

2. CapCut 초안 폴더에 쓴다(사용자가 CapCut을 쓰지 않을 때).

    ```bash
    source scripts/ffmpeg/env.sh
    python3 -I scripts/capcut-proof/testset/build-drafts.py --install --only probe-60fps-source probe-phone-clip probe-vfr-source probe-hlg-source probe-mono-audio
    ./fishcut capcut resources "$HOME/Movies/CapCut/User Data/Projects/com.lveditor.draft/fishcut-test-probe-phone-clip"   # unclassified=0, not-supported=0
    ```

3. CapCut 9.8.0에서 다섯 초안을 열어 오류 없이 열리는지와, 휴대폰 클립이 세워져 보이는지 화면에서 확인한다(위 「초안 만드는 순서」 2번, Codex computer use). CapCut이 다시 저장하면 그 초안의 회전 클립 `width`, `height`를 기록한다(빌더는 회전을 적용한 1080x1920을 쓴다. Fishcut은 어느 쪽이든 같게 그린다). CapCut 9.8.0이 10비트 HLG ProRes 파일(`probe-hlg-source`)과 모노 `.m4a`(`probe-mono-audio`)를 가져오는지는 열어 보기 전에는 모른다. 못 가져오면 그 결과를 이 절에 적고 그 프로브는 골든 대상에서 뺀다.
4. 골든을 위 설정(30 fps)으로 내보내고 매니페스트를 쓴다.

    ```bash
    python3 -I scripts/capcut-proof/testset/golden-manifest.py --golden "$research/capcut-golden"
    ```

## 골든이 오면 볼 것 (#1497, #1509에서 잰 Fishcut의 동작)

#1497은 2026-11-19, #1509는 2026-11-20의 `main` 코드로 초안을 렌더해 잰 값이다. 맞는지는 CapCut 골든이 정한다.

- **29.97 fps 원본**: Fishcut은 출력 시각 t에서 시작이 t + 약 1-2 ms 이전인 원본 프레임을 보인다. `probe-phone-clip`에서 출력 프레임 0, 15, 30, 60, 119가 f 30, 45, 60, 89, 148을 보였다(시작 기준이면 30, 44, 59, 89, 148, 가장 가까운 프레임이면 30, 45, 60, 90, 149).
- **10비트 HLG(BT.2020) 원본** (`probe-hlg-source`): Fishcut은 색을 BT.709로 되돌리지만 HLG 기준 흰색을 75 %에 둔다. 위 막대 일곱이 188,188,188 / 185,186,2 / 0,184,183 / 3,182,3 / 168,0,166 / 162,1,0 / 1,0,148이다. 기준 흰색을 SDR 흰색에 두면(BT.2408) SDR 카운터와 가깝고(흰 막대 255), 전달 함수를 바꾸지 않으면 191,191,191 / 189,191,73 ...이다(프로브 표). ProRes도 디코드하고 프레임은 정확하다.
- **모노 소리** (`probe-mono-audio`): 오디오 트랙의 모노 AAC(0-4초 RMS -22.75 dB)가 스테레오로 나오며 채널마다 -25.75 dB, 곧 3 dB 낮다(-3 dB 팬 법칙). 두 채널에 그대로 복사하면 -22.75 dB다. #1497에서 영상 자신의 모노 소리도 3 dB 낮았다.
- **가변 프레임 속도 원본** (`probe-vfr-source`): Fishcut은 출력 시각이나 그 전에 시작한 마지막 프레임을 보인다(90프레임 모두). 출력 프레임 2, 5, 89가 f 63, 69, 237이고, 가장 가까운 프레임이면 f 66, 72, 240이다.
- 그 밖에 잰 것은 원본과 같았다: `.mov` 컨테이너는 mp4와 같음, HEVC 8비트는 프레임이 정확함, 60 fps 원본은 출력 시각에 시작하는 프레임(`probe-60fps-source`의 A f 1, 3, 5, 31, B f 120, 121, 122, 135, C f 240, 243, 246, 285), 회전 -90 클립은 세워져 캔버스를 채움, 44.1 kHz는 48 kHz로 바뀌고 음량 같음, 클릭은 원본 시각에 맞음.

## 열린 문제

- CapCut이 9.8.0에서 업데이트되면 방법 b와 골든 내보내기 절차를 다시 확인한다(버전 확인 행).
