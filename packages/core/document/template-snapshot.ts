// A bundle can be opened without the originating skill installed. Check the
// shapes consumed by edit and render before exposing the stored data to them.
import { MAX_CANVAS_FPS, MAX_CANVAS_SIDE } from "./canvas.ts";

type RecordValue = Record<string, unknown>;
function record(x: unknown): x is RecordValue {
	return x !== null && typeof x === "object" && !Array.isArray(x);
}
function finite(x: unknown): x is number {
	return typeof x === "number" && Number.isFinite(x);
}
function positiveInt(x: unknown): x is number {
	return finite(x) && Number.isSafeInteger(x) && x > 0;
}
function side(x: unknown): x is number {
	return positiveInt(x) && x <= MAX_CANVAS_SIDE && x % 2 === 0;
}
function size(x: unknown): x is { width: number; height: number } {
	return record(x) && side(x.width) && side(x.height);
}
function pixel(x: unknown): x is number {
	return finite(x) && Math.abs(x) <= MAX_CANVAS_SIDE;
}
function span(x: unknown): x is number {
	return pixel(x) && x > 0;
}
function text(x: unknown): x is string {
	return typeof x === "string" && x.trim() !== "";
}
// Template data follows a bundle across machines. Never accept local tool
// bindings or configuration fields as part of a declarative template.
const privateField =
	/^(?:__proto__|constructor|prototype|composition|manim|scripts?|tools?|command|executable|env|credentials?|password|authorization|api[_-]?key|(?:.*[_-])?(?:secret|token|path|file))$/i;
function safeData(x: unknown, depth = 0): boolean {
	if (depth > 32) return false;
	if (Array.isArray(x)) return x.every((v) => safeData(v, depth + 1));
	if (record(x))
		return Object.entries(x).every(
			([k, v]) => !privateField.test(k) && safeData(v, depth + 1),
		);
	return (
		x === null || typeof x === "string" || typeof x === "boolean" || finite(x)
	);
}
function region(x: unknown) {
	return record(x) && pixel(x.x) && pixel(x.y) && span(x.w) && span(x.h);
}
function bannerPiece(x: unknown, tracks: Set<string>, presets: Set<string>) {
	if (!record(x) || !text(x.track) || !tracks.has(x.track) || !text(x.name))
		return false;
	if (x.preset !== undefined)
		return (
			text(x.preset) &&
			presets.has(x.preset) &&
			typeof x.text === "string" &&
			pixel(x.center_y)
		);
	return region(x.region) && text(x.color);
}

function numberTuple(x: unknown, count: number) {
	return Array.isArray(x) && x.length === count && x.every(pixel);
}
function card(x: unknown, presets: Set<string>) {
	return (
		record(x) &&
		(x.region === "screen" || x.region === "enlarged") &&
		text(x.title_preset) &&
		presets.has(x.title_preset) &&
		text(x.panel_color) &&
		text(x.ink) &&
		numberTuple(x.open_ease, 4) &&
		numberTuple(x.band_before, 2) &&
		numberTuple(x.band_after, 2) &&
		span(x.enter_scale) &&
		span(x.pop_scale) &&
		pixel(x.enter_rotation) &&
		span(x.line_thickness) &&
		[
			"end_offset_us",
			"enter_us",
			"fade_in_us",
			"pop_us",
			"pop_settle_us",
			"grow_us",
			"line_reveal_us",
		].every((key) => positiveInt(x[key]))
	);
}

// Consumers allocate a line array from regions.title.lines. Never trust a
// stand-alone count: every line must have a matching track and preset.
function layout(
	a: unknown,
	titleCount: number,
	hasSubtitle: boolean,
	subtitle: unknown,
	presets: Set<string>,
) {
	if (!record(a) || !size(a.canvas) || !record(a.regions)) return false;
	const r = a.regions;
	if (!region(r.screen) || !region(r.enlarged) || !pixel(r.bottom_free_from_y))
		return false;
	if (r.title === undefined) {
		if (titleCount !== 0) return false;
	} else if (
		!record(r.title) ||
		r.title.lines !== titleCount ||
		titleCount === 0 ||
		!pixel(r.title.center_y) ||
		!pixel(r.title.pitch) ||
		!span(r.title.max_width)
	)
		return false;
	const look = a.subtitle === undefined ? subtitle : a.subtitle;
	if (!hasSubtitle) return look === undefined && r.subtitle === undefined;
	return (
		record(look) &&
		text(look.preset) &&
		presets.has(look.preset) &&
		record(r.subtitle) &&
		pixel(r.subtitle.center_y) &&
		span(r.subtitle.max_width) &&
		(r.subtitle.lines === undefined ||
			(positiveInt(r.subtitle.lines) && r.subtitle.lines <= a.canvas.height))
	);
}

function timing(n: unknown) {
	if (
		!record(n) ||
		!record(n.duration_us) ||
		!finite(n.duration_us.min) ||
		!Number.isSafeInteger(n.duration_us.min) ||
		n.duration_us.min < 0 ||
		(n.duration_us.max !== undefined &&
			(!positiveInt(n.duration_us.max) ||
				n.duration_us.max < n.duration_us.min))
	)
		return false;
	const sub = n.subtitle;
	return (
		sub === undefined ||
		(record(sub) &&
			positiveInt(sub.max_words) &&
			positiveInt(sub.target_us) &&
			typeof sub.one_line === "boolean" &&
			record(sub.avg_us) &&
			positiveInt(sub.avg_us.min) &&
			positiveInt(sub.avg_us.max) &&
			sub.avg_us.max >= sub.avg_us.min)
	);
}

