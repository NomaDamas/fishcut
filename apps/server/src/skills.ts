import { lstatSync, readdirSync } from "node:fs";
import { systemCause } from "@fishcut/core/protocol/failure";
import { safeExternalText } from "@fishcut/core/providers";
import {
	directory,
	maxBytes,
	parseSkill,
	readText,
	type Skill,
	skillEnabled,
	validName,
} from "@fishcut/core/skill-file";

export { readSkillFile } from "@fishcut/core/skill-file";

import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validTemplateSnapshot } from "@fishcut/core/document";
import {
	BUNDLED_TEMPLATES,
	type Frame,
	type SkillTemplateData,
	type Style,
	type TextStylePreset,
	withReadSourceVideo,
} from "@fishcut/core/templates";
import { audioMixProfile } from "@fishcut/core/templates/audio-mix";
import { readRegistry } from "@fishcut/core/templates/registry";
import { bundledAssetMatcher } from "./bundled-skills.ts";

interface Installed extends Skill {
	enabled: boolean;
	frame?: string;
	styles: string[];
}
interface Catalog {
	installed: Installed[];
	skills: Skill[];
	templates: SkillTemplateData;
	diagnostics: { name: string; message: string }[];
}
// The only optional Fishcut convention is assets/frames/<name>.json. Leave all other assets alone.
function filesFor(dir: string, name: string): string[] {
	const files = ["SKILL.md"];
	const assets = join(dir, "assets");
	if (
		!directory(assets) ||
		!directory(join(assets, "frames")) ||
		!lstatSync(join(assets, "frames", `${name}.json`), {
			throwIfNoEntry: false,
		})
	)
		return files;
	for (const kind of ["frames", "styles", "text-styles"]) {
		const path = join(assets, kind);
		if (!directory(path)) continue;
		for (const file of readdirSync(path).sort()) {
			if (!file.endsWith(".json")) continue;
			if (files.length > 128) throw new Error("more than 128 template files");
			files.push(`assets/${kind}/${file}`);
		}
	}
	return files;
}

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const label = (s: string) => typeof s === "string" && s.trim() !== "";
function validate(
	{ frames, styles, textStyles }: SkillTemplateData,
	name: string,
) {
	const frame = frames[0];
	const trusted = BUNDLED_TEMPLATES.frames.find((f) => f.id === name);
	if (
		frames.length !== 1 ||
		!frame ||
		frame.id !== name ||
		!label(frame.label) ||
		!label(frame.summary) ||
		!positive(frame.canvas?.width) ||
		!positive(frame.canvas?.height) ||
		!positive(frame.canvas?.fps?.num) ||
		!positive(frame.canvas?.fps?.den) ||
		!frame.tracks?.length ||
		(frame.composition !== undefined &&
			!isDeepStrictEqual(frame.composition, trusted?.composition)) ||
		(frame.manim !== undefined &&
			!isDeepStrictEqual(frame.manim, trusted?.manim))
	)
		throw new Error("Invalid frame");
	const { composition: _composition, manim: _manim, ...layout } = frame;
	const presets = [...BUNDLED_TEMPLATES.textStyles, ...textStyles];
	for (const s of styles) {
		if (
			!validName(s.id) ||
			s.frame !== name ||
			(s.frames !== undefined &&
				(!Array.isArray(s.frames) || s.frames.length !== 0)) ||
			!label(s.label) ||
			!label(s.summary) ||
			!label(s.card_summary) ||
			!label(s.language) ||
			!validTemplateSnapshot({
				frame: name,
				style: s.id,
				template_snapshot: {
					version: 1,
					frame: layout,
					style: s,
					textStyles: presets,
					mix: audioMixProfile(s.audio.mix_profile),
				},
			}) ||
			!Array.isArray(s.tone) ||
			!Array.isArray(s.assets)
		)
			throw new Error("Invalid style");
	}
	for (const t of textStyles) {
		if (
			!t.id.startsWith(`${name}.`) ||
			!/^[\p{L}\p{N}._-]+$/u.test(t.id) ||
			(t.frame !== undefined && t.frame !== name) ||
			!label(t.label) ||
			!t.props ||
			typeof t.props !== "object" ||
			Array.isArray(t.props) ||
			Object.entries(t.props).some(
				([key, v]) =>
					/file|path|url|__proto__|constructor|prototype/i.test(key) ||
					!["string", "number", "boolean"].includes(typeof v),
			)
		)
			throw new Error("Invalid text style");
	}
}

