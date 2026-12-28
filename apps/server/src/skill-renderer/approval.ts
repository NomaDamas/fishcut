// Only the local installer grants permission. Nothing inside a downloaded skill
// (including its own metadata) can authorize script execution.
import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import {
	directory,
	installedSkillDirectory,
	readText,
	skillEnabled,
} from "@fishcut/core/skill-file";
import { readSkills } from "../skills.ts";
import { atomicWriteFile } from "../storage.ts";

export const MAX_RENDERER_BYTES = 8 * 1024 * 1024;
const digest = (content: string | Buffer) =>
	createHash("sha256").update(content).digest("hex");

// The receipt is bound to this installation, not just the skill's public
// name. Copying an identical folder into skills/ must not grant permission.
function receipt(dir: string, name: string, sha256: string): string {
	const stat = lstatSync(dir, { bigint: true });
	if (!stat.isDirectory()) throw new Error("Invalid skill directory.");
	return JSON.stringify({
		name,
		installation: `${stat.ino}:${stat.birthtimeNs}`,
		sha256,
	});
}

function requireTemplate(dataDir: string, name: string) {
	if (!skillEnabled(dataDir, name)) throw new Error("Skill is disabled.");
	const { frames, styles } = readSkills(dataDir).templates;
	if (
		!frames.some((f) => f.id === name) ||
		!styles.some((s) => s.frame === name)
	)
		throw new Error(
			"A skill renderer requires a valid template with a frame and script style.",
		);
}

// Return exactly the source we hash. The caller must never reopen a path by name.
function renderer(dir: string): { source: string; sha256: string } {
	const scripts = join(dir, "scripts");
	const path = join(scripts, "renderer.js");
	const invalid =
		"Expected a regular UTF-8 scripts/renderer.js file (no links, up to 8 MiB).";
	try {
		if (!directory(scripts) || !lstatSync(path).isFile())
			throw new Error(invalid);
		const fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_RENDERER_BYTES)
				throw new Error(invalid);
			const bytes = Buffer.alloc(stat.size);
			for (let offset = 0; offset < bytes.length; ) {
				const n = readSync(fd, bytes, offset, bytes.length - offset, null);
				if (!n) throw new Error(invalid);
				offset += n;
			}
			const source = new TextDecoder("utf-8", {
				fatal: true,
				ignoreBOM: true,
			}).decode(bytes);
			if (!source.trim() || source.includes("\0")) throw new Error(invalid);
			return { source, sha256: digest(bytes) };
		} finally {
			closeSync(fd);
		}
	} catch (cause) {
		throw new Error(invalid, { cause });
	}
}

const approvals = (dataDir: string) => join(dataDir, ".skill-renderers");
const record = (dataDir: string, name: string) =>
	join(approvals(dataDir), `${digest(name)}.json`);

// Clear a stale grant before making another installation visible, even if
// the current install has no renderer or omits --allow-renderer.
export function forgetRendererApproval(dataDir: string, name: string) {
	if (directory(approvals(dataDir)))
		rmSync(record(dataDir, name), { force: true });
}

export function approveInstalledRenderer(
	dataDir: string,
	name: string,
): string {
	const dir = installedSkillDirectory(dataDir, name);
	requireTemplate(dataDir, name);
	const { sha256 } = renderer(dir);
	if (!directory(approvals(dataDir)))
		mkdirSync(approvals(dataDir), { mode: 0o700 });
	atomicWriteFile(record(dataDir, name), receipt(dir, name, sha256), 0o600);
	return sha256;
}

export function readApprovedRenderer(
	dataDir: string,
	name: string,
): { source: string; sha256: string } {
	const dir = installedSkillDirectory(dataDir, name);
	const id = name.normalize("NFKC");
	let approved: string;
	try {
		if (!directory(approvals(dataDir))) throw new Error("Missing approvals");
		approved = readText(record(dataDir, id));
	} catch (cause) {
		throw new Error(
			"Renderer not approved. Install the skill with --allow-renderer.",
			{ cause },
		);
	}
	requireTemplate(dataDir, id);
	const current = renderer(dir);
	if (approved !== receipt(dir, id, current.sha256))
		throw new Error(
			"Skill renderer changed. Reinstall it with --allow-renderer.",
		);
	return current;
}