export function validTemplateSnapshot(doc: RecordValue): boolean {
	const v = doc.template_snapshot;
	if (
		!record(v) ||
		v.version !== 1 ||
		!safeData(v) ||
		typeof doc.frame !== "string"
	)
		return false;
	const { frame: f, style: s, textStyles, mix } = v;
	if (
		!record(mix) ||
		![
			"target_lufs",
			"bgm_below_voice_db",
			"duck_db",
			"attack_us",
			"release_us",
		].every((k) => finite(mix[k])) ||
		// added with 효과음 음량 정하기 (#2362): a document saved before it has neither, and stays valid
		!["sfx_below_voice_db", "sfx_peak_ceiling_dbfs"].every(
			(k) => mix[k] === undefined || finite(mix[k]),
		)
	)
		return false;
	if (
		!record(f) ||
		f.schema !== "fishcut.frame" ||
		f.id !== doc.frame ||
		!text(f.label) ||
		!text(f.default_style) ||
		!text(f.background) ||
		!record(f.canvas) ||
		!record(f.canvas.fps) ||
		!positiveInt(f.canvas.fps.num) ||
		!positiveInt(f.canvas.fps.den) ||
		f.canvas.fps.num / f.canvas.fps.den > MAX_CANVAS_FPS ||
		!record(f.audio)
	)
		return false;
	if (
		f.audio.bgm !== undefined &&
		(!record(f.audio.bgm) ||
			!text(f.audio.bgm.library_id) ||
			!finite(f.audio.bgm.under_db))
	)
		return false;
	if (
		f.audio.card_sfx !== undefined &&
		(!record(f.audio.card_sfx) ||
			!text(f.audio.card_sfx.library_id) ||
			!Number.isSafeInteger(f.audio.card_sfx.offset_us))
	)
		return false;
	if (
		!Array.isArray(f.tracks) ||
		f.tracks.length === 0 ||
		!f.tracks.every(
			(t) =>
				record(t) &&
				text(t.id) &&
				typeof t.role === "string" &&
				[
					"screen",
					"title",
					"subtitle",
					"card",
					"banner",
					"narration",
					"bgm",
					"sfx",
				].includes(t.role) &&
				typeof t.name === "string" &&
				(["bgm", "narration", "sfx"].includes(t.role)
					? t.type === "audio" && t.layer === undefined
					: t.type === "visual" && Number.isSafeInteger(t.layer)),
		)
	)
		return false;
	if (
		!Array.isArray(textStyles) ||
		!textStyles.every(
			(p) =>
				record(p) &&
				text(p.id) &&
				text(p.label) &&
				record(p.props) &&
				(p.props.font_size === undefined || span(p.props.font_size)) &&
				(p.props.max_width === undefined || span(p.props.max_width)),
		)
	)
		return false;
	if (new Set(f.tracks.map((t) => t.id)).size !== f.tracks.length) return false;
	const presets = new Set<string>(textStyles.map((p) => p.id));
	const visual = f.tracks.filter((t) => t.type === "visual");
	if (new Set(visual.map((t) => t.layer)).size !== visual.length) return false;
	const titleCount = f.tracks.filter((t) => t.role === "title").length;
	if (
		!record(f.title) ||
		!positiveInt(f.title.tail_us) ||
		!Array.isArray(f.title.presets) ||
		f.title.presets.length !== titleCount ||
		!f.title.presets.every((id) => presets.has(id))
	)
		return false;
	if (f.banner !== undefined) {
		const tracks = new Set<string>(
			f.tracks.filter((t) => t.role === "banner").map((t) => t.id),
		);
		if (
			!Array.isArray(f.banner) ||
			!f.banner.every((b) => bannerPiece(b, tracks, presets)) ||
			new Set(f.banner.map((b) => b.track)).size !== f.banner.length
		)
			return false;
	}
	if (f.card !== undefined && !card(f.card, presets)) return false;
	if (f.aspects !== undefined && !record(f.aspects)) return false;
	const hasSubtitle = f.tracks.some((t) => t.role === "subtitle");
	for (const a of [f, ...Object.values(f.aspects ?? {})])
		if (!layout(a, titleCount, hasSubtitle, f.subtitle, presets)) return false;
	if (s === undefined) return doc.style === undefined;
	return (
		record(s) &&
		s.schema === "fishcut.style" &&
		typeof s.id === "string" &&
		s.id === doc.style &&
		text(s.label) &&
		text(s.card_summary) &&
		// `s.source_video` (#2541) is left to its readers (templates/source-video.ts): a bad one is dropped there and
		// never makes a skill or a document unusable. `safeData` above still covers its keys.
		(s.frames === undefined || Array.isArray(s.frames)) &&
		(s.frame === doc.frame ||
			(Array.isArray(s.frames) && s.frames.includes(doc.frame))) &&
		typeof s.language === "string" &&
		record(s.voice) &&
		finite(s.voice.rate) &&
		s.voice.rate > 0 &&
		record(s.transitions) &&
		record(s.audio) &&
		(s.audio.mix_profile === undefined ||
			typeof s.audio.mix_profile === "string") &&
		timing(s.numeric) &&
		Array.isArray(s.structure) &&
		Array.isArray(s.checklist) &&
		s.checklist.every(
			(item) =>
				record(item) &&
				typeof item.item === "string" &&
				(item.check === null || typeof item.check === "string"),
		)
	);
}
