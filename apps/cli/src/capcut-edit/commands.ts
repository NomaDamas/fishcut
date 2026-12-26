// The registry of `./fishcut capcut <group> <verb>` edit commands (goal capcut-render row 15). One entry per command:
// the flags it reads, the core commands it sends, and whether CapCut's draft fields can take the result yet.
// AC-4 (`./fishcut capcut proof --ac 4`) reads this list and docs/capcut/feature-table.md; the `--help` text is made
// from it, so the three cannot disagree.
//
// To add a command for a feature-table row: add a spec here (name = the table's command, `features` = the row ids),
// give it a test whose name carries `[feature: <id>]` in apps/cli/test/capcut-commands.test.ts, and fill the table.
// A command whose mapping is not in the codec yet keeps `needsMapping`: it still runs the core command and checks the
// result, then refuses to write (the edit would only reach fishcut.json, which CapCut ignores). When the mapping lands,
// the same command writes and `needsMapping` is dropped.
import { createHash } from "node:crypto";
import { isCapcutBlendMode } from "@fishcut/core/capcut";
import {
	COMPOUND_UNMAPPED,
	hasUnmappedSpeed,
	NATIVE_SPEED_BEZIER,
	targetKnots,
	validSpeedPoints,
} from "@fishcut/core/capcut/document";
import { INDEXER_WAIT_MS } from "@fishcut/core/capcut/draft-sync";
import {
	floorToFrameGrid,
	shiftText,
	snapToFrameGrid,
} from "@fishcut/core/capcut/frame-grid";
import { type Command, withoutDependents } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { defined, type Json } from "@fishcut/core/kernel";
import {
	BLEND_MODES,
	CURVE_CHANNELS,
	HSL_COLORS,
	LOG_WHEEL_PROPS,
	PRIMARY_WHEEL_PROPS,
	parseCurvePoints,
} from "@fishcut/core/kinds";
import { EASING_PRESET_NAMES, EASING_PRESETS } from "@fishcut/core/planner";
import { capcutFailure, failure, capcutUsage as usage } from "../client.ts";
import { findSegment, findTrack } from "./engine.ts";
import {
	need,
	opt,
	parseFps,
	parseFraction,
	parseNumber,
	parseOnOff,
	parseSize,
	parseSpeed,
	parseTime,
	parseVolume,
	required,
} from "./units.ts";

/** Flags every edit command takes. */
export const COMMON_FLAGS = {
	out: { type: "string" },
	"in-place": { type: "boolean" },
	"dry-run": { type: "boolean" },
	"backup-dir": { type: "string" },
	// the Fishcut project that records the draft's references and sounds (provenance.ts, #1533)
	project: { type: "string" },
	json: { type: "boolean" },
	help: { type: "boolean" },
} as const;

/** Flags the commands read (one table so the parser knows them all). */
export const EDIT_FLAGS = {
	segment: { type: "string", multiple: true },
	track: { type: "string" },
	at: { type: "string" },
	to: { type: "string" },
	edge: { type: "string" },
	speed: { type: "string" },
	points: { type: "string" },
	volume: { type: "string" },
	text: { type: "string" },
	size: { type: "string" },
	fps: { type: "string" },
	name: { type: "string" },
	main: { type: "boolean" },
	"no-main": { type: "boolean" },
	magnet: { type: "string" },
	x: { type: "string" },
	y: { type: "string" },
	scale: { type: "string" },
	"scale-x": { type: "string" },
	"scale-y": { type: "string" },
	rotation: { type: "string" },
	opacity: { type: "string" },
	"flip-x": { type: "string" },
	"crop-left": { type: "string" },
	"crop-top": { type: "string" },
	"crop-right": { type: "string" },
	"crop-bottom": { type: "string" },
	color: { type: "string" },
	blur: { type: "string" },
	image: { type: "string" },
	"fade-in": { type: "string" },
	"fade-out": { type: "string" },
	pan: { type: "string" },
	target: { type: "string" },
	measured: { type: "string" },
	off: { type: "boolean" },
	"keep-pitch": { type: "string" },
	"follow-speed": { type: "string" },
	clip: { type: "string" },
	video: { type: "string" },
	photo: { type: "string" },
	audio: { type: "string" },
	extract: { type: "string" },
	record: { type: "string" },
	speech: { type: "string" },
	file: { type: "string" },
	copy: { type: "boolean" },
	ai: { type: "string" },
	resource: { type: "string" },
	donor: { type: "string" },
	hue: { type: "string" },
	lightness: { type: "string" },
	top: { type: "boolean" },
	bottom: { type: "boolean" },
	above: { type: "string" },
	below: { type: "string" },
	hf: { type: "string" },
	three: { type: "string" },
	opaque: { type: "boolean" },
	"alpha-format": { type: "string" },
	duration: { type: "string" },
	range: { type: "string" },
	font: { type: "string" },
	path: { type: "string" },
	align: { type: "string" },
	italic: { type: "string" },
	underline: { type: "string" },
	"outline-color": { type: "string" },
	"outline-width": { type: "string" },
	background: { type: "string" },
	"background-opacity": { type: "string" },
	shadow: { type: "string" },
	"letter-spacing": { type: "string" },
	"line-spacing": { type: "string" },
	"text-opacity": { type: "string" },
	prop: { type: "string" },
	value: { type: "string" },
	ease: { type: "string" },
	bezier: { type: "string" },
	slot: { type: "string" },
	preset: { type: "string" },
	brightness: { type: "string" },
	contrast: { type: "string" },
	saturation: { type: "string" },
	highlights: { type: "string" },
	shadows: { type: "string" },
	blacks: { type: "string" },
	sharpen: { type: "string" },
	clarity: { type: "string" },
	temperature: { type: "string" },
	shape: { type: "string" },
	width: { type: "string" },
	height: { type: "string" },
	feather: { type: "string" },
	round: { type: "string" },
	invert: { type: "string" },
	intensity: { type: "string" },
	curve: { type: "string", multiple: true },
	set: { type: "string", multiple: true },
	mode: { type: "string" },
	overlap: { type: "string" },
	// caption generate (#1716)
	language: { type: "string" },
	"max-chars": { type: "string" },
	replace: { type: "boolean" },
	model: { type: "string" },
} as const;

export type EditValues = {
	[K in keyof typeof EDIT_FLAGS]?: (typeof EDIT_FLAGS)[K] extends {
		multiple: true;
	}
		? string[]
		: (typeof EDIT_FLAGS)[K]["type"] extends "boolean"
			? boolean
			: string;
};

export interface BuildContext {
	readonly doc: VideoDocument;
	readonly v: EditValues;
}

export interface BuiltEdit {
	readonly commands: readonly Command[];
	readonly warnings?: readonly string[];
}

export interface CommandSpec {
	/** `group verb`, the words after `capcut`. */
	readonly name: string;
	/** Ids of docs/capcut/feature-table.md rows this command serves. */
	readonly features: readonly string[];
	readonly summary: string;
	/** Flags, for `--help`. */
	readonly usage: string;
	/** Set while the codec cannot write the result into CapCut's fields: the row that maps it. */
	readonly needsMapping?: string;
	/** Missing for a command that does not go through core commands (`insert`, `asset add` write a new 조각 themselves). */
	build?(ctx: BuildContext): BuiltEdit;
}

