// The timeline menu's items (glossary 타임라인 메뉴, CapCut식, #1168): one list for a video, an audio and a text
// segment and one for the empty area, in CapCut's groups and order. Pure: what is on or off comes from the state
// given here, and the timeline turns a picked id into a command (model/menu-actions.ts). Items that need a model or a
// cloud service stay in the list switched off with the reason (the capability they wait for), so the person sees the
// whole menu and decides what to drop.

import { planCloseGaps, REVERSE_PROVIDER } from "@fishcut/core/commands";
import type { Segment, Track, VideoDocument } from "@fishcut/core/document";
import { findAsset, findSegment } from "@fishcut/core/document";
import { SPEED_EFFECT_IDS } from "@fishcut/core/kinds";
import {
	keyedProps,
	SPEED_EFFECT_LABELS,
	speedEffectOf,
} from "@/features/edit";
import { type MenuEntry, type MenuItem, separator } from "@/shared/ui";

/** What the menu was opened on. `at_us` is the timeline time under the pointer (the playhead for the keyboard). */
export type MenuTarget =
	| {
			readonly kind: "segment";
			readonly segmentId: string;
			readonly trackId: string;
			readonly at_us: number;
	  }
	| {
			readonly kind: "empty";
			readonly trackId?: string;
			readonly at_us: number;
	  };

export interface MenuState {
	readonly doc: VideoDocument;
	readonly playheadUs: number;
	readonly hasCopy: boolean;
	readonly hasAttributes: boolean;
	readonly range: { readonly in_us: number; readonly out_us: number } | null;
	/** The desktop app can show a file in Finder (파일 위치 열기). */
	readonly canShowAsset: boolean;
	/** The segment whose 값 그래프 is open (Alt+K), if any. */
	readonly graphFor?: string | null;
	readonly mac: boolean;
	/** The selected segment: the empty area's 범위 > 조각으로 범위 정하기 uses it. */
	readonly selected?: string | null;
}

/** Shortcut text: the Mac symbols, else Ctrl+ / Shift+ words. */
export function keyLabel(keys: string, mac: boolean): string {
	if (mac) return keys;
	return keys
		.replace("⌃", "Ctrl+")
		.replace("⇧", "Shift+")
		.replace("⌥", "Alt+")
		.replace("⌘", "Ctrl+")
		.replace("⌫", "Delete");
}

/** Reasons for items that wait on something Fishcut does not have (each names what it would take). */
export const OFF = {
	agent:
		"프로젝트 편집은 편집기 위쪽의 AI 작업실에서 요청하세요. Claude Code나 Codex에서도 Fishcut 스킬과 CLI를 쓸 수 있습니다",
	videoGeneration:
		"고른 조각에서 영상을 생성하는 작업은 아직 없습니다. 새 영상 생성은 미디어 > AI 영상에서 할 수 있습니다",
	aiEdit: "고른 조각을 AI로 편집하거나 길이를 늘리는 작업은 아직 없습니다",
	transcript:
		"조각의 대본 보기는 아직 없습니다. 말 듣기는 자동 자막과 잘라 낼 구간 제안이 씁니다",
	voiceSeparation:
		"조각의 소리 분리는 아직 없습니다. 로컬 분리 모델은 레퍼런스에만 씁니다",
	sync: "영상과 오디오를 맞출 두 조각을 함께 고를 수 없습니다(한 번에 조각 하나만 고릅니다)",
	compound: "고른 조각으로 새 복합 조각을 만드는 편집 명령이 없습니다",
	multicam: "멀티캠은 여러 조각을 함께 골라야 해서 아직 없습니다",
	preset:
		"조각 특성을 프리셋으로 모아 두는 보관함이 아직 없습니다. 특성 복사와 특성 붙여넣기를 쓰세요",
	group: "한 번에 조각 하나만 고를 수 있어 묶을 조각이 없습니다",
	relink:
		"파일이 없어진 조각만 다시 연결합니다. 다른 파일로 바꾸려면 조각 교체를 쓰세요",
	noSource: "원본 구간이 없는 조각이라 속도를 바꿀 수 없습니다",
	noKeyframes: "키프레임이 없는 조각입니다",
	render: "Fishcut은 미리보기를 그때그때 그려서 렌더링 캐시가 없습니다",
	noAttributes: "먼저 특성 복사를 하세요",
	noCopy: "먼저 복사나 잘라내기를 하세요",
	noGap: "누른 자리에 틈이 없습니다",
	noGaps: "이 트랙에 닫을 수 있는 틈이 없습니다",
	pinnedGap: "단어에 묶인 조각을 옮길 수 없습니다",
	noRange: "범위가 없습니다",
	noAudio: "소리가 없는 영상입니다",
	noFile: "데스크톱 앱에서만 Finder로 열 수 있습니다",
	locked: "잠긴 트랙입니다",
} as const;

