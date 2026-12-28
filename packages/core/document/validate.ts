// Structural validation of a stored document. Input is untrusted (parsed JSON), so every shape is checked.
// Returns every error found; an empty list means the document is valid.
import { isPortablePath, STAGE3D_MODULE_KINDS } from "../kernel/index.ts";
import { frameDurationCeilUs, MAX_CANVAS_SIDE } from "./canvas.ts";
import { ErrorSink, joinPath, type ValidationError } from "./errors.ts";
import {
	GRID_COUNT_MAX,
	GRID_SQUARE_MIN,
	GUIDE_AXES,
	GUIDE_NAME_MAX,
	GUIDES_MAX,
} from "./guides.ts";
import type { KindContract, KindLookup } from "./kind-contract.ts";
import { curveMean, sourceClockTime } from "./source-clock.ts";
import { validTemplateSnapshot } from "./template-snapshot.ts";
import { backdropAssetId } from "./timelines.ts";
import {
	type Asset,
	DOCUMENT_SCHEMA,
	DOCUMENT_VERSION,
	DRAFT_SOUND_ORIGINS,
	EDITABLE_COMMON,
	INTERPOLATIONS,
	LANGUAGE,
	NOTE_ACTORS,
	NOTE_STATUSES,
	REFERENCE_KIND,
	type Segment,
	type SourceClock,
	TIMINGS,
	TRACK_TYPES,
	type TrackType,
	type VideoDocument,
} from "./types.ts";

