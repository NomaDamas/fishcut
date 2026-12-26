// What the 속도, 조정, 혼합 and keyframe-diamond controls send (#1160): pure functions from the document to daemon
// commands, like commands.ts. The rules (lengths, curves, easing) live in core; this file only builds the batches.
import type { Keyframe, Segment, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	BLEND_MODES,
	type BlendMode,
	createDefaultKinds,
	SPEED_EFFECT_IDS,
	SPEED_MAX,
	SPEED_MIN,
	type SpeedEffectId,
} from "@fishcut/core/kinds";
import {
	averageSpeed,
	EASING_PRESETS,
	type EasingPreset,
	easingOf,
	hasSpeedCurve,
	propAt,
} from "@fishcut/core/planner";
import type { CommandJson } from "@/shared/api";
import {
	ADJUST_FIELDS,
	cmd,
	removeKeyframe,
	setKeyframe,
	snapToFrame,
} from "./commands.ts";

/** The kinds' field schemas: a section's 초기화 reads each field's default. */
const KINDS = createDefaultKinds();

export {
	BLEND_MODES,
	type BlendMode,
	SPEED_EFFECT_IDS,
	SPEED_MAX,
	SPEED_MIN,
	type SpeedEffectId,
};

/** Names people read for the animatable fields (the inspector rows, the value graph's choices). */
export const FIELD_LABELS: { readonly [field: string]: string } = {
	x: "위치 X",
	y: "위치 Y",
	scale_x: "배율 X",
	scale_y: "배율 Y",
	rotation: "회전",
	lut_intensity: "LUT 강도",
	opacity: "불투명도",
	volume: "음량",
	brightness: "밝기",
	contrast: "대비",
	saturation: "채도",
	exposure: "노출",
	temperature: "색온도",
	tint: "색조",
	highlights: "밝은 영역",
	shadows: "어두운 영역",
	whites: "화이트",
	blacks: "블랙",
	sharpen: "선명하게",
	clarity: "선명도",
	grain: "입자",
	fade: "바래기",
	vignette: "비네트",
};

// ---------- 혼합 모드 ----------

/** The blend mode a segment draws with (absent = normal). */
export const blendOf = (segment: Segment): BlendMode =>
	typeof segment.props.blend === "string" &&
	(BLEND_MODES as readonly string[]).includes(segment.props.blend)
		? (segment.props.blend as BlendMode)
		: "normal";

/** One segment.set_blend; normal clears the field. */
export const blendCommand = (segmentId: string, mode: BlendMode): CommandJson =>
	cmd("segment.set_blend", {
		segment_id: segmentId,
		props: { blend: mode === "normal" ? null : mode },
	});

// ---------- 조정 ----------

/** The 조정 groups of the 조정 section (CapCut식 색상, 명도, 편집효과). */
export const ADJUST_GROUPS: readonly {
	readonly id: string;
	readonly label: string;
	readonly fields: readonly string[];
}[] = [
	{ id: "color", label: "색상", fields: ["temperature", "tint", "saturation"] },
	{
		id: "light",
		label: "명도",
		fields: [
			"exposure",
			"contrast",
			"highlights",
			"shadows",
			"whites",
			"blacks",
			"brightness",
		],
	},
	{
		id: "detail",
		label: "편집효과",
		fields: ["sharpen", "clarity", "grain", "fade", "vignette"],
	},
];

/** The command a field's plain value goes through (the inspector's rule, as in setValue). */
const commandOf = (field: string): string =>
	field === "blend"
		? "segment.set_blend"
		: field === "volume" || field.startsWith("fade_")
			? "segment.set_audio"
			: ADJUST_FIELDS.includes(field)
				? "segment.set_adjust"
				: "segment.set_transform";

/** A section's 초기화: these fields back to their defaults (stored values and keyframes), one batch. */
export function resetFieldsCommands(
	segment: Segment,
	fields: readonly string[],
	groupCommand?: string,
): CommandJson[] {
	const byType = new Map<string, { [field: string]: Json }>();
	const schema = KINDS.get(segment.kind)?.segmentFields ?? {};
	for (const f of fields) {
		if (!Object.hasOwn(segment.props, f)) continue;
		// an optional field goes away; a required one (opacity, position...) goes back to its kind's default
		const spec = schema[f] as
			| { optional?: boolean; default?: Json }
			| undefined;
		const value = spec && !spec.optional ? (spec.default ?? null) : null;
		if (spec && !spec.optional && segment.props[f] === value) continue;
		const type = groupCommand ?? commandOf(f);
		byType.set(type, { ...byType.get(type), [f]: value });
	}
	return [
		...[...byType].map(([type, props]) =>
			cmd(type, { segment_id: segment.id, props }),
		),
		...removeAllKeyframes(segment, fields),
	];
}