const item = (
	id: string,
	label: string,
	extra: Omit<MenuItem, "kind" | "id" | "label"> = {},
): MenuItem => ({ kind: "item", id, label, ...extra });

const off = (id: string, label: string, reason: string, shortcut?: string) =>
	item(id, label, {
		disabled: true,
		reason,
		...(shortcut ? { shortcut } : {}),
	});

function rangeMenu(s: MenuState, onSegment: boolean): MenuItem {
	const k = (x: string) => keyLabel(x, s.mac);
	return item("range", "범위", {
		submenu: [
			onSegment
				? item("range-segment", "조각으로 범위 정하기", { shortcut: k("⇧X") })
				: off(
						"range-segment",
						"조각으로 범위 정하기",
						"먼저 조각을 고르세요",
						k("⇧X"),
					),
			s.range
				? item("range-clear", "범위 지우기")
				: off("range-clear", "범위 지우기", OFF.noRange),
		],
	});
}

const renderMenu = (): MenuItem =>
	item("render", "렌더링", {
		submenu: [
			off("render-all", "전체 타임라인", OFF.render),
			off("render-in", "범위 안", OFF.render),
			off("render-out", "범위 밖", OFF.render),
			off("render-cache", "렌더링 캐시 지우기", OFF.render),
		],
	});

/** The 복사 .. 지우기 group every segment menu starts with. */
function clipboardGroup(s: MenuState, locked: boolean): MenuEntry[] {
	const k = (x: string) => keyLabel(x, s.mac);
	return [
		item("copy", "복사", { shortcut: k("⌘C") }),
		locked
			? off("cut", "잘라내기", OFF.locked, k("⌘X"))
			: item("cut", "잘라내기", { shortcut: k("⌘X") }),
		item("copy-attributes", "특성 복사", { shortcut: k("⇧⌘C") }),
		!s.hasAttributes || locked
			? off(
					"paste-attributes",
					"특성 붙여넣기",
					locked ? OFF.locked : OFF.noAttributes,
					k("⇧⌘V"),
				)
			: item("paste-attributes", "특성 붙여넣기", { shortcut: k("⇧⌘V") }),
		locked
			? off("delete", "지우기", OFF.locked, k("⌫"))
			: item("delete", "지우기", { shortcut: k("⌫") }),
	];
}

function makeGroup(s: MenuState): MenuEntry[] {
	return [
		off("compound", "복합 조각 만들기", OFF.compound, keyLabel("⌥G", s.mac)),
		off("multicam", "멀티캠 조각 만들기", OFF.multicam),
		off("save-preset", "프리셋으로 저장", OFF.preset),
		off("group", "묶기", OFF.group),
		off("ungroup", "묶기 풀기", OFF.group),
	];
}

