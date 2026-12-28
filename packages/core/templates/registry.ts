// Reads the template data files: one JSON file per id, found by listing the folders. There is no index to edit,
// so adding a frame, a script style or a text style only adds a file:
//   frames/<id>.json        schema "fishcut.frame"
//   styles/<id>.json        schema "fishcut.style"
//   text-styles/<id>.json   schema "fishcut.text-style" (optional `order`: lower first, then by id)
//   text-combos/<id>.json   schema "fishcut.text-combo" (glossary 글자 조합; optional `order` as text styles)
//   image-styles/<id>.json  schema "fishcut.image-style" (glossary 그림체 프리셋; optional `order` as text styles)
// A script style's voice names a shared voice preset (voice.ts, #1675); the styles come out of here with it
// expanded, so everything downstream reads the flat `voice` it always had.
// Pure node:fs and no imports of the document, so the web bundle can run it at build time (data-macro.ts, a Bun
// macro) and the tests can run it on a temp folder.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	isStepDevice,
	isStepRole,
	STEP_DEVICES,
	STEP_ROLES,
} from "./structure-vocabulary.ts";
import { type StyleVoiceSource, withVoicePresets } from "./voice.ts";

export interface RegistryData {
	frames: unknown[];
	styles: unknown[];
	textStyles: unknown[];
	textCombos: unknown[];
	imageStyles: unknown[];
}

interface Kind {
	dir: string;
	schema: string;
}

const KINDS = {
	frames: { dir: "frames", schema: "fishcut.frame" },
	styles: { dir: "styles", schema: "fishcut.style" },
	textStyles: { dir: "text-styles", schema: "fishcut.text-style" },
	textCombos: { dir: "text-combos", schema: "fishcut.text-combo" },
	imageStyles: { dir: "image-styles", schema: "fishcut.image-style" },
} as const satisfies Record<string, Kind>;

