// What a probe says about a project's media files, kept true for projects written before the probe knew a fact
// (a phone clip's display rotation: the document stored the coded 3840x2160 and showed the clip sideways). The
// media cache (sha256 -> metadata) owns probe facts; when a project opens, a video asset whose stored size is not the
// size the cache gives is brought in line with ONE `asset.refresh_props` entry by the system actor, so the person
// and the AI see it in the history and one undo brings the old facts back. Not for a CapCut draft project (its sizes
// are CapCut's, and an edit there is written into the draft).
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { MediaCache, type MediaMetadata } from "./media-cache.ts";
import type { Project } from "./project.ts";

export const REFRESH_LABEL = "미디어 정보 갱신";

/** The facts to write for an asset whose stored size disagrees with the probe, or undefined when it agrees. */
export function staleFacts(
	props: { [key: string]: Json },
	m: MediaMetadata,
): { [key: string]: Json } | undefined {
	if (m.width === undefined || m.height === undefined) return undefined;
	if (props.width === m.width && props.height === m.height) return undefined;
	return { width: m.width, height: m.height };
}

/** Refreshes the stale video assets of `project`; returns how many. Nothing is written when none is stale. */
export async function refreshAssetFacts(
	project: Project,
	cache: MediaCache,
): Promise<number> {
	// A CapCut draft project's sizes are CapCut's (its own entry for each clip, which it renders by): opening the
	// project must never rewrite the draft (#1376 review), so its facts are not brought in line with the probe.
	if (project.isDraft || project.isClosed) return 0;
	const pending = new Map<
		string,
		{ asset: Asset; facts: { [key: string]: Json } }
	>();
	for (const asset of project.doc.assets) {
		const source = asset.source;
		if (asset.kind !== "video" || !source || source.root !== "project")
			continue;
		const file = join(project.dir, source.path);
		if (!existsSync(file)) continue;
		let metadata = cache.read(source.sha256);
		try {
			metadata ??= (await cache.get(file)).metadata;
		} catch {
			continue; // a file ffprobe cannot read keeps its facts
		}
		const facts = staleFacts(asset.props, metadata);
		if (facts) pending.set(asset.id, { asset, facts });
	}
	if (!pending.size || project.isClosed) return 0;
	// A probe may finish after a user edit. Keep the correction only if its source and measured fields still match.
	const commands = [];
	for (const current of project.doc.assets) {
		const update = pending.get(current.id);
		if (!update) continue;
		const original = update.asset;
		if (
			current.kind !== original.kind ||
			current.source?.root !== original.source?.root ||
			current.source?.path !== original.source?.path ||
			current.source?.sha256 !== original.source?.sha256 ||
			current.props.width !== original.props.width ||
			current.props.height !== original.props.height
		)
			continue;
		commands.push({
			type: "asset.refresh_props",
			params: { asset_id: current.id, props: update.facts },
		});
	}
	if (commands.length === 0) return 0;
	const applied = project.apply({
		commands,
		actor: "system",
		label: REFRESH_LABEL,
	});
	return applied.ok ? commands.length : 0;
}

/** A startup restore can open many projects at once. Probe one project at a time. */
export async function refreshOpenedProjectFacts(
	projects: readonly Project[],
	dataDir: string,
): Promise<void> {
	const cache = new MediaCache(join(dataDir, "cache", "media"));
	for (const project of projects) {
		try {
			await refreshAssetFacts(project, cache);
		} catch (error) {
			console.error(`asset facts of ${project.dir} not refreshed:`, error);
		}
	}
}