/** 속도 효과 (glossary, #1160): 없음 and the effects, the current one checked; a pick is one segment.set_speed_effect. */
function speedEffectMenu(segment: Segment, locked: boolean): MenuItem {
	if (locked) return off("speed-effect", "속도 효과", OFF.locked);
	if (!segment.source) return off("speed-effect", "속도 효과", OFF.noSource);
	const now = speedEffectOf(segment);
	return item("speed-effect", "속도 효과", {
		submenu: [
			item("speed-effect-none", "없음", { checked: now === undefined }),
			...SPEED_EFFECT_IDS.map((id) =>
				item(`speed-effect-${id}`, SPEED_EFFECT_LABELS[id], {
					checked: now === id,
				}),
			),
		],
	});
}

/** 값 그래프 (glossary, #1160): the clip's keyed values over time, the same toggle as Alt+K; only with keyframes. */
function valueGraphItem(s: MenuState, segment: Segment): MenuItem {
	const shortcut = keyLabel("⌥K", s.mac);
	if (keyedProps(segment).length === 0)
		return off("value-graph", "값 그래프 보기", OFF.noKeyframes, shortcut);
	return item(
		"value-graph",
		s.graphFor === segment.id ? "값 그래프 숨기기" : "값 그래프 보기",
		{ shortcut },
	);
}

const voiceMenu = (): MenuItem =>
	item("voice", "소리 분리", {
		submenu: [
			item("voice-none", "분리 안 함", {
				checked: true,
				disabled: true,
				reason: OFF.voiceSeparation,
			}),
			off("voice-remove", "말소리 빼기", OFF.voiceSeparation),
			off("voice-keep", "말소리만 남기기", OFF.voiceSeparation),
		],
	});

/** The menu of a segment, by its kind (video, audio, text; a picture or a solid gets the text frame's items). */
export function segmentMenu(
	s: MenuState,
	segment: Segment,
	track: Track,
): MenuEntry[] {
	const k = (x: string) => keyLabel(x, s.mac);
	const locked = track.locked === true;
	const asset = findAsset(s.doc, segment.asset_id);
	const kind = asset?.kind ?? segment.kind;
	const disable = item(
		"disable",
		segment.disabled ? "조각 켜기" : "조각 끄기",
		{
			shortcut: k("V"),
			...(locked ? { disabled: true, reason: OFF.locked } : {}),
		},
	);
	const reveal = !s.canShowAsset
		? off("reveal", "파일 위치 열기", OFF.noFile)
		: asset?.source?.root === "project"
			? item("reveal", "파일 위치 열기")
			: off("reveal", "파일 위치 열기", "프로젝트에 원본 파일이 없습니다");
	const editing = locked ? { disabled: true, reason: OFF.locked } : {};

	if (kind === "video") {
		const reversed = asset?.provenance?.provider === REVERSE_PROVIDER;
		const playhead = s.playheadUs;
		const inside =
			playhead >= segment.at_us &&
			playhead < segment.at_us + segment.duration_us;
		return [
			off("editpilot", "AI 편집 도우미", OFF.agent),
			separator,
			...clipboardGroup(s, locked),
			separator,
			item("edit", "편집", {
				...editing,
				submenu: [
					inside
						? item("freeze", "정지 화면")
						: off("freeze", "정지 화면", "재생 헤드를 조각 안에 두세요"),
					item("reverse", "거꾸로 재생", { checked: reversed }),
					item("mirror", "좌우 반전", {
						checked: segment.props.flip_x === true,
					}),
					item("rotate", "회전"),
					item("crop", "화면 자르기"),
				],
			}),
			off("generate-video", "영상 생성", OFF.videoGeneration),
			off("ai-edit", "AI 편집", OFF.aiEdit),
			off("ai-expand", "AI 확장", OFF.aiEdit),
			item("split-cuts", "편집점으로 나누기", editing),
			off("transcript", "대본", OFF.transcript),
			voiceMenu(),
			asset?.props.has_audio === false
				? off("extract-audio", "오디오 추출", OFF.noAudio, k("⌃⇧S"))
				: item("extract-audio", "오디오 추출", {
						shortcut: k("⌃⇧S"),
						...editing,
					}),
			off("sync", "영상과 오디오 맞추기", OFF.sync),
			separator,
			...makeGroup(s),
			separator,
			item("export-segment", "고른 조각 내보내기"),
			disable,
			item("trim", "조각 다듬기", editing),
			item("replace", "조각 교체", editing),
			off("relink", "파일 다시 연결", OFF.relink),
			reveal,
			separator,
			speedEffectMenu(segment, locked),
			valueGraphItem(s, segment),
			rangeMenu(s, true),
			renderMenu(),
		];
	}
	if (kind === "audio")
		return [
			off("generate-video", "영상 생성", OFF.videoGeneration),
			off("editpilot", "AI 편집 도우미", OFF.agent),
			separator,
			...clipboardGroup(s, locked),
			separator,
			off("transcript", "대본", OFF.transcript),
			voiceMenu(),
			off("sync", "영상과 오디오 맞추기", OFF.sync),
			separator,
			...makeGroup(s),
			separator,
			disable,
			off("relink", "파일 다시 연결", OFF.relink),
			reveal,
			separator,
			rangeMenu(s, true),
		];
	return [
		off("editpilot", "AI 편집 도우미", OFF.agent),
		separator,
		...clipboardGroup(s, locked),
		separator,
		off("sync", "영상과 오디오 맞추기", OFF.sync),
		separator,
		...makeGroup(s),
		separator,
		disable,
		separator,
		valueGraphItem(s, segment),
		rangeMenu(s, true),
	];
}