/** An uppercase UUID (version 4 layout) made from a seed: CapCut's own id spelling, the same for the same seed. */
function uuidFrom(seed: string): string {
	const h = createHash("sha256").update(seed).digest("hex");
	const variant = ((Number.parseInt(h[16] as string, 16) & 0x3) | 0x8).toString(
		16,
	);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

function oneSegment(ctx: BuildContext): string {
	const refs = ctx.v.segment ?? [];
	if (refs.length !== 1) usage("give exactly one --segment <id>");
	return findSegment(ctx.doc, refs[0] as string).segment.id;
}

/**
 * The timeline time `--at` or `--to` gives, for a picture, text or sticker 조각 on the draft's frame grid, as CapCut keeps
 * it (frame-grid.ts); a sound is not held to it. The shift goes into the result's warnings.
 */
function onGrid(
	ctx: BuildContext,
	segmentId: string,
	flag: "at" | "to",
	warnings: string[],
): number {
	const us = need(ctx.v[flag], `--${flag}`, parseTime);
	if (findSegment(ctx.doc, segmentId).segment.kind === "audio") return us;
	const grid = snapToFrameGrid(us, ctx.doc.canvas.fps);
	if (grid !== us)
		warnings.push(
			`--${flag} ${us} us is not on the frame grid of the draft: written as ${grid} us (${shiftText(grid - us)})`,
		);
	return grid;
}

/** Whether any of the values was given. */
const anyGiven = (...values: unknown[]): boolean =>
	values.some((x) => x !== undefined);

/** Keeps only the props that were given; at least one is needed. */
function pick(
	entries: readonly (readonly [string, number | boolean | undefined])[],
	what: string,
): { [k: string]: number | boolean } {
	const out: { [k: string]: number | boolean } = {};
	for (const [k, x] of entries) if (x !== undefined) out[k] = x;
	if (Object.keys(out).length === 0) usage(`give at least one of ${what}`);
	return out;
}

/** An edit of one core command. */
const edit = (
	type: string,
	params: { readonly [k: string]: Json },
): BuiltEdit => ({ commands: [{ type, params }] });

/** An edit that sets `props` on a 조각. */
const setOn = (
	type: string,
	segment_id: string,
	props: { readonly [k: string]: Json },
): BuiltEdit => edit(type, { segment_id, props });

/** `adjust set` flags and the core 조정 each one sets. */
const ADJUST_FLAGS = [
	["brightness", "brightness"],
	["contrast", "contrast"],
	["saturation", "saturation"],
	["highlights", "highlights"],
	["shadows", "shadows"],
	["blacks", "blacks"],
	["sharpen", "sharpen"],
	["clarity", "clarity"],
	["temperature", "temperature"],
] as const;

/** The type (`filter` or `lut`) of the 조각's colour lookup entry, read from the CapCut entries it carries. */
function lookupType(doc: VideoDocument, segmentId: string): string | undefined {
	const seg = findSegment(doc, segmentId).segment;
	const entries = (seg.capcut as { owned_entries?: unknown } | undefined)
		?.owned_entries;
	if (!Array.isArray(entries)) return undefined;
	for (const e of entries) {
		const o = e as { list?: unknown; value?: { type?: unknown } };
		if (
			o.list === "effects" &&
			(o.value?.type === "filter" || o.value?.type === "lut")
		)
			return o.value.type;
	}
	return undefined;
}

/** `filter set` and `lut set`: the strength of the 조각's lookup, or off. Which table it is stays CapCut's choice. */
function lookupBuild(ctx: BuildContext, want: "filter" | "lut"): BuiltEdit {
	const { v } = ctx;
	const id = oneSegment(ctx);
	if (v.off && v.intensity !== undefined) usage("--off takes no other flag");
	if (!v.off && v.intensity === undefined) usage("give --intensity or --off");
	const have = lookupType(ctx.doc, id);
	if (have !== undefined && have !== want)
		usage(`this 조각's colour lookup is a ${have}: use \`capcut ${have} set\``);
	const props: { [k: string]: number | null } = v.off
		? { lut: null }
		: { lut_intensity: need(v.intensity, "--intensity", parseFraction) };
	return setOn("segment.set_lut", id, props);
}

/** `--prop` of the keyframe commands -> core keyframe columns. `scale` keeps the ratio like CapCut's: both scales. */
const KEYFRAME_PROP: { readonly [flag: string]: readonly string[] } = {
	x: ["x"],
	y: ["y"],
	scale: ["scale_x", "scale_y"],
	rotation: ["rotation"],
	opacity: ["opacity"],
};
/** Curves CapCut can hold (a hold step has no CapCut curve). */
const EASES = EASING_PRESET_NAMES.filter((n) => n !== "hold");
const EASE_HELP = EASES.join("|");

/** Convert native source-axis points to the core command's target-axis positions. */
function speedPoints(input: string): { x: number; speed: number }[] {
	const points = input.split(",").map((part) => {
		const [x, speed, ...rest] = part.trim().split(":");
		if (x === undefined || speed === undefined || rest.length > 0)
			usage(
				`--points takes x:speed items. CapCut curves have fixed easing, got "${part}"`,
			);
		return { x: parseNumber(x, "--points"), y: parseSpeed(speed, "--points") };
	});
	if (!validSpeedPoints(points))
		usage(
			"--points needs 2 or more strictly rising source positions, from x=0 to x=1, with valid speeds",
		);
	const knots = targetKnots(points);
	return points.map(({ y }, i) => ({ x: knots[i] as number, speed: y }));
}

function keyframeProps(flag: string): readonly string[] {
	const props = KEYFRAME_PROP[flag];
	if (!props)
		usage(`--prop must be one of ${Object.keys(KEYFRAME_PROP).join(", ")}`);
	return props;
}

/** `--prop` and `--at` of a keyframe command: the core columns of the property, and the time. */
function keyframeAt(v: EditValues): {
	props: readonly string[];
	at_us: number;
} {
	return {
		props: keyframeProps(required(v.prop, "--prop")),
		at_us: need(v.at, "--at", parseTime),
	};
}

/** An edit of one keyframe command on each of the columns. */
const onColumns = (
	props: readonly string[],
	type: string,
	segment_id: string,
	rest: { readonly [k: string]: Json },
): BuiltEdit => ({
	commands: props.map((prop) => ({
		type,
		params: { segment_id, prop, ...rest },
	})),
});

function parseBezier(input: string): [number, number, number, number] {
	const parts = input.split(",").map((p) => Number(p.trim()));
	if (
		parts.length !== 4 ||
		parts.some((n) => !Number.isFinite(n)) ||
		(parts[0] as number) < 0 ||
		(parts[0] as number) > 1 ||
		(parts[2] as number) < 0 ||
		(parts[2] as number) > 1
	)
		usage("--bezier is x1,y1,x2,y2 with x1 and x2 in 0..1");
	return parts as [number, number, number, number];
}

/** The curve a `--ease` names (with `--bezier` for custom). */
function easeOf(
	ease: string,
	bezier: string | undefined,
): { interp: string; bezier?: readonly number[] } {
	if (ease === "custom") {
		if (bezier === undefined) usage("--ease custom needs --bezier x1,y1,x2,y2");
		return { interp: "bezier", bezier: parseBezier(bezier) };
	}
	if (bezier !== undefined) usage("--bezier goes with --ease custom");
	if (!(EASES as readonly string[]).includes(ease))
		usage(`--ease must be one of ${EASES.join(", ")} or custom`);
	return EASING_PRESETS[ease as keyof typeof EASING_PRESETS];
}

/**
 * What `--x` and `--y` mean in the help of every command that takes a position (#1507). The unit is the same everywhere:
 * half canvas widths and heights from the canvas centre, x + to the right. Only the direction of y differs.
 * - `text add`, `caption add`, `sticker add` take CapCut's value, y + up: it goes into `clip.transform` as given
 *   (text-commands.ts -> add.ts `spec.at` -> new-entries.ts `overlayClip`) and picture.ts turns it into the core's.
 * - `segment transform` and `keyframe add --prop y` take the core's value, y + down (planner/visual.ts draws
 *   `cy = (y + 1) / 2 * height`); picture.ts and motion.ts write its negative into CapCut's fields.
 * The field map `docs/capcut/field-map.md` owns the mapping; these two strings only say it in the help.
 */
const TEXT_STYLE_USAGE =
	"--segment <id> [--size <n>] [--color #RRGGBB] [--align left|center|right] [--italic on|off] [--underline on|off] [--outline-color #RRGGBB|none] [--outline-width <n>] [--background #RRGGBB|none] [--background-opacity <0-1>] [--shadow #RRGGBB|none] [--letter-spacing <n>] [--line-spacing <n>] [--text-opacity <0-1>]";
const LOCAL_SOUND_USAGE =
	"--file <audio file> --at <time> [--duration <time> | --range <in>-<out>] [--track new|<id>] [--copy] [--name <name>]";
const CAPCUT_POSITION =
	"CapCut's value, half canvas widths and heights from the canvas centre: x + right, y + UP (0.5 is the upper half). segment transform and keyframe add take y + DOWN";
const FISHCUT_POSITION =
	"Fishcut's value, half canvas widths and heights from the canvas centre: x + right, y + DOWN (-0.5 is the upper half). text add, caption add and sticker add take y + UP";

export const COMMANDS: readonly CommandSpec[] = [
	{
		name: "insert",
		features: ["generated-clip"],
		summary:
			"put a picture clip on a video track: a file, or a HyperFrames or three.js composition rendered on the spot (alpha kept as ProRes 4444); the clip is copied into the draft",
		usage:
			"(--clip <file> | --hf <composition dir> | --three <composition dir> [--opaque]) --at <time> [--duration <time> | --range <in>-<out>] [--track new|<id>] [--alpha-format mov|webm]",
	},
	{
		name: "text add",
		features: ["text-basic"],
		summary:
			"a new text 조각 (a text track of its own by default) with CapCut's default look; size is CapCut's size unit",
		usage: `--text <words> --at <time> --duration <time> [--track new|<id>] [--size <n>] [--color #RRGGBB] [--x <n>] [--y <n>] [--font <file>]  (x, y: ${CAPCUT_POSITION}; default x 0, y 0.5)`,
	},
	{
		name: "text style",
		features: ["text-basic"],
		summary:
			"the look of one text 조각 in CapCut's units: size, colour, alignment, italic, underline, outline, box, shadow, spacing",
		usage: TEXT_STYLE_USAGE,
	},
	{
		name: "text font",
		features: ["text-font"],
		summary:
			"the font of one text 조각: a font file (CapCut's bundle or container fonts, the cache, or a system font)",
		usage: "--segment <id> --font <file>",
	},
	{
		name: "text effect",
		features: ["text-effect"],
		summary:
			"a CapCut inline text effect on one text 조각; the native effectStyle is written while its cache bundle is not rendered",
		usage: "--segment <id> (--resource <id> --path <cache path> | --off)",
		build: (ctx) => {
			const resource = ctx.v.resource;
			if ((resource === undefined) === !ctx.v.off)
				usage("give --resource <id> or --off");
			const segment_id = oneSegment(ctx);
			if (ctx.v.off)
				return edit("text.set_effect", { segment_id, effect: null });
			const path = required(ctx.v.path, "--path");
			if (!path.startsWith("/"))
				usage("--path must be an absolute CapCut cache path");
			return edit("text.set_effect", {
				segment_id,
				effect: { id: resource as string, path },
			});
		},
	},
	{
		name: "text combo",
		features: ["text-templates"],
		summary:
			"a CapCut text combination bundle on one text or caption 조각; the native combination look is not rendered yet",
		usage: "--segment <id> (--resource <id> | --off)",
		needsMapping:
			"goal capcut-render row 15 (#1559): the 9.8.0 text-template writer needs a native donor mapping",
		build: (ctx) => {
			const resource = ctx.v.resource;
			if ((resource === undefined) === !ctx.v.off)
				usage("give --resource <id> or --off");
			oneSegment(ctx);
			throw capcutFailure(
				"needs_mapping",
				"text combo: the native combination fields are preserved and classified, but a writer mapping is not proven yet",
			);
		},
	},
	{
		name: "caption add",
		features: ["caption"],
		summary:
			"a new caption 조각 (CapCut's caption look: a box behind the words, low on the picture)",
		usage: `--text <words> --at <time> --duration <time> [--track new|<id>] [--size <n>] [--color #RRGGBB] [--x <n>] [--y <n>] [--font <file>]  (x, y: ${CAPCUT_POSITION}; default x 0, y -0.73)`,
	},
	{
		name: "caption style",
		features: ["caption"],
		summary: "the look of one caption 조각 (the same flags as text style)",
		usage: TEXT_STYLE_USAGE,
	},
	{
		name: "caption generate",
		features: ["caption"],
		summary:
			"자동 자막: the daemon hears the recorded sound the draft plays (--track: only those tracks, joined by commas) and puts what is said in as CapCut captions; one write, one history entry. --replace first deletes the captions on every 자막 track, or with --track only those on the 자막 track this run writes to (that is the first one, so two speakers whose lines do not overlap share it: give --replace to the first run only). --max-chars 1: one caption per heard word. No --dry-run",
		usage:
			"[--track <id|@N>[,<id|@N>...]] [--language ko|en] [--model <id>] [--max-chars <n>] [--replace] [--size <n>] [--color #RRGGBB] [--outline-color #RRGGBB --outline-width <n>] [--x <n>] [--y <n>]",
	},
	{
		name: "sticker add",
		features: ["sticker"],
		summary:
			"a new sticker 조각 from an image file (copied into the draft's Resources/fishcut-stickers)",
		usage: `--image <png|webp|jpg> --at <time> --duration <time> [--track new|<id>] [--x <n>] [--y <n>]  (x, y: ${CAPCUT_POSITION}; default x 0, y 0)`,
	},
	{
		name: "asset add",
		features: [
			"media-video",
			"media-photo",
			"audio-media",
			"audio-record",
			"audio-extract",
			"audio-tts",
		],
		summary:
			"put a file of yours on the timeline as CapCut imports it: a video, a picture, a sound, the sound of a video (--extract), a recording or a speech file made elsewhere (no speech is made here)",
		usage:
			"(--video | --photo | --audio | --extract | --record | --speech) <file> --at <time> [--duration <time> | --range <in>-<out>] [--track new|<id>] [--copy] [--name <name>]  (the draft keeps the file's path; --copy puts a copy in the draft; --record and --speech are always copied)",
	},
	{
		name: "music add",
		features: ["music"],
		summary:
			"put a local music file on an audio track as CapCut's music entry type (nothing is fetched from CapCut's library)",
		usage: LOCAL_SOUND_USAGE,
	},
	{
		name: "sfx add",
		features: ["sound-effect"],
		summary:
			"put a local sound-effect file on an audio track as CapCut's sound entry type (nothing is fetched from CapCut's library)",
		usage: LOCAL_SOUND_USAGE,
	},
	{
		name: "beats set",
		features: ["beats"],
		summary:
			"turn CapCut's automatic beat marks of an audio 조각 on or off (the marks draw nothing)",
		usage: "--segment <id> --ai on|off",
	},
	{
		name: "canvas set",
		features: ["canvas-ratio"],
		summary: "canvas size and frame rate",
		usage: "--size WxH | --fps N (either or both)",
		build: ({ v }) => {
			const params: { [k: string]: number } = {};
			if (v.size !== undefined) {
				const [width, height] = parseSize(v.size, "--size");
				params.width = width;
				params.height = height;
			}
			if (v.fps !== undefined) {
				const [num, den] = parseFps(v.fps, "--fps");
				params.fps_num = num;
				params.fps_den = den;
			}
			if (Object.keys(params).length === 0)
				usage("give --size WIDTHxHEIGHT, --fps N, or both");
			return { commands: [{ type: "canvas.set", params }] };
		},
	},
	{
		name: "segment split",
		features: ["timing"],
		summary: "cut a 조각 in two at a timeline time",
		usage: "--segment <id> --at <time>",
		build: (ctx) => {
			const segment_id = oneSegment(ctx);
			const warnings: string[] = [];
			const at_us = onGrid(ctx, segment_id, "at", warnings);
			return {
				warnings,
				// the right half gets a CapCut-style id of its own (the same one every time for the same cut), so no
				// id table has to be written next to the draft
				...edit("segment.split", {
					segment_id,
					at_us,
					new_id: uuidFrom(`split|${segment_id}|${at_us}`),
				}),
			};
		},
	},
	{
		name: "segment freeze",
		features: ["freeze"],
		summary:
			"one frame of a video 조각 as a still, as CapCut's 정지 프레임 does it: the 조각 is cut at --at, the still goes into the gap, and what follows on the track moves later by the still's length",
		usage:
			"--segment <id> [--at <time>] --duration <time>  (--at is a timeline time inside the 조각, default its start)",
	},
	{
		name: "segment trim",
		features: ["timing"],
		summary: "move the start or the end edge of a 조각 to a timeline time",
		usage: "--segment <id> --edge start|end --to <time>",
		build: (ctx) => {
			const edge = required(ctx.v.edge, "--edge");
			if (edge !== "start" && edge !== "end")
				usage(`--edge is start or end, not "${edge}"`);
			const segment_id = oneSegment(ctx);
			const warnings: string[] = [];
			return {
				warnings,
				...edit("segment.trim", {
					segment_id,
					edge,
					to_us: onGrid(ctx, segment_id, "to", warnings),
				}),
			};
		},
	},
	{
		name: "segment move",
		features: ["timing"],
		summary: "move a 조각 to a new start time on its track",
		usage: "--segment <id> --at <time>",
		build: (ctx) => {
			const segment_id = oneSegment(ctx);
			const warnings: string[] = [];
			return {
				warnings,
				...edit("segment.move", {
					segment_id,
					at_us: onGrid(ctx, segment_id, "at", warnings),
				}),
			};
		},
	},
	{
		name: "segment delete",
		features: ["timing"],
		summary:
			"delete one or more 조각 (the main track's magnet closes the gap; a main 조각 takes its 딸린 조각 along)",
		usage: "--segment <id> [--segment <id> ...]",
		build: ({ doc, v }) => {
			const refs = v.segment ?? [];
			if (refs.length === 0) usage("give at least one --segment <id>");
			const ids = [...new Set(refs.map((r) => findSegment(doc, r).segment.id))];
			// a main 조각 takes its 딸린 조각 along, so a named one of those is not deleted twice (#1626)
			return {
				commands: withoutDependents(doc, ids).map((segment_id) => ({
					type: "segment.delete",
					params: { segment_id },
				})),
			};
		},
	},
	{
		name: "segment speed",
		features: ["speed-constant"],
		summary:
			"constant playback speed of a video or audio 조각 (the length follows)",
		usage: "--segment <id> --speed <factor, 0.1 to 100, like 2 or 0.5x>",
		build: (ctx) => {
			const segment_id = oneSegment(ctx);
			const speed = need(ctx.v.speed, "--speed", parseSpeed);
			const commands: Command[] = [
				{ type: "segment.set_speed", params: { segment_id, speed } },
			];
			// the length is source / speed, which is rarely whole frames: the 조각 ends on the frame grid just before
			// that (the part of the source it plays shortens to match, so the speed is exactly what was asked)
			const warnings: string[] = [];
			const { segment: seg } = findSegment(ctx.doc, segment_id);
			if (seg.kind !== "audio" && seg.source) {
				const fps = ctx.doc.canvas.fps;
				const raw = Math.max(
					1,
					Math.round((seg.source.out_us - seg.source.in_us) / speed),
				);
				const grid = Math.max(
					snapToFrameGrid(1e6 / (fps.num / fps.den), fps),
					floorToFrameGrid(raw, fps),
				);
				if (grid < raw) {
					commands.push({
						type: "segment.trim",
						params: { segment_id, edge: "end", to_us: seg.at_us + grid },
					});
					warnings.push(
						`the length ${raw} us at ${speed}x is not on the frame grid of the draft: the 조각 ends ${seg.at_us + grid} us (${shiftText(grid - raw)}), and the file part it plays is ${Math.round(grid * speed)} us`,
					);
				}
			}
			return { commands, warnings };
		},
	},
	{
		name: "segment speed-curve",
		features: ["speed-curve"],
		summary:
			"set a CapCut speed curve using source positions from 0 to 1 and fixed easing; --off removes it",
		usage: "--segment <id> (--points <0:speed,...,1:speed> | --off)",
		build: (ctx) => {
			const segment = findSegment(ctx.doc, oneSegment(ctx)).segment;
			if (hasUnmappedSpeed(ctx.doc, segment))
				throw failure(
					"needs_mapping",
					"this 조각 has an unrecognized CapCut speed curve",
					{
						next: ["capcut", "show"],
					},
				);
			if (ctx.v.off && ctx.v.points !== undefined)
				usage("give --points or --off, not both");
			return edit("segment.set_speed_curve", {
				segment_id: segment.id,
				...(ctx.v.off
					? { points: null }
					: {
							points: speedPoints(required(ctx.v.points, "--points")),
							bezier: [...NATIVE_SPEED_BEZIER],
							snap_to_frame: true,
						}),
			});
		},
	},
	{
		name: "segment reverse",
		features: ["reverse"],
		summary:
			"거꾸로 재생 of a silent 1x video; generate the full reverse file or use a local copy",
		usage: "--segment <id> [--file <whole-source reversed H.264 MP4>]",
	},
	{
		name: "compound make",
		features: ["compound"],
		summary: "복합 조각: put the given 조각 into one compound 조각",
		usage: "--segment <id> [--segment <id> ...]",
		needsMapping: `goal capcut-render row 45: ${COMPOUND_UNMAPPED} (표본 대기, docs/capcut/field-map.md)`,
		build: (ctx) => {
			const refs = ctx.v.segment ?? [];
			if (refs.length === 0) usage("give one or more --segment <id>");
			for (const ref of refs) findSegment(ctx.doc, ref);
			// the core reads and draws a compound 조각 (a nested timeline, #1368), but has no command that makes one, and the
			// writer cannot write a new one before a 9.8.0 sample: nothing to run yet
			throw capcutFailure(
				"needs_mapping",
				`compound make: this edit is not mapped to CapCut's draft fields yet (goal capcut-render row 45: ${COMPOUND_UNMAPPED}). Nothing was written`,
			);
		},
	},
	{
		name: "audio volume",
		features: ["audio-volume"],
		summary: "volume of a video or audio 조각",
		usage:
			"--segment <id> --volume <0.5 | 50% | -6db>  (a value that starts with - needs =, as --volume=-6db)",
		build: (ctx) =>
			setOn("segment.set_audio", oneSegment(ctx), {
				volume: need(ctx.v.volume, "--volume", parseVolume),
			}),
	},
	{
		name: "audio fade",
		features: ["audio-fade"],
		summary:
			"fade-in and fade-out lengths of a video or audio 조각 (0s removes a fade)",
		usage:
			"--segment <id> [--fade-in <time>] [--fade-out <time>]  (give at least one)",
		build: (ctx) =>
			setOn(
				"segment.set_audio",
				oneSegment(ctx),
				pick(
					[
						["fade_in_us", opt(ctx.v["fade-in"], "--fade-in", parseTime)],
						["fade_out_us", opt(ctx.v["fade-out"], "--fade-out", parseTime)],
					],
					"--fade-in, --fade-out",
				),
			),
	},
	{
		name: "audio speed",
		features: ["audio-speed"],
		summary:
			"playback speed of a video or audio 조각 (the length follows); the pitch is kept unless --keep-pitch off",
		usage:
			"--segment <id> --speed <factor, 0.1 to 100, like 2 or 0.5x> [--keep-pitch on|off]",
		build: (ctx) => {
			const keep = opt(ctx.v["keep-pitch"], "--keep-pitch", parseOnOff);
			return edit("segment.set_speed", {
				segment_id: oneSegment(ctx),
				speed: need(ctx.v.speed, "--speed", parseSpeed),
				...(keep === undefined ? {} : { keep_pitch: keep }),
			});
		},
	},
	{
		name: "audio pitch",
		features: ["audio-pitch"],
		summary:
			"whether the pitch follows the speed (CapCut is_tone_modify); on = the pitch changes with the speed, off = it stays",
		usage: "--segment <id> --follow-speed <on|off>",
		build: (ctx) =>
			edit("segment.set_speed", {
				segment_id: oneSegment(ctx),
				keep_pitch: !need(ctx.v["follow-speed"], "--follow-speed", parseOnOff),
			}),
	},
	{
		name: "audio pan",
		features: ["audio-pan"],
		summary:
			"left-right balance of a stereo sound, -1 left to 1 right (CapCut audio_pannings)",
		usage:
			"--segment <id> --pan <-1 to 1>  (a value that starts with - needs =, as --pan=-0.5)",
		build: (ctx) =>
			setOn("segment.set_audio", oneSegment(ctx), {
				pan: need(ctx.v.pan, "--pan", parseNumber),
			}),
	},
	{
		name: "audio normalize",
		features: ["audio-loudness"],
		summary:
			"bring the loudness of a video or audio 조각 to a target (LUFS); --off turns it off",
		usage:
			"--segment <id> [--target <LUFS, -23 when not given>] [--measured <LUFS of the sound>] | --off  (a value that starts with - needs =, as --target=-14)",
		build: (ctx) => {
			if (ctx.v.off)
				return setOn("segment.set_audio", oneSegment(ctx), {
					loudness_target_lufs: null,
				});
			const target = opt(ctx.v.target, "--target", parseNumber) ?? -23;
			const measured = opt(ctx.v.measured, "--measured", parseNumber);
			return {
				...setOn("segment.set_audio", oneSegment(ctx), {
					loudness_target_lufs: target,
					...(measured === undefined ? {} : { loudness_source_lufs: measured }),
				}),
				warnings:
					measured === undefined
						? [
								"no --measured: the export measures the sound itself unless CapCut already stored its loudness",
							]
						: [],
			};
		},
	},
	{
		name: "text set",
		features: ["text-basic"],
		summary: "the words of a text 조각 (styles keep their ranges)",
		usage: "--segment <id> --text <words>",
		build: (ctx) =>
			edit("text.set_content", {
				segment_id: oneSegment(ctx),
				text: required(ctx.v.text, "--text"),
			}),
	},
	{
		name: "cover set",
		features: ["cover"],
		summary:
			"the draft's cover picture (draft_cover.jpg, what CapCut shows in its project list): a picture file, or a frame of a video 조각; draws nothing in the video",
		usage:
			"(--image <picture file> | --segment <id> [--at <time>])  (the frame is cut from the 조각's source file at a timeline time inside it, default its start)",
	},
	{
		name: "filter-track add",
		features: ["adjustment-layer"],
		summary:
			"an adjustment layer: a CapCut filter from this Mac's CapCut cache over everything under it, on a new filter track",
		usage:
			"--resource <filter id> --at <time> --duration <time> [--intensity <0..1 | 0..100%>] [--name <name>]  (the id is a folder of Cache/effect in CapCut's User Data; nothing is downloaded)",
	},
	{
		name: "track order",
		features: ["overlay-order"],
		summary:
			"move a picture track over or under the others (picture in picture, overlays): CapCut draws by track order",
		usage:
			"--track <id|@N> (--top | --bottom | --above <id|@N> | --below <id|@N>)  (picture tracks only; the main track stays at the bottom)",
		build: ({ doc, v }) => {
			const given = [v.top, v.bottom, v.above, v.below].filter(
				(x) => x !== undefined && x !== false,
			);
			if (given.length !== 1)
				usage("give exactly one of --top, --bottom, --above, --below");
			const track = findTrack(doc, required(v.track, "--track"));
			const pictureTrack = (t: (typeof doc.tracks)[number]) =>
				t.type === "visual" &&
				t.main === undefined &&
				t.segments.length > 0 &&
				t.segments.every((s) => s.kind === "video" || s.kind === "image");
			if (!pictureTrack(track))
				usage(
					`track ${track.id} is not a movable picture track (the main track, text, sticker and filter tracks keep their place)`,
				);
			const picture = doc.tracks
				.filter(pictureTrack)
				.sort(
					(a, b) =>
						(a.layer ?? 0) - (b.layer ?? 0) ||
						doc.tracks.indexOf(a) - doc.tracks.indexOf(b),
				);
			const layers = picture.map((t) => t.layer ?? 0);
			const rest = picture.filter((t) => t.id !== track.id);
			let at: number;
			if (v.top) at = rest.length;
			else if (v.bottom) at = 0;
			else {
				const ref = findTrack(
					doc,
					(v.above ?? v.below) as string,
					v.above !== undefined ? "--above" : "--below",
				);
				if (ref.id === track.id)
					usage("--above and --below name another track");
				const k = rest.findIndex((t) => t.id === ref.id);
				if (k < 0) usage(`track ${ref.id} is not a movable picture track`);
				at = v.above !== undefined ? k + 1 : k;
			}
			const order = [...rest.slice(0, at), track, ...rest.slice(at)];
			const commands: Command[] = [];
			order.forEach((t, k) => {
				if (t.layer !== layers[k])
					commands.push({
						type: "track.set_layer",
						params: { track_id: t.id, layer: layers[k] as number },
					});
			});
			// already in that place: a command that changes nothing (the engine reports "nothing to change")
			if (commands.length === 0)
				commands.push({
					type: "track.set_layer",
					params: { track_id: track.id, layer: track.layer ?? 0 },
				});
			return { commands };
		},
	},
	{
		name: "track set",
		features: ["main-track"],
		summary: "name of a track, the main-track mark and its magnet",
		usage:
			"--track <id|@N> [--name <name>] [--main | --no-main] [--magnet on|off]",
		// the name and the main track's magnet (config.maintrack_adsorb) are CapCut fields; moving or removing the main
		// mark is not (CapCut's main track is the first video track), so that edit reaches only fishcut.json and the
		// engine refuses it
		build: ({ doc, v }) => {
			const track = findTrack(doc, required(v.track, "--track"));
			if (v.main === true && v["no-main"] === true)
				usage("give --main or --no-main, not both");
			const commands: Command[] = [];
			if (v.name !== undefined)
				commands.push({
					type: "track.set",
					params: { track_id: track.id, name: v.name },
				});
			if (v.main === true || v.magnet !== undefined) {
				const magnet = opt(v.magnet, "--magnet", parseOnOff);
				if (v.main !== true && track.main === undefined)
					usage("--magnet needs a main track: add --main");
				commands.push({
					type: "track.set_main",
					params: {
						track_id: track.id,
						...(magnet === undefined ? {} : { magnet }),
					},
				});
			}
			if (v["no-main"] === true) {
				if (track.main === undefined)
					usage(`track ${track.id} is not the main track`);
				commands.push({ type: "track.set_main", params: { track_id: null } });
			}
			if (commands.length === 0)
				usage("give --name, --main, --no-main or --magnet");
			return { commands };
		},
	},
	// ---- render bundle 1 (row 9): picture placement, crop, opacity and the main-track background fill
	{
		name: "segment transform",
		features: ["transform"],
		summary: "position, scale and rotation of a visual 조각",
		usage: `--segment <id> [--x N] [--y N] [--scale N] [--scale-x N] [--scale-y N] [--rotation DEG]  (x, y: ${FISHCUT_POSITION})`,
		build: (ctx) => {
			const { v } = ctx;
			if (v.scale !== undefined && (v["scale-x"] || v["scale-y"]))
				usage("give --scale, or --scale-x and --scale-y, not both");
			const scale = opt(v.scale, "--scale", parseNumber);
			const props = pick(
				[
					["x", opt(v.x, "--x", parseNumber)],
					["y", opt(v.y, "--y", parseNumber)],
					["scale_x", scale ?? opt(v["scale-x"], "--scale-x", parseNumber)],
					["scale_y", scale ?? opt(v["scale-y"], "--scale-y", parseNumber)],
					["rotation", opt(v.rotation, "--rotation", parseNumber)],
				],
				"--x, --y, --scale, --scale-x, --scale-y, --rotation",
			);
			return setOn("segment.set_transform", oneSegment(ctx), props);
		},
	},
	{
		name: "segment flip",
		features: ["transform"],
		summary: "mirror a visual 조각 left to right",
		usage: "--segment <id> --flip-x on|off",
		build: (ctx) =>
			setOn("segment.set_transform", oneSegment(ctx), {
				flip_x: need(ctx.v["flip-x"], "--flip-x", parseOnOff),
			}),
	},
	{
		name: "segment crop",
		features: ["crop"],
		summary:
			"crop the edges of a video or image 조각 (shares of its width and height)",
		usage:
			"--segment <id> [--crop-left F] [--crop-top F] [--crop-right F] [--crop-bottom F]  (F: 0.1 or 10%)",
		build: (ctx) => {
			const { v } = ctx;
			const props = pick(
				[
					["crop_left", opt(v["crop-left"], "--crop-left", parseFraction)],
					["crop_top", opt(v["crop-top"], "--crop-top", parseFraction)],
					["crop_right", opt(v["crop-right"], "--crop-right", parseFraction)],
					[
						"crop_bottom",
						opt(v["crop-bottom"], "--crop-bottom", parseFraction),
					],
				],
				"--crop-left, --crop-top, --crop-right, --crop-bottom",
			);
			return setOn("segment.set_crop", oneSegment(ctx), props);
		},
	},
	{
		name: "segment opacity",
		features: ["opacity"],
		summary: "opacity of a visual 조각",
		usage: "--segment <id> --opacity <0..1 | 0..100%>",
		build: (ctx) =>
			setOn("segment.set_transform", oneSegment(ctx), {
				opacity: need(ctx.v.opacity, "--opacity", parseFraction),
			}),
	},
	{
		name: "adjust set",
		features: ["adjust"],
		summary:
			"colour adjustments of a video or image 조각 (CapCut's Adjust sliders, -1 to 1; sharpen 0 to 1)",
		usage:
			"--segment <id> [--brightness N] [--contrast N] [--saturation N] [--highlights N] [--shadows N] [--blacks N] [--sharpen N] [--clarity N] [--temperature N]  (N: 0.3 or 30%; a negative value needs =, as --brightness=-0.2)",
		build: (ctx) => {
			const { v } = ctx;
			const props = pick(
				ADJUST_FLAGS.map(
					([flag, prop]) =>
						[prop, opt(v[flag], `--${flag}`, parseFraction)] as const,
				),
				ADJUST_FLAGS.map(([flag]) => `--${flag}`).join(", "),
			);
			return setOn("segment.set_adjust", oneSegment(ctx), props);
		},
	},
	{
		name: "adjust hsl",
		features: ["hsl"],
		summary:
			"hue, saturation and lightness of one colour band of a video or image 조각 (CapCut's HSL panel keeps one band per 조각)",
		usage:
			"--segment <id> [--color red|orange|yellow|green|cyan|blue|purple|magenta] [--hue N] [--saturation N] [--lightness N]  (N: -1 to 1, or -100% to 100%; a negative value needs =, as --hue=-0.3; --off clears)",
		build: (ctx) => {
			const { v } = ctx;
			const id = oneSegment(ctx);
			if (v.off) {
				if (anyGiven(v.color, v.hue, v.saturation, v.lightness))
					usage("--off takes no other flag");
				return setOn("segment.set_hsl", id, {
					hsl_color: null,
					hsl_hue: null,
					hsl_saturation: null,
					hsl_lightness: null,
				});
			}
			if (
				v.color !== undefined &&
				!HSL_COLORS.includes(v.color as (typeof HSL_COLORS)[number])
			)
				usage(`--color is one of ${HSL_COLORS.join(", ")}, not "${v.color}"`);
			const props: { [k: string]: number | boolean | string | null } = pick(
				[
					["hsl_hue", opt(v.hue, "--hue", parseFraction)],
					["hsl_saturation", opt(v.saturation, "--saturation", parseFraction)],
					["hsl_lightness", opt(v.lightness, "--lightness", parseFraction)],
				],
				"--hue, --saturation, --lightness",
			);
			if (v.color !== undefined) props.hsl_color = v.color;
			// a value of 0 is the same as none: take the field off so the draft keeps its zero
			for (const k of ["hsl_hue", "hsl_saturation", "hsl_lightness"])
				if (props[k] === 0) props[k] = null;
			return setOn("segment.set_hsl", id, props);
		},
	},
	{
		name: "adjust curves",
		features: ["color-curves"],
		summary:
			"colour curves (luma, red, green, blue) of a video or image 조각, each a Bezier chain of x,y pairs",
		usage:
			'--segment <id> (--curve y|r|g|b="x,y x,y x,y x,y" ... | --off)  (3n+1 pairs, anchor handle handle anchor ..., all 0..1, x rising)',
		build: (ctx) => {
			const { v } = ctx;
			const id = oneSegment(ctx);
			const given = v.curve ?? [];
			if (v.off) {
				if (given.length > 0) usage("--off takes no --curve");
				return setOn(
					"segment.set_curves",
					id,
					Object.fromEntries(CURVE_CHANNELS.map((c) => [`curve_${c}`, null])),
				);
			}
			if (given.length === 0) usage("give at least one --curve or --off");
			const props: { [k: string]: string } = {};
			for (const g of given) {
				const at = g.indexOf("=");
				const channel = at < 0 ? "" : g.slice(0, at);
				const text = at < 0 ? "" : g.slice(at + 1);
				if (!(CURVE_CHANNELS as readonly string[]).includes(channel))
					usage(
						`--curve is <${CURVE_CHANNELS.join("|")}>="x,y ...", not "${g}"`,
					);
				if (!parseCurvePoints(text))
					usage(
						`--curve ${channel}: "${text}" is not a Bezier chain (3n+1 "x,y" pairs, at least 4, x rising along the anchors)`,
					);
				props[`curve_${channel}`] = text.trim().replace(/\s+/g, " ");
			}
			return setOn("segment.set_curves", id, props);
		},
	},
	{
		name: "adjust wheels",
		features: ["color-wheels"],
		summary:
			"colour wheels of a video or image 조각: primary (lift, gamma, gain, offset) and log (shadow, midtone, highlight, offset)",
		usage:
			"--segment <id> (--set <name>=<value> ... | --off)  (names wheel_{lift,gamma,gain}_{y,r,g,b,s}, wheel_offset_{r,g,b,s}, log_{shadow,midtone,highlight,offset}_{r,g,b,s}: -1 to 1; log_range_down, log_range_up: 0 to 1; a negative value needs =, as --set wheel_gain_r=-0.3)",
		build: (ctx) => {
			const { v } = ctx;
			const id = oneSegment(ctx);
			const names = [
				...PRIMARY_WHEEL_PROPS,
				...LOG_WHEEL_PROPS,
				"log_range_down",
				"log_range_up",
			] as readonly string[];
			const given = v.set ?? [];
			if (v.off) {
				if (given.length > 0) usage("--off takes no --set");
				return setOn(
					"segment.set_wheels",
					id,
					Object.fromEntries(names.map((n) => [n, null])),
				);
			}
			if (given.length === 0) usage("give at least one --set or --off");
			const props: { [k: string]: number } = {};
			for (const g of given) {
				const at = g.indexOf("=");
				const name = at < 0 ? "" : g.slice(0, at);
				if (!names.includes(name))
					usage(`--set ${g}: "${name}" is not a wheel value (see --help)`);
				props[name] = parseFraction(g.slice(at + 1), `--set ${name}`);
			}
			return setOn("segment.set_wheels", id, props);
		},
	},
	{
		name: "blend set",
		features: ["blend"],
		summary: "blend mode of a video or image 조각 with what lies under it",
		usage: `--segment <id> (--mode ${BLEND_MODES.join("|")} | --off)  (--off or --mode normal takes the mode off)`,
		build: (ctx) => {
			const { v } = ctx;
			const id = oneSegment(ctx);
			if (v.off) {
				if (v.mode !== undefined) usage("--off takes no --mode");
				return setOn("segment.set_blend", id, { blend: null });
			}
			const mode = required(v.mode, "--mode");
			if (!(BLEND_MODES as readonly string[]).includes(mode))
				usage(`--mode is one of ${BLEND_MODES.join(", ")}, not "${mode}"`);
			if (mode !== "normal" && !isCapcutBlendMode(mode))
				usage(`--mode ${mode} has no CapCut mix mode resource in this version`);
			return setOn("segment.set_blend", id, {
				blend: mode === "normal" ? null : mode,
			});
		},
	},
	{
		name: "effect add",
		features: ["video-effect"],
		summary:
			"reuse a saved CapCut 9.8 video effect with its local cache bundle and verified defaults; Fishcut does not render the effect",
		usage:
			"--resource <id> --at <time> --duration <time> [--donor <draft>] [--track new|<id>] (the target draft supplies the saved effect by default)",
	},
	{
		name: "transition set",
		features: ["transition"],
		summary:
			"copy a saved CapCut transition onto the cut after a video, image or compound segment, or remove it; Fishcut preserves the entry but does not render the transition",
		usage:
			"--segment <left-segment-id> [--resource <id>] [--duration <time>] [--name <name>] [--overlap on|off] [--donor <draft>] | --off (the target or donor supplies the saved transition fields)",
	},
	{
		name: "mask set",
		features: ["mask"],
		summary:
			"move, resize, soften or invert the mask a video or image 조각 already has (a new mask needs its shape from CapCut's cache: add the first one in CapCut), or take it off",
		usage:
			"--segment <id> (--off | [--x N] [--y N] [--width F] [--height F] [--rotation DEG] [--feather F] [--round F] [--invert on|off])  (x, y: -1 left/top edge to 1 right/bottom edge of the picture itself, not the canvas, so y + DOWN)",
		build: (ctx) => {
			const { v } = ctx;
			if (v.off) {
				const { x, y, width, height, rotation, feather, round, invert } = v;
				if (anyGiven(x, y, width, height, rotation, feather, round, invert))
					usage("--off takes no other mask flag");
				return setOn("segment.set_mask", oneSegment(ctx), { mask: null });
			}
			const props = pick(
				[
					["mask_x", opt(v.x, "--x", parseNumber)],
					["mask_y", opt(v.y, "--y", parseNumber)],
					["mask_width", opt(v.width, "--width", parseFraction)],
					["mask_height", opt(v.height, "--height", parseFraction)],
					["mask_rotation", opt(v.rotation, "--rotation", parseNumber)],
					["mask_feather", opt(v.feather, "--feather", parseFraction)],
					["mask_round", opt(v.round, "--round", parseFraction)],
					["mask_invert", opt(v.invert, "--invert", parseOnOff)],
				],
				"--x, --y, --width, --height, --rotation, --feather, --round, --invert, --off",
			);
			return setOn("segment.set_mask", oneSegment(ctx), props);
		},
	},
	{
		name: "filter set",
		features: ["filter"],
		summary:
			"strength of the CapCut filter a video or image 조각 already has (a new filter needs its files from CapCut's cache: add the first one in CapCut), or take it off",
		usage: "--segment <id> (--off | --intensity <0..1 | 0..100%>)",
		build: (ctx) => lookupBuild(ctx, "filter"),
	},
	{
		name: "lut set",
		features: ["lut"],
		summary:
			"strength of the LUT a video or image 조각 already has (a new LUT needs its .cube from CapCut's cache: add the first one in CapCut), or take it off",
		usage: "--segment <id> (--off | --intensity <0..1 | 0..100%>)",
		build: (ctx) => lookupBuild(ctx, "lut"),
	},
	{
		name: "background set",
		features: ["background"],
		summary: "what fills the canvas behind a video or image 조각",
		usage:
			"--segment <id> (--color #RRGGBB | --blur <0..1> | --image <image asset id>)",
		build: (ctx) => {
			const { v } = ctx;
			const given = [v.color, v.blur, v.image].filter((x) => x !== undefined);
			if (given.length !== 1)
				usage("give exactly one of --color, --blur, --image");
			const props: { [k: string]: string | number } = v.color
				? { backdrop: "color", backdrop_color: v.color }
				: v.blur !== undefined
					? { backdrop: "blur", backdrop_blur: parseFraction(v.blur, "--blur") }
					: { backdrop: "image", backdrop_asset: v.image as string };
			return setOn("segment.set_backdrop", oneSegment(ctx), props);
		},
	},
	{
		name: "chroma set",
		features: ["chroma"],
		summary:
			"remove a colour from a video or image 조각, or change the strength and edge softness of an existing key",
		usage:
			"--segment <id> (--off | --color #RRGGBB [--intensity <0..1 | 0..100%>] [--edge <0..1 | 0..100%>])",
		build: (ctx) => {
			const id = oneSegment(ctx);
			const { v } = ctx;
			if (v.off) {
				if (anyGiven(v.color, v.intensity, v.edge))
					usage("--off takes no --color, --intensity or --edge");
				return setOn("segment.set_chroma_key", id, {
					chroma_color: null,
					chroma_strength: null,
					chroma_edge: null,
				});
			}
			if (!anyGiven(v.color, v.intensity, v.edge))
				usage("give --color, --intensity or --edge, or --off");
			const current = findSegment(ctx.doc, id).segment.props;
			if (v.color === undefined && typeof current.chroma_color !== "string")
				usage("--color is required when the 조각 has no chroma key");
			return setOn(
				"segment.set_chroma_key",
				id,
				defined({
					chroma_color: v.color,
					chroma_strength: opt(v.intensity, "--intensity", parseFraction),
					chroma_edge: opt(v.edge, "--edge", parseFraction),
				}),
			);
		},
	},
	// ---- render bundle 4 (row 12): keyframes of a picture 조각's placement
	{
		name: "keyframe add",
		features: ["keyframe"],
		summary:
			"add a keyframe to the position, scale, rotation or opacity of a video or image 조각, or replace the one at that time (--at is the time from the 조각's start)",
		usage: `--segment <id> --prop ${Object.keys(KEYFRAME_PROP).join("|")} --at <time> --value N [--ease ${EASE_HELP}]  (--prop x, y: --value is ${FISHCUT_POSITION})`,
		build: (ctx) => {
			const { v } = ctx;
			const { props, at_us } = keyframeAt(v);
			const value = need(
				v.value,
				"--value",
				v.prop === "opacity" ? parseFraction : parseNumber,
			);
			const curve = v.ease === undefined ? undefined : easeOf(v.ease, v.bezier);
			return onColumns(props, "keyframe.set", oneSegment(ctx), {
				at_us,
				value,
				...(curve ? { interp: curve.interp } : {}),
				...(curve?.bezier ? { bezier: [...curve.bezier] } : {}),
			});
		},
	},
	{
		name: "keyframe delete",
		features: ["keyframe"],
		summary:
			"remove the keyframe of a property at a time from the 조각's start",
		usage: `--segment <id> --prop ${Object.keys(KEYFRAME_PROP).join("|")} --at <time>`,
		build: (ctx) => {
			const { props, at_us } = keyframeAt(ctx.v);
			return onColumns(props, "keyframe.remove", oneSegment(ctx), { at_us });
		},
	},
	{
		name: "keyframe ease",
		features: ["keyframe-easing"],
		summary:
			"the curve from a keyframe to the next one: a preset, or custom with --bezier x1,y1,x2,y2 (x in 0..1)",
		usage: `--segment <id> --prop ${Object.keys(KEYFRAME_PROP).join("|")} --at <time> --ease ${EASE_HELP}|custom [--bezier x1,y1,x2,y2]`,
		build: (ctx) => {
			const { v } = ctx;
			const { props, at_us } = keyframeAt(v);
			const ease = required(v.ease, "--ease");
			easeOf(ease, v.bezier);
			return onColumns(props, "keyframe.set_easing", oneSegment(ctx), {
				at_us,
				easing: ease,
				...(ease === "custom"
					? { bezier: parseBezier(v.bezier as string) }
					: {}),
			});
		},
	},
	// ---- render bundle 4 (row 12): in, out and combo animations
	{
		name: "animation set",
		features: ["animation-in", "animation-out", "animation-combo"],
		summary:
			"the in, out or combo animation of a video or image 조각 and its length; a new CapCut animation needs its bundle in this Mac's CapCut cache (packages/core/capcut/animations.json lists the ones Fishcut draws)",
		usage:
			"--segment <id> --slot in|out|combo [--preset <id>|none] [--duration <time>]",
		build: (ctx) => {
			const { v } = ctx;
			const slot = required(v.slot, "--slot");
			if (!["in", "out", "combo"].includes(slot))
				usage("--slot must be in, out or combo");
			if (v.preset === undefined && v.duration === undefined)
				usage("give --preset, --duration or both");
			const duration = opt(v.duration, "--duration", parseTime);
			return edit("segment.animate", {
				segment_id: oneSegment(ctx),
				slot,
				...(v.preset !== undefined
					? { preset: v.preset === "none" ? null : v.preset }
					: {}),
				...(duration !== undefined ? { duration_us: duration } : {}),
			});
		},
	},
];

export function findSpec(group: string, verb: string): CommandSpec | undefined {
	return COMMANDS.find((c) => c.name === `${group} ${verb}`);
}

export function isEditGroup(word: string): boolean {
	return COMMANDS.some((c) => c.name.startsWith(`${word} `));
}

/** A command is ready when the codec writes its result into CapCut's own fields. */
export const isReady = (spec: CommandSpec): boolean =>
	spec.needsMapping === undefined;

/** The edit part of `./fishcut capcut --help`, made from the registry. */
export function editHelp(): string {
	const lines = [
		"  capcut show <draft> [--project <dir>] [--json]",
		"                                 list the canvas, tracks and 조각 (ids, times, speed, volume) of a draft; read only.",
		"                                 With --project, also what that Fishcut project records: its references (link,",
		"                                 uploader, date), their analysis notes and the draft's sounds with where each came from",
		"  capcut link <draft> --project <dir> [--json]",
		"                                 link the draft to a Fishcut project (glossary 초안 연결) and record every sound the draft",
		"                                 plays (소리 기록): the sound of a reference video, an entry of the local sound kit, a",
		"                                 file of 소리 검색, or a file of yours, found by sha256. Run it again after the draft",
		"                                 changed: records are added or updated, never removed. The project changes through the",
		"                                 daemon (one undo entry); the draft is not touched",
	];
	for (const c of COMMANDS)
		lines.push(
			`  capcut ${c.name} <draft> ${c.usage}`,
			`                                 ${c.summary}${isReady(c) ? "" : ` [not writable yet: ${c.needsMapping}]`}`,
		);
	lines.push(
		"",
		"  Every edit command also takes:",
		"    --out <new draft folder>   write the result as a new draft (the default way; the source is not touched)",
		"    --in-place                 replace the draft itself: backs it up first as <name>.fishcut-backup-<time> in the",
		"                               draft's project in the data folder (the newest 5 are kept, and apart from them the",
		"                               newest 3 of the draft before a history's first write; --backup-dir <dir> puts it",
		"                               exactly there and keeps them all), refuses while CapCut has the draft open.",
		"                               A history's first write keeps the draft whole (-start); a later write keeps only the",
		"                               files it changes (a -partial folder: those files and fishcut-backup.json, which lists",
		"                               them and the files the edit created). To go back to it, with CapCut closed: copy its",
		'                               files over the draft at the same paths, then delete the draft files listed under "created";',
		"                               to go back several edits, newest backup first (apps/cli/README.md, Write safety)",
		"                               Drafts named fishcut-test-* are edited in place without this flag, with the same backup",
		`                               An in-place write waits up to ${INDEXER_WAIT_MS / 1000} s for a macOS indexer (Spotlight's mdworker) that holds the`,
		"                               draft for a moment; a refusal names each process holding it, as pid (command)",
		"    --dry-run                  print the change, write nothing",
		"    --project <dir>            after the write, link the draft it wrote to this Fishcut project and record its sounds",
		"                               (the same as capcut link; the project holds what the video was made from)",
		"    --json                     one JSON object instead of text lines",
		"  Times carry a unit: 1.5s, 1500ms or 1500000us (a bare number is refused). <id> is a 조각 id (any case, or its first",
		"  8 characters); a track is an id or @N (its place in the list).",
	);
	return lines.join("\n");
}
