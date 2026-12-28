// Keep the editable Agent Skills of the bundled frames in step with the app. On every daemon start
// a file the person has not touched (its SHA-256 equals the one in the install record) is replaced
// with the current bundled content, a new bundled frame is added, and a touched file, a deleted
// skill or a folder the app did not create is left alone. The install record lives outside skills/
// so moving even the entire collection away is a lasting choice. Its hashes identify untouched
// bundled copies so active skills reuse the bundled definitions. They never grant permission to run a tool.
import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { validName } from "@fishcut/core/skill-file";
import {
	BUNDLED_TEMPLATES,
	type Frame,
	styleFrames,
} from "@fishcut/core/templates";
import {
	bundledReferenceFiles,
	bundledSkillMarkdown,
} from "./bundled-skill-content.ts";
import { atomicWriteFile } from "./storage.ts";

const RECEIPT = ".bundled-skills.json";
// Reserved key (a skill name never starts with a dot): every frame this app has considered, so a
// folder the person already had when a frame was first offered is never mistaken for a new frame.
const FRAMES_KEY = ".frames";
const MAX_FILE = 16 * 1024 * 1024;
const digest = (body: string | Buffer) =>
	createHash("sha256").update(body).digest("hex");

// A name in .frames alone only means it was considered. A file hash proves seeding.
export function bundledAssetState(dataDir: string) {
	const hashes = readReceipt(dataDir)?.hashes ?? new Map<string, string>();
	const names = new Set<string>();
	for (const key of hashes.keys()) {
		const name = key.split("/")[0];
		if (name && validName(name)) names.add(name);
	}
	const matcher = (
		name: string,
		relativePath: string,
		contents: string | (() => Buffer),
	) => {
		const written = hashes.get(`${name}/${relativePath}`);
		return (
			written !== undefined &&
			written === digest(typeof contents === "string" ? contents : contents())
		);
	};
	return { names, matcher };
}

export function bundledSkillNames(dataDir: string): Set<string> {
	return bundledAssetState(dataDir).names;
}

export function bundledAssetMatcher(dataDir: string) {
	return bundledAssetState(dataDir).matcher;
}

interface Receipt {
	hashes: Map<string, string>;
	frames: Set<string>;
	raw: string;
}

/** Undefined when the file is missing, linked, oversized or damaged: it then proves nothing. */
function readReceipt(dataDir: string): Receipt | undefined {
	const path = join(dataDir, RECEIPT);
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat?.isFile() || stat.nlink !== 1 || stat.size >= 1024 * 1024)
		return undefined;
	try {
		const bytes = readOnDisk(path);
		if (typeof bytes === "string" || bytes.length >= 1024 * 1024)
			return undefined;
		const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null || Array.isArray(value))
			return undefined;
		const hashes = new Map<string, string>();
		const frames = new Set<string>();
		for (const [key, item] of Object.entries(value)) {
			if (key === FRAMES_KEY) {
				if (
					!Array.isArray(item) ||
					item.some((id) => typeof id !== "string" || !validName(id))
				)
					return undefined;
				for (const id of item) frames.add(id);
			} else {
				// Validate the entire record before any migration or write, including entries
				// for old frames and references the app no longer ships.
				const [frame, ...parts] = key.split("/");
				if (
					!frame ||
					!validName(frame) ||
					!parts.length ||
					parts.some(
						(part) => !part || part.startsWith(".") || /[\\\p{Cc}]/u.test(part),
					) ||
					typeof item !== "string" ||
					!/^[a-f0-9]{64}$/.test(item)
				)
					return undefined;
				hashes.set(key, item);
			}
		}
		// Preserve the original .frames order even when hashes appeared first.
		for (const key of hashes.keys()) frames.add(key.slice(0, key.indexOf("/")));
		if (!frames.size) return undefined;
		return { hashes, frames, raw };
	} catch {
		return undefined;
	}
}

function writeReceipt(dataDir: string, receipt: Receipt, frames: string[]) {
	const record: Record<string, string | string[]> = {};
	for (const [key, hash] of receipt.hashes) record[key] = hash;
	record[FRAMES_KEY] = frames;
	const text = JSON.stringify(record);
	if (text === receipt.raw) return;
	atomicWriteFile(join(dataDir, RECEIPT), text);
}