function readKind(
	root: string,
	kind: Kind,
	files?: ReadonlyMap<string, string>,
): unknown[] {
	const dir = join(root, kind.dir);
	let names: string[];
	try {
		names = (
			files
				? [...files.keys()]
						.filter((path) => path.startsWith(`${kind.dir}/`))
						.map((path) => path.slice(kind.dir.length + 1))
				: readdirSync(dir)
		).filter((n) => n.endsWith(".json"));
	} catch (e) {
		if ((e as { code?: string }).code === "ENOENT") return [];
		throw e;
	}
	const items = names.sort().map((name) => {
		const where = `${kind.dir}/${name}`;
		let value: { schema?: unknown; id?: unknown; order?: unknown };
		try {
			value = JSON.parse(
				files
					? (files.get(where) ?? "")
					: readFileSync(join(dir, name), "utf8"),
			);
		} catch (e) {
			throw new Error(`${where}: not valid JSON (${(e as Error).message})`);
		}
		if (value.schema !== kind.schema)
			throw new Error(`${where}: schema must be "${kind.schema}"`);
		if (value.id !== name.slice(0, -".json".length))
			throw new Error(`${where}: id must equal the file name ("${value.id}")`);
		return value;
	});
	// the file-name order is the default; `order` (text styles, text combos) puts one where the editor lists it
	const orderOf = ({ order }: { order?: unknown }) =>
		typeof order === "number" ? order : Number.MAX_VALUE;
	return items.sort((a, b) => orderOf(a) - orderOf(b));
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** The frames a script style declares: its `frame` and any `frames` it adds. */
function declaredFrames(style: unknown): string[] {
	const s = style as { frame?: unknown; frames?: unknown };
	return [
		...(typeof s.frame === "string" ? [s.frame] : []),
		...(Array.isArray(s.frames)
			? s.frames.filter((f): f is string => typeof f === "string")
			: []),
	];
}

/**
 * Each frame's `default_style` names a script style that declares that frame: a new project of the frame starts
 * with that style, so a style made for other frames would be contradictory data (the catalog has two: manim-dark and
 * post-app pointed at styles that do not declare them).
 */
function checkDefaultStyles(frames: unknown[], styles: unknown[]): void {
	for (const frame of frames) {
		const f = frame as { id: string; default_style?: unknown };
		const where = `${KINDS.frames.dir}/${f.id}.json`;
		if (!isText(f.default_style))
			throw new Error(`${where}: default_style must name a script style`);
		const style = styles.find(
			(s) => (s as { id?: unknown }).id === f.default_style,
		);
		if (!style)
			throw new Error(
				`${where}: default_style "${f.default_style}" is not a script style`,
			);
		const declared = declaredFrames(style);
		if (!declared.includes(f.id))
			throw new Error(
				`${where}: default_style "${f.default_style}" does not declare frame "${f.id}" (it declares ${declared.join(", ") || "none"})`,
			);
	}
}

/**
 * A text combo (glossary 글자 조합) is a list of layers, each a text with an optional text style preset under its
 * props; a layer naming a preset that is not a file here would put a look nobody can find, so it is refused.
 */
function checkCombos(combos: unknown[], textStyles: unknown[]): void {
	const presets = new Set(textStyles.map((t) => (t as { id: string }).id));
	for (const combo of combos) {
		const c = combo as { id: string; layers?: unknown };
		const where = `${KINDS.textCombos.dir}/${c.id}.json`;
		if (!Array.isArray(c.layers) || c.layers.length === 0)
			throw new Error(`${where}: layers must list at least one text`);
		c.layers.forEach((layer, i) => {
			const l = layer as { text?: unknown; preset?: unknown };
			if (!isText(l.text))
				throw new Error(`${where}: layers[${i}].text must be a text`);
			if (l.preset !== undefined && !presets.has(String(l.preset)))
				throw new Error(
					`${where}: layers[${i}].preset "${String(l.preset)}" is not a text style`,
				);
		});
	}
}

/**
 * Every `structure[]` step of a script style has one `role` and optional `devices`, all from the vocabulary
 * (structure-vocabulary.json, glossary 구성 단계의 역할과 장치, #1887). Two placement rules: `hook` is on the first
 * step, or on steps that follow only hook steps (diagram's optional first step and the claim that opens the video
 * when it is left out both carry it); `loop` is on the last step. A fixture style with no `structure` is left as it
 * is, like the other fields the registry does not read.
 */
function checkStructures(styles: unknown[]): void {
	const roles = STEP_ROLES.map((r) => r.id).join(", ");
	const devices = STEP_DEVICES.map((d) => d.id).join(", ");
	for (const style of styles) {
		const s = style as { id: string; structure?: unknown };
		if (!Array.isArray(s.structure)) continue;
		const where = `${KINDS.styles.dir}/${s.id}.json`;
		const steps = s.structure as {
			id?: unknown;
			role?: unknown;
			devices?: unknown;
		}[];
		let onlyHookSoFar = true;
		steps.forEach((step, i) => {
			const at = `${where}: structure[${i}] "${String(step?.id)}"`;
			if (step?.role === undefined)
				throw new Error(`${at}: role is required (one of ${roles})`);
			if (!isStepRole(step.role))
				throw new Error(
					`${at}: role "${String(step.role)}" is not one of ${roles}`,
				);
			const own = step.devices === undefined ? [] : step.devices;
			if (!Array.isArray(own))
				throw new Error(`${at}: devices must be a list when present`);
			own.forEach((device, j) => {
				if (!isStepDevice(device))
					throw new Error(
						`${at}: devices "${String(device)}" is not one of ${devices}`,
					);
				if (own.indexOf(device) !== j)
					throw new Error(`${at}: devices lists "${String(device)}" twice`);
			});
			if (own.includes("hook")) {
				if (!onlyHookSoFar)
					throw new Error(
						`${at}: devices "hook" belongs on the first step (or on steps that follow only hook steps)`,
					);
			} else onlyHookSoFar = false;
			if (own.includes("loop") && i !== steps.length - 1)
				throw new Error(`${at}: devices "loop" belongs on the last step`);
		});
	}
}

export const IMAGE_STYLE_FRAGMENT_MAX = 600;

/**
 * An image style (glossary 그림체 프리셋) is a prompt fragment: `label`, `label_en` and `prompt` are required text,
 * `palette` and `avoid` optional text, `swatches` optional hex colors (the picker's color chips), `preview` optional `<id>.webp` next to the file. The fragment is capped so the composed prompt keeps room for the scene (the
 * image prompt limit is 4000 characters, image-style.ts).
 */
function checkImageStyles(styles: unknown[], root: string): void {
	for (const style of styles) {
		const s = style as Record<string, unknown> & { id: string };
		const where = `${KINDS.imageStyles.dir}/${s.id}.json`;
		if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.id))
			throw new Error(`${where}: id must be kebab-case`);
		for (const field of ["label", "label_en", "prompt"])
			if (!isText(s[field]))
				throw new Error(`${where}: ${field} must be a text`);
		if ((s.prompt as string).length > IMAGE_STYLE_FRAGMENT_MAX)
			throw new Error(
				`${where}: prompt must be at most ${IMAGE_STYLE_FRAGMENT_MAX} characters`,
			);
		for (const field of ["palette", "avoid"])
			if (s[field] !== undefined && !isText(s[field]))
				throw new Error(`${where}: ${field} must be a text when present`);
		if (s.preview !== undefined) {
			if (s.preview !== `${s.id}.webp`)
				throw new Error(
					`${where}: preview must be "${s.id}.webp" when present`,
				);
			if (!existsSync(join(root, KINDS.imageStyles.dir, s.preview)))
				throw new Error(
					`${where}: preview file ${KINDS.imageStyles.dir}/${s.preview} is missing`,
				);
		}
		const swatches = s.swatches;
		if (
			swatches !== undefined &&
			(!Array.isArray(swatches) ||
				swatches.length === 0 ||
				swatches.length > 6 ||
				!swatches.every(
					(c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
				))
		)
			throw new Error(
				`${where}: swatches must be 1..6 hex colors like #aabbcc when present`,
			);
	}
}

