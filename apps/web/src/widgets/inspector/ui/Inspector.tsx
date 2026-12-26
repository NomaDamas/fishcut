// The selected segment's values, editable: placement (position, scale, rotation, opacity) with a keyframe toggle
// at the playhead, sound (volume, fades), and for text its 글자 section (TextFields.tsx, #1143). A typed number is one daemon
// command (one undo step); scale, rotation, opacity and volume also have a slider, and one drag of it is one
// daemon gesture (one undo step however far it moves; Escape drops it), while arrow keys on a slider fold into one
// entry the way nudges do (`runEdit`). Scale is one value with an aspect lock (unlocked shows X and Y); scale,
// opacity and volume read as percent, stored as factors. A field that has keyframes shows its value at the
// playhead, and setting it there sets a keyframe at the playhead instead of the plain value. Where it sits and how
// long it is change on the timeline; here they are read-only, folded under 조각 정보. The look is CapCut식 (#1142,
// apps/web/README.md "속성"): the segment's name, a tab row (the kind: 동영상, 이미지, 글자 or 오디오; 오디오 for a
// picture with sound; 애니메이션 for a visual segment, AnimationPanel.tsx), the 기본 sub-tab, then 변형 (확대, 균일한 크기 조정, 위치,
// 회전, 정렬 buttons) and 혼합 (불투명도) as folding sections with each label left of its field, one field to a
// row (#1729; slider rows keep the label over the slider, #1005). A text placed from a 글자 조합 has a 글자 조합 sub-tab next to 기본 with a field
// per 단락 (ComboFields, #1162).
import { stage3dBaseCut } from "@fishcut/core/commands";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	ADJUST_ONE_SIDED,
	type AdjustProp,
	IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT,
	POSITION_LIMIT,
	VOLUME_MAX,
	WATERMARK_REPEAT_ANGLE_DEFAULT,
	WATERMARK_REPEAT_SPACING_DEFAULT,
} from "@fishcut/core/kinds";
import type { Rect } from "@fishcut/core/planner";
import { comboPlacement, enlargeProblem } from "@fishcut/core/templates";
import { type ReactNode, useState } from "react";
import { findAsset, findSegment, segmentProps } from "@/entities/project";
import {
	ADJUST_FIELDS,
	ANIMATABLE,
	AUDIO_FIELDS,
	BLEND_MODES,
	type BlendMode,
	blendCommand,
	blendOf,
	type DocumentEditor,
	DraftButton,
	DraftSelect,
	dbToVolume,
	type FadeSide,
	FIELD_LABELS,
	fadeCommand,
	fadeLimit,
	localTime,
	PICTURE_SUBTABS,
	resetFieldsCommands,
	setValue,
	TRANSFORM_FIELDS,
	toggleKeyframe,
	toggleKeyframes,
	transformCommands,
	VOLUME_DB_MAX,
	VOLUME_DB_MIN,
	valueAt,
	volumeToDb,
} from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import type { CommandJson } from "@/shared/api";
import { formatSeconds, useStore } from "@/shared/lib";
import {
	AlignBottomIcon,
	AlignCenterIcon,
	AlignLeftIcon,
	AlignMiddleIcon,
	AlignRightIcon,
	AlignTopIcon,
	Switch,
	Tabs,
} from "@/shared/ui";
import {
	ALIGN,
	type AlignId,
	alignPosition,
	inspectorTabs,
} from "../lib/tabs.ts";
import { AdjustTab } from "./AdjustTab.tsx";
import { AnimationPanel } from "./AnimationPanel.tsx";
import { ComboFields } from "./ComboFields.tsx";
import { EnlargedFields } from "./EnlargedFields.tsx";
import { NumberInput, type SliderSpan } from "./inputs.tsx";
import { KeyframeNav } from "./KeyframeNav.tsx";
import {
	BackgroundLook,
	BasicLook,
	MaskLook,
	RetouchLook,
} from "./PictureLook.tsx";
import { RepeatFields } from "./RepeatFields.tsx";
import { RestyleTab } from "./RestyleTab.tsx";
import { Section, SectionReset } from "./Section.tsx";
import {
	ShapeWatermarkFields,
	type TextWatermarkBatch,
} from "./ShapeWatermarkFields.tsx";
import { SliderRow } from "./SliderRow.tsx";
import { SpeedTab } from "./SpeedTab.tsx";
import { Stage3dCutFields } from "./Stage3dCut.tsx";
import { TextFields } from "./TextFields.tsx";