/** Every file the app ships for one frame, by path inside the skill folder. */
function bundledFrameFiles(frame: Frame): Map<string, string | Buffer> {
	const files = new Map<string, string | Buffer>();
	const asset = (path: string, value: unknown) =>
		files.set(`assets/${path}`, `${JSON.stringify(value, null, "\t")}\n`);
	asset(`frames/${frame.id}.json`, frame);
	const styles = BUNDLED_TEMPLATES.styles.filter((style) =>
		styleFrames(style).includes(frame.id),
	);
	for (const style of styles) {
		// A shared style (explainer) must also work in either skill on its own.
		asset(`styles/${style.id}.json`, {
			...style,
			frame: frame.id,
			frames: undefined,
		});
		const poster = `posters/${style.id}.jpg`;
		const source = join(PROGRAM_ROOT, "packages/core/templates", poster);
		if (existsSync(source)) files.set(`assets/${poster}`, readFileSync(source));
	}
	for (const preset of BUNDLED_TEMPLATES.textStyles) {
		if (preset.frame === frame.id)
			asset(`text-styles/${preset.id}.json`, preset);
	}
	// References are shipped and tracked like assets. SKILL.md links every one the app ships.
	const references = bundledReferenceFiles(frame, styles);
	for (const file of references) files.set(file.relativePath, file.body);
	files.set(
		"SKILL.md",
		bundledSkillMarkdown(
			frame,
			styles,
			BUNDLED_TEMPLATES.textStyles.filter(
				(preset) => preset.frame === frame.id,
			),
			references.map((file) => file.relativePath),
		),
	);
	return files;
}

type OnDisk = Buffer | "missing" | "other";
/** One file without following a link. A link, a directory, a hard link or a huge file is "other". */
function readOnDisk(path: string): OnDisk {
	let fd: number;
	try {
		fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? "missing"
			: "other";
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE)
			return "other";
		return readFileSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Walk the folders between the skill folder and a file. Only real directories are crossed. */
function parentFolder(
	skillDir: string,
	path: string,
	create: boolean,
): "ready" | "missing" | "unsafe" {
	let at = skillDir;
	for (const part of dirname(path).split("/")) {
		if (part === ".") continue;
		at = join(at, part);
		const stat = lstatSync(at, { throwIfNoEntry: false });
		if (!stat) {
			if (!create) return "missing";
			mkdirSync(at);
		} else if (!stat.isDirectory()) return "unsafe";
	}
	return "ready";
}

function createFile(skillDir: string, path: string, body: string | Buffer) {
	if (parentFolder(skillDir, path, true) !== "ready") return false;
	writeFileSync(join(skillDir, path), body, { flag: "wx" });
	return true;
}

function seedFrame(frame: Frame, dir: string, receipt: Receipt): boolean {
	// Claim a fresh directory. Never merge into a person's skill or follow a symlink.
	try {
		mkdirSync(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	}
	for (const [path, body] of bundledFrameFiles(frame)) {
		createFile(dir, path, body);
		receipt.hashes.set(`${frame.id}/${path}`, digest(body));
	}
	return true;
}

function syncFrame(frame: Frame, dir: string, receipt: Receipt) {
	const hashes = receipt.hashes;
	const prefix = `${frame.id}/`;
	// Something this app seeded must still be there, or the folder is another one with the same name.
	const evidence = [...hashes.keys()].some((key) => {
		if (!key.startsWith(prefix)) return false;
		const path = key.slice(prefix.length);
		return (
			parentFolder(dir, path, false) === "ready" &&
			readOnDisk(join(dir, path)) !== "missing"
		);
	});
	for (const [path, body] of bundledFrameFiles(frame)) {
		const key = `${prefix}${path}`;
		const parents = parentFolder(dir, path, false);
		if (parents === "unsafe") continue;
		const have: OnDisk =
			parents === "missing" ? "missing" : readOnDisk(join(dir, path));
		if (have === "other") continue;
		const tracked = hashes.get(key);
		if (have === "missing") {
			if (tracked === undefined && evidence && createFile(dir, path, body))
				hashes.set(key, digest(body));
			continue;
		}
		const current = digest(have);
		const latest = digest(body);
		if (current === latest) hashes.set(key, latest);
		else if (current === tracked) {
			// a temporary file in the same folder, so a crash never leaves a half-written skill
			atomicWriteFile(join(dir, path), body);
			hashes.set(key, latest);
		}
	}
}

/** Bundled frames the app no longer ships whose seeded copy the person never touched. They stay in skills/. */
export function retiredBundledFrames(dataDir: string): string[] {
	const receipt = readReceipt(dataDir);
	if (!receipt) return [];
	const root = join(dataDir, "skills");
	const shipped = new Set(BUNDLED_TEMPLATES.frames.map((f) => f.id));
	const retired: string[] = [];
	if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory())
		return retired;
	for (const id of receipt.frames) {
		if (!validName(id)) continue;
		const dir = join(root, id);
		if (
			shipped.has(id) ||
			!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
		)
			continue;
		const entries = [...receipt.hashes].filter(([key]) =>
			key.startsWith(`${id}/`),
		);
		const untouched = entries.every(([key, hash]) => {
			const path = key.slice(id.length + 1);
			if (
				path.split("/").some((part) => !part || part.startsWith(".")) ||
				parentFolder(dir, path, false) !== "ready"
			)
				return false;
			const body = readOnDisk(join(dir, path));
			return typeof body !== "string" && digest(body) === hash;
		});
		if (entries.length && untouched) retired.push(id);
	}
	return retired;
}

/**
 * Default skills the person deleted: the app shipped them and the record knows them, but the folder is
 * gone. The daemon never brings them back by itself; `restoreBundledSkill` does, on request.
 */
export function deletedBundledFrames(dataDir: string): string[] {
	const receipt = readReceipt(dataDir);
	if (!receipt) return [];
	const root = join(dataDir, "skills");
	const rootStat = lstatSync(root, { throwIfNoEntry: false });
	if (rootStat && !rootStat.isDirectory()) return [];
	return BUNDLED_TEMPLATES.frames
		.map((frame) => frame.id)
		.filter(
			(id) =>
				receipt.frames.has(id) &&
				!lstatSync(join(root, id), { throwIfNoEntry: false }),
		);
}

/**
 * `skills restore <name>`: install the current bundled copy of a default skill the person deleted.
 * The deleted mark in the record is lifted and the folder is seeded again. A folder of that name
 * (even a link or a file) is never replaced or merged into; the caller gets an Error to show.
 */
export function restoreBundledSkill(dataDir: string, name: string): void {
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === name);
	if (!frame)
		throw new Error(
			`"${name}" is not a default skill. Only a default skill that was deleted can be restored; install any other skill with skills install.`,
		);
	const receipt = readReceipt(dataDir);
	if (!receipt)
		throw new Error(
			"The install record is missing or damaged, so the app cannot tell whether the skill was deleted. Restart the daemon to install missing default skills.",
		);
	const root = join(dataDir, "skills");
	const rootStat = lstatSync(root, { throwIfNoEntry: false });
	if (rootStat && !rootStat.isDirectory())
		throw new Error("skills is not a folder, so nothing is restored into it.");
	const dir = join(root, name);
	if (lstatSync(dir, { throwIfNoEntry: false }))
		throw new Error(
			`skills/${name} already exists. Move or remove it first to restore the default skill.`,
		);
	if (!receipt.frames.has(name))
		throw new Error(
			`The default skill "${name}" was never installed here, so it was not deleted. The daemon installs it when it starts.`,
		);
	for (const key of [...receipt.hashes.keys()])
		if (key.startsWith(`${name}/`)) receipt.hashes.delete(key);
	if (!rootStat) mkdirSync(root, { recursive: true });
	if (!seedFrame(frame, dir, receipt))
		throw new Error(`skills/${name} already exists.`);
	writeReceipt(dataDir, receipt, [...receipt.frames]);
}