function closeGapItem(track: Track | undefined, at?: number): MenuItem {
	const id = at === undefined ? "close-gaps" : "close-gap";
	const label = at === undefined ? "모든 틈 닫기" : "틈 닫기";
	const plan = track && planCloseGaps(track, at);
	switch (plan?.state) {
		case "ready":
			return item(id, label);
		case "locked":
			return off(id, label, OFF.locked);
		case "pinned":
			return off(id, label, OFF.pinnedGap);
		default:
			return off(id, label, at === undefined ? OFF.noGaps : OFF.noGap);
	}
}

/** The menu of the empty area: of a track row (`track`), or of the room with no track. */
export function emptyMenu(
	s: MenuState,
	track: Track | undefined,
	at: number,
): MenuEntry[] {
	const k = (x: string) => keyLabel(x, s.mac);
	const locked = track?.locked === true;
	const nearest = track ? nearestSegment(track, at) : undefined;
	return [
		closeGapItem(track, at),
		closeGapItem(track),
		separator,
		nearest
			? item("select", "가까운 조각 고르기")
			: off("select", "가까운 조각 고르기", "이 줄에 조각이 없습니다"),
		separator,
		s.hasCopy && !locked
			? item("paste", "붙여넣기", { shortcut: k("⌘V") })
			: off("paste", "붙여넣기", locked ? OFF.locked : OFF.noCopy, k("⌘V")),
		rangeMenu(s, !!s.selected && !!findSegment(s.doc, s.selected)),
		renderMenu(),
	];
}

/** The segment of a track whose span is closest to `at` (the one it is in, else the nearer edge). */
export function nearestSegment(track: Track, at: number): Segment | undefined {
	let best: Segment | undefined;
	let gap = Number.POSITIVE_INFINITY;
	for (const s of track.segments) {
		const d =
			at < s.at_us
				? s.at_us - at
				: at > s.at_us + s.duration_us
					? at - (s.at_us + s.duration_us)
					: 0;
		if (d < gap) {
			gap = d;
			best = s;
		}
	}
	return best;
}

/** Every item id of a menu, submenus included (tests and the verdict read it). */
export function menuIds(entries: readonly MenuEntry[]): string[] {
	return entries.flatMap((e) =>
		e.kind === "item" ? [e.id, ...(e.submenu ? menuIds(e.submenu) : [])] : [],
	);
}