export interface InspectorProps {
	/** Open project id, used for project-scoped font imports. */
	projectId?: string;
	doc: VideoDocument;
	selection: Selection;
	playback: Playback;
	editor: DocumentEditor;
	/** Font families a text can pick (the daemon's fonts). */
	families?: readonly string[];
	/** The library's families among them (TextFields: never offered as online fonts). */
	libraryFamilies?: readonly string[];
	/**
	 * The upright box of a segment as the preview last drew it, canvas px (undefined when it is not drawn at the
	 * playhead): the 정렬 buttons line a text up with the canvas edges.
	 */
	boundsOf?(segmentId: string): Rect | undefined;
	/** What shows with nothing picked (the page's project details, #1141); a hint when absent. */
	empty?: ReactNode;
	/** Add a watermark as a separate overlay owned by a selected solid shape. */
	onAddShapeTextWatermark?(shape: Segment, made: TextWatermarkBatch): void;
	onAddShapeImageWatermark?(shape: Segment, file: File): void;
}

const LABELS: { [field: string]: string } = {
	...FIELD_LABELS,
	scale: "확대",
	fade_in_us: "들어오기",
	fade_out_us: "나가기",
	text_in: "글자 등장",
	text_in_stagger_us: "글자 사이 간격",
	text_in_duration_us: "글자 하나 등장 시간",
	text_in_rise: "올라오는 거리",
};

/** 혼합 모드 names people read (the stored value is the Canvas2D name). */
const BLEND_LABELS: { readonly [m in BlendMode]: string } = {
	normal: "기본",
	multiply: "곱하기",
	screen: "스크린",
	overlay: "오버레이",
	darken: "어둡게",
	lighten: "밝게",
	"color-dodge": "색상 닷지",
	"color-burn": "색상 번",
	"hard-light": "하드 라이트",
	"soft-light": "소프트 라이트",
	difference: "차이",
	exclusion: "제외",
	hue: "색조",
	saturation: "채도",
	color: "색상",
	luminosity: "광도",
};

/** Enum values people read (the stored value stays the id). */
const VALUE_LABELS: { [field: string]: { [value: string]: string } } = {
	text_in: { none: "없음", fade: "서서히", rise: "올라오며" },
};

/** A "값" row's value in words: enum labels, µs as seconds, the rise as a multiple of the font size. */
function showField(field: string, value: Json): string {
	if (typeof value === "string") return VALUE_LABELS[field]?.[value] ?? value;
	if (typeof value === "number" && field.endsWith("_us"))
		return formatSeconds(value);
	if (typeof value === "number" && field === "text_in_rise")
		return `글자 크기의 ${show(value)}배`;
	return show(value);
}

/**
 * How a field reads: shown = stored x factor, in `unit`, with `decimals`. Typed values are clamped to
 * [min, max] (stored units, the document's own limits); `slider` is the span of the slider in shown units.
 */
export interface Display {
	unit: string;
	factor: number;
	decimals: number;
	step: number;
	min: number;
	max: number;
	integer?: boolean;
	slider?: SliderSpan;
	/** A scale that is not a factor (volume in dB): stored -> shown and shown -> stored, replacing `factor`. */
	scale?: { shown(stored: number): number; stored(shown: number): number };
}

