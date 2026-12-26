// 내 프리셋 (glossary, #1162): text style presets a person saved from a text's look. One JSON file per preset in the
// daemon data folder, `<data>/text-styles/<id>.json`, in the same shape as the repository's text style files
// (`packages/core/templates/text-styles`, schema fishcut.text-style), so the screen and the CLI read one store through
// these routes, and applying one is the same `text.apply_style` as a repository preset. The repository files stay the
// one source of the built-in presets; nothing here is written into the repository or into a project.
//   GET    /api/text-styles        {presets: [...]}, oldest first
//   POST   /api/text-styles        {label, props, id?}: saves (an existing id is replaced); the answer is the preset
//   DELETE /api/text-styles/:id    removes it
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	checkValue,
	createDefaultKinds,
	TEXT_COMBO_FIELDS,
} from "@fishcut/core/kinds";
import { TEXT_STYLE_PRESETS } from "@fishcut/core/templates";
import { apiError, badParams, notFound } from "./errors.ts";

export const MY_PRESET_SCHEMA = "fishcut.text-style";
/** Ids of 내 프리셋 start with this, so they never take a repository preset's id. */
export const MY_PRESET_PREFIX = "my.";
const ID = /^my\.[a-z0-9][a-z0-9-]{0,63}$/;
/** Fields a preset does not carry: the words, the preset record itself and a 글자 조합 placement's ties. */
const NOT_LOOK = new Set<string>([
	"text",
	"style_preset",
	...TEXT_COMBO_FIELDS,
]);

export interface MyPreset {
	readonly schema: typeof MY_PRESET_SCHEMA;
	readonly id: string;
	readonly label: string;
	readonly saved_at: string;
	readonly props: { readonly [key: string]: Json };
}

type Body = { readonly [key: string]: unknown };

/** What a preset store keeps: one `<id>.json` per preset. */
interface SavedPreset {
	readonly schema: string;
	readonly id: string;
	readonly saved_at: string;
}

/** The presets a store folder holds, oldest first. `valid` is the store's own check past the schema and the file name. */
export function savedPresets<T extends SavedPreset>(
	dir: string,
	schema: T["schema"],
	valid: (preset: T) => boolean = () => true,
): T[] {
	if (!existsSync(dir)) return [];
	const out: T[] = [];
	for (const name of readdirSync(dir).sort()) {
		if (!name.endsWith(".json")) continue;
		try {
			const p = JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
			if (p.schema === schema && `${p.id}.json` === name && valid(p))
				out.push(p);
		} catch {
			// a file someone broke by hand is left alone and not listed
		}
	}
	return out.sort(
		(a, b) => a.saved_at.localeCompare(b.saved_at) || a.id.localeCompare(b.id),
	);
}

/** Writes a preset for this person only; a reader sees the old file or the new one, never half of one. */
export function writePreset(dir: string, preset: SavedPreset): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = join(dir, `${preset.id}.json`);
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(preset, null, "\t")}\n`, {
		mode: 0o600,
	});
	renameSync(tmp, file);
}

export class MyPresetStore {
	readonly dir: string;
	readonly #fields = createDefaultKinds().get("text")?.assetFields ?? {};

	constructor(dataDir: string) {
		this.dir = join(dataDir, "text-styles");
	}

	list(): MyPreset[] {
		return savedPresets<MyPreset>(this.dir, MY_PRESET_SCHEMA);
	}

	save(body: Body): MyPreset {
		for (const key of Object.keys(body))
			if (!["id", "label", "props"].includes(key))
				throw badParams(`unknown field "${key}"`);
		const label = typeof body.label === "string" ? body.label.trim() : "";
		if (label === "" || label.length > 40)
			throw badParams("label must be 1 to 40 characters");
		const props = body.props;
		if (typeof props !== "object" || props === null || Array.isArray(props))
			throw badParams("props must be an object");
		const look: { [key: string]: Json } = {};
		for (const [key, value] of Object.entries(props)) {
			if (NOT_LOOK.has(key)) continue;
			const field = this.#fields[key];
			if (!field) throw badParams(`props.${key}: a text has no ${key}`);
			const errors = checkValue(field, value, `props.${key}`);
			if (errors.length > 0)
				throw badParams(errors.map((e) => `${e.path} ${e.message}`).join("; "));
			look[key] = value as Json;
		}
		if (Object.keys(look).length === 0)
			throw badParams("props holds no text style field");
		const id =
			body.id === undefined
				? `${MY_PRESET_PREFIX}${crypto.randomUUID().slice(0, 8)}`
				: String(body.id);
		if (!ID.test(id))
			throw badParams(
				`id must look like ${MY_PRESET_PREFIX}<lowercase letters, digits, ->`,
			);
		if (TEXT_STYLE_PRESETS.some((p) => p.id === id))
			throw apiError(409, "conflict", `"${id}" is a built-in text style`);
		const preset: MyPreset = {
			schema: MY_PRESET_SCHEMA,
			id,
			label,
			saved_at: new Date().toISOString(),
			props: look,
		};
		writePreset(this.dir, preset);
		return preset;
	}

	remove(id: string): void {
		const file = join(this.dir, `${id}.json`);
		if (!ID.test(id) || !existsSync(file))
			throw notFound(`no 내 프리셋 "${id}"`);
		rmSync(file);
	}
}

/** Answers the 내 프리셋 routes; undefined when the path is not one of them. */
export async function myPresetRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Body>,
	store: MyPresetStore,
): Promise<{ [key: string]: unknown } | undefined> {
	if (parts[0] !== "api" || parts[1] !== "text-styles") return undefined;
	if (method === "GET" && parts.length === 2) return { presets: store.list() };
	if (method === "POST" && parts.length === 2)
		return { preset: store.save(await body()) };
	if (method === "DELETE" && parts.length === 3 && parts[2]) {
		const id = decodeURIComponent(parts[2]);
		store.remove(id);
		return { removed: id, presets: store.list() };
	}
	return undefined;
}
