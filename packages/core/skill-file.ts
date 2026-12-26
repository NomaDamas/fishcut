// File-only portion of the Agent Skills contract, shared by the CLI runner and the daemon.
// No command, skill program or external URL is resolved by discovery.
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readdirSync,
	readSync,
} from "node:fs";
import { join } from "node:path";
import { systemCause } from "./protocol/failure.ts";

export interface Skill {
	name: string;
	description: string;
}
export const maxBytes = 256 * 1024;
export function validName(name: string): boolean {
	const normalized = name.normalize("NFKC");
	return (
		[...normalized].length <= 64 &&
		normalized.toLowerCase() === normalized &&
		/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(normalized) &&
		/^[\p{L}\p{N}-]+$/u.test(name)
	);
}

export function directory(path: string): boolean {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) return false;
	if (!stat.isDirectory()) throw new Error("Expected a directory");
	return true;
}

/** The bytes of one plain file: never through a link, never a hard link, at most `limit` bytes. */
export function readPlainFile(path: string, limit = maxBytes): Buffer {
	const fd = openSync(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > limit || stat.nlink !== 1)
			throw new Error("Invalid skill file");
		const bytes = Buffer.alloc(stat.size);
		let offset = 0;
		while (offset < bytes.length) {
			const n = readSync(fd, bytes, offset, bytes.length - offset, null);
			if (!n) throw new Error("Incomplete read");
			offset += n;
		}
		return bytes;
	} finally {
		closeSync(fd);
	}
}

export function readText(path: string): string {
	const text = new TextDecoder("utf-8", { fatal: true }).decode(
		readPlainFile(path),
	);
	if (text.includes("\0")) throw new Error("Binary skill file");
	return text;
}

function frontmatter(text: string): Record<string, unknown> {
	const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
		text,
	)?.[1];
	if (!header) throw new Error("Missing frontmatter");
	return Bun.YAML.parse(header) as Record<string, unknown>;
}

/** The `name` a SKILL.md declares, for an installer that has no folder name to compare it with yet. */
export function declaredSkillName(text: string): string {
	const name = frontmatter(text)?.name;
	if (typeof name !== "string") throw new Error("Invalid frontmatter");
	return name;
}

export function parseSkill(name: string, text: string): Skill {
	const data = frontmatter(text);
	const bad = (what: string) => new Error(`Invalid frontmatter: ${what}`);
	if (typeof data?.name !== "string") throw bad("name is missing");
	if (data.name.normalize("NFKC") !== name.normalize("NFKC"))
		throw bad("name is not the folder name");
	if (
		typeof data.description !== "string" ||
		!data.description.trim() ||
		[...data.description].length > 1024
	)
		throw bad("description needs 1 to 1024 characters");
	if ("license" in data && typeof data.license !== "string")
		throw bad("license is not text");
	if (
		"compatibility" in data &&
		(typeof data.compatibility !== "string" ||
			!data.compatibility.trim() ||
			[...data.compatibility].length > 500)
	)
		throw bad("compatibility needs 1 to 500 characters");
	if ("allowed-tools" in data && typeof data["allowed-tools"] !== "string")
		throw bad("allowed-tools is not text");
	if (
		"metadata" in data &&
		(data.metadata === null ||
			typeof data.metadata !== "object" ||
			Array.isArray(data.metadata) ||
			Object.values(data.metadata).some((value) => typeof value !== "string"))
	)
		throw bad("metadata is not a list of texts");
	return { name: name.normalize("NFKC"), description: data.description.trim() };
}

// Daemon-owned markers live outside installed folders, so an update cannot reset a user's choice.
export function disabledSkillMarker(dataDir: string, name: string): string {
	if (!validName(name)) throw new Error("Invalid skill name");
	const parent = join(dataDir, ".disabled-skills");
	directory(parent); // Reject a link before resolving a child.
	return join(parent, name.normalize("NFKC"));
}

export function skillEnabled(dataDir: string, name: string): boolean {
	return !directory(disabledSkillMarker(dataDir, name));
}

// Filesystem spelling may differ from the public skill name (e.g. Hangul on macOS).
export function installedSkillDirectory(dataDir: string, name: string): string {
	const root = join(dataDir, "skills");
	if (!validName(name) || !directory(root)) throw new Error("Invalid skill");
	const normalized = name.normalize("NFKC");
	const matches = readdirSync(root).filter(
		(d) => d.normalize("NFKC") === normalized,
	);
	if (matches.length !== 1 || !matches[0] || !validName(matches[0]))
		throw new Error("Missing or ambiguous skill");
	const dir = join(root, matches[0]);
	if (!directory(dir)) throw new Error("Invalid skill directory");
	return dir;
}

/** On-demand access for the agent. Never follow links or interpret executable content. */
export function readSkillFile(
	dataDir: string,
	name: string,
	path = "SKILL.md",
): string {
	try {
		let dir = installedSkillDirectory(dataDir, name);
		if (!skillEnabled(dataDir, name)) throw new Error("Skill is disabled");
		const instructions = readText(join(dir, "SKILL.md"));
		parseSkill(name, instructions);
		if (path === "SKILL.md") return instructions;
		const parts = path.split("/");
		if (
			!/^(references|assets)\/.+\.(md|txt|csv|json|ya?ml|tsv|toml)$/i.test(
				path,
			) ||
			parts.length > 16 ||
			parts.some(
				(part) => !part || part.startsWith(".") || /[\\:\p{Cc}]/u.test(part),
			)
		)
			throw new Error(
				"the path must name a text file under references/ or assets/",
			);
		const file = parts.pop() ?? "";
		for (const part of parts) {
			dir = join(dir, part);
			if (!directory(dir)) throw new Error("there is no such folder");
		}
		return readText(join(dir, file));
	} catch (error) {
		// the system's name for the cause, or one of the fixed sentences above: never a path
		throw new Error(
			`Skill file unavailable or outside the allowed text files (${systemCause(error) ?? (error as Error).message})`,
		);
	}
}