export function ensureBundledSkills(dataDir: string): void {
	const root = join(dataDir, "skills");
	const rootStat = lstatSync(root, { throwIfNoEntry: false });
	let receipt: Receipt = { hashes: new Map(), frames: new Set(), raw: "" };
	if (lstatSync(join(dataDir, RECEIPT), { throwIfNoEntry: false })) {
		const read = readReceipt(dataDir);
		// A damaged or linked record proves nothing. Treating it as empty would bring deleted skills back.
		if (!read) return;
		// A record without skills/ means the person moved the collection away. That is a lasting choice.
		if (!rootStat?.isDirectory()) return;
		receipt = read;
	} else {
		if (rootStat && !rootStat.isDirectory()) return;
		mkdirSync(root, { recursive: true });
	}
	const considered = new Set(receipt.frames);
	let failure: unknown;
	for (const frame of BUNDLED_TEMPLATES.frames) {
		const known = receipt.frames.has(frame.id);
		considered.add(frame.id);
		const dir = join(root, frame.id);
		try {
			if (!known) seedFrame(frame, dir, receipt);
			// Only a folder this app seeded (the record holds files for it) is synced. One that already existed when the
			// frame was first offered is the person's, even if some file in it happens to equal a bundled one.
			else if (
				[...receipt.hashes.keys()].some((key) =>
					key.startsWith(`${frame.id}/`),
				) &&
				lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
			)
				syncFrame(frame, dir, receipt);
		} catch (error) {
			failure ??= error;
		}
	}
	writeReceipt(dataDir, receipt, [...considered]);
	if (failure) throw failure;
}