const PERCENT = { unit: "%", factor: 100, decimals: 1, step: 1 } as const;
const SCALE: Display = {
	...PERCENT,
	min: 0.01,
	max: 100,
	slider: { min: 1, max: 400, step: 1 },
};
const UNIT_PERCENT: Display = {
	...PERCENT,
	min: 0,
	max: 1,
	slider: { min: 0, max: 100, step: 1 },
};
const FADE: Display = {
	unit: "s",
	factor: 1e-6,
	decimals: 3,
	step: 0.1,
	min: 0,
	max: Number.MAX_SAFE_INTEGER,
	integer: true,
};
const DISPLAY: { [field: string]: Display } = {
	scale: SCALE,
	scale_x: SCALE,
	scale_y: SCALE,
	rotation: {
		unit: "°",
		factor: 1,
		decimals: 1,
		step: 1,
		min: -36000,
		max: 36000,
		slider: { min: -180, max: 180, step: 1, origin: 0 },
	},
	lut_intensity: UNIT_PERCENT,
	opacity: UNIT_PERCENT,
	// CapCut식 (#1144): volume reads in dB (0 dB = unchanged, a mark at 0 dB under the slider), stored as a factor
	volume: {
		unit: "dB",
		factor: 1,
		decimals: 1,
		step: 0.1,
		min: 0,
		max: VOLUME_MAX,
		slider: { min: VOLUME_DB_MIN, max: VOLUME_DB_MAX, step: 0.1, ticks: [0] },
		scale: { shown: volumeToDb, stored: dbToVolume },
	},
	fade_in_us: FADE,
	fade_out_us: FADE,
};
// 조정 (#1160, CapCut식 ranges): -1..1 stored, -50..50 shown with a mark at 0 (unchanged); the one-sided ones
// (선명하게, 선명도, 입자, 바래기) 0..1 stored, 0..100 shown
const ADJUST: Display = {
	unit: "",
	factor: 50,
	decimals: 0,
	step: 1,
	min: -1,
	max: 1,
	slider: { min: -50, max: 50, step: 1, ticks: [0], origin: 0 },
};
const ADJUST_ONE: Display = { ...UNIT_PERCENT, unit: "", decimals: 0 };
for (const f of ADJUST_FIELDS)
	DISPLAY[f] = ADJUST_ONE_SIDED.has(f as AdjustProp) ? ADJUST_ONE : ADJUST;
const PLAIN: Display = {
	unit: "",
	factor: 1,
	decimals: 4,
	step: 0.1,
	min: -Number.MAX_VALUE,
	max: Number.MAX_VALUE,
};
const displayOf = (field: string) => DISPLAY[field] ?? PLAIN;

const fix = (v: number, decimals: number) => Number(v.toFixed(decimals));
const toShown = (d: Display, stored: number) =>
	d.scale ? d.scale.shown(stored) : fix(stored * d.factor, d.decimals);
export function toStored(d: Display, shown: number): number {
	const raw = d.scale ? d.scale.stored(shown) : shown / d.factor;
	const v = Math.min(d.max, Math.max(d.min, raw));
	return d.integer ? Math.round(v) : fix(v, 6);
}

function show(value: Json): string {
	if (value === null) return "-";
	if (typeof value === "number")
		return Number.isInteger(value)
			? String(value)
			: String(Number(value.toFixed(4)));
	if (typeof value === "string") return value;
	return JSON.stringify(value);
}

const KIND_LABELS: { [kind: string]: string } = {
	video: "영상",
	image: "이미지",
	audio: "소리",
	text: "글자",
	solid: "도형",
	placeholder: "자리 표시",
	capcut: "CapCut 조각",
};

/** The 정렬 buttons' icons: Lucide's align icons (the edge it aligns to, or across the middle). */
const ALIGN_ICON: { [id in AlignId]: ReactNode } = {
	left: <AlignLeftIcon />,
	center: <AlignCenterIcon />,
	right: <AlignRightIcon />,
	top: <AlignTopIcon />,
	middle: <AlignMiddleIcon />,
	bottom: <AlignBottomIcon />,
};

function Row({
	label,
	field,
	value,
	dim,
	title,
}: {
	label: string;
	field: string;
	value: string;
	dim?: boolean;
	title?: string;
}) {
	return (
		<div
			className={`insp-row${dim ? " is-default" : ""}`}
			data-field={field}
			title={title}
		>
			<dt>{label}</dt>
			<dd className="mono" data-value={value}>
				{value}
			</dd>
		</div>
	);
}

/**
 * Position reads in canvas pixels from the centre, CapCut식 (#1143): X to the right, Y upward (the document keeps
 * -1..1 across the canvas with y downward; the factor's sign turns it). The limits are the document's
 * (`POSITION_LIMIT`: a CapCut draft may place a picture off the canvas).
 */
export function positionDisplay(
	field: "x" | "y",
	doc: Pick<VideoDocument, "canvas">,
): Display {
	return {
		unit: "px",
		factor: field === "x" ? doc.canvas.width / 2 : -doc.canvas.height / 2,
		decimals: 0,
		step: 1,
		min: -POSITION_LIMIT,
		max: POSITION_LIMIT,
	};
}