export const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** Speaker ids of script lines (the keys of a style's voice.speakers). */
export const SPEAKER = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const DOC_KEYS = [
	"schema",
	"version",
	"id",
	"name",
	"frame",
	"style",
	"template_snapshot",
	"canvas",
	"tracks",
	"assets",
	"slots",
	"script",
	"notes",
	"guides",
	"grid",
	"language",
	"derived_from",
	"draft_links",
	"capcut",
];
const DRAFT_LINK_KEYS = ["path", "name", "draft_id", "linked_at", "sounds"];
const DRAFT_SOUND_KEYS = [
	"key",
	"name",
	"path",
	"sha256",
	"origin",
	"reference_id",
	"source",
	"recorded_at",
];
const DRAFT_SOUND_SOURCE_KEYS = [
	"id",
	"title",
	"url",
	"author",
	"license",
	"license_url",
	"license_id",
];
const DERIVED_KEYS = [
	"document_id",
	"path",
	"revision",
	"document_hash",
	"language",
];
const CANVAS_KEYS = ["width", "height", "fps"];
const TRACK_KEYS = [
	"id",
	"type",
	"name",
	"layer",
	"muted",
	"hidden",
	"locked",
	"main",
	"segments",
	"capcut",
];
const MAIN_KEYS = ["magnet"];
const SEGMENT_KEYS = [
	"id",
	"kind",
	"asset_id",
	"at_us",
	"duration_us",
	"source",
	"source_clock",
	"timing",
	"anchors",
	"props",
	"keyframes",
	"edited",
	"stage3d_cut",
	"disabled",
	"capcut",
];
const STAGE3D_CUT_KEYS = [...STAGE3D_MODULE_KINDS, "seed", "params"];
/** A 3D kit module id (packages/core/providers/visual/stage3d/kit/registry.py ID_RE). */
const MODULE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A module value name. */
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ASSET_KEYS = [
	"id",
	"kind",
	"name",
	"source",
	"provenance",
	"props",
	"timeline",
	"capcut",
];
const TIMELINE_KEYS = ["tracks"];
const LOCATOR_KEYS = ["root", "path", "sha256", "bytes"];
const PROVENANCE_KEYS = ["provider", "recipe_hash", "params", "job_id"];
const SLOT_KEYS = ["id", "instruction", "required", "targets"];
const WORD_KEYS = ["id", "text", "start_us", "end_us"];
const NOTE_KEYS = [
	"id",
	"text",
	"at_us",
	"end_us",
	"anchor",
	"reference_id",
	"author",
	"status",
	"resolution",
];
const NOTE_ANCHOR_KEYS = ["segment_id", "line_id", "offset_us"];
const NOTE_RESOLUTION_KEYS = ["by", "text", "entry_id"];

type Obj = Record<string, unknown>;

export function isPlainObject(value: unknown): value is Obj {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export function isUs(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value);
}

type NodeCollection =
	| "tracks"
	| "segments"
	| "assets"
	| "slots"
	| "lines"
	| "words"
	| "notes"
	| "guides";

class Checker {
	/** Legacy files may have one child whose id equals the project UUID. */
	projectId?: string;
	projectIdOwner?: NodeCollection;
	readonly sink = new ErrorSink();
	/** Every node id in one namespace: tracks, segments, assets, slots, script lines and words. */
	readonly ids = new Map<string, string>();
	readonly assets = new Map<string, { asset: Asset; kind?: KindContract }>();
	readonly segments = new Map<
		string,
		{ segment: Segment; kind?: KindContract }
	>();
	readonly words = new Set<string>();
	readonly lines = new Set<string>();
	/** One frame of the canvas fps in microseconds (0 until the canvas is read): the source end tolerance. */
	frameUs = 0;

	constructor(readonly kinds: KindLookup) {}

	keys(obj: Obj, allowed: readonly string[], path: string): void {
		for (const key of Object.keys(obj)) {
			if (!allowed.includes(key))
				this.sink.add(
					joinPath(path, key),
					"unknown_field",
					`unknown field "${key}" (UI state and other data do not belong in the document)`,
				);
		}
	}

	object(value: unknown, path: string, what: string): Obj | undefined {
		if (isPlainObject(value)) return value;
		this.sink.add(
			path,
			value === undefined ? "missing_field" : "bad_type",
			`${what} must be an object`,
		);
		return undefined;
	}

	array(value: unknown, path: string, what: string): readonly unknown[] {
		if (Array.isArray(value)) return value;
		this.sink.add(
			path,
			value === undefined ? "missing_field" : "bad_type",
			`${what} must be an array`,
		);
		return [];
	}

	string(value: unknown, path: string, what: string): value is string {
		if (typeof value === "string") return true;
		this.sink.add(
			path,
			value === undefined ? "missing_field" : "bad_type",
			`${what} must be a string`,
		);
		return false;
	}

	boolean(value: unknown, path: string, what: string): value is boolean {
		if (typeof value === "boolean") return true;
		this.sink.add(
			path,
			value === undefined ? "missing_field" : "bad_type",
			`${what} must be a boolean`,
		);
		return false;
	}

	id(
		value: unknown,
		path: string,
		collection: NodeCollection,
	): value is string {
		if (!this.string(value, path, "id")) return false;
		if (!DOCUMENT_ID.test(value)) {
			this.sink.add(
				path,
				"bad_id",
				`id "${value}" must match ${DOCUMENT_ID.source}`,
			);
			return false;
		}
		const seen = this.ids.get(value);
		if (seen !== undefined) {
			this.sink.add(
				path,
				"duplicate_id",
				`id "${value}" is already used at ${seen}`,
			);
			return false;
		}
		this.ids.set(value, path);
		if (value === this.projectId) this.projectIdOwner = collection;
		return true;
	}

	us(value: unknown, path: string, what: string, min: number): value is number {
		if (!isUs(value)) {
			this.sink.add(
				path,
				value === undefined ? "missing_field" : "bad_time",
				`${what} must be an integer number of microseconds`,
			);
			return false;
		}
		if (value < min) {
			this.sink.add(
				path,
				"bad_time",
				`${what} must be >= ${min} µs, got ${value}`,
			);
			return false;
		}
		return true;
	}

	positiveInt(value: unknown, path: string, what: string): void {
		if (!Number.isSafeInteger(value) || (value as number) <= 0)
			this.sink.add(
				path,
				value === undefined ? "missing_field" : "bad_value",
				`${what} must be a positive integer`,
			);
	}
}

export function validateDocument(
	input: unknown,
	kinds: KindLookup,
	previous?: VideoDocument,
): ValidationError[] {
	const check = inspectDocument(input, kinds);
	// Existing files may predate reservation of the project UUID. Only edit validation needs
	// the previous owner, and only legacy collisions pay for a second walk.
	if (previous && check.projectIdOwner && check.projectId !== undefined) {
		const priorOwner =
			previous.id === check.projectId
				? inspectDocument(previous, kinds).projectIdOwner
				: undefined;
		if (priorOwner !== check.projectIdOwner)
			check.sink.add(
				check.ids.get(check.projectId) as string,
				"duplicate_id",
				`id "${check.projectId}" is already used by the project`,
			);
	}
	return check.sink.errors;
}

function inspectDocument(input: unknown, kinds: KindLookup): Checker {
	const c = new Checker(kinds);
	const doc = c.object(input, "", "document");
	if (!doc) return c;
	c.keys(doc, DOC_KEYS, "");

	if (doc.schema !== DOCUMENT_SCHEMA)
		c.sink.add("schema", "schema", `schema must be "${DOCUMENT_SCHEMA}"`);
	if (doc.version !== DOCUMENT_VERSION)
		c.sink.add(
			"version",
			"version",
			`version must be ${DOCUMENT_VERSION}, got ${String(doc.version)}`,
		);
	if (c.string(doc.id, "id", "project id")) {
		if (!UUID.test(doc.id))
			c.sink.add("id", "bad_id", "project id must be a lowercase UUID");
		else c.projectId = doc.id;
	}
	c.string(doc.name, "name", "name");
	if (doc.frame !== undefined && c.string(doc.frame, "frame", "frame id"))
		if (!DOCUMENT_ID.test(doc.frame))
			c.sink.add("frame", "bad_id", "frame id must be a plain id");
	if (doc.style !== undefined && c.string(doc.style, "style", "style id"))
		if (!DOCUMENT_ID.test(doc.style))
			c.sink.add("style", "bad_id", "style id must be a plain id");

	if (doc.template_snapshot !== undefined && !validTemplateSnapshot(doc))
		c.sink.add(
			"template_snapshot",
			"bad_value",
			"invalid template snapshot or mismatched frame/style",
		);
	checkCanvas(c, doc.canvas);
	checkScript(c, doc.script);
	const assets = c.array(doc.assets, "assets", "assets");
	assets.forEach((m, i) => {
		checkAsset(c, m, joinPath("assets", i));
	});
	checkTracks(c, doc.tracks, "tracks");
	// the inner timelines of 복합 조각 assets: same rules, one id namespace with the document
	assets.forEach((m, i) => {
		if (isPlainObject(m) && m.timeline !== undefined)
			checkTimeline(c, m.timeline, joinPath(joinPath("assets", i), "timeline"));
	});
	checkCompoundCycles(c, assets);
	c.array(doc.slots, "slots", "slots").forEach((s, i) => {
		checkSlot(c, s, joinPath("slots", i));
	});
	if (doc.notes !== undefined)
		c.array(doc.notes, "notes", "notes").forEach((n, i) => {
			checkNote(c, n, joinPath("notes", i));
		});
	if (doc.guides !== undefined) checkGuides(c, doc.guides);
	if (doc.grid !== undefined) checkGrid(c, doc.grid);
	if (doc.language !== undefined) checkLanguage(c, doc.language, "language");
	if (doc.derived_from !== undefined) checkDerivedFrom(c, doc.derived_from);
	if (doc.draft_links !== undefined) checkDraftLinks(c, doc.draft_links);
	checkCapcut(c, doc.capcut, "capcut");
	return c;
}

/**
 * The CapCut field (#1298): an object when present; what is inside is CapCut's and is not checked here (the codec
 * owns it), so a CapCut update that adds a field still opens.
 */
function checkCapcut(c: Checker, value: unknown, path: string): void {
	if (value !== undefined) c.object(value, path, "capcut field");
}

function checkLanguage(c: Checker, value: unknown, path: string): void {
	if (c.string(value, path, "language") && !LANGUAGE.test(value))
		c.sink.add(
			path,
			"bad_value",
			"language must be a lowercase ISO 639 code like ko or en (optionally -region)",
		);
}

/** The source record of a language version (glossary 언어판). */
function checkDerivedFrom(c: Checker, value: unknown): void {
	const d = c.object(value, "derived_from", "derived_from");
	if (!d) return;
	c.keys(d, DERIVED_KEYS, "derived_from");
	if (
		c.string(d.document_id, "derived_from.document_id", "source document id") &&
		!UUID.test(d.document_id)
	)
		c.sink.add(
			"derived_from.document_id",
			"bad_id",
			"source document id must be a lowercase UUID",
		);
	c.string(d.path, "derived_from.path", "source path");
	if (!Number.isSafeInteger(d.revision) || (d.revision as number) < 0)
		c.sink.add(
			"derived_from.revision",
			"bad_value",
			"source revision must be an integer >= 0",
		);
	if (
		c.string(d.document_hash, "derived_from.document_hash", "source hash") &&
		!SHA256.test(d.document_hash)
	)
		c.sink.add(
			"derived_from.document_hash",
			"bad_locator",
			"source document hash must be a sha256 hex",
		);
	if (d.language !== undefined)
		checkLanguage(c, d.language, "derived_from.language");
}

/** The CapCut drafts the project is linked to (glossary 초안 연결, version 14): one link per path, one record per key. */
function checkDraftLinks(c: Checker, value: unknown): void {
	const paths = new Set<string>();
	c.array(value, "draft_links", "draft_links").forEach((l, i) => {
		const at = joinPath("draft_links", i);
		const link = c.object(l, at, "draft link");
		if (!link) return;
		c.keys(link, DRAFT_LINK_KEYS, at);
		for (const k of ["path", "name", "linked_at"] as const)
			c.string(link[k], joinPath(at, k), `draft link ${k}`);
		if (link.draft_id !== undefined)
			c.string(link.draft_id, joinPath(at, "draft_id"), "draft id");
		if (typeof link.path === "string") {
			if (!link.path.startsWith("/"))
				c.sink.add(
					joinPath(at, "path"),
					"bad_value",
					"a draft link path must be an absolute folder path",
				);
			if (paths.has(link.path))
				c.sink.add(
					joinPath(at, "path"),
					"duplicate_id",
					`draft "${link.path}" is linked twice`,
				);
			paths.add(link.path);
		}
		const keys = new Set<string>();
		c.array(link.sounds, joinPath(at, "sounds"), "sounds").forEach((x, j) => {
			const sp = joinPath(joinPath(at, "sounds"), j);
			const sound = c.object(x, sp, "draft sound");
			if (!sound) return;
			c.keys(sound, DRAFT_SOUND_KEYS, sp);
			for (const k of ["key", "name", "path", "recorded_at"] as const)
				c.string(sound[k], joinPath(sp, k), `sound ${k}`);
			if (typeof sound.key === "string") {
				if (keys.has(sound.key))
					c.sink.add(
						joinPath(sp, "key"),
						"duplicate_id",
						`sound "${sound.key}" is recorded twice in one draft`,
					);
				keys.add(sound.key);
			}
			if (
				sound.sha256 !== undefined &&
				c.string(sound.sha256, joinPath(sp, "sha256"), "sound sha256") &&
				!SHA256.test(sound.sha256)
			)
				c.sink.add(
					joinPath(sp, "sha256"),
					"bad_locator",
					"sound sha256 must be a lowercase sha256 hex",
				);
			if (
				c.string(sound.origin, joinPath(sp, "origin"), "sound origin") &&
				!(DRAFT_SOUND_ORIGINS as readonly string[]).includes(sound.origin)
			)
				c.sink.add(
					joinPath(sp, "origin"),
					"bad_value",
					`sound origin must be one of ${DRAFT_SOUND_ORIGINS.join(", ")}`,
				);
			if (sound.reference_id !== undefined)
				c.string(
					sound.reference_id,
					joinPath(sp, "reference_id"),
					"reference id",
				);
			if (sound.source !== undefined) {
				const sourcePath = joinPath(sp, "source");
				const source = c.object(sound.source, sourcePath, "sound source");
				if (!source) return;
				c.keys(source, DRAFT_SOUND_SOURCE_KEYS, sourcePath);
				for (const k of DRAFT_SOUND_SOURCE_KEYS)
					if (source[k] !== undefined)
						c.string(source[k], joinPath(sourcePath, k), `sound source ${k}`);
			}
		});
	});
}

function checkCanvas(c: Checker, value: unknown): void {
	const canvas = c.object(value, "canvas", "canvas");
	if (!canvas) return;
	c.keys(canvas, CANVAS_KEYS, "canvas");
	c.positiveInt(canvas.width, "canvas.width", "canvas width");
	c.positiveInt(canvas.height, "canvas.height", "canvas height");
	const fps = c.object(canvas.fps, "canvas.fps", "fps");
	if (!fps) return;
	c.keys(fps, ["num", "den"], "canvas.fps");
	c.positiveInt(fps.num, "canvas.fps.num", "fps numerator");
	c.positiveInt(fps.den, "canvas.fps.den", "fps denominator");
	if (
		typeof fps.num === "number" &&
		typeof fps.den === "number" &&
		fps.num > 0 &&
		fps.den > 0
	)
		c.frameUs = frameDurationCeilUs({ num: fps.num, den: fps.den });
}

/** The readings a video sets: a list of {written, spoken}, each non-empty on one line, a written form once. */
function checkReadings(c: Checker, value: unknown): void {
	const seen = new Set<string>();
	c.array(value, "script.readings", "script readings").forEach((r, i) => {
		const path = joinPath("script.readings", i);
		const reading = c.object(r, path, "script reading");
		if (!reading) return;
		c.keys(reading, ["written", "spoken"], path);
		for (const key of ["written", "spoken"] as const) {
			const at = joinPath(path, key);
			if (!c.string(reading[key], at, `reading ${key}`)) continue;
			const text = reading[key] as string;
			if (text.trim() === "" || /[\r\n]/u.test(text))
				c.sink.add(at, "bad_value", "a reading is one non-empty line");
		}
		if (typeof reading.written === "string") {
			const key = reading.written.trim().toLowerCase().split(/\s+/).join(" ");
			if (seen.has(key))
				c.sink.add(
					joinPath(path, "written"),
					"bad_value",
					"a written form is read once",
				);
			seen.add(key);
		}
	});
}

function checkScript(c: Checker, value: unknown): void {
	const script = c.object(value, "script", "script");
	if (!script) return;
	c.keys(script, ["lines", "readings"], "script");
	if (script.readings !== undefined) checkReadings(c, script.readings);
	c.array(script.lines, "script.lines", "script lines").forEach((l, i) => {
		const path = joinPath("script.lines", i);
		const line = c.object(l, path, "script line");
		if (!line) return;
		c.keys(line, ["id", "text", "words", "speaker"], path);
		if (c.id(line.id, joinPath(path, "id"), "lines"))
			c.lines.add(line.id as string);
		c.string(line.text, joinPath(path, "text"), "line text");
		if (
			line.speaker !== undefined &&
			c.string(line.speaker, joinPath(path, "speaker"), "speaker") &&
			!SPEAKER.test(line.speaker)
		)
			c.sink.add(
				joinPath(path, "speaker"),
				"bad_value",
				"a speaker id is lowercase letters, digits and '-' (like clawd)",
			);
		c.array(line.words, joinPath(path, "words"), "words").forEach((w, j) => {
			const wpath = joinPath(joinPath(path, "words"), j);
			const word = c.object(w, wpath, "word");
			if (!word) return;
			c.keys(word, WORD_KEYS, wpath);
			if (c.id(word.id, joinPath(wpath, "id"), "words"))
				c.words.add(word.id as string);
			c.string(word.text, joinPath(wpath, "text"), "word text");
			const hasStart = word.start_us !== undefined;
			const hasEnd = word.end_us !== undefined;
			if (hasStart)
				c.us(word.start_us, joinPath(wpath, "start_us"), "word start", 0);
			if (hasEnd) c.us(word.end_us, joinPath(wpath, "end_us"), "word end", 0);
			if (hasStart !== hasEnd)
				c.sink.add(
					wpath,
					"bad_time",
					"word times need both start_us and end_us",
				);
			else if (
				isUs(word.start_us) &&
				isUs(word.end_us) &&
				word.end_us < word.start_us
			)
				c.sink.add(wpath, "bad_time", "word end_us is before start_us");
		});
	});
}

function checkAsset(c: Checker, value: unknown, path: string): void {
	const m = c.object(value, path, "asset");
	if (!m) return;
	c.keys(m, ASSET_KEYS, path);
	const idOk = c.id(m.id, joinPath(path, "id"), "assets");
	let kind: KindContract | undefined;
	if (c.string(m.kind, joinPath(path, "kind"), "asset kind")) {
		kind = c.kinds.get(m.kind);
		if (!kind)
			c.sink.add(
				joinPath(path, "kind"),
				"unknown_kind",
				`kind "${m.kind}" is not registered`,
			);
	}
	if (m.name !== undefined)
		c.string(m.name, joinPath(path, "name"), "asset name");
	if (m.source !== undefined)
		checkLocator(c, m.source, joinPath(path, "source"));
	else if (kind?.needsSource)
		c.sink.add(
			joinPath(path, "source"),
			"missing_field",
			`${kind.id} assets need a source locator`,
		);
	if (m.provenance !== undefined)
		checkProvenance(c, m.provenance, joinPath(path, "provenance"));
	if (kind?.nestsTimeline === true && m.timeline === undefined)
		c.sink.add(
			joinPath(path, "timeline"),
			"missing_field",
			`${kind.id} assets own an inner timeline`,
		);
	else if (kind && kind.nestsTimeline !== true && m.timeline !== undefined)
		c.sink.add(
			joinPath(path, "timeline"),
			"unknown_field",
			`${kind.id} assets have no inner timeline (only a 복합 조각 asset does)`,
		);
	checkCapcut(c, m.capcut, joinPath(path, "capcut"));
	const props = c.object(m.props, joinPath(path, "props"), "asset props");
	const asset = m as unknown as Asset;
	if (props && kind) c.sink.addAll(kind.validateAsset(asset, path));
	if (idOk) c.assets.set(m.id as string, kind ? { asset, kind } : { asset });
}

function checkLocator(c: Checker, value: unknown, path: string): void {
	const loc = c.object(value, path, "source locator");
	if (!loc) return;
	c.keys(loc, LOCATOR_KEYS, path);
	if (
		c.string(loc.root, joinPath(path, "root"), "locator root") &&
		!DOCUMENT_ID.test(loc.root)
	)
		c.sink.add(
			joinPath(path, "root"),
			"bad_locator",
			"locator root must be a root id",
		);
	if (
		c.string(loc.path, joinPath(path, "path"), "locator path") &&
		!isPortablePath(loc.path)
	)
		c.sink.add(
			joinPath(path, "path"),
			"bad_locator",
			"locator path must be relative, use '/' and have no empty, '.' or '..' parts",
		);
	if (
		c.string(loc.sha256, joinPath(path, "sha256"), "sha256") &&
		!SHA256.test(loc.sha256)
	)
		c.sink.add(
			joinPath(path, "sha256"),
			"bad_locator",
			"sha256 must be 64 lowercase hex digits",
		);
	if (loc.bytes !== undefined && !(isUs(loc.bytes) && loc.bytes >= 0))
		c.sink.add(
			joinPath(path, "bytes"),
			"bad_value",
			"bytes must be a non-negative integer",
		);
}

function checkProvenance(c: Checker, value: unknown, path: string): void {
	const p = c.object(value, path, "provenance");
	if (!p) return;
	c.keys(p, PROVENANCE_KEYS, path);
	if (
		c.string(p.provider, joinPath(path, "provider"), "provider") &&
		!DOCUMENT_ID.test(p.provider)
	)
		c.sink.add(joinPath(path, "provider"), "bad_id", "provider must be an id");
	if (
		c.string(p.recipe_hash, joinPath(path, "recipe_hash"), "recipe hash") &&
		!SHA256.test(p.recipe_hash)
	)
		c.sink.add(
			joinPath(path, "recipe_hash"),
			"bad_value",
			"recipe_hash must be a sha256 hex digest",
		);
	if (p.params !== undefined)
		c.object(p.params, joinPath(path, "params"), "params");
	if (p.job_id !== undefined)
		c.string(p.job_id, joinPath(path, "job_id"), "job id");
}

function checkTrack(
	c: Checker,
	value: unknown,
	path: string,
	layers: Map<number, string>,
): void {
	const t = c.object(value, path, "track");
	if (!t) return;
	c.keys(t, TRACK_KEYS, path);
	c.id(t.id, joinPath(path, "id"), "tracks");
	let type: TrackType | undefined;
	if (c.string(t.type, joinPath(path, "type"), "track type")) {
		if (TRACK_TYPES.includes(t.type as TrackType)) type = t.type as TrackType;
		else
			c.sink.add(
				joinPath(path, "type"),
				"bad_value",
				`track type must be one of ${TRACK_TYPES.join(", ")}`,
			);
	}
	c.string(t.name, joinPath(path, "name"), "track name");
	checkCapcut(c, t.capcut, joinPath(path, "capcut"));
	for (const flag of ["muted", "hidden", "locked"])
		c.boolean(t[flag], joinPath(path, flag), flag);

	const lpath = joinPath(path, "layer");
	if (type === "visual") {
		if (t.layer === undefined)
			c.sink.add(lpath, "missing_layer", "visual tracks need an integer layer");
		else if (!Number.isSafeInteger(t.layer))
			c.sink.add(lpath, "bad_value", "layer must be an integer");
		else {
			const layer = t.layer as number;
			const other = layers.get(layer);
			if (other !== undefined)
				c.sink.add(
					lpath,
					"duplicate_layer",
					`layer ${layer} is already used by ${other}`,
				);
			else layers.set(layer, String(t.id));
		}
	} else if (type === "audio" && t.layer !== undefined)
		c.sink.add(lpath, "bad_value", "audio tracks have no layer");

	if (t.main !== undefined) {
		const mpath = joinPath(path, "main");
		const main = c.object(t.main, mpath, "main track mark");
		if (main) {
			c.keys(main, MAIN_KEYS, mpath);
			c.boolean(main.magnet, joinPath(mpath, "magnet"), "magnet");
		}
		if (type === "audio")
			c.sink.add(
				mpath,
				"bad_main",
				"only a visual track can be the main track",
			);
	}

	const spans: { start: number; end: number; id: string; path: string }[] = [];
	c.array(t.segments, joinPath(path, "segments"), "segments").forEach(
		(s, i) => {
			const spath = joinPath(joinPath(path, "segments"), i);
			const span = checkSegment(c, s, spath, type);
			if (span) spans.push({ ...span, path: spath });
		},
	);
	spans.sort((a, b) => a.start - b.start);
	for (let i = 1; i < spans.length; i++) {
		const prev = spans[i - 1];
		const cur = spans[i];
		if (prev && cur && cur.start < prev.end)
			c.sink.add(
				cur.path,
				"overlap",
				`segment "${cur.id}" starts at ${cur.start} µs before "${prev.id}" ends at ${prev.end} µs on the same track`,
			);
	}
}

/** A track list (the document's or an inner timeline's): each track, layers unique within the list, one main track. */
function checkTracks(c: Checker, value: unknown, path: string): void {
	const layers = new Map<number, string>();
	const tracks = c.array(value, path, "tracks");
	tracks.forEach((t, i) => {
		checkTrack(c, t, joinPath(path, i), layers);
	});
	checkMainTrack(c, tracks, path);
}

/** The inner timeline of a 복합 조각 asset (`Asset.timeline`). */
function checkTimeline(c: Checker, value: unknown, path: string): void {
	const tl = c.object(value, path, "timeline");
	if (!tl) return;
	c.keys(tl, TIMELINE_KEYS, path);
	checkTracks(c, tl.tracks, joinPath(path, "tracks"));
}

/**
 * A 복합 조각 asset must not contain itself, directly or through another one: the planner would draw it forever. The
 * error is on the first asset of each cycle found.
 */
function checkCompoundCycles(c: Checker, assets: readonly unknown[]): void {
	const inner = new Map<string, string[]>();
	const index = new Map<string, number>();
	assets.forEach((m, i) => {
		if (!isPlainObject(m) || typeof m.id !== "string") return;
		const tl = m.timeline;
		if (!isPlainObject(tl) || !Array.isArray(tl.tracks)) return;
		index.set(m.id, i);
		const used: string[] = [];
		for (const t of tl.tracks)
			if (isPlainObject(t) && Array.isArray(t.segments))
				for (const s of t.segments)
					if (isPlainObject(s) && typeof s.asset_id === "string")
						used.push(s.asset_id);
		inner.set(m.id, used);
	});
	const done = new Set<string>();
	const visit = (id: string, path: Set<string>): string | undefined => {
		if (path.has(id)) return id;
		if (done.has(id) || !inner.has(id)) return undefined;
		path.add(id);
		for (const next of inner.get(id) ?? []) {
			const hit = visit(next, path);
			if (hit !== undefined) return hit;
		}
		path.delete(id);
		done.add(id);
		return undefined;
	};
	for (const id of inner.keys()) {
		const hit = visit(id, new Set());
		if (hit === undefined) continue;
		c.sink.add(
			joinPath(joinPath("assets", index.get(hit) ?? 0), "timeline"),
			"compound_cycle",
			`compound asset "${hit}" contains itself through its inner timeline`,
		);
		done.add(hit);
	}
}

/**
 * The main track (glossary 메인 트랙): at most one, and only kinds that may sit there (video, pictures and their
 * placeholders; `KindContract.acceptsMainTrack`). Gaps are not checked: the magnet is what commands do, not a
 * document rule (docs/editor-structure.md 4).
 */
function checkMainTrack(
	c: Checker,
	tracks: readonly unknown[],
	base = "tracks",
): void {
	let first: string | undefined;
	tracks.forEach((value, i) => {
		if (!isPlainObject(value) || value.main === undefined) return;
		const path = joinPath(base, i);
		if (first !== undefined) {
			c.sink.add(
				joinPath(path, "main"),
				"duplicate_main",
				`track "${String(value.id)}" is marked main, but "${first}" already is; a document has at most one main track`,
			);
			return;
		}
		first = String(value.id);
		// an audio main track is already bad_main (checkTrack); its sounds are not also blamed
		if (value.type !== "visual" || !Array.isArray(value.segments)) return;
		value.segments.forEach((s, j) => {
			if (!isPlainObject(s)) return;
			const kind = typeof s.kind === "string" ? c.kinds.get(s.kind) : undefined;
			const asset =
				typeof s.asset_id === "string"
					? c.assets.get(s.asset_id)?.asset
					: undefined;
			if (kind && asset && !kind.acceptsMainTrack(asset))
				c.sink.add(
					joinPath(joinPath(joinPath(path, "segments"), j), "kind"),
					"kind_not_on_main",
					`${kind.id} segments cannot sit on the main track "${first}" (it holds video and pictures)`,
				);
		});
	});
}

function checkSegment(
	c: Checker,
	value: unknown,
	path: string,
	track: TrackType | undefined,
): { start: number; end: number; id: string } | undefined {
	const s = c.object(value, path, "segment");
	if (!s) return undefined;
	c.keys(s, SEGMENT_KEYS, path);
	const idOk = c.id(s.id, joinPath(path, "id"), "segments");

	let kind: KindContract | undefined;
	if (c.string(s.kind, joinPath(path, "kind"), "segment kind")) {
		kind = c.kinds.get(s.kind);
		if (!kind)
			c.sink.add(
				joinPath(path, "kind"),
				"unknown_kind",
				`kind "${s.kind}" is not registered`,
			);
		else if (track && !kind.acceptsTrack(track))
			c.sink.add(
				joinPath(path, "kind"),
				"wrong_track",
				`${kind.id} segments cannot live on a ${track} track`,
			);
	}

	let asset: Asset | undefined;
	let assetKind: KindContract | undefined;
	if (c.string(s.asset_id, joinPath(path, "asset_id"), "asset_id")) {
		const entry = c.assets.get(s.asset_id);
		if (!entry)
			c.sink.add(
				joinPath(path, "asset_id"),
				"dangling_ref",
				`asset "${s.asset_id}" does not exist`,
			);
		else if (
			kind &&
			entry.asset.kind !== kind.id &&
			entry.kind?.standsInFor(entry.asset) !== kind.id
		)
			c.sink.add(
				joinPath(path, "asset_id"),
				"kind_mismatch",
				`segment kind "${kind.id}" cannot use a "${entry.asset.kind}" asset`,
			);
		else {
			asset = entry.asset;
			assetKind = entry.kind;
		}
	}

	const atOk = c.us(s.at_us, joinPath(path, "at_us"), "at_us", 0);
	const durOk = c.us(
		s.duration_us,
		joinPath(path, "duration_us"),
		"duration_us",
		1,
	);
	const duration = durOk ? (s.duration_us as number) : undefined;
	if (
		atOk &&
		duration !== undefined &&
		duration > Number.MAX_SAFE_INTEGER - (s.at_us as number)
	)
		c.sink.add(
			joinPath(path, "duration_us"),
			"bad_time",
			"segment end must be a safe integer number of microseconds",
		);

	if (!(typeof s.timing === "string" && TIMINGS.includes(s.timing as never)))
		c.sink.add(
			joinPath(path, "timing"),
			s.timing === undefined ? "missing_field" : "bad_value",
			`timing must be one of ${TIMINGS.join(", ")}`,
		);

	checkSource(c, s.source, joinPath(path, "source"), kind, asset, assetKind);
	if (s.source_clock !== undefined)
		checkSourceClock(c, s, path, kind, duration);
	if (s.anchors !== undefined)
		checkAnchors(c, s.anchors, joinPath(path, "anchors"));
	const props = c.object(s.props, joinPath(path, "props"), "segment props");
	const backdrop = props && backdropAssetId(props);
	if (backdrop !== undefined) {
		const target = c.assets.get(backdrop);
		const refPath = joinPath(joinPath(path, "props"), "backdrop_asset");
		if (!target)
			c.sink.add(
				refPath,
				"dangling_ref",
				`backdrop image asset "${backdrop}" does not exist`,
			);
		else if (target.asset.kind !== "image")
			c.sink.add(
				refPath,
				"kind_mismatch",
				`backdrop asset "${backdrop}" must be an image`,
			);
	}
	if (s.keyframes !== undefined)
		checkKeyframes(c, s.keyframes, joinPath(path, "keyframes"), kind, duration);
	if (s.edited !== undefined)
		checkEdited(c, s.edited, joinPath(path, "edited"), kind);
	if (s.stage3d_cut !== undefined)
		checkStage3dCut(c, s.stage3d_cut, joinPath(path, "stage3d_cut"));
	checkCapcut(c, s.capcut, joinPath(path, "capcut"));
	if (s.disabled !== undefined && s.disabled !== true)
		c.sink.add(
			joinPath(path, "disabled"),
			"bad_value",
			"disabled is stored only as true (absent = on)",
		);

	const segment = s as unknown as Segment;
	if (props && kind && asset && track)
		c.sink.addAll(kind.validateSegment(segment, asset, track, path));
	if (idOk)
		c.segments.set(s.id as string, kind ? { segment, kind } : { segment });
	if (atOk && duration !== undefined)
		return {
			start: s.at_us as number,
			end: (s.at_us as number) + duration,
			id: String(s.id),
		};
	return undefined;
}

function checkSource(
	c: Checker,
	value: unknown,
	path: string,
	kind: KindContract | undefined,
	asset?: Asset,
	assetKind?: KindContract,
): void {
	if (value === undefined) {
		if (kind?.timed)
			c.sink.add(
				path,
				"missing_field",
				`${kind.id} segments need a source range`,
			);
		return;
	}
	if (kind && !kind.timed) {
		c.sink.add(path, "bad_source", `${kind.id} segments have no source range`);
		return;
	}
	const src = c.object(value, path, "source range");
	if (!src) return;
	c.keys(src, ["in_us", "out_us"], path);
	const inOk = c.us(src.in_us, joinPath(path, "in_us"), "source in", 0);
	const outOk = c.us(src.out_us, joinPath(path, "out_us"), "source out", 1);
	if (!inOk || !outOk) return;
	const inUs = src.in_us as number;
	const outUs = src.out_us as number;
	if (outUs <= inUs)
		c.sink.add(path, "bad_source", "source out_us must be after in_us");
	const length =
		asset && assetKind ? assetKind.assetDuration(asset) : undefined;
	// CapCut's own drafts end a source range up to one frame past the media's recorded length (measured: 19,999 us at
	// 30 fps, a 1.3x speed 조각); CapCut draws them, holding the last frame. One frame of the canvas fps is the bound;
	// anything longer is still refused.
	if (length !== undefined && outUs > length + c.frameUs)
		c.sink.add(
			joinPath(path, "out_us"),
			"bad_source",
			`source out_us ${outUs} is past the asset end ${length} by more than one frame (${c.frameUs} us)`,
		);
}

function checkSourceClock(
	c: Checker,
	segment: Obj,
	segmentPath: string,
	kind: KindContract | undefined,
	duration: number | undefined,
): void {
	const path = joinPath(segmentPath, "source_clock");
	const previousErrors = c.sink.size;
	if (!kind?.timed) {
		c.sink.add(
			path,
			"bad_source",
			"a source clock belongs to a timed segment with a source range",
		);
		return;
	}
	const clock = c.object(segment.source_clock, path, "source clock");
	if (!clock) return;
	c.keys(clock, ["source", "duration_us", "offset_us", "speed"], path);
	// The parent's unplayed tail may outlive a media replacement or a change of canvas fps.
	// Only the child source actually plays, and checkSegment checks its asset bound.
	checkSource(c, clock.source, joinPath(path, "source"), kind);
	const parentDuration = c.us(
		clock.duration_us,
		joinPath(path, "duration_us"),
		"parent duration",
		1,
	)
		? clock.duration_us
		: undefined;
	const offset = c.us(
		clock.offset_us,
		joinPath(path, "offset_us"),
		"source clock offset",
		Number.MIN_SAFE_INTEGER,
	)
		? clock.offset_us
		: undefined;
	if (
		offset !== undefined &&
		duration !== undefined &&
		offset > Number.MAX_SAFE_INTEGER - duration
	)
		c.sink.add(
			joinPath(path, "offset_us"),
			"bad_time",
			"the end of the slice must be a safe integer on its parent clock",
		);
	if (clock.speed !== undefined) {
		checkKeyframes(c, { speed: clock.speed }, path, kind, parentDuration);
		if (Array.isArray(clock.speed) && clock.speed.length === 0)
			c.sink.add(
				joinPath(path, "speed"),
				"bad_keyframe",
				"omit speed for a constant source clock",
			);
	}
	const source = segment.source;
	if (
		c.sink.size !== previousErrors ||
		duration === undefined ||
		!isPlainObject(source) ||
		!isUs(source.in_us) ||
		!isUs(source.out_us)
	)
		return;
	const mapping = clock as unknown as SourceClock;
	const speed = mapping.speed ?? [];
	if (speed.length) {
		const mean = curveMean(speed, mapping.duration_us);
		const span = mapping.source.out_us - mapping.source.in_us;
		if (mean <= 0 || !Number.isFinite(mean * mapping.duration_us * span)) {
			c.sink.add(
				joinPath(path, "speed"),
				"bad_keyframe",
				"the integrated speed curve must yield a finite source mapping",
			);
			return;
		}
	}
	if (
		sourceClockTime(mapping, 0) !== source.in_us ||
		sourceClockTime(mapping, duration) !== source.out_us
	)
		c.sink.add(
			path,
			"bad_source",
			"source clock endpoints must match the segment's whole-microsecond source range",
		);
}

function checkAnchors(c: Checker, value: unknown, path: string): void {
	const anchors = c.object(value, path, "anchors");
	if (!anchors) return;
	c.keys(anchors, ["start", "end"], path);
	for (const edge of ["start", "end"] as const) {
		if (anchors[edge] === undefined) continue;
		const apath = joinPath(path, edge);
		const a = c.object(anchors[edge], apath, "word anchor");
		if (!a) continue;
		c.keys(a, ["word_id", "edge", "offset_us"], apath);
		if (
			c.string(a.word_id, joinPath(apath, "word_id"), "word_id") &&
			!c.words.has(a.word_id)
		)
			c.sink.add(
				joinPath(apath, "word_id"),
				"dangling_ref",
				`script word "${a.word_id}" does not exist`,
			);
		if (a.edge !== "start" && a.edge !== "end")
			c.sink.add(
				joinPath(apath, "edge"),
				"bad_value",
				'edge must be "start" or "end"',
			);
		if (!isUs(a.offset_us))
			c.sink.add(
				joinPath(apath, "offset_us"),
				"bad_time",
				"offset_us must be an integer",
			);
	}
}

function checkKeyframes(
	c: Checker,
	value: unknown,
	path: string,
	kind: KindContract | undefined,
	duration: number | undefined,
): void {
	const columns = c.object(value, path, "keyframes");
	if (!columns) return;
	for (const [prop, list] of Object.entries(columns)) {
		const cpath = joinPath(path, prop);
		if (kind && !kind.isAnimatable(prop)) {
			c.sink.add(
				cpath,
				"bad_keyframe",
				`${kind.id} prop "${prop}" is not animatable`,
			);
			continue;
		}
		let prev = -1;
		c.array(list, cpath, "keyframe column").forEach((k, i) => {
			const kpath = joinPath(cpath, i);
			const kf = c.object(k, kpath, "keyframe");
			if (!kf) return;
			c.keys(kf, ["at_us", "value", "interp", "bezier"], kpath);
			if (c.us(kf.at_us, joinPath(kpath, "at_us"), "keyframe time", 0)) {
				const at = kf.at_us as number;
				if (duration !== undefined && at > duration)
					c.sink.add(
						joinPath(kpath, "at_us"),
						"bad_keyframe",
						`keyframe at ${at} µs is past the segment end ${duration}`,
					);
				if (at <= prev)
					c.sink.add(
						joinPath(kpath, "at_us"),
						"bad_keyframe",
						"keyframes must be in strictly increasing time",
					);
				prev = at;
			}
			if (typeof kf.value !== "number" || !Number.isFinite(kf.value))
				c.sink.add(
					joinPath(kpath, "value"),
					"bad_keyframe",
					"keyframe value must be a finite number",
				);
			else if (kind)
				c.sink.addAll(
					kind.validateFieldValue(prop, kf.value, joinPath(kpath, "value")),
				);
			if (!INTERPOLATIONS.includes(kf.interp as never))
				c.sink.add(
					joinPath(kpath, "interp"),
					"bad_keyframe",
					`interp must be one of ${INTERPOLATIONS.join(", ")}`,
				);
			const bezier = kf.bezier;
			if (kf.interp === "bezier") {
				const ok =
					Array.isArray(bezier) &&
					bezier.length === 4 &&
					bezier.every((n) => typeof n === "number" && Number.isFinite(n)) &&
					bezier[0] >= 0 &&
					bezier[0] <= 1 &&
					bezier[2] >= 0 &&
					bezier[2] <= 1;
				if (!ok)
					c.sink.add(
						joinPath(kpath, "bezier"),
						"bad_keyframe",
						"bezier needs [x1, y1, x2, y2] with x1, x2 in 0..1",
					);
			} else if (bezier !== undefined)
				c.sink.add(
					joinPath(kpath, "bezier"),
					"bad_keyframe",
					'bezier points only go with interp "bezier"',
				);
		});
	}
}

function checkEdited(
	c: Checker,
	value: unknown,
	path: string,
	kind: KindContract | undefined,
): void {
	const edited = c.object(value, path, "edited");
	if (!edited) return;
	for (const [field, flag] of Object.entries(edited)) {
		const fpath = joinPath(path, field);
		if (flag !== true)
			c.sink.add(fpath, "bad_edited", "edited markers are always true");
		if (kind && !isEditableField(kind, field))
			c.sink.add(
				fpath,
				"bad_edited",
				`"${field}" is not an editable field of ${kind.id}`,
			);
	}
}

/** segment.stage3d_cut: module ids, a seed and module values by kind; which modules and values exist is the kit's. */
function checkStage3dCut(c: Checker, value: unknown, path: string): void {
	const cut = c.object(value, path, "stage3d_cut");
	if (!cut) return;
	c.keys(cut, STAGE3D_CUT_KEYS, path);
	for (const kind of STAGE3D_MODULE_KINDS) {
		const id = cut[kind];
		if (id === undefined) continue;
		if (typeof id !== "string" || !MODULE_ID.test(id))
			c.sink.add(
				joinPath(path, kind),
				"bad_id",
				`${kind} must be a kit module id (lowercase words joined by "-")`,
			);
	}
	if (
		cut.seed !== undefined &&
		!(Number.isSafeInteger(cut.seed) && (cut.seed as number) >= 0)
	)
		c.sink.add(
			joinPath(path, "seed"),
			"bad_value",
			"seed must be a non-negative integer",
		);
	if (cut.params === undefined) return;
	const params = c.object(cut.params, joinPath(path, "params"), "params");
	if (!params) return;
	c.keys(params, STAGE3D_MODULE_KINDS, joinPath(path, "params"));
	for (const [kind, values] of Object.entries(params)) {
		const vpath = joinPath(joinPath(path, "params"), kind);
		const named = c.object(values, vpath, `${kind} values`);
		if (!named) continue;
		for (const name of Object.keys(named))
			if (!PARAM_NAME.test(name))
				c.sink.add(
					joinPath(vpath, name),
					"bad_id",
					`"${name}" is not a module value name`,
				);
	}
}

export function isEditableField(kind: KindContract, field: string): boolean {
	if ((EDITABLE_COMMON as readonly string[]).includes(field)) return true;
	if (field.startsWith("props.")) return kind.hasField(field.slice(6));
	if (field.startsWith("keyframes.")) return kind.isAnimatable(field.slice(10));
	return false;
}

function checkSlot(c: Checker, value: unknown, path: string): void {
	const slot = c.object(value, path, "slot");
	if (!slot) return;
	c.keys(slot, SLOT_KEYS, path);
	c.id(slot.id, joinPath(path, "id"), "slots");
	c.string(slot.instruction, joinPath(path, "instruction"), "instruction");
	c.boolean(slot.required, joinPath(path, "required"), "required");
	const targets = c.array(slot.targets, joinPath(path, "targets"), "targets");
	if (Array.isArray(slot.targets) && targets.length === 0)
		c.sink.add(
			joinPath(path, "targets"),
			"bad_slot",
			"a slot needs at least one target",
		);
	targets.forEach((t, i) => {
		const tpath = joinPath(joinPath(path, "targets"), i);
		const target = c.object(t, tpath, "slot target");
		if (!target) return;
		c.keys(target, ["segment_id", "field"], tpath);
		if (
			!c.string(target.segment_id, joinPath(tpath, "segment_id"), "segment_id")
		)
			return;
		const entry = c.segments.get(target.segment_id);
		if (!entry) {
			c.sink.add(
				joinPath(tpath, "segment_id"),
				"dangling_ref",
				`segment "${target.segment_id}" does not exist`,
			);
			return;
		}
		if (!c.string(target.field, joinPath(tpath, "field"), "slot field")) return;
		const f = target.field;
		const ok =
			f === "asset" ||
			(f.startsWith("props.") && entry.kind?.hasField(f.slice(6)) === true);
		if (!ok)
			c.sink.add(
				joinPath(tpath, "field"),
				"bad_slot",
				`slot field must be "asset" or "props.<field>" of the segment kind, got "${f}"`,
			);
	});
}

function oneOf(
	c: Checker,
	value: unknown,
	allowed: readonly string[],
	path: string,
	what: string,
): void {
	if (!c.string(value, path, what)) return;
	if (!allowed.includes(value))
		c.sink.add(
			path,
			"bad_value",
			`${what} must be one of ${allowed.join(", ")}, got "${value}"`,
		);
}

/** A whole number of canvas px from `min` to the longest canvas side there is. */
function checkPx(
	c: Checker,
	value: unknown,
	path: string,
	what: string,
	min = 0,
	max = MAX_CANVAS_SIDE,
): void {
	if (!(isUs(value) && value >= min && value <= max))
		c.sink.add(
			path,
			value === undefined ? "missing_field" : "bad_value",
			`${what} must be a whole number from ${min} to ${max}`,
		);
}

/** 안내선 (glossary, #2595). Its place is not held to the canvas: a CapCut save may shrink that under it. */
function checkGuides(c: Checker, value: unknown): void {
	const list = c.array(value, "guides", "guides");
	if (list.length > GUIDES_MAX)
		c.sink.add("guides", "bad_value", `at most ${GUIDES_MAX} guides`);
	list.forEach((g, i) => {
		const path = joinPath("guides", i);
		const guide = c.object(g, path, "guide");
		if (!guide) return;
		c.keys(guide, ["id", "axis", "at", "name"], path);
		c.id(guide.id, joinPath(path, "id"), "guides");
		oneOf(c, guide.axis, GUIDE_AXES, joinPath(path, "axis"), "guide axis");
		checkPx(c, guide.at, joinPath(path, "at"), "guide place");
		const npath = joinPath(path, "name");
		if (
			guide.name !== undefined &&
			c.string(guide.name, npath, "guide name") &&
			(guide.name.trim() === "" || guide.name.length > GUIDE_NAME_MAX)
		)
			c.sink.add(
				npath,
				"bad_value",
				`a guide name has 1 to ${GUIDE_NAME_MAX} characters`,
			);
	});
}

/** 미리보기 격자 (glossary, #2595). */
function checkGrid(c: Checker, value: unknown): void {
	const grid = c.object(value, "grid", "grid");
	if (!grid) return;
	if (grid.kind === "square") {
		c.keys(grid, ["kind", "size"], "grid");
		checkPx(c, grid.size, "grid.size", "grid cell size", GRID_SQUARE_MIN);
		return;
	}
	c.keys(grid, ["kind", "columns", "rows", "gap", "margin"], "grid");
	oneOf(c, grid.kind, ["cells", "square"], "grid.kind", "grid kind");
	for (const key of ["columns", "rows"])
		checkPx(c, grid[key], `grid.${key}`, `grid ${key}`, 1, GRID_COUNT_MAX);
	checkPx(c, grid.gap, "grid.gap", "grid gap");
	const margin = c.object(grid.margin, "grid.margin", "grid margin");
	if (!margin) return;
	const sides = ["top", "right", "bottom", "left"];
	c.keys(margin, sides, "grid.margin");
	for (const side of sides)
		checkPx(c, margin[side], `grid.margin.${side}`, `grid margin ${side}`);
}

/** A note (glossary 노트): text at a time, optionally anchored to a segment or a script line, open or resolved. */
function checkNote(c: Checker, value: unknown, path: string): void {
	const note = c.object(value, path, "note");
	if (!note) return;
	c.keys(note, NOTE_KEYS, path);
	c.id(note.id, joinPath(path, "id"), "notes");
	if (
		c.string(note.text, joinPath(path, "text"), "note text") &&
		note.text.trim() === ""
	)
		c.sink.add(joinPath(path, "text"), "bad_value", "a note needs text");
	c.us(note.at_us, joinPath(path, "at_us"), "note time", 0);
	if (
		note.end_us !== undefined &&
		c.us(note.end_us, joinPath(path, "end_us"), "note end", 0) &&
		typeof note.at_us === "number" &&
		note.end_us <= note.at_us
	)
		c.sink.add(
			joinPath(path, "end_us"),
			"bad_value",
			`a span note ends after it starts (end_us ${note.end_us} <= at_us ${note.at_us})`,
		);
	oneOf(c, note.author, NOTE_ACTORS, joinPath(path, "author"), "note author");
	oneOf(c, note.status, NOTE_STATUSES, joinPath(path, "status"), "note status");
	if (note.anchor !== undefined) {
		const apath = joinPath(path, "anchor");
		const anchor = c.object(note.anchor, apath, "note anchor");
		if (anchor) {
			c.keys(anchor, NOTE_ANCHOR_KEYS, apath);
			c.us(
				anchor.offset_us,
				joinPath(apath, "offset_us"),
				"anchor offset",
				-Number.MAX_SAFE_INTEGER,
			);
			const hasSeg = anchor.segment_id !== undefined;
			const hasLine = anchor.line_id !== undefined;
			if (hasSeg === hasLine)
				c.sink.add(
					apath,
					"bad_value",
					"a note anchor needs exactly one of segment_id and line_id",
				);
			else if (hasSeg) {
				const spath = joinPath(apath, "segment_id");
				if (
					c.string(anchor.segment_id, spath, "segment_id") &&
					!c.segments.has(anchor.segment_id)
				)
					c.sink.add(
						spath,
						"dangling_ref",
						`segment "${anchor.segment_id}" does not exist`,
					);
			} else {
				const lpath = joinPath(apath, "line_id");
				if (
					c.string(anchor.line_id, lpath, "line_id") &&
					!c.lines.has(anchor.line_id)
				)
					c.sink.add(
						lpath,
						"dangling_ref",
						`script line "${anchor.line_id}" does not exist`,
					);
			}
		}
	}
	if (note.reference_id !== undefined) {
		const fpath = joinPath(path, "reference_id");
		if (c.string(note.reference_id, fpath, "reference_id")) {
			const entry = c.assets.get(note.reference_id);
			if (!entry)
				c.sink.add(
					fpath,
					"dangling_ref",
					`asset "${note.reference_id}" does not exist`,
				);
			else if (entry.asset.kind !== REFERENCE_KIND)
				c.sink.add(
					fpath,
					"bad_value",
					`asset "${note.reference_id}" is a ${String(entry.asset.kind)}, not a ${REFERENCE_KIND}`,
				);
			else {
				const length = entry.kind?.assetDuration(entry.asset);
				if (
					length !== undefined &&
					typeof note.at_us === "number" &&
					note.at_us > length
				)
					c.sink.add(
						joinPath(path, "at_us"),
						"out_of_range",
						`${note.at_us} is past the end of reference "${note.reference_id}" (${length})`,
					);
				if (
					length !== undefined &&
					typeof note.end_us === "number" &&
					note.end_us > length
				)
					c.sink.add(
						joinPath(path, "end_us"),
						"out_of_range",
						`${note.end_us} is past the end of reference "${note.reference_id}" (${length})`,
					);
			}
		}
		if (note.anchor !== undefined)
			c.sink.add(
				joinPath(path, "anchor"),
				"bad_value",
				"a note on a reference sits on the reference's time and has no anchor",
			);
	}
	const rpath = joinPath(path, "resolution");
	if (note.resolution !== undefined) {
		const r = c.object(note.resolution, rpath, "note resolution");
		if (r) {
			c.keys(r, NOTE_RESOLUTION_KEYS, rpath);
			oneOf(c, r.by, NOTE_ACTORS, joinPath(rpath, "by"), "resolved by");
			if (r.text !== undefined)
				c.string(r.text, joinPath(rpath, "text"), "resolution text");
			if (r.entry_id !== undefined)
				c.string(r.entry_id, joinPath(rpath, "entry_id"), "entry_id");
		}
		if (note.status !== "resolved")
			c.sink.add(rpath, "bad_value", "only a resolved note has a resolution");
	} else if (note.status === "resolved")
		c.sink.add(rpath, "missing_field", "a resolved note needs a resolution");
}
