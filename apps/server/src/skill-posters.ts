// The example posters an installed skill brings itself: `assets/posters/<script style>.jpg` in its folder (#2500).
// A poster the app wrote there is not listed. The web app has that picture already and knows which frame it shows: the
// copy of a style shared by two frames (explainer) is the other frame's picture in one of the two folders.
// Listing reads the folder only, so a disabled skill has its posters too.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	directory,
	installedSkillDirectory,
	readPlainFile,
} from "@fishcut/core/skill-file";
import type { bundledAssetMatcher } from "./bundled-skills.ts";
import { apiError } from "./errors.ts";
import { FILE_CSP } from "./files.ts";

const FOLDER = "assets/posters";
/** A 270x480 example poster is under 100 KB; this leaves room for a full-size frame. */
const MAX_POSTER_BYTES = 2 * 1024 * 1024;

/** The skill's plain poster folder, or undefined when it has none or it is reached through a link. */
function posterFolder(dataDir: string, name: string): string | undefined {
	try {
		const skill = installedSkillDirectory(dataDir, name);
		const folder = join(skill, FOLDER);
		return directory(join(skill, "assets")) && directory(folder)
			? folder
			: undefined;
	} catch {
		return undefined;
	}
}

/** Script style id to the address of the skill's own poster. The address changes when the file does. */
export function skillPosters(
	dataDir: string,
	name: string,
	styles: readonly string[],
	isBundledAsset: ReturnType<typeof bundledAssetMatcher>,
): Record<string, string> {
	const posters: Record<string, string> = {};
	const folder = styles.length ? posterFolder(dataDir, name) : undefined;
	if (!folder) return posters;
	for (const style of styles) {
		const file = `${style}.jpg`;
		try {
			const path = join(folder, file);
			const stat = lstatSync(path, { throwIfNoEntry: false });
			if (!stat?.isFile() || stat.nlink !== 1 || stat.size > MAX_POSTER_BYTES)
				continue;
			if (
				isBundledAsset(name, `${FOLDER}/${file}`, () =>
					readPlainFile(path, MAX_POSTER_BYTES),
				)
			)
				continue;
			posters[style] = `/api/skills/poster?${new URLSearchParams({
				name,
				style,
				v: `${Math.trunc(stat.mtimeMs)}-${stat.size}`,
			})}`;
		} catch {
			// a poster that cannot be read is one the skill does not have
		}
	}
	return posters;
}

/** One poster as a JPEG response. The style must name a file of the folder, so it cannot lead out of it. */
export function skillPosterResponse(
	dataDir: string,
	name: string,
	style: string,
): Response {
	const file = `${style}.jpg`;
	const folder = posterFolder(dataDir, name);
	try {
		if (folder && readdirSync(folder).includes(file)) {
			const bytes = readPlainFile(join(folder, file), MAX_POSTER_BYTES);
			if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
				return new Response(new Uint8Array(bytes), {
					headers: {
						"content-type": "image/jpeg",
						"cache-control": "private, max-age=31536000, immutable",
						"x-content-type-options": "nosniff",
						"content-security-policy": FILE_CSP,
					},
				});
		}
	} catch {
		// answered below, without the path
	}
	throw apiError(
		404,
		"not_found",
		"this skill has no readable JPEG poster for that script style",
	);
}