export function Inspector({
	projectId,
	doc,
	selection,
	playback,
	editor,
	families = [],
	libraryFamilies = [],
	boundsOf,
	empty,
	onAddShapeTextWatermark,
	onAddShapeImageWatermark,
}: InspectorProps) {
	const selected = useStore(selection.store);
	const { time_us } = useStore(playback.store);
	/** The aspect lock the person chose, per segment (absent: locked while the two axes are equal). */
	const [lockChoice, setLockChoice] = useState<{ [segment: string]: boolean }>(
		{},
	);
	/** The open tab of the top row; a segment without it shows its first tab. */
	const [tab, setTab] = useState("main");
	/** The open sub-tab under the first tab: 기본, for a picture 배경 제거, 마스크, 인물 보정, for a text placed from a
	 * combo 글자 조합. */
	const [subtab, setSubtab] = useState("basic");
	const found = selected ? findSegment(doc, selected) : undefined;
	if (!found)
		// a div, not an aside: the 속성 region around it (ActionPanel) is the landmark, and a landmark inside one is a fault
		return empty ? (
			<div className="inspector" data-testid="inspector" tabIndex={-1}>
				{empty}
			</div>
		) : (
			<div className="inspector is-empty" data-testid="inspector" tabIndex={-1}>
				<strong>고른 것이 없습니다</strong>
			</div>
		);
	const { track, segment } = found;
	const asset = findAsset(doc, segment.asset_id);
	const rows = segmentProps(segment);
	const has = (field: string) => rows.some((r) => r.field === field);
	const fallback = (field: string) => {
		if (field === "lut_intensity") return 1;
		const r = rows.find((x) => x.field === field);
		return typeof r?.value === "number" ? r.value : 0;
	};
	const t = localTime(doc, segment, time_us);
	const editable = new Set<string>([
		...TRANSFORM_FIELDS,
		...AUDIO_FIELDS,
		...ADJUST_FIELDS,
		"blend",
		"keep_pitch",
	]);
	const animated = (name: string) =>
		(segment.keyframes?.[name]?.length ?? 0) > 0;
	const stored = (name: string) => valueAt(segment, name, t, fallback(name));
	const isDefault = (names: readonly string[]) =>
		names.every((n) => !animated(n) && !Object.hasOwn(segment.props, n));

	/** A slider row of a field, from one command builder (document, segment, shown value, playhead). */
	const slider = (
		name: string,
		build: (
			d: VideoDocument,
			s: Segment,
			shown: number,
			at: number,
		) => CommandJson[],
		{
			fields = [name],
			...row
		}: {
			/** The document's fields the row stands for (the locked scale: both axes); it shows the first one. */
			fields?: readonly string[];
			entry?: string;
			tools?: ReactNode;
			/** The slider's span when it depends on the segment (a fade: up to the segment's length less the other fade). */
			span?: SliderSpan;
		} = {},
	) => {
		const d = displayOf(name);
		const now = stored(fields[0] ?? name);
		return (
			<SliderRow
				key={`${segment.id}:${name}`}
				editor={editor}
				segment={segment}
				name={name}
				label={LABELS[name] ?? name}
				stored={now}
				shown={toShown(d, now)}
				step={d.step}
				unit={d.unit}
				span={d.slider}
				commandsAt={(shown) => build(doc, segment, shown, time_us)}
				dim={isDefault(fields)}
				{...row}
			/>
		);
	};

	/**
	 * CapCut식 < ◇ > beside a field or a section: the previous keyframe of these fields, a keyframe at the playhead
	 * (two for the locked scale; a whole section's fields from its header), the next keyframe. Once a field has a
	 * keyframe, a new value at another time adds one there (setValue).
	 */
	const keyframeToggle = (names: readonly string[], testId: string) => {
		const keyed = names.filter((n) => ANIMATABLE.has(n));
		const toggle =
			keyed.length === 1
				? toggleKeyframe(
						doc,
						segment,
						keyed[0] ?? "",
						time_us,
						fallback(keyed[0] ?? ""),
					)
				: toggleKeyframes(doc, segment, keyed, time_us, fallback);
		return (
			<KeyframeNav
				doc={doc}
				segment={segment}
				editor={editor}
				fields={keyed}
				t={t}
				toggle={toggle}
				testId={testId}
				onSeek={(us) => playback.seek(us)}
			/>
		);
	};
	/** A section header's tools: its 초기화 (named by the section: "<name> 초기화") and its < ◇ > for all its fields. */
	const sectionTools = (
		fields: readonly string[],
		testId: string,
		name: string,
	) => (
		<>
			<SectionReset
				editor={editor}
				testId={`${testId}-reset`}
				name={name}
				commands={resetFieldsCommands(segment, fields)}
			/>
			{fields.some((f) => ANIMATABLE.has(f))
				? keyframeToggle(fields, `kf-${testId}`)
				: null}
		</>
	);

	/**
	 * A position row: the axis letter stands in the field and up and down buttons end it (CapCut식 `X 0`, `Y 0`, #1731),
	 * with the keyframe toggle beside it. The row's label is the group's name, shown on the first row only, and the field
	 * keeps its full name ("위치 X") for a reader.
	 */
	const positionRow = (name: "x" | "y", index: number) => {
		const display = positionDisplay(name, doc);
		const full = LABELS[name] ?? name;
		const commandsAt = (shown: number) =>
			setValue(doc, segment, name, toStored(display, shown), time_us);
		return (
			<div
				key={`${segment.id}:${name}`}
				className={`insp-row insp-edit${isDefault([name]) ? " is-default" : ""}`}
				data-field={`props.${name}`}
			>
				<dt>
					<label
						htmlFor={`fld-${name}`}
						className={index > 0 ? "insp-label-hidden" : undefined}
					>
						{index > 0 ? full : full.replace(/ [XY]$/, "")}
					</label>
				</dt>
				<dd
					className="insp-edit-cell"
					data-value={String(fix(stored(name), 6))}
				>
					<NumberInput
						name={name}
						value={toShown(display, stored(name))}
						step={display.step}
						onCommit={(shown) =>
							void editor.apply(commandsAt(shown), `${full} 바꾸기`)
						}
						prefix={name.toUpperCase()}
						steppers
						label={full}
						asks={commandsAt}
					/>
					{keyframeToggle([name], `kf-${name}`)}
				</dd>
			</div>
		);
	};

	/** Rotation, opacity, volume, 조정 and scale with the aspect lock off: a slider, a number field and the < ◇ >. */
	const sliderRow = (name: string) =>
		slider(
			name,
			(d, s, shown, at) =>
				setValue(d, s, name, toStored(displayOf(name), shown), at),
			{ tools: keyframeToggle([name], `kf-${name}`) },
		);

	// Scale: locked (the default while both axes are equal) is one value that keeps the axes' ratio; unlocked
	// shows X and Y. The lock is a view choice per segment, not part of the document.
	const scaleLocked =
		lockChoice[segment.id] ??
		Math.abs(stored("scale_x") - stored("scale_y")) < 1e-9;
	// CapCut식 균일한 크기 조정: a switch row under 확대
	const lockRow = (
		<div className="insp-row insp-switch-row" key={`${segment.id}:lock`}>
			<dt>균일한 크기 조정</dt>
			<dd>
				<Switch
					checked={scaleLocked}
					onCheckedChange={(on) =>
						setLockChoice((c) => ({ ...c, [segment.id]: on }))
					}
					data-testid="scale-lock"
					aria-label="균일한 크기 조정"
					title={
						scaleLocked
							? "켜짐: 가로세로가 같이 바뀝니다 (누르면 X, Y 따로)"
							: "꺼짐: X, Y 따로 (누르면 가로세로 같이)"
					}
				/>
			</dd>
		</div>
	);
	const scaleRows = () => {
		if (!has("scale_x") || !has("scale_y")) return [];
		if (!scaleLocked)
			return [sliderRow("scale_x"), sliderRow("scale_y"), lockRow];
		const row = slider(
			"scale",
			(dd, ss, shown, at) => {
				const lt = localTime(dd, ss, at);
				const sx = valueAt(ss, "scale_x", lt, fallback("scale_x"));
				const sy = valueAt(ss, "scale_y", lt, fallback("scale_y"));
				const x = toStored(SCALE, shown);
				const y = Math.min(
					SCALE.max,
					Math.max(SCALE.min, sx > 0 ? (x * sy) / sx : x),
				);
				return transformCommands(
					dd,
					ss,
					{ scale_x: x, scale_y: Number(y.toFixed(6)) },
					at,
				);
			},
			{
				fields: ["scale_x", "scale_y"],
				entry: "배율 바꾸기",
				tools: keyframeToggle(["scale_x", "scale_y"], "kf-scale"),
			},
		);
		return [row, lockRow];
	};

	const transform = [
		...scaleRows(),
		...(["x", "y"] as const).filter(has).map(positionRow),
		...["rotation"].filter(has).map(sliderRow),
	];
	// 혼합 (CapCut식): the blend mode over the opacity
	const blendRow = (
		<div
			className="insp-row insp-preset"
			key={`${segment.id}:blend`}
			data-field="props.blend"
		>
			<dt>
				<label htmlFor="fld-blend">혼합 모드</label>
			</dt>
			<dd className="insp-edit-cell">
				<DraftSelect
					id="fld-blend"
					className="insp-input"
					data-testid="field-blend"
					value={blendOf(segment)}
					choices={BLEND_MODES}
					labelOf={(m) => BLEND_LABELS[m]}
					commandsOf={(m) => blendCommand(segment.id, m)}
					onPick={(m) =>
						void editor.apply(blendCommand(segment.id, m), "혼합 모드 바꾸기")
					}
				/>
			</dd>
		</div>
	);
	const blend = [
		...(has("blend") ? [blendRow] : []),
		...["opacity"].filter(has).map(sliderRow),
	];
	/**
	 * A fade (CapCut식, #1144): a slider and a number field in seconds, up to the segment's length less the other
	 * fade; one segment.set_audio (a drag is one gesture). A fade is a length, not a value over time, so it has no
	 * keyframe toggle (apps/web/README.md "속성").
	 */
	const fadeRow = (side: FadeSide) => {
		const name = `fade_${side}_us`;
		const limit = fadeLimit(segment, side) / 1e6;
		return slider(
			name,
			(d, s, shown) => [
				fadeCommand(d, s, side, toStored(displayOf(name), shown)),
			],
			{ span: { min: 0, max: Number(limit.toFixed(3)), step: 0.1 } },
		);
	};
	const sound = [
		...["volume"].filter(has).map(sliderRow),
		...(["in", "out"] as const)
			.filter((side) => has(`fade_${side}_us`))
			.map(fadeRow),
	];
	const soundSection = (
		<Section title="소리">
			<dl className="insp-group">{sound}</dl>
		</Section>
	);
	// the rest of the kind's fields, only those set or with a default (an unset optional field says nothing), and
	// never an internal key: a field without a Korean label stays hidden (QA2 L6). A text's entrance (text_in...)
	// is its 애니메이션 tab.
	const other = rows.filter(
		(p) => !editable.has(p.field) && p.value !== null && LABELS[p.field],
	);
	const animation = other.filter((p) => p.field.startsWith("text_in"));
	const values = other.filter((p) => !p.field.startsWith("text_in"));
	const kind = asset?.kind ?? segment.kind;
	const pictureKind = kind === "video" || kind === "image";
	const valueRows = (list: typeof other) =>
		list.map((p) => (
			<Row
				key={p.field}
				label={LABELS[p.field] ?? p.field}
				field={`props.${p.field}`}
				value={showField(p.field, p.value)}
				dim={p.isDefault}
				title={p.description}
			/>
		));

	// 정렬 (CapCut식): the picture's box to an edge or the middle of the canvas, as one 위치 edit at the playhead.
	// A picture uses its contained size; anything else (a text, #1143) the box the preview drew at the playhead.
	const width = Number(asset?.props.width ?? 0);
	const height = Number(asset?.props.height ?? 0);
	const picture = pictureKind && width > 0 && height > 0;
	const alignable = (picture || boundsOf !== undefined) && has("x") && has("y");
	/** The drawn box moved so its edge (or middle) meets the canvas's; undefined when it is not drawn now. */
	const drawnAlign = (axis: "x" | "y", to: -1 | 0 | 1) => {
		const box = boundsOf?.(segment.id);
		if (!box) return undefined;
		const size = axis === "x" ? doc.canvas.width : doc.canvas.height;
		const [lo, len] = axis === "x" ? [box.x, box.w] : [box.y, box.h];
		const f = (to + 1) / 2;
		const now = stored(axis);
		const next = now + ((f * size - (lo + f * len)) * 2) / size;
		return Number(
			Math.min(POSITION_LIMIT, Math.max(-POSITION_LIMIT, next)).toFixed(6),
		);
	};
	/** What an align button sends ([] when it cannot place the segment). */
	const alignCommands = (axis: "x" | "y", to: -1 | 0 | 1): CommandJson[] => {
		const value = picture
			? alignPosition(
					doc.canvas,
					{ width, height },
					{ x: stored("scale_x"), y: stored("scale_y") },
					axis,
					to,
				)
			: drawnAlign(axis, to);
		if (value === undefined) return [];
		return transformCommands(doc, segment, { [axis]: value }, time_us);
	};
	const alignRow = alignable ? (
		<div
			className="insp-align"
			role="toolbar"
			aria-label="정렬"
			key={`${segment.id}:align`}
		>
			{ALIGN.map((a) => (
				<DraftButton
					key={a.id}
					className="insp-align-btn"
					data-testid={`align-${a.id}`}
					aria-label={a.label}
					title={
						!picture && t === undefined
							? "재생 헤드가 조각 안에 있어야 합니다"
							: a.label
					}
					disabled={!picture && t === undefined}
					commands={alignCommands(a.axis, a.to)}
					onPress={() => void editor.apply(alignCommands(a.axis, a.to), "정렬")}
				>
					{ALIGN_ICON[a.id]}
				</DraftButton>
			))}
		</div>
	) : null;

	/** What the segment is, folded away from the default view (CapCut식: no internal fields up front). */
	const facts: [label: string, field: string, value: string, title?: string][] =
		[
			["조각", "id", segment.id],
			["트랙", "track", track.name || track.id],
			["에셋", "asset", asset?.name ?? segment.asset_id],
			["시작", "at_us", formatSeconds(segment.at_us), `${segment.at_us} µs`],
			[
				"길이",
				"duration_us",
				formatSeconds(segment.duration_us),
				`${segment.duration_us} µs`,
			],
		];
	if (segment.source) {
		const { in_us, out_us } = segment.source;
		facts.push([
			"원본 구간",
			"source",
			`${formatSeconds(in_us)} - ${formatSeconds(out_us)}`,
		]);
	}
	facts.push([
		"시각",
		"timing",
		segment.timing === "measured" ? "실측" : "추정",
	]);
	const info = (
		<Section title="조각 정보" closed testId="inspector-info">
			<dl className="insp-group">
				{facts.map(([label, field, value, title]) => (
					<Row key={field} {...{ label, field, value, title }} />
				))}
			</dl>
		</Section>
	);
	const keyframes =
		segment.keyframes && Object.keys(segment.keyframes).length > 0 ? (
			<Section title="키프레임">
				<dl className="insp-group">
					{Object.entries(segment.keyframes).map(([name, list]) => (
						<Row
							key={name}
							label={LABELS[name] ?? name}
							field={`keyframes.${name}`}
							value={`${list.length}개`}
						/>
					))}
				</dl>
			</Section>
		) : null;

	// The tabs (CapCut식 top row): the segment's own kind, then 오디오 for a picture with sound, 속도, 애니메이션 for a
	// visual segment (조각 애니메이션 and a text's 글자 등장, AnimationPanel.tsx), 조정, AI 화풍. Under the first, the 기본
	// sub-tab.
	const tabs = inspectorTabs(kind, KIND_LABELS[kind] ?? kind, {
		sound: sound.length > 0,
		animation: track.type === "visual",
		speed: segment.source !== undefined && has("keep_pitch"),
		adjust: ADJUST_FIELDS.some(has),
		restyle: kind === "video" && segment.source !== undefined,
	});
	const open = tabs.some((t) => t.id === tab) ? tab : "main";
	// the sub-tab row is one list: a picture has 기본, 배경 제거, 마스크, 인물 보정 (CapCut식, #1169); a text placed from a
	// 글자 조합 has 기본 and 글자 조합; any other segment 기본
	const inCombo =
		kind === "text" && comboPlacement(doc, segment.id) !== undefined;
	const subtabs: readonly { id: string; label: string }[] = pictureKind
		? PICTURE_SUBTABS
		: inCombo
			? [...PICTURE_SUBTABS.slice(0, 1), { id: "combo", label: "글자 조합" }]
			: PICTURE_SUBTABS.slice(0, 1);
	const sub = subtabs.some((s) => s.id === subtab) ? subtab : "basic";
	const lookProps = {
		doc,
		segment,
		asset,
		editor,
		timeUs: time_us,
		onSeek: (us: number) => playback.seek(us),
	};
	const mainBody =
		kind === "audio" ? (
			sound.length > 0 && soundSection
		) : (
			<>
				{kind === "text" ? (
					<TextFields
						key={segment.id}
						doc={doc}
						segment={segment}
						editor={editor}
						families={families}
						libraryFamilies={libraryFamilies}
						projectId={projectId}
					/>
				) : null}
				{kind === "solid" ? (
					<ShapeWatermarkFields
						doc={doc}
						segment={segment}
						onAddText={onAddShapeTextWatermark}
						onAddImage={onAddShapeImageWatermark}
					/>
				) : null}
				{asset && stage3dBaseCut(asset) ? (
					<Stage3dCutFields
						key={segment.id}
						segment={segment}
						asset={asset}
						editor={editor}
					/>
				) : null}
				{enlargeProblem(doc, track, segment) === undefined ? (
					<EnlargedFields segment={segment} editor={editor} />
				) : null}
				{transform.length > 0 || alignRow ? (
					<Section
						title="변형"
						testId="inspector-transform"
						tools={sectionTools(
							["scale_x", "scale_y", "x", "y", "rotation"].filter(has),
							"transform",
							"변형",
						)}
					>
						<dl className="insp-group">{transform}</dl>
						{alignRow}
					</Section>
				) : null}
				{blend.length > 0 ? (
					<Section
						title="혼합"
						testId="inspector-blend"
						tools={sectionTools(
							["blend", "opacity"].filter(has),
							"blend",
							"혼합",
						)}
					>
						<dl className="insp-group">{blend}</dl>
					</Section>
				) : null}
				{kind === "text" || kind === "image" ? (
					<RepeatFields
						segment={segment}
						editor={editor}
						{...(kind === "text"
							? {
									spacingDefault: WATERMARK_REPEAT_SPACING_DEFAULT,
									angleDefault: WATERMARK_REPEAT_ANGLE_DEFAULT,
								}
							: {
									spacingDefault: IMAGE_WATERMARK_REPEAT_SPACING_DEFAULT,
									angleDefault: 0,
								})}
					/>
				) : null}
				{pictureKind ? <BasicLook {...lookProps} /> : null}
				{values.length > 0 ? (
					<Section title="값">
						<dl className="insp-group">{valueRows(values)}</dl>
					</Section>
				) : null}
			</>
		);
	return (
		<div
			className="inspector"
			data-testid="inspector"
			tabIndex={-1}
			data-segment-id={segment.id}
		>
			<header className="insp-head">
				<strong>
					{asset?.kind === "text" && typeof asset.props.text === "string"
						? asset.props.text
						: (asset?.name ??
							asset?.source?.path.split("/").at(-1) ??
							segment.asset_id)}
				</strong>
			</header>
			<Tabs
				look="underline"
				ariaLabel="속성 탭"
				testId="inspector-tabs"
				value={open}
				onValueChange={setTab}
				items={tabs.map((t) => ({ ...t, testId: `inspector-tab-${t.id}` }))}
			/>
			<div
				className="insp-tabpanel"
				role="tabpanel"
				aria-label="선택한 개체 속성"
				data-tab={open}
			>
				{open === "main" ? (
					<>
						<Tabs
							look="segmented"
							ariaLabel="세부 탭"
							testId="inspector-subtabs"
							value={sub}
							onValueChange={setSubtab}
							items={subtabs.map((s) => ({
								...s,
								testId: `inspector-subtab-${s.id}`,
							}))}
						/>
						{sub === "background" ? (
							<BackgroundLook {...lookProps} />
						) : sub === "mask" ? (
							<MaskLook {...lookProps} />
						) : sub === "retouch" ? (
							<RetouchLook {...lookProps} />
						) : sub === "combo" ? (
							<ComboFields doc={doc} segment={segment} editor={editor} />
						) : (
							<>
								{mainBody}
								{keyframes}
								{info}
							</>
						)}
					</>
				) : open === "audio" ? (
					soundSection
				) : open === "speed" ? (
					<SpeedTab
						key={segment.id}
						segment={segment}
						editor={editor}
						playheadUs={time_us}
					/>
				) : open === "adjust" ? (
					<AdjustTab
						key={segment.id}
						projectId={editor.projectId}
						doc={doc}
						segment={segment}
						editor={editor}
						playheadUs={time_us}
						row={(f) => (has(f) ? sliderRow(f) : null)}
						tools={sectionTools}
					/>
				) : open === "restyle" ? (
					<RestyleTab
						key={segment.id}
						projectId={editor.projectId}
						segment={segment}
					/>
				) : (
					<AnimationPanel key={segment.id} segment={segment} editor={editor}>
						{animation.length > 0 ? (
							<Section title="글자 등장">
								<dl className="insp-group">{valueRows(animation)}</dl>
							</Section>
						) : null}
					</AnimationPanel>
				)}
			</div>
		</div>
	);
}