/** Every keyframe of these props, removed. */
const removeAllKeyframes = (
	segment: Segment,
	props: readonly string[],
): CommandJson[] =>
	props.flatMap((prop) =>
		(segment.keyframes?.[prop] ?? []).map((k) =>
			removeKeyframe(segment.id, prop, k.at_us),
		),
	);

/** What the automatic 조정 read from a picture: channel means, mean luminance, its 2% and 98% points, colourfulness. */
export interface PictureStats {
	readonly r: number;
	readonly g: number;
	readonly b: number;
	readonly l: number;
	readonly lo: number;
	readonly hi: number;
	readonly chroma: number;
}

/** Stats of 8-bit RGBA pixels (transparent ones skipped), all in 0..1. */
export function pictureStats(data: ArrayLike<number>): PictureStats {
	const hist = new Array<number>(256).fill(0);
	let [r, g, b, c, n] = [0, 0, 0, 0, 0];
	for (let i = 0; i + 3 < data.length; i += 4) {
		if ((data[i + 3] as number) === 0) continue;
		const R = (data[i] as number) / 255;
		const G = (data[i + 1] as number) / 255;
		const B = (data[i + 2] as number) / 255;
		r += R;
		g += G;
		b += B;
		c += Math.max(R, G, B) - Math.min(R, G, B);
		const l = 0.2126 * R + 0.7152 * G + 0.0722 * B;
		const bin = Math.min(255, Math.round(l * 255));
		hist[bin] = (hist[bin] as number) + 1;
		n++;
	}
	if (n === 0)
		return { r: 0.5, g: 0.5, b: 0.5, l: 0.5, lo: 0, hi: 1, chroma: 0 };
	const point = (share: number) => {
		let acc = 0;
		for (let i = 0; i < 256; i++) {
			acc += hist[i] as number;
			if (acc >= share * n) return i / 255;
		}
		return 1;
	};
	const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / n;
	return {
		r: r / n,
		g: g / n,
		b: b / n,
		l,
		lo: point(0.02),
		hi: point(0.98),
		chroma: c / n,
	};
}

const clamp1 = (v: number) => Number(Math.max(-1, Math.min(1, v)).toFixed(2));

/** 색 보정 (white balance): the temperature and tint that make the average colour grey. */
export function balanceValues(s: PictureStats): { [field: string]: number } {
	const t = (s.b - s.r) / (0.2 * (s.r + s.b) || 1);
	const u = (1 - (s.r + s.b) / (2 * s.g || 1)) / 0.2;
	return { temperature: clamp1(t), tint: clamp1(u) };
}

/** 자동 조정: exposure to a mid-grey average, contrast to fill the range, and the white balance. */
export function autoAdjustValues(s: PictureStats): { [field: string]: number } {
	const exposure = clamp1(Math.log2(0.46 / Math.max(0.02, s.l)) * 0.8);
	const contrast = clamp1(
		Math.max(-0.5, Math.min(0.6, 0.9 / Math.max(0.05, s.hi - s.lo) - 1)) * 0.6,
	);
	return { exposure, contrast, ...balanceValues(s) };
}

/** 색상 맞춤: the exposure, temperature, tint and saturation that bring this picture's look to the reference's. */
export function matchValues(
	s: PictureStats,
	ref: PictureStats,
): { [field: string]: number } {
	const k = ((ref.r / (ref.b || 1)) * s.b) / (s.r || 1);
	const t = (k - 1) / (0.2 * (k + 1));
	const u =
		(1 - (ref.g / (ref.r + ref.b || 1)) * ((s.r + s.b) / (s.g || 1))) / 0.2;
	return {
		exposure: clamp1(Math.log2(Math.max(0.02, ref.l) / Math.max(0.02, s.l))),
		temperature: clamp1(t),
		tint: clamp1(u),
		saturation: clamp1(ref.chroma / Math.max(0.01, s.chroma) - 1),
	};
}

