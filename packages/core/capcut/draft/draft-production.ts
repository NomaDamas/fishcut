import { randomUUID } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { datePrefix, folderSlug } from "../../protocol/project-folder.ts";

export const CAPCUT_DRAFTS_FOLDER = "com.lveditor.draft";

/** A production draft lives directly in CapCut's project list. Test copies have separate write rules. */
export function isProductionDraft(target: string): boolean {
	if (basename(dirname(target)) !== CAPCUT_DRAFTS_FOLDER) return false;
	const match = /^fishcut-(\d{2})(\d{2})(\d{2})-(.+)$/u.exec(basename(target));
	if (!match?.[4]?.trim()) return false;
	const month = Number(match[2]);
	const day = Number(match[3]);
	const date = new Date(Date.UTC(2000 + Number(match[1]), month - 1, day));
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Candidate folder for a new production draft. The writer still checks for collisions when it publishes the copy. */
export function productionDraftPath(
	root: string,
	topic: string,
	now: Date,
): string {
	const slug = folderSlug(topic.replace(/^fishcut-(?:test-)?(?:\d{6}-)?/u, ""));
	const base = join(root, `fishcut-${datePrefix(now)}-${slug}`);
	let candidate = base;
	for (
		let version = 2;
		lstatSync(candidate, { throwIfNoEntry: false });
		version++
	)
		candidate = `${base}-v${version}`;
	return candidate;
}

const UUID =
	/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

/**
 * Gives a draft folder on disk new top-level ids: the draft id (`draft_meta_info.json` `draft_id`), the main timeline
 * id (`draft_info.json` `id`, its `Timelines/<id>/` folder, `timeline_layout.json`) and the CapCut project id
 * (`Timelines/project.json` `id`). Two drafts written from one shared shape (the remake donor) would otherwise carry
 * the same ids, and CapCut keys its project list and cache by them (#1441). The ids are swapped as whole strings in
 * JSON files and CapCut's JSON backups of the folder, so the files keep their spelling. Returns the old -> new map.
 */
export function freshDraftIds(dir: string): Map<string, string> {
	const readId = (file: string, key: string): string | undefined => {
		const path = join(dir, file);
		if (!existsSync(path)) return undefined;
		const v = (
			JSON.parse(readFileSync(path, "utf8")) as { [k: string]: unknown }
		)[key];
		return typeof v === "string" && UUID.test(v) ? v : undefined;
	};
	const map = new Map<string, string>();
	for (const old of [
		readId("draft_meta_info.json", "draft_id"),
		readId("draft_info.json", "id"),
		readId(join("Timelines", "project.json"), "id"),
	])
		if (old && !map.has(old)) map.set(old, randomUUID().toUpperCase());
	if (map.size === 0) return map;
	const walk = (d: string): string[] =>
		readdirSync(d, { withFileTypes: true }).flatMap((e) =>
			e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
		);
	for (const file of walk(dir)) {
		if (!file.endsWith(".json") && !file.endsWith(".json.bak")) continue;
		const text = readFileSync(file, "latin1");
		let next = text;
		for (const [from, to] of map) {
			// Replace identity references, preserving user text and external media paths containing the same bytes.
			next = next.replaceAll(`"${from}"`, `"${to}"`);
		}
		if (next !== text) writeFileSync(file, next, "latin1");
	}
	const timelines = join(dir, "Timelines");
	if (existsSync(timelines))
		for (const name of readdirSync(timelines)) {
			const to = map.get(name);
			if (to) renameSync(join(timelines, name), join(timelines, to));
		}
	return map;
}
