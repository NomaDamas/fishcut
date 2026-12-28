// Which file a project asset may be served from, on every port (the 127.0.0.1 port, the remote address and the
// phone-pairing port alike, #2093). The locator is checked by name first (`inside`), but a name inside the project can
// still be a link to anywhere, so the file's real path decides:
//   - inside the project folder's real path, or
//   - a 캐시 링크 of an imported CapCut draft (#1484): a link under `media/` (or an asset marked `capcut.cache`) whose
//     real path is under one of this Mac's CapCut folders (`defaultCacheRoots`), or
//   - in a draft project, the draft's own original media that the draft entry still names (media-check.ts).
// A locator with a segment that starts with "." is never served: imports never name files that way (import-file.ts
// strips the dot, CapCut import prefixes the hash), and such names are where a folder keeps its hidden files
// (`.fishcut/history.json`, `.ssh`, `.git`).
import { existsSync, realpathSync, statSync } from "node:fs";
import { relative, sep } from "node:path";
import { CAPCUT_CACHE_PROVIDER } from "@fishcut/core/capcut";
import { readDraftLink } from "@fishcut/core/capcut/draft-sync";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import { locateMedia } from "@fishcut/core/capcut/media-check";
import { entryPathOf } from "@fishcut/core/capcut/new-entries";
import type { Asset } from "@fishcut/core/document";
import { apiError } from "./errors.ts";
import { inside } from "./files.ts";
import type { Project } from "./project.ts";

function unavailable(): never {
	throw apiError(
		404,
		"media_unavailable",
		"This project media file is unavailable.",
	);
}

function real(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

function under(root: string, path: string): boolean {
	return inside(root, relative(root, path)) !== undefined;
}

function capcutCacheLink(asset: Asset, file: string): boolean {
	const marked =
		asset.provenance?.provider === CAPCUT_CACHE_PROVIDER ||
		asset.source?.path.startsWith("media/capcut-cache/") === true;
	if (!marked) return false;
	return defaultCacheRoots().some((r) => {
		const root = real(r);
		return root !== undefined && root !== sep && under(root, file);
	});
}

function draftOriginal(project: Project, asset: Asset, file: string): boolean {
	if (!project.isDraft || !asset.source?.path.startsWith("media/"))
		return false;
	const link = readDraftLink(project.dir);
	const draftRoot = link && (existsSync(link.draft) ? link.draft : link.source);
	if (!draftRoot) return false;
	const original = entryPathOf(asset);
	const reverse =
		asset.kind === "video" ? asset.capcut?.reverse_path : undefined;
	for (const name of [original, reverse]) {
		if (typeof name !== "string") continue;
		const found = locateMedia(name, draftRoot);
		if (found.status === "ok" && found.real === file) return true;
	}
	return false;
}

/**
 * `file` (the asset's locator joined to the project folder, already checked by name) when the file it reaches may be
 * served; otherwise 404 `media_unavailable`. Returns the locator path, not the real one, so the answer keeps the
 * content type of the name the project gave it.
 */
export function servedMediaFile(
	project: Project,
	asset: Asset,
	file: string,
): string {
	const locator = asset.source?.path ?? "";
	if (locator.split("/").some((part) => part.startsWith("."))) unavailable();
	const target = real(file);
	const root = real(project.dir);
	if (!target || !root || !statSync(target).isFile()) unavailable();
	if (
		under(root, target) ||
		capcutCacheLink(asset, target) ||
		draftOriginal(project, asset, target)
	)
		return file;
	unavailable();
}

/** A project-relative file the daemon itself keeps for an asset (a reference's 소리 분리): inside the project's real path. */
export function servedProjectFile(project: Project, rel: string): string {
	if (rel.split("/").some((part) => part.startsWith("."))) unavailable();
	const file = inside(project.dir, rel);
	const target = file && real(file);
	const root = real(project.dir);
	if (!file || !target || !root || !under(root, target)) unavailable();
	return file;
}