/** Setting several 조정 at once (an automatic one, or 전체 적용 on another clip): one segment.set_adjust. */
export const adjustValuesCommand = (
	segmentId: string,
	values: { readonly [field: string]: number | null },
): CommandJson =>
	cmd("segment.set_adjust", { segment_id: segmentId, props: { ...values } });

/** 전체 적용: every other picture clip gets this clip's 조정 at local time `t` (unset ones cleared), one batch. */
export function applyAdjustToAllCommands(
	doc: VideoDocument,
	segment: Segment,
	t: number,
): CommandJson[] {
	const values: { [field: string]: number | null } = {};
	for (const f of ADJUST_FIELDS) {
		const v = propAt(segment, f, t, 0);
		values[f] = v === 0 ? null : Number(v.toFixed(4));
	}
	const pictureKinds = new Set(["video", "image"]);
	return doc.tracks.flatMap((track) =>
		track.segments
			.filter((s) => s.id !== segment.id && pictureKinds.has(s.kind))
			.flatMap((s) => {
				const commands = [adjustValuesCommand(s.id, values)];
				const { lut, lut_intensity } = segment.props;
				if (typeof lut === "string" && lut)
					commands.push(
						cmd("segment.set_lut", {
							segment_id: s.id,
							props: { lut, lut_intensity: lut_intensity ?? 1 },
						}),
					);
				return commands;
			}),
	);
}

// ---------- 속도 ----------

/** Average playback speed, including a split's retained source clock. */
export const speedOfSegment = averageSpeed;

/** Whether the sound keeps its pitch (absent = keeps it). */
export const keepsPitch = (segment: Segment): boolean =>
	segment.props.keep_pitch !== false;

/** Whether the segment has a speed curve. */
export const curvedSpeed = hasSpeedCurve;

/**
 * The speed slider runs on a log scale (0.1x at the left, 1x a third of the way, 100x at the right) so the common
 * 0.5x-4x span gets room. Slider positions are 0..SPEED_SLIDER.
 */
export const SPEED_SLIDER = 300;
const LOG_MIN = Math.log10(SPEED_MIN);
const LOG_SPAN = Math.log10(SPEED_MAX) - LOG_MIN;
export const speedToSlider = (speed: number): number =>
	Math.round(
		((Math.log10(Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed))) - LOG_MIN) /
			LOG_SPAN) *
			SPEED_SLIDER,
	);
/** A slider position as a speed, rounded to three significant digits, so every step moves. */
export function sliderToSpeed(position: number): number {
	const raw = 10 ** (LOG_MIN + (position / SPEED_SLIDER) * LOG_SPAN);
	const v = Number(raw.toPrecision(3));
	return Math.min(SPEED_MAX, Math.max(SPEED_MIN, v));
}

/** One segment.set_speed (the 보통 speed; a curve goes). */
export const speedCommand = (segmentId: string, speed: number): CommandJson =>
	cmd("segment.set_speed", {
		segment_id: segmentId,
		speed: Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed)),
	});

/** 음높이 유지 on or off; the speed and a curve stay. */
export const keepPitchCommand = (
	segmentId: string,
	keep: boolean,
): CommandJson =>
	cmd("segment.set_speed", { segment_id: segmentId, keep_pitch: keep });

export interface SpeedPoint {
	/** 0..1 of the segment's length. */
	readonly x: number;
	readonly speed: number;
}

/** The segment's speed curve as points (x 0..1), or [] without one. */
export const curvePoints = (segment: Segment): SpeedPoint[] =>
	(segment.keyframes?.speed ?? []).map((k) => ({
		x: k.at_us / segment.duration_us,
		speed: k.value,
	}));

/** One segment.set_speed_curve; [] or null removes the curve. Points are sorted and kept inside 0..1. */
export function speedCurveCommand(
	segmentId: string,
	points: readonly SpeedPoint[] | null,
): CommandJson {
	if (!points || points.length < 2)
		return cmd("segment.set_speed_curve", {
			segment_id: segmentId,
			points: null,
		});
	const sorted = [...points]
		.map((p) => ({
			x: Number(Math.min(1, Math.max(0, p.x)).toFixed(4)),
			speed: Number(
				Math.min(SPEED_MAX, Math.max(SPEED_MIN, p.speed)).toFixed(3),
			),
		}))
		.sort((a, b) => a.x - b.x)
		.filter((p, i, all) => i === 0 || p.x > (all[i - 1] as SpeedPoint).x);
	return cmd("segment.set_speed_curve", {
		segment_id: segmentId,
		points: sorted as unknown as Json,
	});
}

