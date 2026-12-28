// Local management may inspect disabled skills. It never runs or parses their programs.
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	renameSync,
	rmdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	directory,
	disabledSkillMarker,
	installedSkillDirectory,
	readText,
} from "@fishcut/core/skill-file";
import { apiError } from "./errors.ts";
import { forgetRendererApproval } from "./skill-renderer/approval.ts";

export function skillDirectory(dataDir: string, name: string) {
	try {
		return installedSkillDirectory(dataDir, name);
	} catch {
		throw apiError(
			404,
			"skill_missing",
			"Expected a unique, installed skill folder.",
		);
	}
}

export function skillDetail(dataDir: string, name: string) {
	const folder = skillDirectory(dataDir, name);
	const files: string[] = [];
	let remaining = 512;
	function visit(relative: string, depth: number) {
		if (depth > 16) throw new Error("Skill folder too deep");
		for (const entry of readdirSync(join(folder, relative)).sort()) {
			if (entry === ".git") continue;
			if (--remaining < 0) throw new Error("Too many skill files");
			const path = join(relative, entry);
			const stat = lstatSync(join(folder, path));
			if (stat.isDirectory()) visit(path, depth + 1);
			else if (stat.isFile() && stat.nlink === 1) files.push(path);
		}
	}
	try {
		visit("", 0);
		const content = readText(join(folder, "SKILL.md"));
		const textStyles = files
			.filter((file) => /^assets\/text-styles\/[^/]+\.json$/.test(file))
			.map((file) => file.slice("assets/text-styles/".length, -5));
		return { name, folder, content, files, textStyles };
	} catch {
		throw apiError(
			422,
			"skill_invalid",
			"Cannot read SKILL.md or list the skill folder safely.",
		);
	}
}

export function changeSkill(
	dataDir: string,
	name: string,
	action: "enable" | "disable" | "remove",
) {
	const folder = skillDirectory(dataDir, name);
	try {
		const marker = disabledSkillMarker(dataDir, name);
		const disabled = directory(marker);
		if (action === "remove") {
			const root = join(dataDir, "removed-skills");
			if (!directory(root)) mkdirSync(root, { mode: 0o700 });
			// A private, newly created parent keeps every removal distinct, even across reinstalls.
			const archive = mkdtempSync(join(root, "copy-"));
			const archived_path = join(archive, name);
			const savedMarker = join(archive, ".disabled");
			// Move the skill first. A concurrent CLI runner must never see a disabled skill become active.
			renameSync(folder, archived_path);
			try {
				// Returning the very same directory from the archive must not restore an execution grant.
				forgetRendererApproval(dataDir, name.normalize("NFKC"));
				if (disabled) renameSync(marker, savedMarker);
			} catch (error) {
				renameSync(archived_path, folder);
				throw error;
			}
			return { name, archived_path };
		}
		const enabled = action === "enable";
		if (enabled && disabled) rmdirSync(marker);
		if (!enabled && !disabled) {
			if (!directory(dirname(marker)))
				mkdirSync(dirname(marker), { mode: 0o700 });
			mkdirSync(marker, { mode: 0o700 });
		}
		return { name, enabled };
	} catch {
		throw apiError(
			422,
			"skill_change_failed",
			"Could not update the installed skill. Check the data folder and its permissions.",
		);
	}
}
