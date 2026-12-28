// `skills install`: copy one skill folder into <data folder>/skills/<name>/. The copy is staged next to
// skills/ (same volume), checked with the same code discovery uses, then renamed into place, so a
// reader never sees a half-installed skill. An existing skill is never replaced or merged into.
import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { causeText } from "@fishcut/core/providers";
import {
	declaredSkillName,
	parseSkill,
	readText,
	validName,
} from "@fishcut/core/skill-file";
import { BUNDLED_TEMPLATES } from "@fishcut/core/templates";
import {
	approveInstalledRenderer,
	forgetRendererApproval,
	MAX_RENDERER_BYTES,
} from "./skill-renderer/approval.ts";
import {
	inspectSkill,
	MAX_SKILLS,
	readSkills,
	skillEntries,
} from "./skills.ts";

const MiB = 1024 * 1024;
/** Renderers and WASI modules have the same limit as other installed files. */
const MAX_FILE = MAX_RENDERER_BYTES;
const MAX_TOTAL = 16 * MiB;
const MAX_ENTRIES = 512;
const MAX_DEPTH = 16;

export interface InstalledSkill {
	name: string;
	description: string;
	files: number;
	bytes: number;
	renderer_sha256?: string;
}

const plain = (path: string) => /[\\\p{Cc}]/u.test(path);

/** Copy `from` into `to` file by file. A link, a hard link, a special file or an oversize tree is refused. */
function copyTree(from: string, to: string) {
	let files = 0;
	let entries = 0;
	let bytes = 0;
	const walk = (
		source: string,
		target: string,
		depth: number,
		shownFolder: string,
	) => {
		if (depth > MAX_DEPTH) throw new Error("The folder is nested too deeply.");
		for (const entry of readdirSync(source).sort()) {
			// A clone brings its own history. It is not part of the skill.
			if (depth === 0 && entry === ".git") continue;
			const shown = join(shownFolder, entry);
			if (++entries > MAX_ENTRIES)
				throw new Error(
					`A skill holds at most ${MAX_ENTRIES} files and folders.`,
				);
			if (plain(entry))
				throw new Error(`Unsupported file name in the skill folder: ${shown}`);
			const path = join(source, entry);
			const stat = lstatSync(path);
			if (stat.isDirectory()) {
				mkdirSync(join(target, entry));
				walk(path, join(target, entry), depth + 1, shown);
				continue;
			}
			if (!stat.isFile() || stat.nlink !== 1)
				throw new Error(
					`Only plain files and folders can be installed (no links): ${shown}`,
				);
			files++;
			const fd = openSync(
				path,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				const opened = fstatSync(fd);
				if (!opened.isFile() || opened.nlink !== 1)
					throw new Error(
						`Only plain files and folders can be installed (no links): ${shown}`,
					);
				if (opened.size > MAX_FILE)
					throw new Error(`File over ${MAX_FILE / MiB} MiB: ${shown}`);
				bytes += opened.size;
				if (bytes > MAX_TOTAL)
					throw new Error(`A skill holds at most ${MAX_TOTAL / MiB} MiB.`);
				writeFileSync(join(target, entry), readFileSync(fd), {
					flag: "wx",
					mode: 0o644,
				});
			} finally {
				closeSync(fd);
			}
		}
	};
	walk(from, to, 0, "");
	return { files, bytes };
}

const holds = (entries: readonly string[], name: string) =>
	entries.some((entry) => entry.normalize("NFKC") === name.normalize("NFKC"));

/** Whether the data folder has a skill of this name, in use or not. */
export function skillNameTaken(dataDir: string, name: string): boolean {
	const root = join(dataDir, "skills");
	return (
		lstatSync(root, { throwIfNoEntry: false })?.isDirectory() === true &&
		holds(skillEntries(root), name)
	);
}

/**
 * Install the skill folder `source` (an absolute path on this machine). `requireFolderName` asks the folder
 * name to equal the SKILL.md name, as the Agent Skills specification says; a fresh clone has an arbitrary folder
 * name, so the caller turns it off and the SKILL.md name becomes the installed folder name.
 */
export function installSkill(
	dataDir: string,
	source: string,
	requireFolderName = true,
	allowRenderer = false,
): InstalledSkill {
	if (!isAbsolute(source))
		throw new Error("The skill folder must be an absolute path.");
	if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory())
		throw new Error(
			"The skill source is not a folder (a link to a folder is not followed).",
		);
	let text: string;
	try {
		text = readText(join(source, "SKILL.md"));
	} catch (error) {
		throw new Error(
			`The folder has no readable SKILL.md (${causeText(error)}).`,
		);
	}
	const folder = basename(source);
	let name: string;
	try {
		name = declaredSkillName(text);
		parseSkill(requireFolderName ? folder : name, text);
	} catch (error) {
		throw new Error(
			`${
				requireFolderName
					? "SKILL.md needs a name equal to the folder name and a description"
					: "SKILL.md needs a name and a description"
			} (${causeText(error)}).`,
		);
	}
	if (!validName(name) || (requireFolderName && !validName(folder)))
		throw new Error(
			"The skill name must be lowercase letters, digits and single hyphens, up to 64 characters.",
		);
	name = name.normalize("NFKC");
	if (BUNDLED_TEMPLATES.frames.some((f) => f.id === name))
		throw new Error(
			`${name} is a default skill name. Rename the skill to install it.`,
		);
	const root = join(dataDir, "skills");
	const rootStat = lstatSync(root, { throwIfNoEntry: false });
	if (rootStat && !rootStat.isDirectory())
		throw new Error("The skills folder is not a folder.");
	const present = rootStat ? skillEntries(root) : [];
	if (holds(present, name))
		throw new Error(
			`Skill ${name} is already installed. Remove it first to install another.`,
		);
	if (present.length >= MAX_SKILLS)
		throw new Error(`At most ${MAX_SKILLS} skills are scanned.`);

	const stage = join(
		dataDir,
		`.skill-install-${randomBytes(6).toString("hex")}`,
	);
	mkdirSync(stage, { mode: 0o700 });
	try {
		const { files, bytes } = copyTree(source, stage);
		const skill = inspectSkill(name, stage);
		mkdirSync(root, { recursive: true });
		const target = join(root, name);
		// rename() would replace an empty folder, so look first.
		if (lstatSync(target, { throwIfNoEntry: false }))
			throw new Error(`Skill ${name} is already installed.`);
		forgetRendererApproval(dataDir, name);
		renameSync(stage, target);
		try {
			// The catalog sees conflicts between skills, such as duplicate text style ids.
			const problem = readSkills(dataDir).diagnostics.find(
				(d) => d.name === name,
			);
			if (problem) throw new Error(problem.message);
			const installed: InstalledSkill = {
				name,
				description: skill.description,
				files,
				bytes,
			};
			if (allowRenderer === true)
				installed.renderer_sha256 = approveInstalledRenderer(dataDir, name);
			return installed;
		} catch (error) {
			rmSync(target, { recursive: true, force: true });
			throw error;
		}
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}