/**
 * A style file with its voice presets filled in (voice.ts). A fixture style with no voice or no language is left as
 * it is: the registry checks names and links, not every field of a style. A preset that is unknown or for another
 * language throws, naming the file.
 */
function expandVoice(style: unknown): unknown {
	const s = style as {
		id: string;
		language?: unknown;
		voice?: StyleVoiceSource;
	};
	if (typeof s.language !== "string" || !s.voice || typeof s.voice !== "object")
		return style;
	return withVoicePresets({
		...s,
		language: s.language,
		voice: s.voice as StyleVoiceSource,
	});
}

/**
 * Every template file under `root` (this folder by default), sorted; throws on a file that breaks the naming or on a
 * frame whose default style does not declare it.
 */
export function readRegistry(
	root: string = import.meta.dir,
	// Skill imports supply only the bounded, already inspected files (relative to assets/).
	files?: ReadonlyMap<string, string>,
): RegistryData {
	const frames = readKind(root, KINDS.frames, files);
	const styles = readKind(root, KINDS.styles, files).map(expandVoice);
	checkStructures(styles);
	checkDefaultStyles(frames, styles);
	const textStyles = readKind(root, KINDS.textStyles, files);
	if (files)
		return { frames, styles, textStyles, textCombos: [], imageStyles: [] };
	const textCombos = readKind(root, KINDS.textCombos);
	checkCombos(textCombos, textStyles);
	const imageStyles = readKind(root, KINDS.imageStyles);
	checkImageStyles(imageStyles, root);
	return { frames, styles, textStyles, textCombos, imageStyles };
}