interface SkillTemplateChunk {
	frames: Frame[];
	styles: Style[];
	textStyles: TextStylePreset[];
	bundled: {
		frames: string[];
		styles: [string, string][];
		textStyles: string[];
	};
}

function overlay(
	isBundledAsset: ReturnType<typeof bundledAssetMatcher>,
	name: string,
	dir: string,
	paths: string[],
): SkillTemplateChunk {
	const files = new Map<string, string>();
	const changed = new Set<string>();
	const bundledFrames: string[] = [];
	const bundledStyles: [string, string][] = [];
	const bundledTextStyles: string[] = [];
	for (const path of paths) {
		const contents = readText(join(dir, path));
		const relative = path.slice("assets/".length);
		files.set(relative, contents);
		if (!isBundledAsset(name, path, contents)) {
			changed.add(relative);
		} else if (relative.startsWith("frames/")) {
			bundledFrames.push(relative.slice("frames/".length, -".json".length));
		} else if (relative.startsWith("styles/")) {
			bundledStyles.push([
				name,
				relative.slice("styles/".length, -".json".length),
			]);
		} else if (relative.startsWith("text-styles/")) {
			bundledTextStyles.push(
				relative.slice("text-styles/".length, -".json".length),
			);
		}
	}
	if (!changed.size)
		return {
			frames: [],
			styles: [],
			textStyles: [],
			bundled: {
				frames: bundledFrames,
				styles: bundledStyles,
				textStyles: bundledTextStyles,
			},
		};
	const read = readRegistry(
		join(dir, "assets"),
		files,
	) as unknown as SkillTemplateData;
	// a stranger can write these files: a `source_video` that does not pass is dropped, the skill stays
	const data = { ...read, styles: read.styles.map(withReadSourceVideo) };
	validate(data, name);
	return {
		frames: data.frames.filter((f) => changed.has(`frames/${f.id}.json`)),
		styles: data.styles.filter((s) => changed.has(`styles/${s.id}.json`)),
		textStyles: data.textStyles.filter((t) =>
			changed.has(`text-styles/${t.id}.json`),
		),
		bundled: {
			frames: data.frames
				.filter((f) => !changed.has(`frames/${f.id}.json`))
				.map((f) => f.id),
			styles: data.styles
				.filter((s) => !changed.has(`styles/${s.id}.json`))
				.map((s) => [name, s.id]),
			textStyles: data.textStyles
				.filter((t) => !changed.has(`text-styles/${t.id}.json`))
				.map((t) => t.id),
		},
	};
}

/** A diagnostic with its reason: the system's name for a read failure, else the check's own words. */
const because = (text: string, error: unknown): string => {
	const reason = systemCause(error) ?? safeExternalText(error);
	return `${text}: ${reason || "cause not reported"}.`;
};

// The file-level checks of one skill: regular, not hard-linked, and small. `stamps` collects what a change shows in.
function statFiles(
	dir: string,
	name: string,
	files: string[],
	stamps: string[],
): number {
	let size = 0;
	for (const file of files) {
		const stat = lstatSync(join(dir, file), { bigint: true });
		if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(maxBytes))
			throw new Error(
				`${file} is not a plain file of at most ${maxBytes} bytes`,
			);
		size += Number(stat.size);
		stamps.push(
			`${name}/${file}:${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}`,
		);
	}
	return size;
}

/**
 * The same checks `readSkills` runs, for one folder that is not installed yet. `name` is the folder name it
 * will have. Throws a message that says which part failed. No installed copy is compared, so every asset counts as
 * the person's own.
 */
export function inspectSkill(name: string, dir: string): Skill {
	let files: string[];
	try {
		files = filesFor(dir, name);
		statFiles(dir, name, files, []);
	} catch (error) {
		throw new Error(because("Invalid skill directory, file or size", error));
	}
	let skill: Skill;
	try {
		skill = parseSkill(name, readText(join(dir, "SKILL.md")));
	} catch (error) {
		throw new Error(because("Invalid SKILL.md name or description", error));
	}
	if (files.length > 1) {
		try {
			overlay(() => false, name, dir, files.slice(1));
		} catch (error) {
			throw new Error(
				because("Invalid Fishcut frame, script style or text style", error),
			);
		}
	}
	return skill;
}