/**
 * The 곡선 presets (CapCut식 cards): point sets a person starts from, then shapes in the curve editor. 사용자 지정 is
 * not here: it starts the editor from three 1x points.
 */
export const SPEED_CURVE_PRESETS: readonly {
	readonly id: string;
	readonly label: string;
	readonly points: readonly SpeedPoint[];
}[] = [
	{
		id: "montage",
		label: "몽타주",
		points: [
			{ x: 0, speed: 1 },
			{ x: 0.25, speed: 3 },
			{ x: 0.5, speed: 0.4 },
			{ x: 0.75, speed: 1 },
			{ x: 1, speed: 1 },
		],
	},
	{
		id: "hero",
		label: "영웅",
		points: [
			{ x: 0, speed: 1 },
			{ x: 0.2, speed: 4 },
			{ x: 0.5, speed: 0.3 },
			{ x: 0.8, speed: 4 },
			{ x: 1, speed: 1 },
		],
	},
	{
		id: "bullet",
		label: "총알",
		points: [
			{ x: 0, speed: 3 },
			{ x: 0.3, speed: 3 },
			{ x: 0.5, speed: 0.3 },
			{ x: 0.7, speed: 3 },
			{ x: 1, speed: 3 },
		],
	},
	{
		id: "jump_cut",
		label: "점프컷",
		points: [
			{ x: 0, speed: 1 },
			{ x: 0.4, speed: 1 },
			{ x: 0.5, speed: 5 },
			{ x: 0.6, speed: 1 },
			{ x: 1, speed: 1 },
		],
	},
	{
		id: "flash_in",
		label: "플래시 인",
		points: [
			{ x: 0, speed: 5 },
			{ x: 0.3, speed: 5 },
			{ x: 0.6, speed: 1 },
			{ x: 1, speed: 1 },
		],
	},
	{
		id: "flash_out",
		label: "플래시 아웃",
		points: [
			{ x: 0, speed: 1 },
			{ x: 0.4, speed: 1 },
			{ x: 0.7, speed: 5 },
			{ x: 1, speed: 5 },
		],
	},
];

/** 사용자 지정: the editor starts from three points at 1x. */
export const CUSTOM_CURVE_START: readonly SpeedPoint[] = [
	{ x: 0, speed: 1 },
	{ x: 0.5, speed: 1 },
	{ x: 1, speed: 1 },
];

/** The point set a curve came from, when it is one of the presets unchanged. */
export function curvePresetOf(segment: Segment): string | undefined {
	const points = curvePoints(segment);
	if (points.length === 0) return undefined;
	return SPEED_CURVE_PRESETS.find(
		(p) =>
			p.points.length === points.length &&
			p.points.every(
				(q, i) =>
					Math.abs(q.x - (points[i] as SpeedPoint).x) < 1e-3 &&
					Math.abs(q.speed - (points[i] as SpeedPoint).speed) < 1e-3,
			),
	)?.id;
}

/** A point at segment-local time `t` on the curve (the + button): the speed there, between its neighbours. */
export function addCurvePoint(
	points: readonly SpeedPoint[],
	x: number,
): SpeedPoint[] {
	if (x <= 0.01 || x >= 0.99) return [...points];
	if (points.some((p) => Math.abs(p.x - x) < 0.01)) return [...points];
	const i = points.findIndex((p) => p.x > x);
	const a = points[i - 1] as SpeedPoint;
	const b = points[i] as SpeedPoint;
	const f = (x - a.x) / (b.x - a.x);
	const speed =
		10 **
		(Math.log10(a.speed) + f * (Math.log10(b.speed) - Math.log10(a.speed)));
	return [
		...points.slice(0, i),
		{ x, speed: Number(speed.toFixed(2)) },
		...points.slice(i),
	];
}

// ---------- 속도 효과 ----------

/** 속도 효과 names as the cards show them. */
export const SPEED_EFFECT_LABELS: { readonly [id in SpeedEffectId]: string } = {
	flash: "플래시",
	blur_shake: "흐림 흔들기",
	fade_blur: "흐리게 사라지기",
	retro_zoom: "레트로 확대",
	rainbow: "무지개",
};

export const speedEffectOf = (segment: Segment): SpeedEffectId | undefined => {
	const v = segment.props.speed_effect;
	return typeof v === "string" &&
		(SPEED_EFFECT_IDS as readonly string[]).includes(v)
		? (v as SpeedEffectId)
		: undefined;
};

export const speedEffectCommand = (
	segmentId: string,
	effect: SpeedEffectId | null,
): CommandJson =>
	cmd("segment.set_speed_effect", { segment_id: segmentId, effect });

// ---------- keyframe diamonds ----------

/** One diamond on the timeline: the keyframes of all props at one segment-local time (the speed curve aside). */
export interface KeyframeMark {
	readonly at_us: number;
	readonly props: readonly string[];
	/** The curve the keyframes start with: a preset's name, "custom", or "mixed" when the props differ. */
	readonly easing: EasingPreset | "custom" | "mixed";
}

export function keyframeMarks(segment: Segment): KeyframeMark[] {
	const at = new Map<number, { props: string[]; curves: Set<string> }>();
	for (const [prop, column] of Object.entries(segment.keyframes ?? {})) {
		if (prop === "speed") continue;
		for (const k of column) {
			const m = at.get(k.at_us) ?? { props: [], curves: new Set() };
			m.props.push(prop);
			m.curves.add(easingOf(k));
			at.set(k.at_us, m);
		}
	}
	return [...at.entries()]
		.sort(([a], [b]) => a - b)
		.map(([at_us, m]) => ({
			at_us,
			props: m.props,
			easing:
				m.curves.size === 1
					? ([...m.curves][0] as EasingPreset | "custom")
					: "mixed",
		}));
}

/** Dragging a diamond: every keyframe at `from` to `to` (frame-snapped, inside the segment), one batch. */
export function moveMarkCommands(
	doc: VideoDocument,
	segment: Segment,
	mark: KeyframeMark,
	toLocalUs: number,
): CommandJson[] {
	const snapped = snapToFrame(doc, segment.at_us + toLocalUs) - segment.at_us;
	const to = Math.min(segment.duration_us, Math.max(0, Math.round(snapped)));
	if (to === mark.at_us) return [];
	return mark.props.map((prop) =>
		cmd("keyframe.move", {
			segment_id: segment.id,
			prop,
			at_us: mark.at_us,
			to_us: to,
		}),
	);
}

/** A diamond's 키프레임 곡선: a preset, or a custom bezier, for every keyframe at that time. */
export function markEasingCommands(
	segment: Segment,
	mark: KeyframeMark,
	easing: EasingPreset | "custom",
	bezier?: readonly [number, number, number, number],
): CommandJson[] {
	return mark.props.map((prop) =>
		cmd("keyframe.set_easing", {
			segment_id: segment.id,
			prop,
			at_us: mark.at_us,
			easing,
			...(easing === "custom" && bezier ? { bezier: [...bezier] } : {}),
		}),
	);
}

/** Names of the 키프레임 곡선 presets as the menu and the 곡선 프리셋 window show them. */
export const EASING_LABELS: { readonly [p in EasingPreset]: string } = {
	linear: "직선",
	hold: "멈춤",
	ease_in: "천천히 시작",
	ease_out: "천천히 끝",
	ease_in_out: "천천히 시작과 끝",
	sine_in: "사인 인",
	quad_in: "2차 인",
	cubic_in: "3차 인",
	sine_out: "사인 아웃",
	quad_out: "2차 아웃",
	cubic_out: "3차 아웃",
	sine_in_out: "사인 인아웃",
	quad_in_out: "2차 인아웃",
	cubic_in_out: "3차 인아웃",
	circ_in_out: "원형 인아웃",
	back_in: "되튀며 인",
	back_out: "되튀며 아웃",
};

/** The keyframe menu's quick curves (CapCut식: three eases and the straight line, checked when it is the curve). */
export const EASING_MENU: readonly EasingPreset[] = [
	"ease_in",
	"ease_out",
	"ease_in_out",
	"linear",
];