export const MAX_SKILLS = 128;
export function skillEntries(root: string) {
	return readdirSync(root).filter((name) => !name.startsWith("."));
}

// One daemon serves one data folder. Recheck metadata on every discovery, but only parse on changes.
let previous: { signature: string; catalog: Catalog } | undefined;
export function readSkills(dataDir: string): Catalog {
	const root = join(dataDir, "skills");
	const skills: Skill[] = [];
	const frames: Frame[] = [],
		styles: Style[] = [],
		textStyles: TextStylePreset[] = [];
	const bundledFrames: string[] = [],
		bundledStyles: [string, string][] = [],
		bundledTextStyles: string[] = [];
	const diagnostics: Catalog["diagnostics"] = [];
	const installed: Installed[] = [];
	const catalog = {
		installed,
		skills,
		templates: {
			frames,
			styles,
			textStyles,
			bundled: {
				frames: bundledFrames,
				styles: bundledStyles,
				textStyles: bundledTextStyles,
			},
		},
		diagnostics,
	};
	const entries: { row: Installed; dir: string; files: string[] }[] = [];
	const stamps: string[] = [];
	let bytes = 0;
	try {
		const names = directory(root) ? skillEntries(root).sort() : [];
		if (names.length > MAX_SKILLS)
			diagnostics.push({
				name: "skills",
				message: `Only the first ${MAX_SKILLS} entries are scanned.`,
			});
		const frequency = new Map<string, number>();
		for (const raw of names) {
			const name = raw.normalize("NFKC");
			frequency.set(name, (frequency.get(name) ?? 0) + 1);
		}
		for (const raw of names.slice(0, MAX_SKILLS)) {
			const name = raw.normalize("NFKC");
			const dir = join(root, raw);
			try {
				if (!validName(raw))
					throw new Error("the folder name is not a skill name");
				if (!directory(dir)) throw new Error("it is not a plain folder");
				if (frequency.get(name) !== 1)
					throw new Error("two folders have the same name");
				const enabled = skillEnabled(dataDir, name);
				const row: Installed = { name, enabled, description: "", styles: [] };
				installed.push(row);
				stamps.push(JSON.stringify([name, enabled]));
				const files = filesFor(dir, name);
				if (files.length > 1) {
					row.frame = name;
					row.styles = files
						.filter((file) => file.startsWith("assets/styles/"))
						.map((file) => file.slice("assets/styles/".length, -5));
				}
				const size = statFiles(dir, name, files, stamps);
				if (bytes + size > 16 * 1024 * 1024)
					throw new Error("the skills hold more than 16 MiB in all");
				bytes += size;
				entries.push({ row, dir, files });
			} catch (error) {
				diagnostics.push({
					name,
					message: because("Invalid skill directory, file or size", error),
				});
			}
		}
	} catch (error) {
		diagnostics.push({
			name: "skills",
			message: because("Cannot read skills directory", error),
		});
		return catalog;
	}
	const signature = JSON.stringify([dataDir, stamps, diagnostics]);
	if (previous?.signature === signature) return previous.catalog;
	let matcher: ReturnType<typeof bundledAssetMatcher> | undefined;
	for (const { row, dir, files } of entries) {
		const { name, enabled } = row;
		try {
			const skill = parseSkill(name, readText(join(dir, "SKILL.md")));
			row.description = skill.description;
			if (enabled) skills.push(skill);
		} catch (error) {
			diagnostics.push({
				name,
				message: because("Invalid SKILL.md name or description", error),
			});
			continue;
		}
		if (files.length === 1) continue;
		try {
			matcher ??= bundledAssetMatcher(dataDir);
			const data = overlay(matcher, name, dir, files.slice(1));
			if (!enabled) continue;
			if (
				data.textStyles.some((item) =>
					textStyles.some((other) => other.id === item.id),
				)
			)
				throw new Error("another skill has a text style with the same id");
			frames.push(...data.frames);
			styles.push(...data.styles);
			textStyles.push(...data.textStyles);
			bundledFrames.push(...data.bundled.frames);
			bundledStyles.push(...data.bundled.styles);
			bundledTextStyles.push(...data.bundled.textStyles);
		} catch (error) {
			diagnostics.push({
				name,
				message: because(
					"Invalid Fishcut frame, script style or text style",
					error,
				),
			});
		}
	}
	previous = { signature, catalog };
	return catalog;
}