/** The 곡선 프리셋 window's 14 cards, in its order (멈춤 first, then the straight line and the named families). */
export const EASING_GRID: readonly EasingPreset[] = [
	"hold",
	"linear",
	"sine_in",
	"quad_in",
	"cubic_in",
	"sine_out",
	"quad_out",
	"cubic_out",
	"sine_in_out",
	"quad_in_out",
	"cubic_in_out",
	"circ_in_out",
	"back_in",
	"back_out",
];

/** The SVG path of a curve in a w x h box (y up), for menu glyphs and preset cards; back curves run past the box. */
export function easingPath(
	easing: EasingPreset | "custom",
	w: number,
	h: number,
	bezier?: readonly [number, number, number, number],
): string {
	if (easing === "hold") return `M0 ${h} H${w} V0`;
	const b: readonly number[] =
		easing === "custom"
			? (bezier ?? [0.42, 0, 0.58, 1])
			: ((EASING_PRESETS[easing] as { bezier?: readonly number[] }).bezier ?? [
					0, 0, 1, 1,
				]);
	const [x1, y1, x2, y2] = b as [number, number, number, number];
	const f = (n: number) => Number(n.toFixed(2));
	return `M0 ${h} C${f(x1 * w)} ${f(h - y1 * h)} ${f(x2 * w)} ${f(h - y2 * h)} ${w} 0`;
}

// ---------- keyframe navigation, copy and delete ----------

/** The keyframe times of these fields, sorted, without repeats. */
export function keyframeTimes(
	segment: Segment,
	fields: readonly string[],
): number[] {
	const times = new Set<number>();
	for (const f of fields)
		for (const k of segment.keyframes?.[f] ?? []) times.add(k.at_us);
	return [...times].sort((a, b) => a - b);
}

/** The keyframe time of these fields before (or after) segment-local `t`, for the < and > buttons. */
export function neighbourKeyframe(
	segment: Segment,
	fields: readonly string[],
	t: number | undefined,
	side: "prev" | "next",
): number | undefined {
	if (t === undefined) return undefined;
	const times = keyframeTimes(segment, fields);
	return side === "prev"
		? times.filter((x) => x < t - 1).at(-1)
		: times.find((x) => x > t + 1);
}

/** What 사본 keeps: each prop's value and curve at one diamond. */
export interface CopiedKeyframes {
	readonly values: { readonly [prop: string]: Keyframe };
}

export function copyMark(
	segment: Segment,
	mark: KeyframeMark,
): CopiedKeyframes {
	const values: { [prop: string]: Keyframe } = {};
	for (const prop of mark.props) {
		const k = segment.keyframes?.[prop]?.find((x) => x.at_us === mark.at_us);
		if (k) values[prop] = k;
	}
	return { values };
}

/** Pasting copied keyframes at segment-local `at` (props the segment cannot animate are skipped by the caller). */
export function pasteKeyframeCommands(
	segment: Segment,
	copied: CopiedKeyframes,
	at: number,
): CommandJson[] {
	return Object.entries(copied.values).map(([prop, k]) =>
		setKeyframe(
			segment.id,
			prop,
			Math.max(0, Math.min(segment.duration_us, Math.round(at))),
			k.value,
			{ interp: k.interp, ...(k.bezier ? { bezier: [...k.bezier] } : {}) },
		),
	);
}

/** 삭제 on a diamond: every keyframe at that time. */
export function deleteMarkCommands(
	segment: Segment,
	mark: KeyframeMark,
): CommandJson[] {
	return mark.props.map((prop) => removeKeyframe(segment.id, prop, mark.at_us));
}

/**
 * Every keyframe of a diamond's props, removed (one batch): the way out when removing one of them alone is refused in
 * a CapCut draft project, where those props' keyframes live only in fishcut.json (#1534).
 */
export function deleteAllMarkCommands(
	segment: Segment,
	mark: KeyframeMark,
): CommandJson[] {
	return removeAllKeyframes(segment, mark.props);
}

/** The props that have keyframes (the value graph's choices), the speed column aside. */
export const keyedProps = (segment: Segment): string[] =>
	Object.entries(segment.keyframes ?? {})
		.filter(([p, c]) => p !== "speed" && c.length > 0)
		.map(([p]) => p);
